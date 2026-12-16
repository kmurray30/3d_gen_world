/**
 * Talking to characters (shared/talk.ts, client/app/talk.ts): the templated lines, cleaning what the model wrote,
 * the conversation's memory and cache key, the client's controller (asks once per character and state, templated
 * lines after the grace, a turn remembered), and a turn on the engine replaying from the command log.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Engine } from '../../src/shared/engine/index';
import { CommandLog, replayOnto } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { demoWorld } from '../../src/shared/demo-world';
import { MAX_HISTORY, MAX_LINE, SUGGEST_GRACE_MS, canTalk, cleanLines, fallbackLines, fillLines, pushLine, suggestKey, type TalkLine, type TalkRequest, type TalkSuggestions } from '../../src/shared/talk';
import { TalkController, type ChipsView } from '../../src/client/app/talk';
import { compactWorld } from '../../src/client/net/api';
import { talkRoutes } from '../../src/server/routes/talk';
import { MockProvider } from '../../src/server/llm/provider';
import { Vocab } from '../../src/server/vocab';
import type { Step2 } from '../../src/shared/program/schema';
import type { StreamEvent } from '../../src/shared/schema';
import type { World } from '../../src/shared/types';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const WORLD: World = demoWorld('talk', () => null, () => null, 0);

describe('templated lines', () => {
  it('fit every person, creature and animal in the vocabulary: three different short lines', () => {
    const types = vocab.byType();
    const all = [...types.human.map((w) => ['human', w] as const), ...types.humanoid.map((w) => ['humanoid', w] as const), ...types.animal.map((w) => ['animal', w] as const)];
    expect(all.length).toBeGreaterThan(100);
    for (const [kind, word] of all) {
      for (const turn of [0, 1, 2, 5]) {
        const lines = fallbackLines({ word, kind }, { turn });
        expect(lines).toHaveLength(3);
        expect(new Set(lines).size, `${word}: ${lines.join(' / ')}`).toBe(3);
        for (const l of lines) expect(l.length, `${word}: ${l}`).toBeLessThanOrEqual(MAX_LINE);
      }
    }
  });

  it('talk to a dog as a dog and a blacksmith about his work, use a name, offer what the player holds, and move on', () => {
    const dog = fallbackLines({ word: 'dog', kind: 'animal' });
    const DOG = ["Who's a good boy?", 'Good dog!', 'Hey there, buddy!', 'Want to play fetch?', 'Sit!', 'Come here, boy!', 'Can you say woof?', 'Did you eat my homework?', 'Who let the dogs out?'];
    expect(dog.filter((l) => DOG.includes(l)).length).toBeGreaterThanOrEqual(1);
    const smith = new Set([0, 1, 2, 3, 4, 5].flatMap((turn) => fallbackLines({ word: 'blacksmith', kind: 'human' }, { turn })));
    expect([...smith]).toEqual(expect.arrayContaining(['Nice hammer!', 'Can you make me a sword?', 'What are you working on?']));
    expect(fallbackLines({ word: 'dog', kind: 'animal', name: 'Rex' })[0]).toBe('Hello, Rex!');
    expect(fallbackLines({ word: 'dog', kind: 'animal' }, { held: 'cheese' })[1]).toBe('Want my cheese?');
    // the same inputs, the same lines; the next turn, others
    expect(fallbackLines({ word: 'cat', kind: 'animal' }, { turn: 1 })).toEqual(fallbackLines({ word: 'cat', kind: 'animal' }, { turn: 1 }));
    expect(fallbackLines({ word: 'cat', kind: 'animal' }, { turn: 1 })).not.toEqual(fallbackLines({ word: 'cat', kind: 'animal' }, { turn: 2 }));
  });

  it('are for creatures only', () => {
    expect(canTalk({ kind: 'animal' })).toBe(true);
    expect(canTalk({ kind: 'human' })).toBe(true);
    expect(canTalk({ kind: 'humanoid' })).toBe(true);
    expect(canTalk({ kind: 'object' })).toBe(false);
    expect(canTalk({ kind: 'other' })).toBe(false);
    expect(canTalk(undefined)).toBe(false);
  });
});

describe('the model\'s lines and the memory', () => {
  it('cleans quotes, speaker tags, overlong lines and repeats, and tops up to three', () => {
    expect(cleanLines(['"Hi there!"', 'You: Sit!', 'x'.repeat(80), 'hi there', { text: 'Want a treat?' }, 'Extra'], [])).toEqual(['Hi there!', 'Sit!', 'Want a treat?']);
    expect(cleanLines(['Woof?', 'Sit!'], ['sit!'])).toEqual(['Woof?']);
    expect(cleanLines('nope')).toEqual([]);
    expect(fillLines(['Sit!'], ['Hello!', 'sit', 'Bye!'])).toEqual(['Sit!', 'Hello!', 'Bye!']);
  });

  it('keeps the last few lines of a conversation', () => {
    let h: TalkLine[] = [];
    for (let i = 0; i < 10; i++) h = pushLine(h, { who: i % 2 ? 'them' : 'me', text: ` line ${i} ` });
    expect(h).toHaveLength(MAX_HISTORY);
    expect(h[0]).toEqual({ who: 'me', text: 'line 4' });
    expect(pushLine(h, { who: 'me', text: '  ' })).toEqual(h);
  });

  it('keys suggestions by the character, its look, what the player holds and the conversation, not by where anyone is', () => {
    const dog = { id: 'dog_1', word: 'dog', label: 'dog', state: {}, pos: [0, 0, 0] };
    const k = suggestKey(dog, undefined, []);
    const moved = { ...dog, pos: [5, 0, 5] };
    expect(suggestKey(moved, undefined, [])).toBe(k);
    expect(suggestKey({ ...dog, state: { expression: 'sad' } }, undefined, [])).not.toBe(k);
    expect(suggestKey(dog, 'bone', [])).not.toBe(k);
    expect(suggestKey(dog, undefined, [{ who: 'me', text: 'Sit!' }])).not.toBe(k);
  });
});

/** The chips as the controller left them. */
class Chips implements ChipsView {
  lines: readonly string[] | null = null;
  busy = false;
  set(lines: readonly string[] | null, busy: boolean): void {
    this.lines = lines;
    this.busy = busy;
  }
}

