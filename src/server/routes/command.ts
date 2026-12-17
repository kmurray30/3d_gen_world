import { Hono } from 'hono';
import { stream } from 'hono/streaming';
import type { StreamEvent } from '../../shared/schema';
import { CommandRequestSchema, MAX_STEPS, ScriptRequestSchema } from '../../shared/schema';
import type { LlmProvider } from '../llm/provider';
import { buildSystemPrompt, buildUserPrompt } from '../llm/prompt';
import { StepStreamParser } from '../llm/stream-parser';
import { CommandValidator, type Validated } from '../llm/validate';
import type { StructureResolver } from '../structures';
import type { Vocab } from '../vocab';
import type { Ladder } from '../gen/ladder';
import type { Router } from '../gen/router';
import type { ModelService } from '../gen/models';
import type { Usage } from '../llm/usage';
import { CONTRACT, type Step2 } from '../../shared/program/schema';
import { Budget, BudgetExceeded, metered } from '../llm/meter';
import type { CompactWorld } from '../../shared/schema';

export interface CommandInfo {
  slug: string;
  command: string;
  steps: number;
  ms: number;
  model: string;
  errors: string[];
  raw: string;
  /** Tokens the command LLM used (none for the router). */
  usage?: Usage;
  /** Milliseconds to the first step streamed. */
  firstStepMs?: number;
  /** How each call was resolved (§4.1). */
  calls?: NonNullable<Validated['calls']>;
  /** Every LLM call the command made (its stream, rung-4 writes, repairs), against its budget (llm/meter.ts). */
  llm?: { calls: number; tokens: number; costUsd: number };
}

export interface CommandDeps {
  vocab: Vocab;
  provider: LlmProvider;
  structures?: StructureResolver;
  timeoutMs?: number;
  /** Generated models (§4.6): model jobs for unknown words, and the models a world sees. */
  models?: ModelService;
  /** The program ladder: calls resolve through it (§4.1). Without it a call runs a library verb only. */
  ladder?: Ladder;
  /** The command router (§4.1, decision 14): "subject verb object" without the LLM. */
  router?: Router;
  onCommand?: (info: CommandInfo) => void;
  /** Each command's LLM budget (llm/meter.ts COMMAND_BUDGET by default). */
  budget?: { calls: number; tokens: number; costUsd: number };
  /** Whether a `[repair]` command (a chain that failed part way, client/app/repair.ts) goes to the model. */
  repair?: boolean;
}

const PING_MS = 15000;

/** A repair command's text starts so (client/app/repair.ts). */
export const isRepair = (command: string) => command.startsWith('[repair] ');

/** What the actor says when a command's LLM budget runs out (llm/meter.ts). */
export const BUDGET_LINE = "That's all I can think of for now.";

/** Who a step is about, for a line when the budget stops the command: a call's self, else the thing it acts on, if
 *  the world view has it and it is alive. */
export function actorOf(step: Step2, context: CompactWorld): string | undefined {
  const id = step.op === 'call' ? step.roles.self : step.op === 'par' ? step.do.map((x) => actorOf(x, context)).find(Boolean) : 'id' in step ? (step as { id?: string }).id : undefined;
  const e = id ? context.entities.find((x) => x.id === id) : undefined;
  return e && (e.kind === 'human' || e.kind === 'humanoid' || e.kind === 'animal') ? e.id : undefined;
}

