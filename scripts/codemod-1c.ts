/**
 * 1c's codemod (design §8.2): the MVP set's v1 click lists and setups become v2 `thing` programs, once.
 *
 *   npx tsx scripts/codemod-1c.ts            convert, validate and report (writes nothing)
 *   npx tsx scripts/codemod-1c.ts --write    and write src/shared/figure/set-acts.ts
 *   npx tsx scripts/codemod-1c.ts --check    validate the checked-in set-acts.ts only (what CI runs, via vitest)
 *
 * The rules: a part name becomes `self.<part>` and a socket its canonical name (`self.slot2`); a fixed-metre move
 * becomes a measure (part motions a fraction of the part's largest extent, `s`; whole-thing moves of the thing's
 * height, `h`); an `operate` name becomes the movers today's matcher reaches, resolved once (a list when it reaches
 * several); a thing turning to face the player is dropped (v1 acts dropped it too); angles, times and words stay.
 *
 * Each program is then parsed, bound and run on the stock figure and the five contract variants with every
 * strict code failing (§4.4's `any` row), and its clicks are compared with v1's on the stock figure: the same
 * parts end in the same poses, the same movers in the same states, the same things in the world. A program that
 * fails is printed with why; hand rewrites live in REWRITES below, and what still fails goes into DROPPED.
 */
import fs from 'node:fs';
import '../src/shared/figure/catalog/index';
import { getFigure } from '../src/shared/figure/items';
import type { ProgramAct } from '../src/shared/figure/act';
import { validate } from './lib/set-acts';
import type { Figure } from '../src/shared/figure/types';
import type { Step } from '../src/shared/schema';
import type { Len, Len3, Program, Step2 } from '../src/shared/program/schema';
import { extentsOf, pointRef } from '../src/shared/program/rel';
import { anchorsOf } from '../src/shared/figure/anchors';
import { restGeometry } from '../src/shared/figure/kinds';
import { moversNamed } from '../src/shared/engine/index';
import { thing, world } from '../tests/unit/program-helpers';
import set from './mvp-set.json';

const OUT = 'src/shared/figure/set-acts.ts';
const args = process.argv.slice(2);
const WRITE = args.includes('--write');
const CHECK = args.includes('--check');

/* ----- conversion ----- */

const r4 = (v: number) => Math.round(v * 10000) / 10000;

interface Ctx {
  word: string;
  fig: Figure;
  /** socket name → canonical anchor name */
  canon: Map<string, string>;
  notes: string[];
}

function canonOf(fig: Figure): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of anchorsOf(fig).list) if (a.sock) m.set(a.sock, a.name);
  return m;
}

/** An id: self, a socket's occupants, a ref, the player. */
function id(c: Ctx, v: string): string {
  if (v.startsWith('self.')) {
    const sock = v.slice(5);
    return `self.${c.canon.get(sock) ?? sock}`;
  }
  return v;
}

/** The measures a metre vector of a pose becomes: of the part's largest extent, or of the thing's height. */
function measured(c: Ctx, part: string, v: number[], whole: boolean): Len3 {
  const e = world(thing('it', c.word));
  const t = pointRef(e, null, `it.${part}`, 'codemod');
  const x = t ? extentsOf(e, t) : null;
  const body = extentsOf(e, { k: 'ent', id: 'it' })!;
  if (!x) throw new Error(`${c.word}: no extents for part ${part}`);
  const per = whole ? body.h : x.s;
  return v.map((m): Len => (m === 0 ? 0 : whole ? { v: r4(m / per), u: 'h', of: 'self' } : { v: r4(m / per), u: 's' })) as Len3;
}

