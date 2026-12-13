/** Sculpts figures off the main thread: a figure spec in, the model's typed arrays out (transferred, not copied). */
import type { Figure } from '../../../shared/figure/types';
import { sculpt } from '../../../shared/figure/sculpt';

const scope = self as unknown as { onmessage: ((ev: MessageEvent<{ fig: Figure; detail?: number; id?: string }>) => void) | null; postMessage(m: unknown, transfer?: Transferable[]): void };

scope.onmessage = (ev) => {
  const { fig, detail, id } = ev.data;
  // the cache entry it fills: the model's key, or the key with "|far" for the coarse far-away version
  const key = id ?? fig.key;
  try {
    const s = sculpt(fig, { detail });
    scope.postMessage({ key, sculpt: s }, [s.positions.buffer, s.normals.buffer, s.colors.buffer, s.skinIndex.buffer, s.skinWeight.buffer, s.indices.buffer]);
  } catch (err) {
    scope.postMessage({ key, error: String(err) });
  }
};
