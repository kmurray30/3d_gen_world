import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { MockProvider } from '../../src/server/llm/provider';
import { Vocab } from '../../src/server/vocab';
import { Db } from '../../src/server/db';
import type { StreamEvent } from '../../src/shared/schema';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const app = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 'test', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100 });
const context = {
  player: { pos: [0, 0, 0] as [number, number, number], yaw: 0 },
  entities: [
    { id: 'house_1', word: 'house', kind: 'object' as const, pos: [8, 0, -14] as [number, number, number], h: 5 },
    { id: 'flower_1', word: 'flower', kind: 'object' as const, pos: [5, 0, -9] as [number, number, number], h: 0.5 },
  ],
};

async function events(res: Response): Promise<StreamEvent[]> {
  const text = await res.text();
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as StreamEvent);
}

describe('command route', () => {
  it('streams meta, v2 steps with what the server resolved, and done for a command', async () => {
    const res = await app.request('/api/worlds/w1/command', { method: 'POST', body: JSON.stringify({ command: 'a dog walks up to me', context }), headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    const evs = await events(res);
    expect(evs[0]).toMatchObject({ t: 'meta', model: 'mock' });
    const steps = evs.filter((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step');
    expect(steps.length).toBe(4);
    const spawn = steps[0].step;
    expect(spawn).toMatchObject({ op: 'spawn', ref: 'dog_1', word: 'dog' });
    expect(steps[0].res?.words?.dog).toMatchObject({ word: 'dog', kind: 'animal' });
    expect(steps[1].step).toMatchObject({ op: 'move', id: 'dog_1' });
    expect(steps[1].res).toBeUndefined();
    expect(evs[evs.length - 1]).toMatchObject({ t: 'done', steps: 4 });
  });

  it('rewrites refs to allocated ids, resolves morph words and reports bad steps', async () => {
    const steps = [
      { op: 'spawn', ref: 'can', word: 'watering can', at: { rel: 'above', of: 'flower_1', height: 'low' } },
      { op: 'set', id: 'flower_1', word: 'sunflower' },
      { op: 'move', id: 'ghost', to: { rel: 'near', of: 'house_1' } },
      { op: 'teleport', id: 'can' },
      { op: 'par', do: [{ op: 'remove', id: 'can', how: 'fade' }, { op: 'say', text: 'bye', id: 'player' }, { op: 'say', text: 'boo', id: 'nobody' }] },
    ];
    const res = await app.request('/api/worlds/w1/script', { method: 'POST', body: JSON.stringify({ steps, context }), headers: { 'content-type': 'application/json' } });
    const evs = await events(res);
    const stepEvs = evs.filter((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step');
    expect(stepEvs[0].step).toMatchObject({ op: 'spawn', ref: 'can_1' });
    expect(stepEvs[0].res?.words?.['watering can']).toMatchObject({ word: 'watering can' });
    expect(stepEvs[1].step).toMatchObject({ op: 'set', id: 'flower_1', word: 'sunflower' });
    expect(stepEvs[1].res?.words?.sunflower).toMatchObject({ word: 'sunflower' });
    // a par's steps stand or fall one at a time; a say by the player is narration
    const par = stepEvs[2].step as { op: string; do: Array<Record<string, unknown>> };
    expect(par.op).toBe('par');
    expect(par.do).toEqual([
      { op: 'remove', id: 'can_1', how: 'fade' },
      { op: 'say', text: 'bye' },
    ]);
    const errs = evs.filter((e) => e.t === 'error').map((e) => (e as { msg: string }).msg);
    expect(errs.length).toBe(3);
    expect(errs[0]).toContain('unknown id "ghost"');
    expect(errs[1]).toContain('invalid step (teleport)');
    expect(errs[2]).toContain('unknown id "nobody"');
    expect(evs[evs.length - 1]).toMatchObject({ t: 'done', steps: 3 });
  });

  it('rejects malformed bodies and unknown api routes with json', async () => {
    const bad = await app.request('/api/worlds/w1/command', { method: 'POST', body: '{"command":""}', headers: { 'content-type': 'application/json' } });
    expect(bad.status).toBe(400);
    const nf = await app.request('/api/nope');
    expect(nf.status).toBe(404);
    expect(await nf.json()).toEqual({ error: 'not found' });
  });
});