/** Whether a part's subtree is (nearly) the whole thing: moving it moves the thing. */
function isWhole(fig: Figure, part: string): boolean {
  const g = restGeometry(fig);
  const sub = new Set<string>([part]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of fig.parts) if (p.parent && sub.has(p.parent) && !sub.has(p.name)) (sub.add(p.name), (grew = true));
  }
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const n of sub) {
    const b = g.world.get(n);
    if (!b) continue;
    min = min.map((v, i) => Math.min(v, b.min[i]));
    max = max.map((v, i) => Math.max(v, b.max[i]));
  }
  const all = g.all;
  const size = (lo: number[], hi: number[]) => hi.map((v, i) => v - lo[i]);
  const a = size(all.min as number[], all.max as number[]), s = size(min, max);
  return s.every((v, i) => v >= 0.85 * a[i]);
}

function poseMove(c: Ctx, st: Step & { op: 'pose' }, groupWhole: boolean): Step2 {
  const { op: _op, id: sid, part, move, ...rest } = st as unknown as { op: 'pose'; id: string; part: string; move?: number[] } & Record<string, unknown>;
  const out: Record<string, unknown> = { op: 'pose', id: id(c, sid), part: `self.${part}`, ...rest };
  if (move) {
    if (move.every((v) => v === 0)) out.move = [0, 0, 0];
    else if (c.word === 'button (mechanical)' && part === 'cap') {
      // the cap pressed into its housing: a move to the housing, so it lands there on any proportions (§8.2)
      const g = restGeometry(c.fig);
      const cap = g.world.get('cap')!, cyl = g.world.get('cyl1')!;
      const mid = (b: { min: number[]; max: number[] }) => b.min.map((v, i) => (v + b.max[i]) / 2);
      const [cc, yc] = [mid(cap as never), mid(cyl as never)];
      const off = cc.map((v, i) => v + move[i] - yc[i]);
      out.move = { to: 'self.cyl1', off: measured(c, 'cap', off, false) };
      c.notes.push('cap moves to self.cyl1');
    } else out.move = measured(c, part, move, groupWhole || isWhole(c.fig, part));
  }
  return out as Step2;
}

