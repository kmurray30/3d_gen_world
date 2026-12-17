/**
 * Characters remember (universal rule 17): what a character remembers of the player reaches the talk prompt and the
 * command prompt's world line, from the engine's own memory (shared/mind/memory.ts) through the client's
 * compactWorld, so the model brings it up; the mock does too.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { createApp } from '../../src/server/app';
import { MockProvider, type JobRequest, type LlmProvider } from '../../src/server/llm/provider';
import { buildUserPrompt, buildSystemPrompt } from '../../src/server/llm/prompt';
import { sayUser, saySystem, suggestUser } from '../../src/server/llm/talk-prompt';
import { Vocab } from '../../src/server/vocab';
import { Db } from '../../src/server/db';
import { compactWorld } from '../../src/client/net/api';
import { Engine } from '../../src/shared/engine/index';
import { labThing } from '../../src/shared/engine/lab';
import { buttPoint, mischiefFor } from '../../src/shared/program/mischief';
import type { StreamEvent } from '../../src/shared/schema';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const auth = { passcode: '', secret: 's', secure: false };

/** A man smacked on the behind by the player, twice. */
function smacked(): Engine {
  const e = new Engine({ slug: 'm', rev: 1, player: { pos: [0, 0, 6], yaw: 0, pitch: 0 }, entities: [labThing('man_1', 'man', [0, 0, 3]), labThing('chair_1', 'chair', [2, 0, 3])], createdAt: 0, seed: 2 });
  e.fixedStep = true;
  e.idle.enabled = false;
  for (let k = 0; k < 2; k++) {
    const man = e.world.get('man_1')!;
    man.pos = [0, 0, 3];
    man.yaw = 180;
    const m = mischiefFor(e, undefined, man, buttPoint(e, man))!;
    const s = e.open(undefined, m.text, { actor: 'player', verb: 'command' });
    for (const st of m.steps) e.append(s, st);
    e.seal(s);
    for (let i = 0; i < 900 && e.busy; i++) e.step();
  }
  return e;
}

class Capture implements LlmProvider {
  readonly name = 'capture';
  calls: JobRequest[] = [];
  // eslint-disable-next-line require-yield
  async *stream(): AsyncIterable<string> {
    throw new Error('no streams');
  }
  async complete(req: JobRequest) {
    this.calls.push(req);
    return { text: '{"reply":"You\'ve got some nerve.","steps":[]}', usage: { tokensIn: 10, tokensOut: 5 } };
  }
}

describe('talk and memory', () => {
  it('the talk prompts carry what the character remembers of the player, and how it feels', () => {
    const e = smacked();
    const ctx = compactWorld(e, 'man_1');
    const man = ctx.entities.find((x) => x.id === 'man_1')!;
    expect(man.mood).toMatch(/^angry at player \(smacked his ass \u00d72\)/);
    expect(man.remembers?.[0]).toMatch(/^the player smacked my ass \u00d72 \(just now\)$/);
    const say = sayUser(ctx, man, undefined, [], 'Hi there!');
    expect(say).toContain('IT REMEMBERS');
    expect(say).toContain('the player smacked my ass \u00d72');
    expect(say).toContain('feels: angry at player');
    expect(saySystem()).toMatch(/You've got some nerve talking to me after smacking my butt/);
    // the suggestions' key leaves out how long ago
    const sug = suggestUser(ctx, man, undefined, []);
    expect(sug).toContain('the player smacked my ass \u00d72');
    expect(sug).not.toContain('just now');
    // the command prompt's world line says it too
    const cmd = buildUserPrompt('the man waves', compactWorld(e));
    expect(cmd).toMatch(/man_1: man .*\| mood: angry at player \(smacked his ass \u00d72\)/);
    expect(buildSystemPrompt(vocab)).toContain('Characters remember what was done to them');
  });

  it('the say route sends the memory to the model, and the mock brings it up', async () => {
    const e = smacked();
    const cap = new Capture();
    const app = createApp({ vocab, provider: cap, db: new Db(':memory:'), version: 't', auth, dailyCap: 100 });
    const body = { mode: 'say', target: 'man_1', line: 'Hello!', context: compactWorld(e, 'man_1') };
    const post = { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-forwarded-for': '2.2.2.2' } };
    const r = await app.request('/api/worlds/w1/talk', post);
    await r.text();
    expect(cap.calls).toHaveLength(1);
    expect(cap.calls[0].messages[0].content).toContain('the player smacked my ass \u00d72');
    // the mock answers in kind
    const mock = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 't', auth, dailyCap: 100 });
    const res = await mock.request('/api/worlds/w1/talk', post);
    const evs = (await res.text())
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as StreamEvent);
    const said = evs.find((x) => x.t === 'step' && (x.step as { op: string }).op === 'say');
    expect((said as { step: { text: string } }).step.text).toBe("You've got some nerve talking to me after smacking my butt.");
  });
});
