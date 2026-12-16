/**
 * The MVP set's anchors, locked (design §1.5): derives every set word's anchors (its catalog figure's, or for the
 * set's structure words the anchors of the structure the demo builds) and writes them to
 * src/shared/figure/anchors.lock.json, so a change in them is a reviewable diff. With --check it writes nothing
 * and fails when the lock is out of date.
 *
 * It also fails on a set figure that breaks its class contract (§1.4), a set structure that breaks the structure
 * contract (§1.9), and a set socket named otherwise than its anchor (§1.2), except the sockets helpers make for
 * words outside the set too (HELPER_SOCKETS), which keep their names until scale-out.
 *
 * The rest of the catalog is derived best effort and logged: failures, contract misses and sockets named otherwise
 * than their anchors, with the tagger's coverage, the time derivation takes and the size of the records.
 *
 *   npx tsx scripts/gen-anchors.ts            (write the lock; --check to compare; --quiet for less log)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { CHUNKS } from '../src/shared/figure/catalog/index';
import { getFigure } from '../src/shared/figure/items';
import { checkContract, deriveAnchors, type AnchorSet } from '../src/shared/figure/anchors';
import { AUTO_NAME, partKinds } from '../src/shared/figure/kinds';
import type { Figure } from '../src/shared/figure/types';
import type { Step } from '../src/shared/schema';
import { LOCK_FILE, SET, lockDiff, lockSet } from './lib/set-anchors';

const check = process.argv.includes('--check');
const quiet = process.argv.includes('--quiet');

const log = (s: string) => {
  if (!quiet) console.log(s);
};

/* ----- the set (scripts/lib/set-anchors.ts, shared with the contract test) ----- */

const lock = lockSet();
const errors = [...lock.errors];
const { text, figures: lockFigures, structures: lockStructures } = lock;

/* ----- the rest of the catalog, best effort ----- */

const times: number[] = [];
let failed = 0;
let anchors = 0;
let named = 0;
let namedTagged = 0;
let acted = 0;
let actedTagged = 0;
let movers = 0;
let moversTagged = 0;
let misses = 0;
let renames = 0;
const all: Record<string, AnchorSet> = {};
const setWords = new Set(SET.map((e) => e.word));
const flat = (steps: Step[]): Step[] => steps.flatMap((s) => (s.op === 'par' ? (s.do as Step[]) : [s]));
for (const [chunk, entries] of Object.entries(CHUNKS)) {
  for (const en of entries) {
    let fig: Figure | null;
    try {
      fig = getFigure(en.key) ?? en.f();
    } catch (err) {
      log(`  ${chunk} ${en.key}: does not build: ${(err as Error).message}`);
      failed++;
      continue;
    }
    if (!fig) continue;
    let set: AnchorSet;
    const t0 = performance.now();
    try {
      set = deriveAnchors(fig);
    } catch (err) {
      log(`  ${chunk} ${en.key}: derivation failed: ${(err as Error).message}`);
      failed++;
      continue;
    }
    times.push(performance.now() - t0);
    all[en.key] = set;
    anchors += set.list.length;
    const tags = partKinds(fig);
    for (const p of fig.parts) {
      if (!AUTO_NAME.test(p.name)) {
        named++;
        if (tags.has(p.name)) namedTagged++;
      }
      if (p.mover) {
        movers++;
        if (tags.has(p.name)) moversTagged++;
      }
    }
    const names = new Set(fig.parts.map((p) => p.name));
    const referenced = new Set<string>();
    for (const list of [...(fig.act?.setup ? [fig.act.setup] : []), ...(fig.act?.click ?? [])])
      for (const s of flat(list)) {
        const a = s as { op: string; id?: string; part?: string };
        if (a.id === 'self' && a.part && names.has(a.part) && (a.op === 'pose' || a.op === 'operate' || a.op === 'detach' || a.op === 'reattach')) referenced.add(a.part);
      }
    acted += referenced.size;
    for (const n of referenced) if (tags.has(n)) actedTagged++;
    if (setWords.has(en.key)) continue;
    const miss = checkContract(fig, set).missing;
    if (miss.length) {
      misses++;
      if (!quiet && misses <= 40) log(`  ${en.key}: contract: ${miss.map((m) => `${m.cls} needs ${m.need}`).join('; ')}`);
    }
    for (const s of fig.sockets ?? []) {
      const a = set.list.find((x) => x.sock === s.name);
      if (a && a.name !== s.name) renames++;
    }
  }
}
if (!quiet && misses > 40) log(`  ... and ${misses - 40} more with contract misses`);

/* ----- report ----- */

const pct = (a: number, b: number) => `${((100 * a) / Math.max(b, 1)).toFixed(1)}%`;
const sorted = [...times].sort((a, b) => a - b);
const q = (k: number) => sorted[Math.min(sorted.length - 1, Math.floor(k * sorted.length))] ?? 0;
const mean = times.reduce((s, x) => s + x, 0) / Math.max(times.length, 1);
const records = JSON.stringify(Object.fromEntries(Object.entries(all).map(([w, s]) => [w, s.list])));
const setCount = Object.values(lockFigures).reduce((s, x) => s + x.anchors.length, 0) + Object.values(lockStructures).reduce((s, x) => s + x.anchors.length, 0);
console.log(`catalog: ${times.length} figures, ${anchors} anchors, ${failed} failed, ${misses} outside the set with contract misses, ${renames} sockets outside the set named otherwise than their anchors`);
console.log(`tagger: ${pct(namedTagged, named)} of ${named} hand-named parts, ${pct(actedTagged, acted)} of ${acted} act-referenced parts, ${pct(moversTagged, movers)} of ${movers} movers`);
console.log(`derivation: mean ${mean.toFixed(3)} ms, median ${q(0.5).toFixed(3)}, p99 ${q(0.99).toFixed(3)}, max ${(sorted.at(-1) ?? 0).toFixed(3)} ms a figure, ${(times.reduce((s, x) => s + x, 0) / 1000).toFixed(2)} s in all`);
console.log(`records: ${(records.length / 1024).toFixed(0)} KB raw, ${(zlib.gzipSync(records).length / 1024).toFixed(0)} KB gzipped for the catalog`);
console.log(`lock: ${Object.keys(lockFigures).length} figures and ${Object.keys(lockStructures).length} structures, ${setCount} anchors, ${(Buffer.byteLength(text) / 1024).toFixed(1)} KB raw, ${(zlib.gzipSync(text).length / 1024).toFixed(1)} KB gzipped`);

if (errors.length) {
  for (const e of errors) console.error(`error: ${e}`);
  process.exit(1);
}
if (check) {
  const diff = lockDiff(lock);
  if (diff.length) {
    for (const d of diff) console.error(d);
    console.error('anchors.lock.json is out of date: run npx tsx scripts/gen-anchors.ts and review the diff');
    process.exit(1);
  }
  console.log('anchors.lock.json is up to date');
} else {
  fs.writeFileSync(LOCK_FILE, text);
  console.log(`wrote ${path.relative(process.cwd(), LOCK_FILE)}`);
}
