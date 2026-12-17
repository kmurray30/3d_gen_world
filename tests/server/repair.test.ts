/**
 * Model repair of a failed chain (client/app/repair.ts, design "As built (chains, preconditions and agendas)"): a
 * `[repair]` command goes to the model only when the server allows it, the mock answers it, and goal steps pass
 * the server's validation like any typed step.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { MockProvider } from '../../src/server/llm/provider';
import { buildUserPrompt } from '../../src/server/llm/prompt';
import { Vocab } from '../../src/server/vocab';
import { Db } from '../../src/server/db';
import type { StreamEvent } from '../../src/shared/schema';
import { repairText } from '../../src/client/app/repair';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const make = (repair: boolean) => createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 'test', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100, repair });
const context = {
  player: { pos: [0, 0, 0] as [number, number, number], yaw: 0 },
  entities: [
    { id: 'girl_1', word: 'girl', kind: 'human' as const, pos: [2, 0, -3] as [number, number, number], h: 1.3 },
    { id: 'anvil_1', word: 'anvil', kind: 'object' as const, pos: [3, 0, -3] as [number, number, number], h: 0.4 },
  ],
  clock: '11:40',
  busy: ['girl_1'],
};
const text = repairText({ type: 'planFail', cmd: 'cmd_1', actor: 'girl_1', verb: 'whirl', roles: { self: 'girl_1', item: 'anvil_1' }, reason: "It's too heavy!", cause: {} }, 'the girl swings the anvil around her head');

async function events(res: Response): Promise<StreamEvent[]> {
  return (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as StreamEvent);
}
const post = (app: ReturnType<typeof make>, url: string, body: unknown) => app.request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

describe('chain repair', () => {
  it('words a failure as a repair command', () => {
    expect(text).toBe(`[repair] girl_1 could not whirl (item anvil_1): "It's too heavy!" while doing "the girl swings the anvil around her head"`);
    const user = buildUserPrompt(text, context);
    expect(user).toContain('REPAIR:');
    expect(user).toContain('CLOCK: 11:40');
    expect(user).toContain('BUSY (doing something now): girl_1');
    expect(buildUserPrompt('wave', context)).not.toContain('REPAIR:');
  });

  it('answers nothing while repairs are off', async () => {
    const evs = await events(await post(make(false), '/api/worlds/w1/command', { command: text, context }));
    expect(evs.filter((e) => e.t === 'step')).toEqual([]);
    expect(evs[evs.length - 1]).toMatchObject({ t: 'done', steps: 0, reason: 'repair off' });
  });

  it('streams the mock repair when they are on', async () => {
    const evs = await events(await post(make(true), '/api/worlds/w1/command', { command: text, context }));
    const steps = evs.filter((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step').map((e) => e.step);
    expect(steps).toEqual([
      { op: 'anim', id: 'girl_1', name: 'shrug' },
      { op: 'say', id: 'girl_1', text: 'Oh well.' },
    ]);
  });

  it('passes goal steps through validation, their steps checked like any', async () => {
    const steps = [
      { op: 'goal', id: 'girl_1', at: 'noon', do: [{ op: 'call', verb: 'wave', roles: { self: 'girl_1' } }] },
      { op: 'goal', id: 'girl_1', every: 5, until: { state: 'anvil_1', key: 'hot' }, do: [{ op: 'say', id: 'girl_1', text: 'Hot!' }] },
      { op: 'goal', id: 'girl_1', stop: true },
      { op: 'goal', id: 'ghost', do: [{ op: 'say', text: 'boo' }] },
    ];
    const evs = await events(await post(make(false), '/api/worlds/w1/script', { steps, context }));
    const ok = evs.filter((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step').map((e) => e.step);
    expect(ok.map((s) => (s as { op: string }).op)).toEqual(['goal', 'goal', 'goal']);
    expect(evs.filter((e) => e.t === 'error').length).toBe(1);
  });
});
