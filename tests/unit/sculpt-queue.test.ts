import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { figureKeys } from '../../src/shared/figure/items';

/** A stand-in for the sculpt workers: records what each is asked to make, answers when told to. */
class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  asked: string[] = [];
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(m: { id: string }): void {
    this.asked.push(m.id);
  }
  finish(): void {
    const key = this.asked[this.asked.length - 1];
    this.onmessage?.({ data: { key, sculpt: { key }, ms: 5 } });
  }
}

describe('sculpt queue', () => {
  it('makes the most wanted first, lets asks lapse that nobody renews, and keeps standing asks', async () => {
    (globalThis as unknown as { Worker: unknown }).Worker = FakeWorker;
    const { sculptFor, sculptFrame, sculptStats } = await import('../../src/client/render/figure/cel');
    const keys = figureKeys();
    let k = 0;
    // keep every worker busy
    sculptFor(keys[k++], 1, false, true);
    const n = FakeWorker.all.length;
    expect(n).toBeGreaterThan(0);
    while (FakeWorker.all.some((w) => !w.asked.length)) sculptFor(keys[k++], 1, false, true);
    const far = keys[k++], nearOff = keys[k++], near = keys[k++], standing = keys[k++];
    // a thing far away asks once and is then walked past; one near asks every frame; one stands (a prefetch)
    sculptFor(far, 50, false, true);
    sculptFor(standing, 80);
    for (let f = 0; f < 40; f++) {
      sculptFrame();
      sculptFor(near, 10, false, true);
      // the same figure shown twice: the nearer one counts
      sculptFor(nearOff, 30, false, true);
      sculptFor(nearOff, 20, false, true);
    }
    expect(sculptStats.lapsed).toBeGreaterThanOrEqual(1);
    const w = FakeWorker.all[0];
    w.finish();
    expect(w.asked[w.asked.length - 1]).toBe(near);
    w.finish();
    expect(w.asked[w.asked.length - 1]).toBe(nearOff);
    w.finish();
    // the lapsed far one is never made; the standing ask still is
    expect(w.asked[w.asked.length - 1]).toBe(standing);
    expect(FakeWorker.all.flatMap((x) => x.asked)).not.toContain(far);
    // a finished model is there for the asking
    expect(sculptFor(near, 10)).toBeTruthy();
  });
});
