/**
 * Ratings from the animation viewer (/anim), so later rounds know what to fix. Two separate votes, each a thumbs
 * down, neutral or thumbs up and an optional comment:
 *   - motion: the animation of one click entry of a word's act (`ratings`, one per word and click);
 *   - look: how the word's model itself looks, its visuals (`looks`, one per word, shown on every click of it).
 * Behind the passcode.
 *
 *   GET /api/anim-ratings       -> { count, total_words, total_clicks, ratings: [{ word, click, score, comment, updated_at, act_hash }],
 *                                    look_count, looks: [{ word, score, comment, updated_at, look_hash }] }
 *                                  (count/ratings: the motion votes; total_clicks: how many click entries there are to
 *                                  rate across every word; act_hash: a short hash of the act's setup and that click's
 *                                  steps when it was rated, see actHash; look_hash: the same of the model, see lookHash)
 *   PUT /api/anim-ratings       <- { word, click, score?, comment? }  a motion vote. click counts from 0 and must be
 *                                  below the word's number of click entries. Only the fields given change: score
 *                                  -1 | 0 | 1, or null to clear it; comment '' clears it. A vote left with no score
 *                                  and no comment is deleted.
 *   PUT /api/anim-ratings/look  <- { word, score?, comment? }  a look vote, the same way.
 */
import '../../shared/figure/catalog/index';
import { Hono } from 'hono';
import { z } from 'zod';
import { figureKeys, getFigure } from '../../shared/figure/items';
import type { Db } from '../db';

export const MAX_COMMENT = 1000;
/** Acts have at most a handful of click entries; this only keeps the index sane. */
export const MAX_CLICK = 31;

const Score = z.union([z.literal(-1), z.literal(0), z.literal(1), z.null()]).optional();
const Comment = z.string().max(MAX_COMMENT * 2).optional();
const something = { message: 'give a score, a comment or both', path: ['score'] };

const RatingBody = z
  .object({
    word: z.string().min(1).max(120),
    click: z.number().int().min(0).max(MAX_CLICK),
    score: Score,
    comment: Comment,
  })
  .refine((b) => b.score !== undefined || b.comment !== undefined, something);

const LookBody = z
  .object({ word: z.string().min(1).max(120), score: Score, comment: Comment })
  .refine((b) => b.score !== undefined || b.comment !== undefined, something);

/** How many click entries a word's act has (a thing with no act still has its one poke to rate). */
export function clickCount(word: string): number {
  return Math.max(1, getFigure(word)?.act?.click?.length ?? 0);
}

/**
 * 8 hex digits (FNV-1a) of a word's act setup and one click's steps, stored with each rating, so a later round can
 * tell whether the act was changed after it was judged.
 */
export function actHash(word: string, click: number): string {
  const act = getFigure(word)?.act;
  return fnv(JSON.stringify([act?.setup ?? [], act?.click?.[click] ?? []]));
}

/**
 * 8 hex digits of a word's model as code draws it (its figure without the act), stored with each look vote, so a
 * later round can tell whether the model was changed after it was judged (changes to the renderer do not show).
 */
export function lookHash(word: string): string {
  const fig = getFigure(word);
  if (!fig) return fnv('');
  const { act: _act, ...look } = fig;
  return fnv(JSON.stringify(look));
}

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

const badBody = (e: z.ZodError) => ({ error: `bad rating: ${e.issues[0]?.path.join('.') || 'body'} ${e.issues[0]?.message ?? ''}`.trim() });

export function animRatingsRoutes(db: Db): Hono {
  const app = new Hono();
  let words: Set<string> | null = null;
  const isWord = (w: string) => (words ??= new Set(figureKeys())).has(w);
  // every word's figure is built once (the town build has usually done it already), then this is cached
  let totals: { words: number; clicks: number } | null = null;
  const actTotals = () => {
    if (totals) return totals;
    const keys = figureKeys();
    const clicks = keys.reduce((n, k) => n + clickCount(k), 0);
    return (totals = { words: keys.length, clicks });
  };

  app.get('/', (c) => {
    const ratings = db.animRatings();
    const looks = db.animLooks();
    const t = actTotals();
    c.header('Cache-Control', 'no-store');
    return c.json({ count: ratings.length, total_words: t.words, total_clicks: t.clicks, ratings, look_count: looks.length, looks });
  });

  app.put('/look', async (c) => {
    const parsed = LookBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(badBody(parsed.error), 400);
    const { word, score } = parsed.data;
    const comment = parsed.data.comment?.trim();
    if (comment !== undefined && comment.length > MAX_COMMENT) return c.json({ error: `comment is longer than ${MAX_COMMENT} characters` }, 400);
    if (!isWord(word)) return c.json({ error: `no figure for "${word}"` }, 400);
    const look = db.putAnimLook({ word, score, comment, look_hash: lookHash(word) });
    return c.json({ ok: true, look });
  });

  app.put('/', async (c) => {
    const parsed = RatingBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(badBody(parsed.error), 400);
    const { word, click, score } = parsed.data;
    const comment = parsed.data.comment?.trim();
    if (comment !== undefined && comment.length > MAX_COMMENT) return c.json({ error: `comment is longer than ${MAX_COMMENT} characters` }, 400);
    if (!isWord(word)) return c.json({ error: `no figure for "${word}"` }, 400);
    const n = clickCount(word);
    if (click >= n) return c.json({ error: `"${word}" has ${n} click ${n === 1 ? 'entry' : 'entries'} (click 0${n > 1 ? `..${n - 1}` : ''})` }, 400);
    const rating = db.putAnimRating({ word, click, score, comment, act_hash: actHash(word, click) });
    return c.json({ ok: true, rating });
  });

  return app;
}
