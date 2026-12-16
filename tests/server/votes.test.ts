/**
 * Votes, retirement, regeneration and A/B (design §4.5, 1f) on the mock: the owner's cookie, one vote per device,
 * the Wilson numbers the design quotes, the owner's veto (retire and regenerate), a pin against the crowd, the
 * crowd's own retirement, an A/B decided after 5 + 5 crowd votes, retired programs (a builtin's too) never served
 * by rung 0 or 1, and models retired and regenerated the same way.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { createApp } from '../../src/server/app';
import { Db } from '../../src/server/db';
import { MockProvider, type JobRequest, type JobResult } from '../../src/server/llm/provider';
import { Vocab } from '../../src/server/vocab';
import { Ladder } from '../../src/server/gen/ladder';
import { tallyOf, wilson } from '../../src/server/gen/votes';
import { MOCK_RAIN_DANCE } from '../../src/server/llm/mock-scripts';
import { labEngine, labThing } from '../../src/shared/engine/lab';
import { LIBRARY } from '../../src/shared/program/library';
import { CONTRACT, programHash, type Program } from '../../src/shared/program/schema';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const OWNER = 'owner-secret-pass';
const SHARED = 'shared-pass';

/** The mock, keeping every job's meta (to see what a regeneration was told). */
class Spy extends MockProvider {
  metas: JobRequest['meta'][] = [];
  constructor() {
    super(0);
  }
  override complete(req: JobRequest): Promise<JobResult> {
    this.metas.push(req.meta);
    return super.complete(req);
  }
}

function server(o: { db?: Db; owner?: string; passcode?: string } = {}) {
  const db = o.db ?? new Db(':memory:');
  const provider = new Spy();
  const app = createApp({
    vocab,
    provider,
    db,
    version: 't',
    auth: { passcode: o.passcode ?? '', ownerPasscode: o.owner ?? OWNER, secret: 's', secure: false },
    dailyCap: 1000,
    limits: { perIpPerMin: 1000, perSlugPerMin: 1000 },
    router: false,
  });
  return { app, db, provider };
}
type App = ReturnType<typeof server>['app'];

/** The cookies a response sets, as a Cookie header. */
function cookiesOf(res: Response, have = ''): string {
  const jar = new Map(have ? have.split('; ').map((c) => c.split('=') as [string, string]) : []);
  for (const sc of res.headers.getSetCookie()) {
    const [pair] = sc.split(';');
    const i = pair.indexOf('=');
    const v = pair.slice(i + 1);
    if (v) jar.set(pair.slice(0, i), v);
    else jar.delete(pair.slice(0, i));
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function ownerCookie(app: App): Promise<string> {
  const res = await app.request('/api/auth', { method: 'POST', body: JSON.stringify({ passcode: OWNER }), headers: { 'content-type': 'application/json' } });
  expect(await res.json()).toEqual({ ok: true, owner: true });
  return cookiesOf(res);
}

const device = (n: number) => `device-${String(n).padStart(10, '0')}`;

async function vote(app: App, target: 'program' | 'model', hash: string, v: 'up' | 'meh' | 'down', who: { device?: string; cookie?: string }) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who.device) headers['x-device'] = who.device;
  if (who.cookie) headers.cookie = who.cookie;
  const res = await app.request('/api/votes', { method: 'POST', body: JSON.stringify({ target, hash, vote: v }), headers });
  return { status: res.status, body: (await res.json()) as { ok: boolean; tally: ReturnType<typeof tallyOf>; pinned: boolean; retired: boolean; regenerating: boolean; error?: string } };
}

/** Wait until no generation job is running. */
async function settle(db: Db): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (db.jobs().every((j) => j.state !== 'running')) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('a job is still running');
}

