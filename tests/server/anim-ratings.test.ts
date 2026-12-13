import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { Db } from '../../src/server/db';
import { MockProvider } from '../../src/server/llm/provider';
import { Vocab } from '../../src/server/vocab';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const put = (body: unknown, cookie?: string) => ({ method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) } });
type Rating = { word: string; click: number; score: number | null; comment: string; updated_at: number; act_hash: string };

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
    expect((await app.request('/api/anim-ratings', put({ word: 'dog', click: 0, comment: 'tail should wag faster' }))).status).toBe(200);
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
    // which version of the act each was judged on: a short hash of its setup and that click's steps
    expect(all.ratings.every((r) => /^[0-9a-f]{8}$/.test(r.act_hash))).toBe(true);
    expect(all.ratings[1].act_hash).not.toBe(all.ratings[2].act_hash);

    // only the fields given change: a score keeps the comment, a comment keeps the score
    const score = await app.request('/api/anim-ratings', put({ word: 'toaster', click: 0, score: -1 }));
    expect(((await score.json()) as { rating: Rating }).rating).toMatchObject({ score: -1, comment: 'lovely pop' });
    const note = await app.request('/api/anim-ratings', put({ word: 'toaster', click: 0, comment: 'pops too early' }));
    expect(((await note.json()) as { rating: Rating }).rating).toMatchObject({ score: -1, comment: 'pops too early' });
    // clearing one leaves the other; clearing the last one left removes the rating
    const unscored = await app.request('/api/anim-ratings', put({ word: 'toaster', click: 1, score: null }));
    expect(((await unscored.json()) as { rating: Rating }).rating).toMatchObject({ score: null, comment: 'smoke is thin' });
    const cleared = await app.request('/api/anim-ratings', put({ word: 'toaster', click: 1, comment: '' }));
    expect(((await cleared.json()) as { rating: Rating | null }).rating).toBeNull();
    expect(((await (await app.request('/api/anim-ratings')).json()) as { count: number }).count).toBe(2);

    // no score and no comment, both given: gone whatever was stored
    const del = await app.request('/api/anim-ratings', put({ word: 'dog', click: 0, score: null, comment: '' }));
    expect(((await del.json()) as { rating: Rating | null }).rating).toBeNull();
    expect(((await (await app.request('/api/anim-ratings')).json()) as { count: number }).count).toBe(1);
  });

  it('keeps a look vote per word, apart from the motion votes', async () => {
    const app = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 't', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100 });
    type Look = { word: string; score: number | null; comment: string; updated_at: number; look_hash: string };
    type All = { count: number; ratings: Rating[]; look_count: number; looks: Look[] };
    const get = async () => (await (await app.request('/api/anim-ratings')).json()) as All;
    expect(await get()).toMatchObject({ count: 0, ratings: [], look_count: 0, looks: [] });

    expect((await app.request('/api/anim-ratings', put({ word: 'toaster', click: 1, score: 1, comment: 'nice pop' }))).status).toBe(200);
    const a = await app.request('/api/anim-ratings/look', put({ word: 'toaster', score: -1, comment: '  too shiny  ' }));
    expect(a.status).toBe(200);
    expect(((await a.json()) as { look: Look }).look).toMatchObject({ word: 'toaster', score: -1, comment: 'too shiny' });
    expect((await app.request('/api/anim-ratings/look', put({ word: 'dog', comment: 'ears too big' }))).status).toBe(200);

    const all = await get();
    // the motion vote is untouched by the look vote and the other way round
    expect(all.ratings.map((r) => [r.word, r.click, r.score, r.comment])).toEqual([['toaster', 1, 1, 'nice pop']]);
    expect(all.look_count).toBe(2);
    expect(all.looks.map((r) => [r.word, r.score, r.comment])).toEqual([
      ['dog', null, 'ears too big'],
      ['toaster', -1, 'too shiny'],
    ]);
    expect(all.looks.every((r) => /^[0-9a-f]{8}$/.test(r.look_hash) && r.updated_at > 0)).toBe(true);
    expect(all.looks[0].look_hash).not.toBe(all.looks[1].look_hash);

    // only the fields given change; nothing left removes it
    const s = await app.request('/api/anim-ratings/look', put({ word: 'toaster', score: 1 }));
    expect(((await s.json()) as { look: Look }).look).toMatchObject({ score: 1, comment: 'too shiny' });
    const gone = await app.request('/api/anim-ratings/look', put({ word: 'dog', comment: '' }));
    expect(((await gone.json()) as { look: Look | null }).look).toBeNull();
    expect((await get()).looks.map((r) => r.word)).toEqual(['toaster']);

    for (const body of [{ word: 'no such thing at all', score: 1 }, { word: 'toaster' }, { word: 'toaster', score: 2 }, { word: 'toaster', comment: 'x'.repeat(1001) }, { score: 1 }, 'nope'])
      expect((await app.request('/api/anim-ratings/look', put(body))).status, JSON.stringify(body).slice(0, 80)).toBe(400);
  });

  it('rejects bad input', async () => {
    const app = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 't', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100 });
    const bad = [
      { word: 'no such thing at all', click: 0, score: 1 },
      { word: 'toaster', click: -1, score: 1 },
      { word: 'toaster', click: 1.5, score: 1 },
      { word: 'toaster', click: 99, score: 1 },
      // toaster's act has 3 click entries (0, 1, 2), dog's 2
      { word: 'toaster', click: 3, score: 1 },
      { word: 'dog', click: 2, comment: 'no such click' },
      // nothing to change
      { word: 'toaster', click: 0 },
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

  it('adds the act hash column to a table made before it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anim-db-'));
    const file = path.join(dir, 'old.db');
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE anim_ratings (word TEXT NOT NULL, click INTEGER NOT NULL, score INTEGER, comment TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, PRIMARY KEY (word, click)); INSERT INTO anim_ratings VALUES ('dog', 0, 1, 'ok', 5);");
    old.close();
    const db = new Db(file);
    expect(db.animRatings()).toEqual([{ word: 'dog', click: 0, score: 1, comment: 'ok', updated_at: 5, act_hash: '' }]);
    expect(db.putAnimRating({ word: 'dog', click: 0, comment: 'fine', act_hash: 'abcd1234' })).toMatchObject({ score: 1, comment: 'fine', act_hash: 'abcd1234' });
    // and the look votes get their own table, next to the old one's rows
    expect(db.animLooks()).toEqual([]);
    expect(db.putAnimLook({ word: 'dog', score: 0, look_hash: 'ffff0000' })).toMatchObject({ word: 'dog', score: 0, comment: '' });
    expect(db.animRatings()).toHaveLength(1);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('sits behind the passcode', async () => {
    const app = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 't', auth: { passcode: 'open-sesame', secret: 'secret', secure: false }, dailyCap: 100 });
    expect((await app.request('/api/anim-ratings')).status).toBe(401);
    expect((await app.request('/api/anim-ratings', put({ word: 'toaster', click: 0, score: 1 }))).status).toBe(401);
    expect((await app.request('/api/anim-ratings/look', put({ word: 'toaster', score: 1 }))).status).toBe(401);
    const ok = await app.request('/api/auth', { method: 'POST', body: JSON.stringify({ passcode: 'open-sesame' }), headers: { 'content-type': 'application/json' } });
    const cookie = ok.headers.get('set-cookie')!.split(';')[0];
    expect((await app.request('/api/anim-ratings', put({ word: 'toaster', click: 0, score: 1 }, cookie))).status).toBe(200);
    const got = await app.request('/api/anim-ratings', { headers: { cookie } });
    expect(got.status).toBe(200);
    expect(((await got.json()) as { ratings: Rating[] }).ratings[0]).toMatchObject({ word: 'toaster', click: 0, score: 1, comment: '' });
  });
});