function host(engine: Engine, answer: (body: TalkRequest) => Promise<TalkSuggestions>) {
  const chips = new Chips();
  const asked: TalkRequest[] = [];
  const turns: Array<{ body: TalkRequest; first: Step2 }> = [];
  let now = 0;
  let reply: (onStep: (s: Step2) => void) => void = () => undefined;
  const talk = new TalkController({
    engine,
    chips,
    context: (id) => compactWorld(engine, id, 40),
    suggest: (body) => {
      asked.push(body);
      return answer(body);
    },
    say: async (body, first, onStep) => {
      turns.push({ body, first });
      reply(onStep);
      return true;
    },
    now: () => now,
  });
  return { talk, chips, asked, turns, wait: (ms: number) => (now += ms), replyWith: (f: typeof reply) => (reply = f) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the client\'s controller', () => {
  it('asks once per character and state, shows the answer, and nothing for a thing', async () => {
    const engine = new Engine(WORLD);
    const dog = engine.world.list().find((e) => e.word === 'dog')!;
    const toaster = engine.world.list().find((e) => e.word === 'toaster')!;
    const h = host(engine, async () => ({ lines: ['A', 'B', 'C'], source: 'llm' }));
    h.talk.update(dog.id);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toMatchObject({ mode: 'suggest', target: dog.id, history: [] });
    expect(h.chips.lines).toBeNull();
    await flush();
    h.talk.update(dog.id);
    expect(h.chips.lines).toEqual(['A', 'B', 'C']);
    h.talk.update(toaster.id);
    expect(h.chips.lines).toBeNull();
    expect(h.talk.lines).toEqual([]);
    h.talk.update(dog.id);
    expect(h.chips.lines).toEqual(['A', 'B', 'C']);
    expect(h.asked).toHaveLength(1);
  });

  it('shows the templated lines after the grace while the model is slow, and the model\'s when they come', async () => {
    const engine = new Engine(WORLD);
    const man = engine.world.list().find((e) => e.word === 'man')!;
    let answer!: (r: TalkSuggestions) => void;
    const h = host(engine, () => new Promise((r) => (answer = r)));
    h.talk.update(man.id);
    h.wait(SUGGEST_GRACE_MS - 1);
    h.talk.update(man.id);
    expect(h.chips.lines).toBeNull();
    h.wait(1);
    h.talk.update(man.id);
    expect(h.chips.lines).toEqual(fallbackLines({ word: 'man', kind: 'human' }));
    answer({ lines: ['X', 'Y', 'Z'], source: 'llm' });
    await flush();
    h.talk.update(man.id);
    expect(h.chips.lines).toEqual(['X', 'Y', 'Z']);
    // a failed request is the templated lines at once
    const cat = engine.world.list().find((e) => e.word === 'cat')!;
    const g = host(engine, () => Promise.reject(new Error('offline')));
    g.talk.update(cat.id);
    await flush();
    g.talk.update(cat.id);
    expect(g.chips.lines).toEqual(fallbackLines({ word: 'cat', kind: 'animal' }));
  });

  it('says a line: the player\'s own say first, the answer remembered, and new suggestions asked with the conversation', async () => {
    const engine = new Engine(WORLD);
    const dog = engine.world.list().find((e) => e.word === 'dog')!;
    const h = host(engine, async (b) => ({ lines: b.history?.length ? ['D', 'E', 'F'] : ['A', 'B', 'C'], source: 'llm' }));
    h.talk.update(dog.id);
    await flush();
    h.talk.update(dog.id);
    h.replyWith((onStep) => onStep({ op: 'say', id: dog.id, text: 'Woof!' }));
    expect(h.talk.pick(1)).toBe(true);
    await flush();
    expect(h.turns[0].first).toMatchObject({ op: 'say', id: 'player', text: 'B' });
    expect(h.turns[0].body).toMatchObject({ mode: 'say', target: dog.id, line: 'B', history: [] });
    expect(h.talk.history(dog.id)).toEqual([
      { who: 'me', text: 'B' },
      { who: 'them', text: 'Woof!' },
    ]);
    h.talk.update(dog.id);
    expect(h.asked.at(-1)).toMatchObject({ history: [{ who: 'me', text: 'B' }, { who: 'them', text: 'Woof!' }] });
    await flush();
    h.talk.update(dog.id);
    expect(h.chips.lines).toEqual(['D', 'E', 'F']);
    // greyed until the dog has said its answer
    expect(h.chips.busy).toBe(true);
    expect(h.talk.pick(0)).toBe(false);
    engine.emit({ type: 'say', id: dog.id, text: 'Woof!', dur: 1 });
    h.talk.update(dog.id);
    expect(h.chips.busy).toBe(false);
    expect(h.talk.pick(5)).toBe(false);
  });
});

describe('a turn on the engine', () => {
  it('plays the player\'s line, the answer and what the character does, and replays them from the log', async () => {
    const live = new Engine(WORLD);
    live.fixedStep = true;
    live.startLog(new CommandLog());
    const said: string[] = [];
    const warns: string[] = [];
    live.on((ev) => void (ev.type === 'say' && said.push(`${ev.id}: ${ev.text}`)));
    live.on((ev) => void (ev.type === 'warn' && warns.push(`${ev.code} ${ev.msg}`)));
    for (let i = 0; i < 6; i++) live.advance(1 / 30);
    const dog = live.world.list().find((e) => e.word === 'dog')!;
    // up to the dog: it is in what the server is told
    live.movePlayer([dog.pos[0], 0, dog.pos[2] + 2.5], 0, 0);
    for (let i = 0; i < 3; i++) live.advance(1 / 30);
    const app = talkRoutes({ vocab, provider: new MockProvider(0) });
    const line = 'Can you dance for me?';
    const res = await app.request('/w/talk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'say', target: dog.id, line, context: compactWorld(live, dog.id, 40) }) });
    const evs = (await res.text())
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as StreamEvent);
    const script = live.open(undefined, `say "${line}" to dog`, { actor: 'player', verb: 'talk' });
    live.append(script, { op: 'say', id: 'player', text: line, dur: 2 });
    for (const ev of evs) {
      if (ev.t === 'program') live.learnProgram(ev.body);
      else if (ev.t === 'step') live.append(script, ev.step, ev.res);
    }
    live.seal(script);
    for (let i = 0; i < 30 * 8; i++) live.advance(1 / 30);
    expect(said.slice(0, 2)).toEqual(['player: Can you dance for me?', `${dog.id}: Woof! Watch this!`]);
    expect(evs.some((e) => e.t === 'step' && e.step.op === 'call' && e.step.verb === 'dance')).toBe(true);
    expect(warns).toEqual([]);
    const log = live.log!;
    expect(log.entries.find((e) => e.type === 'open')).toMatchObject({ text: `say "${line}" to dog`, cause: { verb: 'talk' } });
    // the replay says the same lines and ends the same
    const again = new Engine(WORLD);
    const heard: string[] = [];
    again.on((ev) => void (ev.type === 'say' && heard.push(`${ev.id}: ${ev.text}`)));
    replayOnto(again, log);
    expect(digest(again.world)).toBe(digest(live.world));
    expect(heard.filter((s) => s.startsWith('player') || s.startsWith(dog.id + ':'))).toEqual(said.filter((s) => s.startsWith('player') || s.startsWith(dog.id + ':')));
  });
});
