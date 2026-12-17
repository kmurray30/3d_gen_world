/**
 * Talking to characters: `POST /api/worlds/:slug/talk` (shared/talk.ts has the request).
 *
 *  - `suggest` answers JSON `{lines, source}`: three lines the player could say to the character. They come from a
 *    small job call on the command model, cached by what the model is shown (the character, the words near it,
 *    what the player holds, the conversation), so looking back and forth asks nothing again. When the model is
 *    not there, over budget, slow or says nothing usable, the templated lines come back (`source: fallback`).
 *  - `say` streams NDJSON like a command: the character's answer as a `say` step, then what it does, each through
 *    the command validator (the same checks, programs and models as a typed command). The client puts its own line
 *    and these steps in one logged script, so a replay plays the conversation too.
 */
import { Hono, type Context } from 'hono';
import { stream } from 'hono/streaming';
import type { CompactEntity, StreamEvent } from '../../shared/schema';
import { MAX_STEPS } from '../../shared/schema';
import { CONTRACT } from '../../shared/program/schema';
import { MAX_HISTORY, TalkRequestSchema, canTalk, cleanLines, fallbackLines, fillLines, type TalkSuggestions } from '../../shared/talk';
import type { LlmProvider } from '../llm/provider';
import type { Usage } from '../llm/usage';
import { Budget, metered } from '../llm/meter';
import { readJson, sayUser, saySystem, suggestSystem, suggestUser } from '../llm/talk-prompt';
import { CommandValidator, type Validated } from '../llm/validate';
import type { StructureResolver } from '../structures';
import type { Vocab } from '../vocab';
import type { Ladder } from '../gen/ladder';
import type { ModelService } from '../gen/models';

export interface TalkInfo {
  slug: string;
  mode: 'suggest' | 'say';
  word: string;
  line?: string;
  steps: number;
  ms: number;
  model: string;
  errors: string[];
  usage?: Usage;
  source?: TalkSuggestions['source'];
}

export interface TalkDeps {
  vocab: Vocab;
  provider: LlmProvider;
  structures?: StructureResolver;
  models?: ModelService;
  ladder?: Ladder;
  /** Whether this request may call the model: null when it may (and it is counted), else why not (a rate limit, a
   *  daily cap). Asked only when the model would be called (not for a cached suggestion). */
  budget?: (c: Context, mode: 'suggest' | 'say') => string | null;
  onTalk?: (info: TalkInfo) => void;
  /** Past this the suggestions are the templated ones. */
  suggestTimeoutMs?: number;
  sayTimeoutMs?: number;
}

/** Tokens a job may write: three short lines, or a reply and a few steps. */
const SUGGEST_MAX_TOKENS = 120;
const SAY_MAX_TOKENS = 400;
/** The most steps a reply may add after its line. */
const MAX_ACTS = 4;
const CACHE_MAX = 2000;

const ndjsonHeaders = (c: { header: (k: string, v: string) => void }) => {
  c.header('Content-Type', 'application/x-ndjson; charset=utf-8');
  c.header('Cache-Control', 'no-cache, no-transform');
  c.header('X-Accel-Buffering', 'no');
};

/** Whether a step the model wrote is the character's own: what it names as the actor is the character. */
function actsAsCharacter(step: unknown, id: string): boolean {
  const s = step as { op?: unknown; id?: unknown; roles?: { self?: unknown } };
  if (!s || typeof s !== 'object') return false;
  if (s.op === 'call') return s.roles?.self === id;
  if (s.op === 'effect') return s.id === undefined || s.id === id;
  return s.id === id;
}

