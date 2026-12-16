/**
 * Votes on programs and generated models, retirement and regeneration (design §4.5; the rules are gen/votes.ts).
 * The voter is `owner` with the owner cookie (POST /api/auth with OWNER_PASSCODE), else `dev:<id>` from the
 * `X-Device` header (16-64 of [a-z0-9-], the id the client keeps in local storage).
 *
 *   GET  /api/me                              -> { owner }
 *   POST /api/votes                           <- { target: 'program'|'model', hash, vote: 'up'|'meh'|'down' }
 *                                             -> { ok, tally: { n, up, meh, down, lo, hi }, pinned, retired, regenerating }
 *                                                (one vote per voter per hash: a second replaces the first; the tally
 *                                                counts crowd votes, with the 95% Wilson interval of their mean)
 *   GET  /api/votes?target=program&hashes=a,b -> { [hash]: { tally, mine: 'up'|'meh'|'down'|null, pinned, retired } }
 *                                                (unknown hashes are left out)
 *   POST /api/programs/:hash/regenerate       -> { ok, job }  owner only: retire it and queue a regeneration
 *   POST /api/models/:hash/regenerate         -> { ok, job }  owner only, the same for a generated model
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { isOwner, requireAuth, requireOwner, type AuthConfig } from '../auth';
import type { VoteTarget } from '../db';
import type { VoteService } from '../gen/votes';

const DEVICE = /^[a-z0-9-]{16,64}$/;
const HASH = /^[0-9a-f]{8,64}$/;
const MAX_HASHES = 200;

const VoteBody = z.object({ target: z.enum(['program', 'model']), hash: z.string().regex(HASH), vote: z.enum(['up', 'meh', 'down']) }).strict();

/** Who is voting: the owner, a device, or why neither (undefined: no device header, which a read may omit). */
function voterOf(c: Context, auth: AuthConfig): string | { error: string } | undefined {
  if (isOwner(c, auth)) return 'owner';
  const dev = c.req.header('x-device');
  if (dev === undefined) return undefined;
  return DEVICE.test(dev) ? `dev:${dev}` : { error: 'X-Device must be 16 to 64 of a-z, 0-9 and -' };
}

export function votesRoutes(d: { auth: AuthConfig; votes: VoteService }): Hono {
  const app = new Hono();
  for (const path of ['/votes', '/programs/*', '/models/:hash/regenerate']) app.use(path, requireAuth(d.auth));

  app.get('/me', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ owner: isOwner(c, d.auth) });
  });

  app.post('/votes', async (c) => {
    const body = VoteBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: `bad vote: ${body.error.issues[0]?.path.join('.') || 'body'} ${body.error.issues[0]?.message ?? ''}`.trim() }, 400);
    const voter = voterOf(c, d.auth);
    if (voter === undefined) return c.json({ error: 'X-Device is required' }, 400);
    if (typeof voter !== 'string') return c.json(voter, 400);
    const { target, hash, vote } = body.data;
    const s = d.votes.vote(voter, target, hash, vote);
    if (!s) return c.json({ error: `no ${target} ${hash}` }, 404);
    return c.json({ ok: true, tally: s.tally, pinned: s.pinned, retired: s.retired, regenerating: s.regenerating });
  });

  app.get('/votes', (c) => {
    const target = c.req.query('target') ?? 'program';
    if (target !== 'program' && target !== 'model') return c.json({ error: 'target is program or model' }, 400);
    const hashes = [...new Set((c.req.query('hashes') ?? '').split(',').map((h) => h.trim()).filter(Boolean))];
    if (hashes.length > MAX_HASHES) return c.json({ error: `at most ${MAX_HASHES} hashes` }, 400);
    if (hashes.some((h) => !HASH.test(h))) return c.json({ error: 'bad hash' }, 400);
    const voter = voterOf(c, d.auth);
    if (voter !== undefined && typeof voter !== 'string') return c.json(voter, 400);
    const out: Record<string, { tally: unknown; mine: string | null; pinned: boolean; retired: boolean }> = {};
    for (const h of hashes) {
      const s = d.votes.state(target as VoteTarget, h, voter ?? null);
      if (s) out[h] = { tally: s.tally, mine: s.mine, pinned: s.pinned, retired: s.retired };
    }
    c.header('Cache-Control', 'no-store');
    return c.json(out);
  });

  const regenerate = (target: VoteTarget) => (c: Context) => {
    const hash = c.req.param('hash') ?? '';
    if (!HASH.test(hash)) return c.json({ ok: false, error: 'bad hash' }, 400);
    if (!d.votes.exists(target, hash)) return c.json({ ok: false, error: `no ${target} ${hash}` }, 404);
    const r = d.votes.regenerate(target, hash);
    return 'error' in r ? c.json({ ok: false, job: null, error: r.error }, 409) : c.json({ ok: true, job: r.job });
  };
  app.post('/programs/:hash/regenerate', requireOwner(d.auth), regenerate('program'));
  app.post('/models/:hash/regenerate', requireOwner(d.auth), regenerate('model'));

  return app;
}