/** NDJSON streaming routes: /command runs the model, /script runs a hand-written step list through the same pipeline. */
export function commandRoutes(deps: CommandDeps): Hono {
  const app = new Hono();
  const systemPrompt = buildSystemPrompt(deps.vocab);

  /** Send a step's generated models before it, each once per command (§4.8). */
  const sendModels = async (v: Validated, sent: Set<string>, write: (ev: StreamEvent) => Promise<unknown>) => {
    for (const m of v.models ?? []) {
      if (sent.has(m.hash)) continue;
      sent.add(m.hash);
      await write({ t: 'model', ...m });
    }
  };

  const ndjsonHeaders = (c: { header: (k: string, v: string) => void }) => {
    c.header('Content-Type', 'application/x-ndjson; charset=utf-8');
    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');
  };

  app.post('/:slug/command', async (c) => {
    const body = CommandRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad request', detail: body.error.issues[0]?.message }, 400);
    const { command, context } = body.data;
    const slug = c.req.param('slug');
    ndjsonHeaders(c);
    const started = Date.now();
    // every LLM call this command makes is counted on it, against its budget (llm/meter.ts)
    const budget = new Budget(deps.budget);
    const meter = { kind: isRepair(command) ? ('repair' as const) : ('command' as const), slug, cmd: `${slug}:${started.toString(36)}`, budget };
    return stream(c, (s) => metered(meter, async () => {
      const t0 = performance.now();
      let firstStepMs: number | undefined;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 30000);
      s.onAbort(() => controller.abort());
      const write = (ev: StreamEvent) => {
        if (ev.t === 'step' && firstStepMs === undefined) firstStepMs = performance.now() - t0;
        return s.write(JSON.stringify(ev) + '\n');
      };
      const ping = setInterval(() => void write({ t: 'ping' }), PING_MS);
      let steps = 0;
      const errors: string[] = [];
      const calls: NonNullable<Validated['calls']> = [];
      let reason: string | undefined;
      let raw = '';
      let usage: Usage | undefined;
      let model = deps.provider.name;
      const sentModels = new Set<string>();
      // a client on another contract reloads (§4.8)
      if (body.data.contract !== undefined && body.data.contract !== CONTRACT) {
        clearInterval(ping);
        clearTimeout(timer);
        await write({ t: 'meta', commandId: `${started.toString(36)}`, model, contract: CONTRACT });
        await write({ t: 'error', msg: 'reload' });
        await write({ t: 'done', steps: 0, reason: 'contract' });
        return;
      }
      /** Stream a validated step: the programs it pins first, then it. */
      const emit = async (v: Validated): Promise<boolean> => {
        errors.push(...v.errors);
        if (v.calls) calls.push(...v.calls);
        for (const e of v.errors) await write({ t: 'error', msg: e });
        for (const w of v.warns) await write({ t: 'warn', msg: w });
        if (!v.step) return false;
        await sendModels(v, sentModels, write);
        for (const p of v.programs ?? []) await write({ t: 'program', hash: p.hash, body: p.body });
        await write({ t: 'step', step: v.step, ...(v.res ? { res: v.res } : {}) });
        lead ??= actorOf(v.step, context);
        return ++steps >= MAX_STEPS;
      };
      /** The command's lead actor, for the line said when its budget runs out. */
      let lead: string | undefined;
      let validator: CommandValidator | undefined;
      // a repair of a failed chain only when the server allows them
      const repair = isRepair(command);
      if (repair && !deps.repair) {
        clearInterval(ping);
        clearTimeout(timer);
        await write({ t: 'meta', commandId: `${started.toString(36)}`, model, contract: CONTRACT });
        await write({ t: 'done', steps: 0, reason: 'repair off' });
        return;
      }
      try {
        // the router first: "subject verb object" with a library or cached verb needs no LLM (decision 14)
        const seed = `${slug}:${started}:${command}`;
        const routed = repair ? null : (deps.router?.route(command, context, seed) ?? null);
        if (routed) {
          model = 'router';
          await write({ t: 'meta', commandId: `${started.toString(36)}`, model, contract: CONTRACT });
          await emit({ step: routed.step, errors: [], warns: [], programs: routed.programs, calls: [{ verb: routed.resolution.verb, rung: routed.resolution.rung, ms: Math.round(routed.ms * 10) / 10, ok: true }] });
        } else {
          await write({ t: 'meta', commandId: `${started.toString(36)}`, model, contract: CONTRACT });
          validator = new CommandValidator(deps.vocab, context, deps.structures, command, deps.models?.hook(slug, command), deps.ladder ? { ladder: deps.ladder, seed, emit: async (ev) => {
            if (ev.t === 'step') steps++;
            await write(ev);
          } } : undefined);
          const parser = new StepStreamParser();
          const req = { system: systemPrompt, user: buildUserPrompt(command, context), command, context, signal: controller.signal, onUsage: (u: Usage) => (usage = u) };
          outer: for await (const chunk of deps.provider.stream(req)) {
            raw += chunk;
            for (const text of parser.push(chunk)) {
              let rawStep: unknown;
              try {
                rawStep = JSON.parse(text);
              } catch {
                errors.push('unparseable step');
                await write({ t: 'error', msg: 'skipped an unreadable step' });
                continue;
              }
              if (await emit(await validator.handle(rawStep))) {
                reason = 'max steps';
                controller.abort();
                break outer;
              }
            }
          }
          if (!parser.sawJson) reason = 'no json';
          // the output limit (or the timeout) ended the text inside a step: the steps before it stand (§6.2)
          if (parser.partial && reason !== 'max steps') {
            errors.push('a step was cut off');
            await write({ t: 'error', msg: 'the last step was cut off at the output limit, so it was dropped' }).catch(() => undefined);
          }
        }
      } catch (err) {
        if (err instanceof BudgetExceeded) reason = 'budget';
        else if (controller.signal.aborted && !reason) reason = 'timeout';
        else if (!controller.signal.aborted) {
          reason = 'provider error';
          await write({ t: 'error', msg: `The model failed: ${(err as Error).message}` }).catch(() => undefined);
        }
      } finally {
        clearInterval(ping);
        clearTimeout(timer);
      }
      // over its LLM budget (a call refused, here or in a rung-4 write): it stops, and its actor says so
      if (budget.exceeded) {
        reason ??= 'budget';
        errors.push(`LLM budget: ${budget.exceeded}`);
        const say = { op: 'say', ...(lead ? { id: lead } : {}), text: BUDGET_LINE };
        if (validator && steps < MAX_STEPS) await emit(await validator.handle(say)).catch(() => false);
        else if (steps < MAX_STEPS) await write({ t: 'step', step: say as Step2 }).catch(() => undefined);
      }
      await write({ t: 'done', steps, reason }).catch(() => undefined);
      deps.onCommand?.({ slug, command, steps, ms: Date.now() - started, model, errors, raw, ...(usage ? { usage } : {}), ...(firstStepMs !== undefined ? { firstStepMs } : {}), ...(calls.length ? { calls } : {}), llm: { calls: budget.calls, tokens: budget.tokens, costUsd: budget.costUsd } });
    }));
  });

  app.post('/:slug/script', async (c) => {
    const body = ScriptRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad request', detail: body.error.issues[0]?.message }, 400);
    ndjsonHeaders(c);
    return stream(c, async (s) => {
      const write = (ev: StreamEvent) => s.write(JSON.stringify(ev) + '\n');
      let steps = 0;
      const sentModels = new Set<string>();
      const validator = new CommandValidator(deps.vocab, body.data.context, deps.structures, undefined, deps.models?.hook(c.req.param('slug')), deps.ladder ? { ladder: deps.ladder, emit: async (ev) => {
        if (ev.t === 'step') steps++;
        await write(ev);
      } } : undefined);
      await write({ t: 'meta', commandId: 'script', model: 'script', contract: CONTRACT });
      for (const raw of body.data.steps) {
        const v = await validator.handle(raw);
        for (const e of v.errors) await write({ t: 'error', msg: e });
        for (const w of v.warns) await write({ t: 'warn', msg: w });
        if (v.step) {
          await sendModels(v, sentModels, write);
          for (const p of v.programs ?? []) await write({ t: 'program', hash: p.hash, body: p.body });
          await write({ t: 'step', step: v.step, ...(v.res ? { res: v.res } : {}) });
          steps++;
        }
      }
      await write({ t: 'done', steps });
    });
  });

  return app;
}