/** Write the rain dance for a man through the ladder (rung 4), as a command would; returns its hash and key. */
async function rainDance(db: Db): Promise<{ hash: string; key: string }> {
  const ladder = new Ladder({ db, provider: new MockProvider(0) });
  const res = await ladder.resolve({ verb: 'rain_dance', roles: { self: 'man_1' }, engine: labEngine([labThing('man_1', 'man', [0, 0, 0])]) });
  expect(res).toMatchObject({ ok: true, rung: 4 });
  return { hash: res.hash!, key: res.key! };
}

/** What rung 0 or 1 serves for a verb on a man (or a woman), through a fresh ladder on the same store. */
function served(db: Db, verb: string, seed?: string, word = 'woman') {
  const ladder = new Ladder({ db, provider: new MockProvider(0) });
  return ladder.fast({ verb, roles: { self: 'p_1' }, engine: labEngine([labThing('p_1', word, [0, 0, 0])]), ...(seed ? { seed } : {}) });
}

describe('the owner (§4.5)', () => {
  it('the owner passcode sets the session and owner cookies; the shared one only the session; /api/me tells them apart', async () => {
    const { app } = server({ passcode: SHARED });
    const post = (passcode: string, cookie = '') => app.request('/api/auth', { method: 'POST', body: JSON.stringify({ passcode }), headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) } });
    const me = async (cookie: string) => ((await (await app.request('/api/me', { headers: { cookie } })).json()) as { owner: boolean }).owner;

    const o = await post(OWNER);
    expect(await o.json()).toEqual({ ok: true, owner: true });
    const oc = cookiesOf(o);
    expect(oc).toMatch(/pw_auth=/);
    expect(oc).toMatch(/pw_owner=/);
    expect(o.headers.getSetCookie().find((c) => c.startsWith('pw_owner='))).toMatch(/HttpOnly/i);
    expect(await me(oc)).toBe(true);
    // the owner is authed for the passcode-gated routes too
    expect((await app.request('/api/worlds/abc-def', { headers: { cookie: oc } })).status).not.toBe(401);

    const s = await post(SHARED);
    expect(await s.json()).toEqual({ ok: true, owner: false });
    const sc = cookiesOf(s);
    expect(sc).toMatch(/pw_auth=/);
    expect(sc).not.toMatch(/pw_owner=/);
    expect(await me(sc)).toBe(false);
    // logging in with the shared passcode in the owner's browser drops the owner cookie
    expect(await me(cookiesOf(await post(SHARED, oc), oc))).toBe(false);

    expect((await post('nope')).status).toBe(401);
    // a session cookie's value is no owner cookie, nor is a forged one
    const auth = sc.split('; ').find((c) => c.startsWith('pw_auth='))!.slice('pw_auth='.length);
    expect(await me(`${sc}; pw_owner=${auth}`)).toBe(false);
    expect(await me(`${sc}; pw_owner=owner:${Date.now()}.forged`)).toBe(false);
  });

  it('with no OWNER_PASSCODE nobody is owner and owner routes answer 403', async () => {
    const { app, db } = server({ owner: '' });
    const res = await app.request('/api/auth', { method: 'POST', body: JSON.stringify({ passcode: '' }), headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(401);
    expect(await (await app.request('/api/me')).json()).toEqual({ owner: false });
    const hash = programHash(LIBRARY[0]);
    expect((await app.request(`/api/programs/${hash}/regenerate`, { method: 'POST' })).status).toBe(403);
    expect((await app.request(`/api/models/${hash}/regenerate`, { method: 'POST' })).status).toBe(403);
    expect(db.programInfo(hash)!.retired).toBe(false);
  });
});

