import { Hono } from 'hono';
import type { ModelService } from '../gen/models';

const SLUG = /^[a-z0-9][a-z0-9-]{2,63}$/;

/**
 * `GET /api/models`: every generated model not retired, live or trial, for anyone (the viewer rates them, 1f):
 * `{ models: [{ word, hash, body, anchors, status, requester, at }] }`.
 *
 * `GET /api/models/:word?world=<slug>` (design §4.8): the word's generated model as a world sees it (its newest
 * live model, else the trial that world asked for: decision 3), with its hash and anchors; 404 when there is none
 * it may see, and the word stays a placeholder card there.
 */
export function modelsRoutes(models: ModelService): Hono {
  const app = new Hono();
  app.get('/', (c) => {
    c.header('Cache-Control', 'no-cache');
    return c.json({ models: models.list() });
  });
  app.get('/:word', (c) => {
    const word = decodeURIComponent(c.req.param('word')).slice(0, 60);
    const slug = c.req.query('world') ?? '';
    if (slug && !SLUG.test(slug)) return c.json({ error: 'bad world' }, 400);
    const d = models.delivery(word, slug);
    if (!d) return c.json({ error: 'no model' }, 404);
    c.header('Cache-Control', 'no-cache');
    return c.json(d);
  });
  return app;
}
