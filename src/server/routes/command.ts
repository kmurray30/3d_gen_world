import { Hono } from 'hono';
import { stream } from 'hono/streaming';
import type { StreamEvent } from '../../shared/schema';
import { CommandRequestSchema, MAX_STEPS, ScriptRequestSchema } from '../../shared/schema';
import type { LlmProvider } from '../llm/provider';
import { buildSystemPrompt, buildUserPrompt } from '../llm/prompt';
import { StepStreamParser } from '../llm/stream-parser';
import { CommandValidator } from '../llm/validate';
import type { StructureResolver } from '../structures';
import type { Vocab } from '../vocab';
import type { ModelService } from '../gen/models';
import type { Validated } from '../llm/validate';

export interface CommandDeps {
  vocab: Vocab;
  provider: LlmProvider;
  structures?: StructureResolver;
  /** Generated models (§4.6): model jobs for unknown words, and the models a world sees. */
  models?: ModelService;
  timeoutMs?: number;
  onCommand?: (info: { slug: string; command: string; steps: number; ms: number; model: string; errors: string[]; raw: string }) => void;
}

const PING_MS = 15000;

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
    return stream(c, async (s) => {
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 30000);
      s.onAbort(() => controller.abort());
      const write = (ev: StreamEvent) => s.write(JSON.stringify(ev) + '\n');
      const ping = setInterval(() => void write({ t: 'ping' }), PING_MS);
      const validator = new CommandValidator(deps.vocab, context, deps.structures, command, deps.models?.hook(slug, command));
      const sentModels = new Set<string>();
      const parser = new StepStreamParser();
      let steps = 0;
      const errors: string[] = [];
      let reason: string | undefined;
      let raw = '';
      try {
        await write({ t: 'meta', commandId: `${started.toString(36)}`, model: deps.provider.name });
        const req = { system: systemPrompt, user: buildUserPrompt(command, context), command, context, signal: controller.signal };
        outer: for await (const chunk of deps.provider.stream(req)) {
          raw += chunk;
          for (const text of parser.push(chunk)) {
            let raw: unknown;
            try {
              raw = JSON.parse(text);
            } catch {
              errors.push('unparseable step');
              await write({ t: 'error', msg: 'skipped an unreadable step' });
              continue;
            }
            const v = await validator.handle(raw);
            errors.push(...v.errors);
            for (const e of v.errors) await write({ t: 'error', msg: e });
            for (const w of v.warns) await write({ t: 'warn', msg: w });
            if (v.step) {
              await sendModels(v, sentModels, write);
              await write({ t: 'step', step: v.step, ...(v.res ? { res: v.res } : {}) });
              if (++steps >= MAX_STEPS) {
                reason = 'max steps';
                controller.abort();
                break outer;
              }
            }
          }
        }
        if (!parser.sawJson) reason = 'no json';
      } catch (err) {
        if (controller.signal.aborted && !reason) reason = 'timeout';
        else if (!controller.signal.aborted) {
          reason = 'provider error';
          await write({ t: 'error', msg: `The model failed: ${(err as Error).message}` }).catch(() => undefined);
        }
      } finally {
        clearInterval(ping);
        clearTimeout(timer);
      }
      // the output limit (or the timeout) ended the text inside a step: the steps before it stand (§6.2)
      if (parser.partial && reason !== 'max steps') {
        errors.push('a step was cut off');
        await write({ t: 'error', msg: 'the last step was cut off at the output limit, so it was dropped' }).catch(() => undefined);
      }
      await write({ t: 'done', steps, reason }).catch(() => undefined);
      deps.onCommand?.({ slug, command, steps, ms: Date.now() - started, model: deps.provider.name, errors, raw });
    });
  });

  app.post('/:slug/script', async (c) => {
    const body = ScriptRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad request', detail: body.error.issues[0]?.message }, 400);
    ndjsonHeaders(c);
    return stream(c, async (s) => {
      const write = (ev: StreamEvent) => s.write(JSON.stringify(ev) + '\n');
      const validator = new CommandValidator(deps.vocab, body.data.context, deps.structures, undefined, deps.models?.hook(c.req.param('slug')));
      const sentModels = new Set<string>();
      let steps = 0;
      await write({ t: 'meta', commandId: 'script', model: 'script' });
      for (const raw of body.data.steps) {
        const v = await validator.handle(raw);
        for (const e of v.errors) await write({ t: 'error', msg: e });
        for (const w of v.warns) await write({ t: 'warn', msg: w });
        if (v.step) {
          await sendModels(v, sentModels, write);
          await write({ t: 'step', step: v.step, ...(v.res ? { res: v.res } : {}) });
          steps++;
        }
      }
      await write({ t: 'done', steps });
    });
  });

  return app;
}