describe('votes (§4.5)', () => {
  it('one vote per device per hash: a second replaces the first; GET shows each device its own', async () => {
    const { app } = server();
    const hash = programHash(LIBRARY.find((p) => p.verb === 'clap')!);
    let r = await vote(app, 'program', hash, 'up', { device: device(1) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, tally: { n: 1, up: 1, meh: 0, down: 0 }, pinned: false, retired: false, regenerating: false });
    r = await vote(app, 'program', hash, 'meh', { device: device(1) });
    expect(r.body.tally).toMatchObject({ n: 1, up: 0, meh: 1, down: 0 });
    r = await vote(app, 'program', hash, 'up', { device: device(2) });
    expect(r.body.tally).toMatchObject({ n: 2, up: 1, meh: 1, down: 0 });
    expect(r.body.tally.lo).toBeCloseTo(wilson(0.75, 2).lo, 3);

    const get = async (dev?: string) => (await (await app.request(`/api/votes?target=program&hashes=${hash},0123456789abcdef`, { headers: dev ? { 'x-device': dev } : {} })).json()) as Record<string, { mine: string | null; tally: { n: number }; pinned: boolean; retired: boolean }>;
    expect((await get(device(1)))[hash]).toMatchObject({ mine: 'meh', tally: { n: 2 }, pinned: false, retired: false });
    expect((await get(device(2)))[hash].mine).toBe('up');
    expect((await get(device(3)))[hash].mine).toBeNull();
    expect((await get())[hash].mine).toBeNull();
    expect(Object.keys(await get(device(1)))).toEqual([hash]);

    // the device id is required and checked; unknown hashes are 404
    expect((await vote(app, 'program', hash, 'up', {})).status).toBe(400);
    expect((await vote(app, 'program', hash, 'up', { device: 'short' })).status).toBe(400);
    expect((await vote(app, 'program', hash, 'up', { device: 'UPPER-CASE-IS-NOT-ALLOWED' })).status).toBe(400);
    expect((await vote(app, 'program', '0123456789abcdef', 'up', { device: device(1) })).status).toBe(404);
  });

  it('Wilson bounds as the design quotes them: three downs 0.56, one up in eight 0.47, three ups 0.44, four ups 0.51', () => {
    expect(wilson(0, 3).hi).toBeCloseTo(0.5615, 3);
    expect(wilson(1 / 8, 8).hi).toBeCloseTo(0.4709, 3);
    expect(wilson(1, 3).lo).toBeCloseTo(0.4385, 3);
    expect(wilson(1, 4).lo).toBeCloseTo(0.5101, 3);
    // a meh counts 0.5: three mehs are a mean of 0.5
    const t = tallyOf([0.5, 0.5, 0.5].map((vote, i) => ({ voter: `dev:${i}`, vote })));
    expect(t).toMatchObject({ n: 3, up: 0, meh: 3, down: 0 });
    expect(t.lo).toBeCloseTo(wilson(0.5, 3).lo, 3);
    expect(t.hi).toBeGreaterThan(0.6);
    // the owner's vote is not in the crowd's tally
    expect(tallyOf([{ voter: 'owner', vote: 0 }]).n).toBe(0);
  });

  it("the owner's down retires a program at once and queues a regeneration: a challenger with parent the old hash", async () => {
    const { app, db, provider } = server();
    const { hash, key } = await rainDance(db);
    expect(served(db, 'rain_dance')?.hash).toBe(hash);
    // what the key's program was written for is kept, so the regeneration is written for the same
    expect(db.castOf(key)).toMatchObject({ verb: 'rain_dance', phrase: 'rain dance', cast: { self: { word: 'man' } } });
    const cookie = await ownerCookie(app);
    const r = await vote(app, 'program', hash, 'down', { cookie, device: device(1) });
    expect(r.body).toMatchObject({ ok: true, retired: true, pinned: false, regenerating: true });
    // the owner's vote is the owner's, not the device's
    expect(db.votesOn('program', hash).map((v) => v.voter)).toEqual(['owner']);
    // retired at once: rung 1 does not serve it while the new one is written
    expect(served(db, 'rain_dance')?.hash).not.toBe(hash);
    await settle(db);
    const jobs = db.jobs('program');
    expect(jobs).toHaveLength(2);
    expect(jobs[1]).toMatchObject({ state: 'done', attempts: 1 });
    // the job was told what it replaces, and wrote a different program for the same key
    expect(provider.metas.at(-1)).toMatchObject({ job: 'program', verb: 'rain_dance', regen: hash });
    const next = served(db, 'rain_dance')!;
    expect(next).toMatchObject({ ok: true, rung: 1, key });
    expect(next.hash).not.toBe(hash);
    expect(db.programInfo(next.hash!)).toMatchObject({ parent: hash, retired: false, source: 'llm' });
    expect(db.keysOf(next.hash!)).toEqual([{ key, rank: 0, traffic: 0.5 }]);
    const after = (await (await app.request(`/api/votes?target=program&hashes=${hash}`, { headers: { cookie } })).json()) as Record<string, { mine: string; retired: boolean }>;
    expect(after[hash]).toMatchObject({ mine: 'down', retired: true });
  });

  it("the owner's regenerate action does the same without a vote; others get 403", async () => {
    const { app, db } = server();
    const { hash } = await rainDance(db);
    expect((await app.request(`/api/programs/${hash}/regenerate`, { method: 'POST' })).status).toBe(403);
    const cookie = await ownerCookie(app);
    const res = await app.request(`/api/programs/${hash}/regenerate`, { method: 'POST', headers: { cookie } });
    const body = (await res.json()) as { ok: boolean; job: string };
    expect(body.ok).toBe(true);
    expect(body.job).toMatch(/^program_/);
    expect(db.programInfo(hash)!.retired).toBe(true);
    await settle(db);
    expect(db.job(body.job)).toMatchObject({ state: 'done' });
    expect(db.votesOn('program', hash)).toEqual([]);
    expect((await app.request(`/api/programs/0123456789abcdef/regenerate`, { method: 'POST', headers: { cookie } })).status).toBe(404);
  });

  it('crowd: three downs retire an unpinned program and regenerate it; an owner pin protects it', async () => {
    const { app, db } = server();
    const { hash } = await rainDance(db);
    await vote(app, 'program', hash, 'down', { device: device(1) });
    let r = await vote(app, 'program', hash, 'down', { device: device(2) });
    expect(r.body.retired).toBe(false);
    r = await vote(app, 'program', hash, 'down', { device: device(3) });
    expect(r.body).toMatchObject({ retired: true, regenerating: true, tally: { n: 3, down: 3 } });
    expect(r.body.tally.hi).toBeCloseTo(0.5615, 3);
    await settle(db);
    const next = served(db, 'rain_dance')!;
    expect(next.hash).not.toBe(hash);
    expect(db.programInfo(next.hash!)!.parent).toBe(hash);

    // the challenger, pinned by the owner, survives the same three downs and more
    const cookie = await ownerCookie(app);
    expect((await vote(app, 'program', next.hash!, 'up', { cookie })).body).toMatchObject({ pinned: true, retired: false });
    for (let i = 1; i <= 8; i++) r = await vote(app, 'program', next.hash!, 'down', { device: device(i) });
    expect(r.body).toMatchObject({ pinned: true, retired: false, regenerating: false, tally: { n: 8, down: 8 } });
    expect(served(db, 'rain_dance')!.hash).toBe(next.hash);
    expect(db.jobs('program')).toHaveLength(2);
  });

  it('one up in eight retires (upper bound 0.47); mehs alone do not', async () => {
    const { app, db } = server();
    const { hash } = await rainDance(db);
    let r = await vote(app, 'program', hash, 'up', { device: device(0) });
    // after the up, downs: retired as soon as the upper bound falls below 0.6 (at the fifth vote, 0.55)
    let n = 1;
    while (!r.body.retired && n < 8) r = await vote(app, 'program', hash, 'down', { device: device(n++) });
    expect(r.body.retired).toBe(true);
    expect(r.body.tally.hi).toBeLessThan(0.6);
    expect(wilson(1 / 8, 8).hi).toBeLessThan(0.6);
    await settle(db);

    const other = server();
    const h2 = (await rainDance(other.db)).hash;
    for (let i = 0; i < 6; i++) r = await vote(other.app, 'program', h2, 'meh', { device: device(i) });
    expect(r.body).toMatchObject({ retired: false, tally: { n: 6, meh: 6 } });
  });

  it('A/B: two live programs on a key split by traffic from the seed; after 5 + 5 crowd votes the better lower bound wins', async () => {
    const { app, db } = server();
    const { hash: a, key } = await rainDance(db);
    // a challenger on the same key (what a regeneration beside a live program, or a second writer, leaves)
    const body: Program = { ...MOCK_RAIN_DANCE, note: 'A challenger with the same steps.' };
    const b = programHash(body);
    db.putProgram({ hash: b, verb: body.verb, cls: body.class, contract: CONTRACT, body, source: 'llm', parent: a });
    db.putProgramKeyTraffic(key, b, 0.5);

    // the pick is deterministic per seed, and both are served across seeds, about 2:1
    const picks = Array.from({ length: 120 }, (_, i) => served(db, 'rain_dance', `cmd-${i}`)!.hash);
    expect(picks.every((h) => h === a || h === b)).toBe(true);
    const nb = picks.filter((h) => h === b).length;
    expect(nb).toBeGreaterThan(20);
    expect(nb).toBeLessThan(60);
    for (let i = 0; i < 20; i++) expect(served(db, 'rain_dance', `cmd-${i}`)!.hash).toBe(picks[i]);

    // the incumbent: three ups and two mehs (mean 0.8); the challenger: five ups
    for (const [i, v] of (['up', 'up', 'up', 'meh', 'meh'] as const).entries()) await vote(app, 'program', a, v, { device: device(i) });
    let r = await vote(app, 'program', b, 'up', { device: device(0) });
    for (let i = 1; i < 4; i++) r = await vote(app, 'program', b, 'up', { device: device(i) });
    expect(db.programInfo(a)!.retired).toBe(false);
    expect(db.keysOf(b)[0].traffic).toBe(0.5);
    r = await vote(app, 'program', b, 'up', { device: device(4) });
    expect(r.body).toMatchObject({ retired: false, tally: { n: 5, up: 5 } });
    expect(r.body.tally.lo).toBeGreaterThan(tallyOf(db.votesOn('program', a)).lo);
    expect(db.keysOf(b)).toEqual([{ key, rank: 0, traffic: 1 }]);
    expect(db.programInfo(a)!.retired).toBe(true);
    expect(db.jobs('program')).toHaveLength(1);
    for (let i = 0; i < 10; i++) expect(served(db, 'rain_dance', `cmd-${i}`)!.hash).toBe(b);
  });

  it('a retired builtin is not served by rung 0: the regenerated challenger is, from rung 1, and the flag outlives a restart', async () => {
    const { app, db } = server();
    const wave = LIBRARY.find((p) => p.verb === 'wave')!;
    const hash = programHash(wave);
    expect(served(db, 'wave', undefined, 'man')).toMatchObject({ ok: true, rung: 0, library: true });
    const cookie = await ownerCookie(app);
    const r = await vote(app, 'program', hash, 'down', { cookie });
    expect(r.body).toMatchObject({ retired: true, regenerating: true });
    // the source is untouched: the library still has it; only its row is marked
    expect(LIBRARY).toContain(wave);
    expect(db.programInfo(hash)).toMatchObject({ source: 'builtin', retired: true });
    expect(served(db, 'wave', undefined, 'man')?.rung).not.toBe(0);
    await settle(db);
    const next = served(db, 'wave', undefined, 'man')!;
    expect(next).toMatchObject({ ok: true, rung: 1, verb: 'wave' });
    expect(db.programInfo(next.hash!)).toMatchObject({ parent: hash, source: 'llm' });
    // a restart stores the builtins again from source, keeping the votes' flag
    server({ db });
    expect(db.programInfo(hash)).toMatchObject({ source: 'builtin', retired: true });
    expect(served(db, 'wave', undefined, 'man')!.hash).toBe(next.hash);
  });
});