function conv(c: Ctx, s: Step, whole = false): Step2[] {
  const a = s as unknown as Record<string, unknown> & { op: string };
  switch (a.op) {
    case 'par': {
      const kids = a.do as Step[];
      // poses sharing a move vector move together (a scooter's deck and wheels): one unit for all of them
      const key = (k: Step) => (k.op === 'pose' && (k as { move?: number[] }).move ? JSON.stringify((k as { move?: number[] }).move) : '');
      const wholeKeys = new Set(kids.filter((k) => k.op === 'pose' && key(k) && isWhole(c.fig, (k as { part: string }).part)).map(key));
      const out = kids.flatMap((k) => conv(c, k, wholeKeys.has(key(k))));
      return out.length === 0 ? [] : out.length === 1 ? out : [{ op: 'par', do: out }];
    }
    case 'pose':
      return [poseMove(c, s as Step & { op: 'pose' }, whole)];
    case 'operate': {
      const found = moversNamed(c.fig, String(a.part)).map((p) => `self.${p.name}`);
      if (!found.length) throw new Error(`${c.word}: operate ${a.part} reaches no mover`);
      if (found.length > 1) c.notes.push(`operate ${a.part} → ${found.join(', ')}`);
      return [{ op: 'operate', id: id(c, String(a.id)), part: found.length === 1 ? found[0] : found, ...(a.to !== undefined ? { to: a.to as string } : {}), ...(a.delay ? { delay: a.delay as number } : {}) }];
    }
    case 'set': {
      const { op: _o, id: sid, face, ...rest } = a;
      const self = sid === 'self';
      // a thing turning to face the viewer: dropped (v1 acts dropped it as they ran)
      const out: Record<string, unknown> = { op: 'set', id: id(c, String(sid)), ...rest };
      if (face !== undefined && !self) out.face = id(c, String(face));
      if (face !== undefined && self) c.notes.push('dropped self face');
      return Object.keys(out).some((k) => !['op', 'id', 'delay', 'dur'].includes(k)) ? [out as Step2] : [];
    }
    case 'say': {
      const { op: _o, id: sid, ...rest } = a;
      return [{ op: 'say', ...(sid ? { id: id(c, String(sid)) } : {}), ...rest } as Step2];
    }
    case 'anim':
    case 'remove':
    case 'drop':
      return [{ ...a, id: id(c, String(a.id)) } as unknown as Step2];
    case 'effect': {
      if (a.at) throw new Error(`${c.word}: effect at a place`);
      return [{ ...a, ...(a.id !== undefined ? { id: id(c, String(a.id)) } : {}) } as unknown as Step2];
    }
    case 'wait':
      return [{ op: 'wait', dur: a.dur as number }];
    case 'spawn':
    case 'move': {
      const at = (a.op === 'spawn' ? a.at : a.to) as Record<string, unknown>;
      const place = { ...at, ...(at.of !== undefined ? { of: id(c, String(at.of)) } : {}) };
      return [{ ...a, ...(a.op === 'move' ? { id: id(c, String(a.id)), to: place } : { at: place }) } as unknown as Step2];
    }
    case 'attach': {
      const to = id(c, String(a.to));
      const where = a.where as string | undefined;
      // a socket that is its thing's only anchor of its type is named by the type (`self@inside`), which a mirrored
      // variant keeps (its insideR becomes insideL); one of several by its canonical name (the toaster's slot2)
      const selfWhere = (w: string) => {
        const name = c.canon.get(w) ?? w;
        const a = anchorsOf(c.fig).list.find((x) => x.name === name);
        return a && anchorsOf(c.fig).list.filter((x) => x.type === a.type).length === 1 ? `self@${a.type}` : `self.${name}`;
      };
      const w = where === undefined ? undefined : where === 'held' ? `${to}@hand` : to === 'self' ? selfWhere(where) : `${to}.${where}`;
      return [{ op: 'attach', id: id(c, String(a.id)), to, ...(w ? { where: w } : {}), ...(a.delay ? { delay: a.delay as number } : {}) }];
    }
    case 'detach':
      return [{ op: 'detach', id: id(c, String(a.id)), part: `self.${a.part}`, ...(a.ref ? { ref: a.ref as string } : {}), ...(a.delay ? { delay: a.delay as number } : {}) }];
    case 'reattach':
      return [{ op: 'reattach', id: id(c, String(a.id)), ...(a.part ? { part: `self.${a.part}` } : {}), ...(a.delay ? { delay: a.delay as number } : {}) }];
    default:
      throw new Error(`${c.word}: no conversion for op ${a.op}`);
  }
}

const program = (steps: Step2[]): Program => ({ v: 2, class: 'thing', verb: 'click', roles: { self: {} }, steps });

/**
 * Hand rewrites of programs that converted faithfully but fail the validator (§8.2), each with why. What would still
 * fail after these goes into DROPPED instead.
 */
const REWRITES: Record<string, { why: string; fix: (act: ProgramAct) => ProgramAct }> = {
  // the known case (§8.2): v1 attached anything anywhere; v2 tests the fit (§3.4), and the catalog's penny is a
  // little pile of pennies (67 x 27 x 31 mm) that no 12 mm slot takes. A nickel is one coin (21 x 21 x 3 mm).
  'piggy bank': {
    why: 'drops a nickel (one coin) for the penny pile, which fails the slot fit',
    fix: (act) => JSON.parse(JSON.stringify(act).replace(/"word":"penny"/g, '"word":"nickel"')) as ProgramAct,
  },
};

/** Words whose clicks are dropped and logged: none so far. */
const DROPPED: Record<string, string> = {};

function convert(word: string, fig: Figure): { act: ProgramAct; notes: string[] } {
  const v1 = fig.act!;
  const c: Ctx = { word, fig, canon: canonOf(fig), notes: [] };
  const setup = (v1.setup ?? []).flatMap((s) => conv(c, s));
  const click = v1.click.map((list) => program(list.flatMap((s) => conv(c, s))));
  let act: ProgramAct = { ...(setup.length ? { setup } : {}), click };
  const re = REWRITES[word];
  if (re) {
    act = re.fix(act);
    c.notes.push(`rewritten: ${re.why}`);
  }
  return { act, notes: c.notes };
}

