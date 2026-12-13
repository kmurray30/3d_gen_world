/**
 * Ratings from the animation viewer (/anim): a thumbs down, neutral or thumbs up and an optional comment for each
 * click entry of each word's act, so later rounds of animation work know what to fix. Behind the passcode.
 *
 *   GET /api/anim-ratings   -> { count, total_words, total_clicks, ratings: [{ word, click, score, comment, updated_at }] }
 *                              (total_clicks: how many click entries there are to rate across every word)
 *   PUT /api/anim-ratings   <- { word, click, score, comment }  (score -1 | 0 | 1, or null for a comment alone;
 *                              null with an empty comment deletes the rating)
 */
import '../../shared/figure/catalog/index';
import { Hono } from 'hono';
import { z } from 'zod';
import { figureKeys, getFigure } from '../../shared/figure/items';
import type { Db } from '../db';

export const MAX_COMMENT = 1000;
/** Acts have at most a handful of click entries; this only keeps the index sane. */
export const MAX_CLICK = 31;

const RatingBody = z.object({
  word: z.string().min(1).max(120),
  click: z.number().int().min(0).max(MAX_CLICK),
  score: z.union([z.literal(-1), z.literal(0), z.literal(1), z.null()]),
  comment: z.string().max(MAX_COMMENT * 2).optional(),
});

export function animRatingsRoutes(db: Db): Hono {
  const app = new Hono();
  let words: Set<string> | null = null;
  const isWord = (w: string) => (words ??= new Set(figureKeys())).has(w);
  // every word's figure is built once (the town build has usually done it already), then this is cached
  let totals: { words: number; clicks: number } | null = null;
  const actTotals = () => {
    if (totals) return totals;
    const keys = figureKeys();
    const clicks = keys.reduce((n, k) => n + Math.max(1, getFigure(k)?.act?.click?.length ?? 0), 0);
    return (totals = { words: keys.length, clicks });
  };

  app.get('/', (c) => {
    const ratings = db.animRatings();
    const t = actTotals();
    c.header('Cache-Control', 'no-store');
    return c.json({ count: ratings.length, total_words: t.words, total_clicks: t.clicks, ratings });
  });

  app.put('/', async (c) => {
    const parsed = RatingBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: `bad rating: ${parsed.error.issues[0]?.path.join('.') || 'body'} ${parsed.error.issues[0]?.message ?? ''}`.trim() }, 400);
    const { word, click, score } = parsed.data;
    const comment = (parsed.data.comment ?? '').trim();
    if (comment.length > MAX_COMMENT) return c.json({ error: `comment is longer than ${MAX_COMMENT} characters` }, 400);
    if (!isWord(word)) return c.json({ error: `no figure for "${word}"` }, 400);
    const rating = db.putAnimRating({ word, click, score, comment });
    return c.json({ ok: true, rating });
  });

  return app;
}
