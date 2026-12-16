/**
 * The pairing harness on the server (design §8.4, 1f; gen/pairing.ts), for the owner: it runs here, where the real
 * provider and its key live, so the real judge runs.
 *
 *   POST /api/admin/pairing  <- { n?, seed?, batch?, wait? }  run it (one run at a time). With wait (the default)
 *                               the answer is the report once it is done; with wait: false it is 202 { running }
 *                               at once, and GET tells when it is done (for proxies that cut long requests).
 *   GET  /api/admin/pairing  -> { running, last: report without its cases | null, summary: text | null, error }
 *                               ?cases=1 adds the last report's cases.
 *
 * Owner only. Who the owner is belongs to the auth work (`OWNER_PASSCODE`, §4.5), not to this file: the routes
 * take an `isOwner(c)` function, from `deps.isOwner`, else from the context variable `isOwner` (an app-wide
 * middleware may set it with `c.set('isOwner', fn)`); with neither, every request is refused (403). The last
 * report is kept in memory: a restart forgets it.
 */
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { LlmProvider } from '../llm/provider';
import { brief, DEFAULT_BATCH, DEFAULT_N, DEFAULT_SEED, pairingSummary, runPairing, type PairingReport, type ProgramResolver } from '../gen/pairing';

export type IsOwner = (c: Context) => boolean;

export interface PairingRouteDeps {
  provider: LlmProvider;
  /** The model whose rates price the judge's calls. */
  model?: string;
  resolve?: ProgramResolver;
  isOwner?: IsOwner;
  log?: (msg: string) => void;
}

const Body = z
  .object({
    n: z.number().int().min(1).max(2000).optional(),
    seed: z.number().int().min(0).max(2 ** 31).optional(),
    batch: z.number().int().min(1).max(50).optional(),
    wait: z.boolean().optional(),
  })
  .strict();

/** Owner only: `deps.isOwner`, else the context's `isOwner` function, else nobody. */
export function ownerOnly(isOwner?: IsOwner): MiddlewareHandler {
  return async (c, next) => {
    const fn = isOwner ?? ((c as unknown as { get(k: string): unknown }).get('isOwner') as IsOwner | undefined);
    if (typeof fn !== 'function' || !fn(c)) return c.json({ error: 'owner only' }, 403);
    await next();
  };
}

export function pairingRoutes(deps: PairingRouteDeps): Hono {
  const app = new Hono();
  let last: PairingReport | null = null;
  let running: Promise<PairingReport> | null = null;
  let error: string | null = null;
  app.use('*', ownerOnly(deps.isOwner));

  app.get('/', (c) => {
    c.header('Cache-Control', 'no-store');
    const b = last ? brief(last) : null;
    return c.json({ running: !!running, last: b, summary: b ? pairingSummary(b) : null, error, ...(c.req.query('cases') === '1' && last ? { cases: last.cases } : {}) });
  });

  app.post('/', async (c) => {
    const parsed = Body.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: `bad request: ${parsed.error.issues[0]?.path.join('.') || 'body'} ${parsed.error.issues[0]?.message ?? ''}`.trim() }, 400);
    if (running) return c.json({ error: 'a pairing run is already going' }, 409);
    const { n = DEFAULT_N, seed = DEFAULT_SEED, batch = DEFAULT_BATCH, wait = true } = parsed.data;
    error = null;
    const t0 = Date.now();
    deps.log?.(`[pairing] run of ${n} triples, seed ${seed}, judged by ${deps.model ?? deps.provider.name}`);
    running = runPairing({ n, seed, batch, provider: deps.provider, model: deps.model, resolve: deps.resolve, log: deps.log });
    const job = running
      .then((r) => {
        last = r;
        deps.log?.(`[pairing] ${r.sensible}/${r.n} sensible, lower bound ${r.lo.toFixed(3)} (${r.pass ? 'pass' : 'fail'}), $${r.costUsd.toFixed(4)}, ${Date.now() - t0} ms`);
        return r;
      })
      .catch((e: Error) => {
        error = e.message;
        deps.log?.(`[pairing] failed: ${e.message}`);
        return null;
      })
      .finally(() => (running = null));
    if (!wait) return c.json({ ok: true, running: true }, 202);
    const r = await job;
    if (!r) return c.json({ error: `the run failed: ${error}` }, 500);
    const b = brief(r);
    return c.json({ ok: true, report: b, summary: pairingSummary(b), cases: r.cases });
  });

  return app;
}