export function talkRoutes(deps: TalkDeps): Hono {
  const app = new Hono();
  const suggestSys = suggestSystem();
  const saySys = saySystem();
  /** Suggestions by the message the model was shown (a Map keeps insertion order: the oldest go first). */
  const cache = new Map<string, string[]>();
  /** Suggestion calls in flight, so two clients looking at the same dog make one. */
  const pending = new Map<string, Promise<{ lines: string[]; usage?: Usage; errors: string[] }>>();

  const ask = async (system: string, user: string, maxTokens: number, temperature: number, timeoutMs: number, meta: Parameters<NonNullable<LlmProvider['complete']>>[0]['meta']) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const r = await deps.provider.complete!({ system, messages: [{ role: 'user', content: user }], maxTokens, temperature, signal: controller.signal, meta });
      return { json: readJson(r.text), usage: r.usage, raw: r.text };
    } finally {
      clearTimeout(timer);
    }
  };

  const near = (ctx: { entities: CompactEntity[] }, e: CompactEntity) =>
    ctx.entities
      .filter((x) => x.id !== e.id && Math.hypot(x.pos[0] - e.pos[0], x.pos[2] - e.pos[2]) < 15)
      .slice(0, 12)
      .map((x) => ({ id: x.id, word: x.word }));

  app.post('/:slug/talk', (c) => metered({ kind: 'talk', slug: c.req.param('slug'), cmd: `${c.req.param('slug')}:talk_${Date.now().toString(36)}`, budget: new Budget() }, async () => {
    const parsed = TalkRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'bad request', detail: parsed.error.issues[0]?.message }, 400);
    const body = parsed.data;
    const slug = c.req.param('slug');
    const ctx = body.context;
    const e = ctx.entities.find((x) => x.id === body.target);
    if (!e || !canTalk(e)) return c.json({ error: 'that is not someone to talk to' }, 400);
    const history = body.history.slice(-MAX_HISTORY);
    const started = Date.now();
    const model = deps.provider.name;
    const heldWord = ctx.player.held ? ctx.entities.find((x) => x.id === ctx.player.held)?.word : undefined;
    const meta = { job: 'talk' as const, mode: body.mode, target: e.id, word: e.word, kind: e.kind, near: near(ctx, e), turn: history.length, ...(body.line ? { line: body.line } : {}), ...(e.mood ? { mood: e.mood } : {}) };

    if (body.mode === 'suggest') {
      const fallback = fallbackLines({ word: e.word, kind: e.kind, name: body.name }, { held: heldWord, turn: history.length });
      const answer = (lines: string[], source: TalkSuggestions['source']) => c.json({ lines, source } satisfies TalkSuggestions);
      if (!deps.provider.complete) return answer(fallback, 'fallback');
      const user = suggestUser(ctx, e, body.name, history);
      const hit = cache.get(user);
      if (hit) return answer(hit, 'cache');
      let job = pending.get(user);
      if (!job) {
        const why = deps.budget?.(c, 'suggest');
        if (why) return answer(fallback, 'fallback');
        job = (async () => {
          try {
            const r = await ask(suggestSys, user, SUGGEST_MAX_TOKENS, 0.9, deps.suggestTimeoutMs ?? 4000, meta);
            return { lines: cleanLines(r.json?.lines, history.map((l) => l.text)), usage: r.usage, errors: [] };
          } catch (err) {
            return { lines: [], errors: [(err as Error).message.slice(0, 200)] };
          }
        })();
        pending.set(user, job);
        void job.then((r) => {
          pending.delete(user);
          if (r.lines.length) {
            cache.set(user, fillLines(r.lines, fallback));
            if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
          }
          deps.onTalk?.({ slug, mode: 'suggest', word: e.word, steps: 0, ms: Date.now() - started, model, errors: r.lines.length ? r.errors : [...r.errors, 'no usable lines'], ...(r.usage ? { usage: r.usage } : {}), source: r.lines.length ? 'llm' : 'fallback' });
        });
      }
      const r = await job;
      return r.lines.length ? answer(fillLines(r.lines, fallback), 'llm') : answer(fallback, 'fallback');
    }

    // say: one conversation turn
    if (!deps.provider.complete) return c.json({ error: 'nobody is listening: the model is offline' }, 503);
    const why = deps.budget?.(c, 'say');
    if (why) return c.json({ error: why }, 429);
    const line = body.line!;
    ndjsonHeaders(c);
    return stream(c, async (s) => {
      const write = (ev: StreamEvent) => s.write(JSON.stringify(ev) + '\n');
      const commandId = `talk_${started.toString(36)}`;
      if (body.contract !== undefined && body.contract !== CONTRACT) {
        await write({ t: 'meta', commandId, model, contract: CONTRACT });
        await write({ t: 'error', msg: 'reload' });
        await write({ t: 'done', steps: 0, reason: 'contract' });
        return;
      }
      await write({ t: 'meta', commandId, model, contract: CONTRACT });
      let steps = 0;
      const errors: string[] = [];
      let usage: Usage | undefined;
      let reason: string | undefined;
      const seed = `${slug}:${started}:talk:${line}`;
      const validator = new CommandValidator(
        deps.vocab,
        ctx,
        deps.structures,
        line,
        deps.models?.hook(slug, line),
        deps.ladder
          ? {
              ladder: deps.ladder,
              seed,
              emit: async (ev) => {
                if (ev.t === 'step') steps++;
                await write(ev);
              },
            }
          : undefined,
      );
      const sent = new Set<string>();
      const emit = async (v: Validated) => {
        errors.push(...v.errors);
        for (const m of v.errors) await write({ t: 'error', msg: m });
        for (const w of v.warns) await write({ t: 'warn', msg: w });
        if (!v.step) return;
        for (const m of v.models ?? []) {
          if (sent.has(m.hash)) continue;
          sent.add(m.hash);
          await write({ t: 'model', ...m });
        }
        for (const p of v.programs ?? []) await write({ t: 'program', hash: p.hash, body: p.body });
        await write({ t: 'step', step: v.step, ...(v.res ? { res: v.res } : {}) });
        steps++;
      };
      let reply = '';
      let acts: unknown[] = [];
      try {
        const r = await ask(saySys, sayUser(ctx, e, body.name, history, line), SAY_MAX_TOKENS, 0.8, deps.sayTimeoutMs ?? 15000, meta);
        usage = r.usage;
        reply = typeof r.json?.reply === 'string' ? r.json.reply.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
        acts = Array.isArray(r.json?.steps) ? r.json.steps : [];
        if (!r.json) reason = 'no json';
      } catch (err) {
        reason = 'provider error';
        errors.push(`the model failed: ${(err as Error).message.slice(0, 200)}`);
      }
      // the character always answers something
      if (!reply) reply = e.kind === 'animal' ? '...?' : 'Hmm?';
      await emit(await validator.handle({ op: 'say', id: e.id, text: reply, dur: Math.min(6, 1.6 + reply.length * 0.06) }));
      for (const raw of acts.slice(0, MAX_ACTS)) {
        if (steps >= MAX_STEPS) break;
        if (!actsAsCharacter(raw, e.id)) {
          errors.push('a step was not the character\'s own');
          await write({ t: 'warn', msg: 'left out a step that was not the character\'s own' });
          continue;
        }
        await emit(await validator.handle(raw));
      }
      await write({ t: 'done', steps, ...(reason ? { reason } : {}) }).catch(() => undefined);
      deps.onTalk?.({ slug, mode: 'say', word: e.word, line, steps, ms: Date.now() - started, model, errors, ...(usage ? { usage } : {}) });
    });
  }));

  return app;
}
