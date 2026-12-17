/**
 * Offer coverage and the bulk fill on the mock (design §8.4 1f, src/server/gen/fill.ts): each offer on a set word
 * gets the program the ladder would serve and its validation on that cast, stored once; a failing offer gets a
 * rung-4 job whose program validates there and is served from the cache after; the fill is idempotent and keeps
 * to its caps; and the routes' shapes, the fill's behind the owner check.
 */
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { createApp } from '../../src/server/app';
import { Db } from '../../src/server/db';
import { MockProvider } from '../../src/server/llm/provider';
import { Vocab } from '../../src/server/vocab';
import { Ladder } from '../../src/server/gen/ladder';
import { Filler, castSubject, type OfferRow } from '../../src/server/gen/fill';
import { setOwnerCheck } from '../../src/server/owner';
import { PUSH } from '../../src/shared/program/verbs-things';
import { CONTRACT, programHash } from '../../src/shared/program/schema';

const filler = (o: { model?: string } = {}) => {
  const db = new Db(':memory:');
  const ladder = new Ladder({ db, provider: new MockProvider(0), ...(o.model ? { model: o.model } : {}) });
  return { db, ladder, f: new Filler({ db, ladder }) };
};
const row = (rows: OfferRow[], verb: string) => rows.find((r) => r.verb === verb);

// The fill needs a library program that fails on its cast: put back push's old bug (it read self@chest without
// declaring the anchor) for this file.
const pushSelf = PUSH.roles.self as { anchors?: string[] };
const pushAnchors = pushSelf.anchors;
beforeAll(() => {
  pushSelf.anchors = ['hand:l', 'hand:r'];
});
afterAll(() => {
  pushSelf.anchors = pushAnchors;
});

describe('offer coverage (§8.4 1f)', () => {
  it('lists the offers on a word with the program each plays, validated on its cast and stored once', () => {
    const { db, f } = filler();
    const rows = f.wordRows('toaster', 'man');
    // the toaster works itself (insert with a stand-in slice, toast), the man works its lever, and its clicks
    expect(row(rows, 'insert')).toMatchObject({ roles: { self: 'toaster', item: 'slice of bread' }, subject: 'item=slice of bread,self=toaster', rung: 0, validated: true });
    expect(row(rows, 'toast')).toMatchObject({ roles: { self: 'toaster' }, rung: 0, validated: true });
    expect(rows.filter((r) => r.verb === 'click').map((r) => r.click)).toEqual([0, 1, 2]);
    expect(rows.every((r) => r.hash && r.body)).toBe(true);
    // each validation is stored under its cast
    const ins = row(rows, 'insert')!;
    expect(db.validationsOf(ins.hash!).map((v) => v.subject)).toContain(ins.subject);
    // the dog: only what a quadruped's own programs do (fetch, with a slice in its mouth)
    expect(f.wordRows('toaster', 'dog').map((r) => r.verb)).toEqual(['fetch']);
    // a second Filler on the same database reads the stored validations: no new rows
    const n = rows.reduce((k, r) => k + db.validationsOf(r.hash!).length, 0);
    const again = new Filler({ db, ladder: new Ladder({ db, provider: new MockProvider(0) }) }).wordRows('toaster', 'man');
    expect(again.map((r) => [r.verb, r.validated])).toEqual(rows.map((r) => [r.verb, r.validated]));
    expect(again.reduce((k, r) => k + db.validationsOf(r.hash!).length, 0)).toBe(n);
  });

  it('asks a verb offered only in a state in it: close an open door, get off the horse, put out a fire, put down what is held', () => {
    const { f } = filler();
    expect(row(f.wordRows('door', 'man'), 'close')).toMatchObject({ prepared: 'open', ok: true, validated: true });
    const horse = f.wordRows('horse', 'man');
    expect(row(horse, 'dismount')).toMatchObject({ prepared: 'on_it', roles: { self: 'man', target: 'horse' }, validated: true });
    expect(row(horse, 'extinguish')).toMatchObject({ prepared: 'on_fire', validated: true });
    expect(row(horse, 'ride')).toMatchObject({ ok: true, validated: true, rung: 0 });
    expect(row(f.wordRows('tennis ball', 'man'), 'put_down')).toMatchObject({ prepared: 'held', roles: { self: 'man', item: 'tennis ball' }, validated: true });
  });

  it("fails the library's push (it reads a chest it does not need), and the fill writes one that validates (rung 4, then 1)", async () => {
    const { db, f } = filler();
    const before = row(f.wordRows('chair', 'man'), 'push')!;
    expect(before).toMatchObject({ rung: 0, validated: false, hash: programHash(PUSH), subject: 'self=man,target=chair' });
    expect(before.problems!.join(' ')).toContain('BIND_FAILED');
    const p = await f.run({ words: ['chair'] });
    expect(p).toMatchObject({ running: false, done: 1, failed: 0 });
    const after = row(f.wordRows('chair', 'man'), 'push')!;
    expect(after).toMatchObject({ rung: 1, validated: true });
    expect(after.hash).not.toBe(programHash(PUSH));
    expect(db.getProgram(after.hash!)).toMatchObject({ verb: 'push', source: 'llm', contract: CONTRACT });
    expect(db.jobs('program')).toMatchObject([{ state: 'done' }]);
    expect(db.jobs('fill')).toMatchObject([{ key: 'push|self=man,target=chair', state: 'done' }]);
    // the same program serves another word's push from the cache: no second job
    expect(row(f.wordRows('stool', 'man'), 'push')).toMatchObject({ rung: 1, validated: true, hash: after.hash });

    // idempotent: nothing left to queue for the chair, and a second run starts no job
    expect(f.queue({ words: ['chair'] })).toEqual([]);
    expect(await f.run({ words: ['chair'] })).toMatchObject({ queued: 0, done: 0, failed: 0 });
    expect(db.jobs('program')).toHaveLength(1);
  });

  it('keeps to its caps: no job past maxJobs, none started once the dollars are spent', async () => {
    const { db, f } = filler();
    const none = await f.run({ words: ['chair', 'bucket'], maxJobs: 0 });
    expect(none.queued).toBeGreaterThan(0);
    expect(none).toMatchObject({ done: 0, failed: 0, skipped: none.queued });
    expect(db.jobs('program')).toEqual([]);

    // priced: the first job costs something, so nothing starts after it
    const priced = filler({ model: 'grok-4-1-fast-non-reasoning' });
    const queue = priced.f.queue({ words: ['chair', 'sofa', 'bucket'] });
    expect(queue.length).toBeGreaterThan(1);
    const p = await priced.f.run({ words: ['chair', 'sofa', 'bucket'], maxUsd: 1e-9, concurrency: 1 });
    expect(p.done + p.failed).toBe(1);
    expect(p.usd).toBeGreaterThan(0);
    expect(priced.db.jobs('program')).toHaveLength(1);
    // resumable: a later run with room goes on from there and skips what is filled
    const more = await priced.f.run({ words: ['chair', 'sofa', 'bucket'], maxUsd: 1 });
    expect(priced.db.jobs('fill').length).toBe(1 + more.done + more.failed);
  });

  it('names a cast by its roles in order', () => {
    expect(castSubject({ target: { word: 'horse' }, self: { word: 'man' } })).toBe('self=man,target=horse');
    expect(castSubject({ self: 'toaster', item: 'slice of bread' })).toBe('item=slice of bread,self=toaster');
  });
});

