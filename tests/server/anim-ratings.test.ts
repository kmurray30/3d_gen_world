import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { Db } from '../../src/server/db';
import { MockProvider } from '../../src/server/llm/provider';
import { Vocab } from '../../src/server/vocab';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const put = (body: unknown, cookie?: string) => ({ method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) } });
type Rating = { word: string; click: number; score: number | null; comment: string; updated_at: number };

describe('animation ratings', () => {
  it('stores, updates, lists and deletes ratings per word and click entry', async () => {
    const app = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 't', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100 });
    const empty = (await (await app.request('/api/anim-ratings')).json()) as { count: number; ratings: Rating[]; total_words: number; total_clicks: number };
    expect(empty).toMatchObject({ count: 0, ratings: [] });
    // how much there is to rate: every word with a figure, and every click entry of their acts
    expect(empty.total_words).toBeGreaterThan(3000);
    expect(empty.total_clicks).toBeGreaterThan(empty.total_words);

    const a = await app.request('/api/anim-ratings', put({ word: 'toaster', click: 0, score: 1, comment: '  lovely pop  ' }));
    expect(a.status).toBe(200);
    expect(((await a.json()) as { rating: Rating }).rating).toMatchObject({ word: 'toaster', click: 0, score: 1, comment: 'lovely pop' });
    expect((await app.request('/api/anim-ratings', put({ word: 'toaster', click: 1, score: -1 }))).status).toBe(200);
    expect((await app.request('/api/anim-ratings', put({ word: 'dog', click: 0, score: null, comment: 'tail should wag faster' }))).status).toBe(200);
    // latest wins
    expect((await app.request('/api/anim-ratings', put({ word: 'toaster', click: 1, score: 0, comment: 'smoke is thin' }))).status).toBe(200);

    const all = (await (await app.request('/api/anim-ratings')).json()) as { count: number; ratings: Rating[] };
    expect(all.count).toBe(3);
    expect(all.ratings.map((r) => [r.word, r.click, r.score, r.comment])).toEqual([
      ['dog', 0, null, 'tail should wag faster'],
      ['toaster', 0, 1, 'lovely pop'],
      ['toaster', 1, 0, 'smoke is thin'],
    ]);
    expect(all.ratings.every((r) => typeof r.updated_at === 'number' && r.updated_at > 0)).toBe(true);

    // no score and no comment: gone
    const del = await app.request('/api/anim-ratings', put({ word: 'dog', click: 0, score: null, comment: '' }));
    expect(((await del.json()) as { rating: Rating | null }).rating).toBeNull();
    expect(((await (await app.request('/api/anim-ratings')).json()) as { count: number }).count).toBe(2);
  });

  it('rejects bad input', async () => {
    const app = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 't', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100 });
    const bad = [
      { word: 'no such thing at all', click: 0, score: 1 },
      { word: 'toaster', click: -1, score: 1 },
      { word: 'toaster', click: 1.5, score: 1 },
      { word: 'toaster', click: 99, score: 1 },
      { word: 'toaster', click: 0, score: 2 },
      { word: 'toaster', click: 0, score: '1' },
      { word: 'toaster', click: 0, score: 1, comment: 'x'.repeat(1001) },
      { word: 'toaster', click: 0, score: 1, comment: 5 },
      { click: 0, score: 1 },
      'not an object',
    ];
    for (const body of bad) expect((await app.request('/api/anim-ratings', put(body))).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    expect((await app.request('/api/anim-ratings', { method: 'PUT', body: '{nope', headers: { 'content-type': 'application/json' } })).status).toBe(400);
    expect((await app.request('/api/anim-ratings', put({ word: 'toaster', click: 0, score: 1, comment: 'x'.repeat(1000) }))).status).toBe(200);
    expect(((await (await app.request('/api/anim-ratings')).json()) as { count: number }).count).toBe(1);
  });

  it('sits behind the passcode', async () => {
    const app = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 't', auth: { passcode: 'open-sesame', secret: 'secret', secure: false }, dailyCap: 100 });
    expect((await app.request('/api/anim-ratings')).status).toBe(401);
    expect((await app.request('/api/anim-ratings', put({ word: 'toaster', click: 0, score: 1 }))).status).toBe(401);
    const ok = await app.request('/api/auth', { method: 'POST', body: JSON.stringify({ passcode: 'open-sesame' }), headers: { 'content-type': 'application/json' } });
    const cookie = ok.headers.get('set-cookie')!.split(';')[0];
    expect((await app.request('/api/anim-ratings', put({ word: 'toaster', click: 0, score: 1 }, cookie))).status).toBe(200);
    const got = await app.request('/api/anim-ratings', { headers: { cookie } });
    expect(got.status).toBe(200);
    expect(((await got.json()) as { ratings: Rating[] }).ratings[0]).toMatchObject({ word: 'toaster', click: 0, score: 1, comment: '' });
  });
});