describe('models (§4.5, §4.6)', () => {
  const context = { player: { pos: [0, 0, 0] as [number, number, number], yaw: 0 }, entities: [] };
  const SLUG = 'sunny-meadow-1234';

  async function segway(app: App, db: Db): Promise<string> {
    const res = await app.request(`/api/worlds/${SLUG}/command`, { method: 'POST', body: JSON.stringify({ command: 'spawn a segway', context }), headers: { 'content-type': 'application/json' } });
    await res.text();
    const rows = db.genModelsFor('segway');
    expect(rows).toHaveLength(1);
    return rows[0].hash;
  }
  const delivered = async (app: App) => {
    const res = await app.request(`/api/models/segway?world=${SLUG}`);
    return res.status === 200 ? ((await res.json()) as { hash: string }).hash : null;
  };

  it("the owner's down retires a model, it is no longer sent, and a fresh model job writes another for the word", async () => {
    const { app, db, provider } = server();
    const m = await segway(app, db);
    expect(await delivered(app)).toBe(m);
    const cookie = await ownerCookie(app);
    const r = await vote(app, 'model', m, 'down', { cookie });
    expect(r.body).toMatchObject({ ok: true, retired: true, regenerating: true });
    expect(db.genModel(m)!.status).toBe('retired');
    expect(await delivered(app)).not.toBe(m);
    await settle(db);
    expect(provider.metas.at(-1)).toMatchObject({ job: 'model', word: 'segway', regen: m });
    const rows = db.genModelsFor('segway');
    expect(rows).toHaveLength(2);
    const fresh = rows.find((x) => x.hash !== m)!;
    expect(fresh).toMatchObject({ status: 'trial', requester: `world:${SLUG}` });
    expect(await delivered(app)).toBe(fresh.hash);
    // the owner's up makes it live (and pins it against the crowd)
    expect((await vote(app, 'model', fresh.hash, 'up', { cookie })).body).toMatchObject({ pinned: true, retired: false });
    expect(db.genModel(fresh.hash)!.status).toBe('live');
    for (let i = 0; i < 4; i++) await vote(app, 'model', fresh.hash, 'down', { device: device(i) });
    expect(db.genModel(fresh.hash)!.status).toBe('live');
  });

  it('crowd: three downs retire a trial model; four ups make one live; the regenerate route is owner only', async () => {
    const { app, db } = server();
    const m = await segway(app, db);
    expect((await app.request(`/api/models/${m}/regenerate`, { method: 'POST' })).status).toBe(403);
    for (let i = 0; i < 4; i++) await vote(app, 'model', m, 'up', { device: device(i) });
    expect(db.genModel(m)!.status).toBe('live');

    const other = server();
    const m2 = await segway(other.app, other.db);
    for (let i = 0; i < 3; i++) await vote(other.app, 'model', m2, 'down', { device: device(i) });
    expect(other.db.genModel(m2)!.status).toBe('retired');
    await settle(other.db);
    expect(other.db.genModelsFor('segway').filter((x) => x.status !== 'retired')).toHaveLength(1);

    const cookie = await ownerCookie(other.app);
    const fresh = other.db.genModelsFor('segway').find((x) => x.status !== 'retired')!.hash;
    const res = await other.app.request(`/api/models/${fresh}/regenerate`, { method: 'POST', headers: { cookie } });
    expect(await res.json()).toMatchObject({ ok: true, job: expect.stringMatching(/^model:segway:/) });
    expect(other.db.genModel(fresh)!.status).toBe('retired');
    await settle(other.db);
  });
});