describe('the offers and fill routes', () => {
  const vocab = Vocab.load(path.resolve('assets/manifest.json'));
  const app = () => {
    const db = new Db(':memory:');
    return { db, app: createApp({ vocab, provider: new MockProvider(0), db, version: 'test', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 1000 }) };
  };
  afterEach(() => setOwnerCheck(() => false));

  it('GET /api/offers/:word: each offer with its roles, program, rung and validation', async () => {
    const { app: a } = app();
    const res = await a.request(`/api/offers/${encodeURIComponent('kick scooter')}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { word: string; actor: string; offers: Array<Record<string, unknown>> };
    expect(body).toMatchObject({ word: 'kick scooter', actor: 'man' });
    const ride = body.offers.find((o) => o.verb === 'ride')!;
    expect(ride).toMatchObject({ verb: 'ride', cls: 'interact', roles: { self: 'man', target: 'kick scooter' }, hash: expect.any(String), rung: 0, validated: true });
    expect(ride.body).toMatchObject({ v: 2, verb: 'ride' });
    const dog = (await (await a.request('/api/offers/bucket?actor=dog')).json()) as { offers: Array<{ verb: string; roles: Record<string, string> }> };
    expect(dog.offers.find((o) => o.verb === 'drink')).toMatchObject({ roles: { self: 'dog', item: 'bucket' } });
    expect((await a.request('/api/offers/bucket?actor=cat')).status).toBe(400);
    expect((await a.request('/api/offers/glorp')).status).toBe(404);
  });

  it('GET /api/offers: totals from what is done, the rest pending and worked through in the background', async () => {
    const { app: a } = app();
    await a.request('/api/offers/chair');
    const t = (await (await a.request('/api/offers')).json()) as Record<string, unknown>;
    expect(t).toMatchObject({ words: expect.any(Number), offers: expect.any(Number), withProgram: expect.any(Number), validated: expect.any(Number), failing: expect.any(Array), pending: expect.any(Number) });
    expect(t.pending as number).toBeGreaterThan(0);
  });

  it('POST and GET /api/admin/fill: the owner only; it starts the fill and reports its progress', async () => {
    const { app: a, db } = app();
    const post = () => a.request('/api/admin/fill', { method: 'POST', body: JSON.stringify({ words: ['chair'], maxJobs: 5, maxUsd: 0.5 }), headers: { 'content-type': 'application/json' } });
    expect((await post()).status).toBe(403);
    expect((await a.request('/api/admin/fill')).status).toBe(403);
    setOwnerCheck(() => true);
    const started = (await (await post()).json()) as { ok: boolean; queued: number };
    expect(started).toEqual({ ok: true, queued: 1 });
    let p: Record<string, unknown> = {};
    for (let i = 0; i < 200; i++) {
      p = (await (await a.request('/api/admin/fill')).json()) as Record<string, unknown>;
      if (!p.running) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(p).toMatchObject({ running: false, queued: 1, done: 1, failed: 0, usd: 0 });
    expect(db.jobs('fill')).toMatchObject([{ state: 'done' }]);
    // the push it filled is served from the cache now
    const chair = (await (await a.request('/api/offers/chair')).json()) as { offers: Array<{ verb: string; rung: number; validated: boolean }> };
    expect(chair.offers.find((o) => o.verb === 'push')).toMatchObject({ rung: 1, validated: true });
  });
});
