import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { MockProvider, type JobRequest, type LlmProvider } from '../../src/server/llm/provider';
import { talkRoutes } from '../../src/server/routes/talk';
import { suggestUser } from '../../src/server/llm/talk-prompt';
import { Vocab } from '../../src/server/vocab';
import { Db } from '../../src/server/db';
import type { CompactWorld, StreamEvent } from '../../src/shared/schema';
import { fallbackLines } from '../../src/shared/talk';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const auth = { passcode: '', secret: 's', secure: false };
type V3 = [number, number, number];

const context = (player: V3 = [0, 0, 0]): CompactWorld => ({
  player: { pos: player, yaw: 0 },
  entities: [
    { id: 'dog_1', word: 'dog', kind: 'animal', pos: [0, 0, -3], h: 0.6 },
    { id: 'tennis_ball_1', word: 'tennis ball', kind: 'object', pos: [1, 0, -4], h: 0.07 },
    { id: 'man_1', word: 'man', kind: 'human', pos: [3, 0, -3], h: 1.8 },
    { id: 'chair_1', word: 'chair', kind: 'object', pos: [4, 0, -3], h: 0.9 },
  ],
});

const post = (body: unknown, ip = '1.1.1.1') => ({ method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-forwarded-for': ip } });

async function events(res: Response): Promise<StreamEvent[]> {
  return (await res.text())
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as StreamEvent);
}

/** A provider whose job answers are given (or that hangs, or fails), counting its calls. */
class Scripted implements LlmProvider {
  readonly name = 'scripted';
  calls: JobRequest[] = [];
  constructor(private readonly answer: (req: JobRequest) => Promise<string>) {}
  // eslint-disable-next-line require-yield
  async *stream(): AsyncIterable<string> {
    throw new Error('no streams here');
  }
  async complete(req: JobRequest) {
    this.calls.push(req);
    return { text: await this.answer(req), usage: { tokensIn: 100, tokensOut: 20 } };
  }
}

describe('talk route', () => {
  it('suggests three lines for a dog on the mock, then serves them from the cache wherever the player stands', async () => {
    const db = new Db(':memory:');
    const app = createApp({ vocab, provider: new MockProvider(0), db, version: 't', auth, dailyCap: 100 });
    const r = await app.request('/api/worlds/w1/talk', post({ mode: 'suggest', target: 'dog_1', context: context() }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ lines: ["Who's a good boy?", 'Want to play fetch?', 'Sit!'], source: 'llm' });
    // a step to the side: the same words are near, so nothing is asked again
    const again = await app.request('/api/worlds/w1/talk', post({ mode: 'suggest', target: 'dog_1', context: context([1, 0, 1]) }));
    expect(await again.json()).toMatchObject({ source: 'cache', lines: ["Who's a good boy?", 'Want to play fetch?', 'Sit!'] });
    // a person gets lines of their own; a turn into the conversation, new ones
    const man = (await (await app.request('/api/worlds/w1/talk', post({ mode: 'suggest', target: 'man_1', context: context() }))).json()) as { lines: string[] };
    expect(man.lines).toEqual(['Nice to see you, man!', 'Can you dance for me?', 'What do you do all day?']);
    const on = await app.request('/api/worlds/w1/talk', post({ mode: 'suggest', target: 'dog_1', history: [{ who: 'me', text: "Who's a good boy?" }, { who: 'them', text: 'Woof!' }], context: context() }));
    expect(await on.json()).toMatchObject({ source: 'llm', lines: ['Tell me more!', 'Can you do a trick?', 'Is that really true?'] });
    // only the model's calls count against the day's suggestions, and each is logged with its tokens
    const health = (await (await app.request('/api/health')).json()) as { talkToday: number; commandsToday: number };
    expect(health).toMatchObject({ talkToday: 3, commandsToday: 0 });
    const rows = db.commandCosts().filter((x) => x.text.startsWith('[suggest]'));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ text: '[suggest] dog', model: 'mock' });
    expect(rows[0].tokens_in).toBeGreaterThan(50);
    expect(rows[0].tokens_out).toBeGreaterThan(5);
  });

  it('will not talk to a thing, and answers a bad body with 400', async () => {
    const app = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 't', auth, dailyCap: 100 });
    expect((await app.request('/api/worlds/w1/talk', post({ mode: 'suggest', target: 'chair_1', context: context() }))).status).toBe(400);
    expect((await app.request('/api/worlds/w1/talk', post({ mode: 'say', target: 'dog_1', context: context() }))).status).toBe(400);
    expect((await app.request('/api/worlds/w1/talk', post({ mode: 'suggest', target: 'ghost_1', context: context() }))).status).toBe(400);
  });

  it('streams a turn: the dog answers in character and fetches the ball, through the command validator', async () => {
    const db = new Db(':memory:');
    const app = createApp({ vocab, provider: new MockProvider(0), db, version: 't', auth, dailyCap: 100 });
    const res = await app.request('/api/worlds/w1/talk', post({ mode: 'say', target: 'dog_1', line: 'Want to play fetch?', history: [{ who: 'me', text: "Who's a good boy?" }], context: context() }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    const evs = await events(res);
    expect(evs[0]).toMatchObject({ t: 'meta', model: 'mock' });
    const steps = evs.filter((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step').map((e) => e.step);
    expect(steps[0]).toMatchObject({ op: 'say', id: 'dog_1', text: 'Woof! Woof!' });
    expect(steps[1]).toMatchObject({ op: 'call', verb: 'fetch', roles: { self: 'dog_1', item: 'tennis_ball_1', target: 'player' } });
    expect(evs.filter((e) => e.t === 'error')).toEqual([]);
    expect(evs[evs.length - 1]).toMatchObject({ t: 'done', steps: 2 });
    // a turn is a command: it spends from the day's commands and is logged with its tokens
    expect(db.usage()).toBe(1);
    const row = db.commandCosts().find((x) => x.text.startsWith('[talk]'));
    expect(row).toMatchObject({ text: '[talk] dog: Want to play fetch?', model: 'mock' });
    expect(row!.tokens_in).toBeGreaterThan(100);
  });

  it('asks a person to dance and to sit on the chair near them', async () => {
    const app = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 't', auth, dailyCap: 100 });
    const dance = await events(await app.request('/api/worlds/w1/talk', post({ mode: 'say', target: 'man_1', line: 'Can you dance for me?', context: context() })));
    const steps = dance.filter((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step').map((e) => e.step);
    expect(steps.map((s) => s.op)).toEqual(['say', 'call']);
    expect(steps[1]).toMatchObject({ verb: 'dance', roles: { self: 'man_1' } });
    const sit = await events(await app.request('/api/worlds/w1/talk', post({ mode: 'say', target: 'man_1', line: 'Please sit down', context: context() })));
    const sat = sit.filter((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step').map((e) => e.step);
    expect(sat[1]).toMatchObject({ op: 'call', verb: 'sit', roles: { self: 'man_1', target: 'chair_1' } });
  });

  it('stops turns at the daily command cap, and gives templated suggestions past the suggestion cap', async () => {
    const db = new Db(':memory:');
    const app = createApp({ vocab, provider: new MockProvider(0), db, version: 't', auth, dailyCap: 1, talkCap: 1 });
    const first = await app.request('/api/worlds/w1/talk', post({ mode: 'say', target: 'dog_1', line: 'Hi!', context: context() }));
    expect(first.status).toBe(200);
    await first.text();
    const second = await app.request('/api/worlds/w1/talk', post({ mode: 'say', target: 'dog_1', line: 'Hi again!', context: context() }, '2.2.2.2'));
    expect(second.status).toBe(429);
    expect(((await second.json()) as { error: string }).error).toMatch(/daily/);
    expect(await (await app.request('/api/worlds/w1/talk', post({ mode: 'suggest', target: 'dog_1', context: context() }))).json()).toMatchObject({ source: 'llm' });
    const capped = (await (await app.request('/api/worlds/w1/talk', post({ mode: 'suggest', target: 'man_1', context: context() }))).json()) as { lines: string[]; source: string };
    expect(capped).toEqual({ lines: fallbackLines({ word: 'man', kind: 'human' }), source: 'fallback' });
  });

  it('falls back to templated lines when the model is slow or writes nothing usable, and asks once for two lookers', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = new Scripted(async (req) => {
      await new Promise<void>((resolve, reject) => {
        req.signal.addEventListener('abort', () => reject(new Error('aborted')));
        void gate.then(resolve);
      });
      return '{"lines":["a","b","c"]}';
    });
    const app = talkRoutes({ vocab, provider: slow, suggestTimeoutMs: 40 });
    const body = { mode: 'suggest', target: 'man_1', context: context() };
    const [a, b] = await Promise.all([app.request('/w1/talk', post(body)), app.request('/w1/talk', post(body))]);
    expect(await a.json()).toEqual({ lines: fallbackLines({ word: 'man', kind: 'human' }), source: 'fallback' });
    expect((await b.json()) as { source: string }).toMatchObject({ source: 'fallback' });
    expect(slow.calls).toHaveLength(1);
    release();
    // prose and quotes round the lines, a line far too long, a repeat: what is left is topped up from the templates
    const chatty = new Scripted(async () => 'Sure! {"lines":["\\"Hello, sir!\\"","You: Can you wave at me?","This line is very much longer than any chip should ever be shown","hello sir"]}');
    const app2 = talkRoutes({ vocab, provider: chatty });
    const r = (await (await app2.request('/w1/talk', post(body))).json()) as { lines: string[]; source: string };
    expect(r.source).toBe('llm');
    expect(r.lines.slice(0, 2)).toEqual(['Hello, sir!', 'Can you wave at me?']);
    expect(r.lines).toHaveLength(3);
    expect(fallbackLines({ word: 'man', kind: 'human' })).toContain(r.lines[2]);
  });

  it('leaves out steps that are not the character\'s own, and always answers something', async () => {
    const pushy = new Scripted(async () => JSON.stringify({ reply: '', steps: [{ op: 'move', id: 'man_1', to: { rel: 'near', of: 'player' } }, { op: 'anim', id: 'dog_1', name: 'wag' }, { op: 'call', verb: 'dance', roles: { self: 'player' } }] }));
    const app = talkRoutes({ vocab, provider: pushy });
    const evs = await events(await app.request('/w1/talk', post({ mode: 'say', target: 'dog_1', line: 'Make that man come here', context: context() })));
    const steps = evs.filter((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step').map((e) => e.step);
    expect(steps).toEqual([expect.objectContaining({ op: 'say', id: 'dog_1', text: '...?' }), { op: 'anim', id: 'dog_1', name: 'wag' }]);
    expect(evs.filter((e) => e.t === 'warn')).toHaveLength(2);
  });

  it('shows the model no ids or distances when it asks for suggestions, so the message is a stable key', () => {
    const a = suggestUser(context(), context().entities[0], undefined, []);
    const b = suggestUser(context([2, 0, 2]), { ...context().entities[0] }, undefined, []);
    expect(a).toBe(b);
    expect(a).toContain('CHARACTER: dog (an animal)');
    expect(a).toContain('NEARBY: chair, man, tennis ball');
    expect(a).not.toMatch(/_1|\dm\b/);
    expect(suggestUser(context(), context().entities[0], 'Rex', [])).toContain('dog named Rex');
  });
});
