import { Hono } from 'hono';
import { ACTORS, type ActorWord, type Filler, type FillOpts } from '../gen/fill';
import { SET_WORDS } from '../gen/subjects';
import { requireOwner } from '../owner';

/**
 * Offers and the bulk fill (design §2.6, §8.4 1f; src/server/gen/fill.ts):
 *
 * - `GET /api/offers/:word?actor=man|dog`: what the standard actor (a man; a dog, for a quadruped's own verbs) is
 *   offered on a set word, each with the program it plays (its hash and body, so a client can learn and play it),
 *   the ladder's rung and whether it is validated on that cast. Validations not stored yet are run now (a second or
 *   two for a word) and stored.
 * - `GET /api/offers`: coverage totals over the words done so far, `pending` for the rest, which are worked through
 *   in the background, so asking is cheap.
 */
export function offersRoutes(filler: Filler): Hono {
  const app = new Hono();
  app.get('/', (c) => {
    c.header('Cache-Control', 'no-cache');
    return c.json(filler.totalsNow());
  });
  app.get('/:word', (c) => {
    const word = decodeURIComponent(c.req.param('word')).slice(0, 60);
    const actor = (c.req.query('actor') ?? 'man') as ActorWord;
    if (!ACTORS.includes(actor)) return c.json({ error: `actor is one of ${ACTORS.join(', ')}` }, 400);
    if (!SET_WORDS.includes(word)) return c.json({ error: 'not a set word' }, 404);
    const offers = filler.wordRows(word, actor).map((r) => ({
      verb: r.verb,
      cls: r.cls,
      roles: r.roles,
      ...(r.click !== undefined ? { click: r.click } : {}),
      hash: r.hash,
      body: r.body,
      rung: r.rung,
      validated: r.validated,
      ...(r.problems?.length ? { problems: r.problems } : {}),
    }));
    c.header('Cache-Control', 'no-cache');
    return c.json({ word, actor, offers });
  });
  return app;
}

/**
 * The bulk fill, owner only (`isOwner`, server/owner.ts): `POST /api/admin/fill {maxJobs?, maxUsd?, words?}` starts
 * it in the background and answers `{ok, queued}` (`ok: false` while one runs); `GET /api/admin/fill` is its
 * progress `{running, queued, done, failed, skipped, usd, errors}`.
 */
export function fillRoutes(filler: Filler): Hono {
  const app = new Hono();
  app.use('*', requireOwner());
  app.get('/', (c) => {
    c.header('Cache-Control', 'no-cache');
    return c.json(filler.progress());
  });
  app.post('/', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as FillOpts;
    const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : undefined);
    const opts: FillOpts = {
      maxJobs: num(body.maxJobs, 1000),
      maxUsd: num(body.maxUsd, 20),
      words: Array.isArray(body.words) ? body.words.filter((w): w is string => typeof w === 'string').slice(0, 200) : undefined,
    };
    return c.json(await filler.start(opts));
  });
  return app;
}