/* ----- the run ----- */

async function main() {
  const words = (set as Array<{ word: string }>).map((x) => x.word);
  const have: Record<string, ProgramAct> = CHECK ? (await import('../src/shared/figure/set-acts')).SET_ACTS : {};
  const acts: Record<string, ProgramAct> = {};
  const report: string[] = [];
  let lists = 0, ok = 0, bad = 0;
  for (const word of words) {
    const fig = getFigure(word);
    if (!fig?.act) continue;
    if (DROPPED[word]) {
      report.push(`- ${word}: dropped (${DROPPED[word]})`);
      continue;
    }
    // the v1 act as authored (a checked-in v2 act is set on the registry's figure: compare against v1 without it)
    const { v2: _had, ...v1 } = fig.act;
    const stock: Figure = { ...fig, act: v1 };
    let act: ProgramAct;
    let notes: string[] = [];
    if (CHECK) {
      if (!have[word]) {
        report.push(`${word}: no v2 act in ${OUT}`);
        bad++;
        continue;
      }
      act = have[word];
    } else ({ act, notes } = convert(word, stock));
    lists += act.click.length;
    const fails = validate(word, stock, act, v1);
    if (fails.length) {
      bad++;
      report.push(`✗ ${word}${notes.length ? ` (${notes.join('; ')})` : ''}\n    ${fails.slice(0, 12).join('\n    ')}`);
    } else {
      ok++;
      if (notes.length) report.push(`✓ ${word} (${notes.join('; ')})`);
    }
    acts[word] = act;
  }
  console.log(report.join('\n'));
  console.log(`\n${ok} words pass, ${bad} fail; ${lists} click programs`);
  if (WRITE) {
    fs.writeFileSync(OUT, render(acts));
    console.log(`wrote ${OUT}`);
  }
  if (CHECK && bad) process.exit(1);
}

/** A value as TS source in the repo's style: bare keys, single quotes, spaces after colons and commas. */
function ts(v: unknown): string {
  if (typeof v === 'string') return v.includes("'") && !v.includes('"') ? JSON.stringify(v) : `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  if (Array.isArray(v)) return `[${v.map(ts).join(', ')}]`;
  if (v && typeof v === 'object') return `{ ${Object.entries(v).map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : ts(k)}: ${ts(x)}`).join(', ')} }`;
  return String(v);
}

function render(acts: Record<string, ProgramAct>): string {
  const j = ts;
  const lines: string[] = [];
  lines.push(`/**
 * The MVP set's click acts as v2 \`thing\` programs (design §3.6, §8.2): written once by scripts/codemod-1c.ts from
 * the v1 lists in the catalog, and the source of these words' acts from then on (edit here; the v1 lists stay for
 * the tools that read them until scale-out). Each word's setup steps run once when a world shows it, and each click
 * runs the next program of its cycle. Every program passes the v2 validator on the stock figure and the five
 * contract variants (tests/unit/set-acts.test.ts).
 */
import type { Program, Step2 } from '../program/schema';
import type { ProgramAct } from './act';

/** A click: one \`thing\` program, run by the thing it is on. */
const click = (...steps: Step2[]): Program => ({ v: 2, class: 'thing', verb: 'click', roles: { self: {} }, steps });

export const SET_ACTS: Record<string, ProgramAct> = {`);
  for (const [word, act] of Object.entries(acts)) {
    lines.push(`  ${/^[A-Za-z_$][\w$]*$/.test(word) ? word : j(word)}: {`);
    if (act.setup) lines.push(`    setup: [\n${act.setup.map((s) => `      ${j(s)},`).join('\n')}\n    ],`);
    lines.push(`    click: [`);
    for (const p of act.click) lines.push(`      click(\n${p.steps.map((s) => `        ${j(s)},`).join('\n')}\n      ),`);
    lines.push(`    ],`);
    lines.push(`  },`);
  }
  lines.push(`};\n`);
  return lines.join('\n');
}

if (process.argv[1]?.endsWith('codemod-1c.ts')) void main();
