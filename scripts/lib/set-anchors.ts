/**
 * The MVP set's anchors and their lock (design §1.5): every set word's anchors (its catalog figure's, or for the
 * set's structure words the anchors of the structure mvp-set.json pins), checked against the class contracts
 * (§1.4), the structure contract (§1.9) and the socket names (§1.2), and written as the text of
 * src/shared/figure/anchors.lock.json. Shared by gen-anchors (which writes the lock or checks it) and the contract
 * test (which checks it, scripts/check-contract.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import '../../src/shared/figure/catalog/index';
import { getFigure } from '../../src/shared/figure/items';
import { ANCHORS_VERSION, checkContract, deriveAnchors, type FigAnchor } from '../../src/shared/figure/anchors';
// props feed the anchors (a sittable top, a mount's back, a container's rim) and gate the class contracts
import '../../src/shared/props/figureProps';
import { coerceParams, generate, type GenName } from '../../src/shared/structure/index';
import { checkStructureContract, structureAnchors } from '../../src/shared/structure/anchors';
import type { DecalResolver, Structure } from '../../src/shared/structure/types';

export const LOCK_FILE = path.resolve('src/shared/figure/anchors.lock.json');

export interface SetEntry {
  word: string;
  covers?: string[];
  structure?: { gen: string; params?: Record<string, unknown>; seed?: number };
}
/** The MVP set (appendix A), as scripts/mvp-set.json lists it. */
export const SET = JSON.parse(fs.readFileSync(path.resolve('scripts/mvp-set.json'), 'utf8')) as SetEntry[];

/** Sockets made by helpers other words share: their author names stay until scale-out (design §1.2, §8.5). */
export const HELPER_SOCKETS: Record<string, string> = {
  hand: "the person helper's right hand (people-a.ts W)",
  'car:seat': "the sedan helper's driving seat (objects-07.ts)",
};

/** The door and window drawings the server's word list resolves to (their real pixel sizes). */
export const decals: DecalResolver = (word) => (word === 'door' ? { file: 'door.webp', w: 261, h: 399 } : word === 'window' ? { file: 'window.webp', w: 312, h: 373 } : null);

/** A set structure word's structure, as mvp-set.json pins its generator, params and seed. */
export function buildSetStructure(st: NonNullable<SetEntry['structure']>): Structure | null {
  return generate(st.gen, coerceParams(st.gen as GenName, st.params ?? {}), st.seed ?? 7, decals);
}

export interface SetLock {
  /** The lock file's text, one anchor a line. */
  text: string;
  /** Contract, socket-name and build failures, one line each. */
  errors: string[];
  figures: Record<string, { hash: string; sig: string; anchors: FigAnchor[] }>;
  structures: Record<string, { gen: string; hash: string; sig: string; anchors: FigAnchor[] }>;
}

/** Derive the set's anchors and check its contracts and socket names. */
export function lockSet(set: readonly SetEntry[] = SET): SetLock {
  const errors: string[] = [];
  const figures: SetLock['figures'] = {};
  const structures: SetLock['structures'] = {};
  for (const en of set) {
    if (en.structure) {
      const s = buildSetStructure(en.structure);
      if (!s) {
        errors.push(`${en.word}: structure ${en.structure.gen} did not build`);
        continue;
      }
      const anchors = structureAnchors(s);
      structures[en.word] = { gen: en.structure.gen, hash: anchors.hash, sig: anchors.sig, anchors: anchors.list };
      for (const m of checkStructureContract(s)) errors.push(`${en.word}: structure contract: needs ${m}`);
      continue;
    }
    const fig = getFigure(en.word);
    if (!fig) {
      errors.push(`${en.word}: no catalog figure`);
      continue;
    }
    const anchors = deriveAnchors(fig);
    figures[en.word] = { hash: anchors.hash, sig: anchors.sig, anchors: anchors.list };
    for (const m of checkContract(fig, anchors).missing) errors.push(`${en.word}: ${m.cls} contract: needs ${m.need}`);
    for (const s of fig.sockets ?? []) {
      const a = anchors.list.find((x) => x.sock === s.name);
      if (!a) errors.push(`${en.word}: socket ${s.name} has no anchor`);
      else if (a.name !== s.name && !HELPER_SOCKETS[s.name] && !HELPER_SOCKETS[`${en.word}:${s.name}`])
        errors.push(`${en.word}: socket ${s.name} is anchor ${a.name}: rename it in the catalog (design §1.2)`);
    }
  }
  return { text: lockText(figures, structures), errors, figures, structures };
}

/** One anchor a line, so a change reads as a diff of the anchors that changed. */
function lockText(figures: SetLock['figures'], structures: SetLock['structures']): string {
  const block = (o: Record<string, { anchors: FigAnchor[] } & Record<string, unknown>>) =>
    Object.keys(o)
      .sort()
      .map((w) => {
        const { anchors, ...head } = o[w];
        const h = JSON.stringify(head).slice(1, -1);
        return `    ${JSON.stringify(w)}: {${h}, "anchors": [\n${anchors.map((a) => `      ${JSON.stringify(a)}`).join(',\n')}\n    ]}`;
      })
      .join(',\n');
  return `{\n  "v": ${ANCHORS_VERSION},\n  "figures": {\n${block(figures)}\n  },\n  "structures": {\n${block(structures)}\n  }\n}\n`;
}

/** How the committed lock differs from the derived one: a line per word whose anchors changed (none: up to date). */
export function lockDiff(lock: SetLock): string[] {
  const old = fs.existsSync(LOCK_FILE) ? fs.readFileSync(LOCK_FILE, 'utf8') : '';
  if (old === lock.text) return [];
  const was = old ? (JSON.parse(old) as { figures: Record<string, { hash: string }>; structures: Record<string, { hash: string }> }) : { figures: {}, structures: {} };
  const now = JSON.parse(lock.text) as typeof was;
  const out: string[] = [];
  for (const kind of ['figures', 'structures'] as const)
    for (const w of new Set([...Object.keys(was[kind] ?? {}), ...Object.keys(now[kind])]))
      if (was[kind]?.[w]?.hash !== now[kind][w]?.hash) out.push(`changed: ${w} (${was[kind]?.[w]?.hash ?? 'none'} -> ${now[kind][w]?.hash ?? 'none'})`);
  // the same hashes but other text: the format or the version changed
  if (!out.length) out.push('the lock text differs (format or version)');
  return out;
}
