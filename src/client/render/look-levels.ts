/**
 * How strongly each state look shows on a thing (design §2.5): browning, char, wetness, frost and melt, 0..1, read
 * from the kernel's meters on the entity, with its mirrored states as a floor (a thing a verb or a command made wet
 * without the kernel still looks wet). Pure, so it is tested without a renderer; looks.ts turns these into
 * shader uniforms.
 */
import type { Entity } from '../../shared/types';
import type { Props } from '../../shared/props/schema';
import { entityProps } from '../../shared/props/figureProps';
import { shrinkOf } from '../../shared/sim/reactions';

export interface LookLevels {
  brown: number;
  char: number;
  wet: number;
  frost: number;
  melt: number;
  /** Embers glowing in the char, while it burns. */
  ember: number;
  /** How much of its height a burning candle has lost. */
  shrink: number;
  /** Cracks: a broken thing (a dead phone's screen, a cracked cup) shows them. */
  crack: number;
}

export const LOOK_KEYS = ['brown', 'char', 'wet', 'frost', 'melt', 'ember', 'shrink', 'crack'] as const;

export function noLook(): LookLevels {
  return { brown: 0, char: 0, wet: 0, frost: 0, melt: 0, ember: 0, shrink: 0, crack: 0 };
}

const clamp01 = (v: number | undefined): number => (typeof v === 'number' && v > 0 ? Math.min(1, v) : 0);

/**
 * What the thing should look like now. `enabled` is the world's kernel switch (rules.kernel): off, every look is
 * nothing. Writes into `out` (no allocation in the frame loop) and returns it.
 */
const propsByWord = new Map<string, Props | null>();
function propsOf(e: Pick<Entity, 'word'> & Partial<Entity>): Props | null {
  let p = propsByWord.get(e.word);
  if (p === undefined) {
    p = entityProps(e as Entity);
    propsByWord.set(e.word, p);
  }
  return p;
}

export function lookLevels(e: Pick<Entity, 'sim' | 'state'> & { word?: string }, enabled: boolean, out: LookLevels = noLook()): LookLevels {
  if (!enabled) {
    out.brown = out.char = out.wet = out.frost = out.melt = out.ember = out.shrink = out.crack = 0;
    return out;
  }
  const m = e.sim;
  const st = e.state;
  out.brown = Math.max(clamp01(m?.brown), st.toasted === true ? 0.5 : 0);
  // (burnt has no floor: burnt toast is browned, not charred, and a charred thing carries its char meter)
  // charred by an appliance (a fried phone, a scorched fork) keeps its char meter; the state is a floor
  out.char = Math.max(clamp01(m?.char), st.charred === true ? 0.4 : 0);
  out.wet = Math.max(clamp01(m?.wet), st.wet === true ? 0.6 : 0);
  out.frost = Math.max(clamp01(m?.frost), st.frozen === true ? 1 : 0);
  // a burst egg lies flattened, as a melt does
  out.melt = Math.max(clamp01(m?.melt), st.melted === true ? 1 : 0, st.burst === true ? 0.7 : 0);
  out.crack = st.broken === true ? 1 : 0;
  // embers glow in the char only while it burns; burnt out, it is plain coal
  out.ember = out.char > 0 && st.on_fire === true ? 1 : 0;
  out.shrink = m?.used && e.word ? shrinkOf(e, propsOf(e as Pick<Entity, 'word'>)) : 0;
  return out;
}

/** Whether every look is nothing. */
export function isBare(l: LookLevels): boolean {
  return !l.brown && !l.char && !l.wet && !l.frost && !l.melt && !l.ember && !l.shrink && !l.crack;
}

/**
 * Move the shown levels toward the wanted ones. The kernel steps its meters 10 times a second; easing over about
 * a tenth of a second hides the steps (a melt would otherwise sag in jerks). Returns whether anything changed.
 */
export function easeLevels(shown: LookLevels, want: LookLevels, dt: number): boolean {
  const k = dt > 0 ? Math.min(1, dt * 10) : 1;
  let changed = false;
  for (const key of LOOK_KEYS) {
    const a = shown[key];
    const b = want[key];
    if (a === b) continue;
    const next = Math.abs(b - a) < 0.002 ? b : a + (b - a) * k;
    shown[key] = next;
    changed = true;
  }
  return changed;
}
