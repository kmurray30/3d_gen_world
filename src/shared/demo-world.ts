/**
 * The Phase 1 demo: the 89 things Phase 1 is built and proven on (docs/phase1-design.md, appendix A), laid out
 * along one avenue in stations, each grouped by what it shows off: the kitchen (toast, melt, heat), seats and
 * beds, doors and lids, switches and lights, play and throwing, rides, critters, big and small people, and fire
 * and water at the far end. Small things stand on 0.76 m tables (the design's test surface). Each step of
 * Phase 1 shows up here first, so the layout grows with it. Pure and deterministic.
 */
import type { Entity, Kind, Vec3, World } from './types';
import type { DecalResolver, Structure } from './structure/types';
import { generate } from './structure/index';
import { Parts, tidy } from './structure/build';
import { structureEntity } from './structure/entity';
import { makeEntity, type SpriteResolver } from './engine/make-entity';
import { figureFor } from './figure/items';
import { showFill } from './sim/liquids';
import type { Figure } from './figure/types';

/** Bump when the layout changes, so devices make a fresh demo world instead of reopening the old one. */
export const DEMO_LAYOUT = 3;

/** The table height small things stand on: the design's test surface (§7.4). */
export const TABLE_H = 0.76;

/** One thing in a station: a catalog word, or a structure built by a generator. */
type Item =
  | { word: string; kind?: Kind; state?: Entity['state']; yaw?: number }
  | { build: string; params?: Record<string, unknown>; label: string; w: number; d: number; yaw?: number };

interface Row {
  /** Stand these on a table. */
  table?: boolean;
  items: Item[];
}

interface Station {
  title: string;
  rows: Row[];
}

const KIND_OF_RIG: Record<Figure['rig'], Kind> = { biped: 'human', quad: 'animal', bird: 'animal', dragon: 'other', fish: 'animal', bug: 'animal', snake: 'animal', prop: 'object' };

const wander = { wander: true };

/** West side of the avenue, from the spawn end. */
const WEST: Station[] = [
  {
    title: 'KITCHEN: TOAST AND MELT',
    rows: [
      { items: [{ word: 'refrigerator' }, { word: 'man' }] },
      { table: true, items: [{ word: 'toaster' }, { word: 'slice of bread' }, { word: 'toast' }, { word: 'burnt toast' }, { word: 'cheese' }, { word: 'watermelon' }, { word: 'cup' }, { word: 'bottle' }, { word: 'smart phone', state: { owner: 'man' } }, { word: 'microwave' }] },
    ],
  },
  {
    title: 'SIT AND SLEEP',
    rows: [
      { items: [{ word: 'bunk bed' }, { word: 'sofa' }, { build: 'bench', label: 'bench', w: 1.8, d: 0.7 }] },
      { items: [{ word: 'chair' }, { word: 'stool' }, { word: 'rock' }, { word: 'woman' }] },
    ],
  },
  {
    title: 'CRITTERS',
    rows: [
      { items: [{ word: 'dog', state: wander }, { word: 'cat' }, { word: 'tabby' }, { word: 'duck', state: wander }, { word: 'snake' }] },
      { table: true, items: [{ word: 'butterfly' }, { word: 'spider' }, { word: 'ladybug' }, { word: 'goldfish' }] },
    ],
  },
  {
    title: 'BIG AND SMALL',
    rows: [
      { items: [{ word: 'giant' }, { word: 'angel' }] },
      { items: [{ word: 'baby' }, { word: 'fairy' }, { word: 'dolly' }] },
    ],
  },
];

/** East side of the avenue, from the spawn end. */
const EAST: Station[] = [
  {
    title: 'OPEN AND CLOSE',
    rows: [
      { items: [{ word: 'steel gate' }, { word: 'door' }, { word: 'french doors' }, { word: 'wooden gate' }] },
      { items: [{ word: 'photo booth' }, { word: 'dresser' }, { word: 'trapdoor' }, { build: 'mailbox', label: 'mailbox', w: 0.6, d: 0.6 }, { word: 'leather jacket' }] },
      { table: true, items: [{ word: 'laptop' }, { word: 'package' }, { word: 'box of chocolates' }, { word: 'camcorder' }, { word: 'piggy bank' }, { word: 'declaration of independence' }] },
    ],
  },
  {
    title: 'SWITCHES AND LIGHTS',
    rows: [
      { items: [{ build: 'lamppost', label: 'lamppost', w: 0.6, d: 0.6 }, { word: 'lever' }] },
      { table: true, items: [{ word: 'light switch' }, { word: 'door knob' }, { word: 'button (mechanical)' }, { word: 'lamp' }, { word: 'candle' }, { word: 'lantern' }] },
    ],
  },
  {
    title: 'PLAY AND THROW',
    rows: [
      { items: [{ word: 'pool table' }, { word: 'blacksmith' }] },
      { items: [{ word: 'boy', state: wander }] },
      { table: true, items: [{ word: 'tennis ball' }, { word: 'football' }, { word: 'sword' }, { word: 'hat' }, { word: 'magnet' }, { word: 'nail' }] },
    ],
  },
  {
    title: 'RIDES',
    rows: [
      { items: [{ word: 'car' }, { word: 'horse' }] },
      { items: [{ word: 'kick scooter' }, { word: 'scooter' }, { word: 'skateboard' }, { word: 'hoverboard (real)' }, { word: 'hoverboard (sci-fi)' }] },
    ],
  },
];

/** Every word the demo stands up, structures included (tests check this against the MVP set). */
export function demoWords(): string[] {
  const out: string[] = [];
  const add = (items: Item[]) => items.forEach((it) => out.push('word' in it ? it.word : it.label));
  for (const s of [...WEST, ...EAST]) s.rows.forEach((r) => add(r.items));
  add(FIRE_ROWS.flatMap((r) => r.items));
  out.push('house', 'well', 'store', 'wall', 'fountain', 'dragon', 'dump truck', 'biplane');
  return out;
}

/** The far end: a plank house beside a tree, with water to put the fire out and people to flee it. */
const FIRE_ROWS: Row[] = [
  { items: [{ word: 'tree' }] },
  { items: [{ word: 'farmer' }, { word: 'girl', state: wander }, { word: 'bucket' }, { word: 'puddle', kind: 'other' }, { word: 'snowball' }, { word: 'paper' }, { word: 'ash' }] },
];

const AVENUE_HALF = 4.5;
const GAP_X = 0.7;
const GAP_TABLE = 0.3;
const GAP_ROW = 1.4;
const STATION_GAP = 4;

/** Size of an item standing at yaw 0: width along x, depth along z, height. */
function sizeOf(it: Item): { w: number; d: number; h: number; fig: Figure | null } {
  if ('build' in it) return { w: it.w, d: it.d, h: 1, fig: null };
  const fig = figureFor(it.word);
  if (!fig) return { w: 0.5, d: 0.5, h: 0.5, fig: null };
  const w = 2 * (fig.view === 'side' ? fig.halfD : fig.halfW);
  const d = 2 * (fig.view === 'side' ? fig.halfW : fig.halfD);
  return { w: Math.max(0.12, w), d: Math.max(0.12, d), h: fig.heightM, fig };
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** A plain plank table, `w` long and `d` deep, its top at TABLE_H. */
function table(w: number, d: number, decals: DecalResolver): Structure {
  const b = new Parts(decals);
  b.box(0, TABLE_H - 0.05, 0, w, 0.05, d, 'plank', '#c89a64');
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box((sx * (w - 0.12)) / 2, 0, (sz * (d - 0.12)) / 2, 0.07, TABLE_H - 0.05, 0.07, 'plank', '#8a5a35');
  return tidy(b.finish('custom', { table: true }));
}

export function demoWorld(slug: string, resolve: SpriteResolver, decals: DecalResolver, now = Date.now()): World {
  const entities: Entity[] = [];
  let n = 0;
  const id = (pre: string) => `${pre.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}_${++n}`;
  // local station coordinates (x along the row, +z toward the avenue) to the world
  const toWorld = (o: Vec3, yaw: number, lx: number, ly: number, lz: number): Vec3 => {
    const a = (yaw * Math.PI) / 180;
    return [r2(o[0] + lx * Math.cos(a) + lz * Math.sin(a)), r2(o[1] + ly), r2(o[2] - lx * Math.sin(a) + lz * Math.cos(a))];
  };
  const sign = (text: string, pos: Vec3, yaw: number) => {
    const s = generate('signboard', { text }, 1, decals);
    if (s) entities.push(structureEntity(id('sign'), 'sign', s, pos, yaw, now, text.toLowerCase()));
  };
  const structure = (gen: string, params: Record<string, unknown>, label: string, pos: Vec3, yaw: number, seed = 1) => {
    const s = generate(gen, params, seed, decals);
    if (s) entities.push(structureEntity(id(label), label, s, pos, Math.round(yaw), now, label));
    return s;
  };
  const thing = (it: Extract<Item, { word: string }>, fig: Figure | null, pos: Vec3, yaw: number) => {
    const kind = it.kind ?? (fig ? KIND_OF_RIG[fig.rig] : 'object');
    const e = makeEntity({ id: id(it.word), word: it.word, kind, heightM: fig ? Math.round(fig.heightM * 1000) / 1000 : 0.5, pos }, resolve, now);
    e.yaw = Math.round(yaw);
    e.state = { stay: true, ...(it.state ?? {}) };
    // a container set empty shows no water in it
    showFill(e);
    entities.push(e);
    return e;
  };

  /** Lays a station out in its own frame; returns its length along the avenue. */
  const plan = (s: { rows: Row[] }) => {
    const rows = s.rows.map((r) => {
      const sizes = r.items.map(sizeOf);
      const gap = r.table ? GAP_TABLE : GAP_X;
      const w = sizes.reduce((sum, z) => sum + z.w, 0) + gap * (sizes.length - 1) + (r.table ? 0.6 : 0);
      const d = Math.max(...sizes.map((z) => z.d)) + (r.table ? 0.3 : 0);
      return { row: r, sizes, w, d: r.table ? Math.max(0.8, d) : d };
    });
    const length = Math.max(...rows.map((r) => r.w));
    const depth = rows.reduce((sum, r) => sum + r.d, 0) + GAP_ROW * (rows.length - 1);
    return { rows, length, depth };
  };

  /** Builds a station whose front edge runs along the avenue; `o` is its centre, `yaw` turns its front (+z) to the avenue. */
  const build = (title: string, p: ReturnType<typeof plan>, o: Vec3, yaw: number, towardSpawn: number) => {
    let z = -p.depth / 2;
    for (const { row, sizes, w, d } of p.rows) {
      const cz = z + d / 2;
      if (row.table) entities.push(structureEntity(id('table'), 'table', table(w, d, decals), toWorld(o, yaw, 0, 0, cz), yaw, now, 'table'));
      let x = -w / 2 + (row.table ? 0.3 : 0);
      row.items.forEach((it, i) => {
        const sz = sizes[i];
        const cx = x + sz.w / 2;
        const pos = toWorld(o, yaw, cx, row.table ? TABLE_H : 0, cz);
        if ('build' in it) structure(it.build, it.params ?? {}, it.label, pos, yaw + (it.yaw ?? 0));
        else thing(it, sz.fig, pos, yaw + (it.yaw ?? 0));
        x += sz.w + (row.table ? GAP_TABLE : GAP_X);
      });
      z += d + GAP_ROW;
    }
    // the sign stands just past the station's end nearest the spawn, at the avenue edge
    sign(title, toWorld(o, yaw, towardSpawn * (p.length / 2 + 1.8), 0, p.depth / 2 - 0.2), yaw);
  };

  // the avenue runs from the spawn (south, +z) north; stations line both sides, front edges on the avenue
  const START_Z = 30;
  let endZ = START_Z;
  for (const [side, list] of [[-1, WEST], [1, EAST]] as const) {
    let z = START_Z;
    for (const s of list) {
      const p = plan(s);
      const cz = z - p.length / 2;
      const cx = side * (AVENUE_HALF + p.depth / 2);
      // west stations face +x (yaw 90), east ones -x (yaw -90); local +x runs north on the west side, south on the east
      build(s.title, p, [cx, 0, cz], side < 0 ? 90 : -90, side < 0 ? -1 : 1);
      z -= p.length + STATION_GAP;
    }
    endZ = Math.min(endZ, z);
  }

  // the plaza: a fountain mid-avenue and a dragon circling overhead
  structure('fountain', {}, 'fountain', [0, 0, 4], 0);
  const dragon = figureFor('dragon');
  const flyer = thing({ word: 'dragon' }, dragon, [0, 8, r2(endZ / 2)], 0);
  flyer.state = { stay: true, orbit: 10, orbitSpeed: 4.5, orbitPhase: 0 };

  // the far end: fire and water, a plank house (pinned walls, so fire spreads the same way every time) and a well
  const fireZ = r2(endZ - 5);
  structure('house', { w: 6, d: 5, stories: 1, wallMat: 'plank', wallColor: '#d9a05b', roof: 'gable', roofMat: 'shingle', roofColor: '#8d5a3b', pitch: 0.7, trimColor: '#6a3d2a', chimney: true, windows: true }, 'house', [0, 0, fireZ - 4], 0);
  structure('well', {}, 'well', [7.5, 0, fireZ - 2], 0);
  // fire and water by hand (universal rules 13 and 14): an empty watering can by the well, to fill and pour, and a
  // table with a lit candle 45 cm from a newspaper (it never lights it on its own; held to it, it does)
  thing({ word: 'watering can', state: { fill: 0 } }, figureFor('watering can'), [7.5, 0, r2(fireZ - 0.2)], -90);
  entities.push(structureEntity(id('table'), 'table', table(1.3, 0.7, decals), [4.8, 0, r2(fireZ - 0.3)], 0, now, 'table'));
  thing({ word: 'candle' }, figureFor('candle'), [4.45, TABLE_H, r2(fireZ - 0.3)], 0);
  thing({ word: 'newspaper' }, figureFor('newspaper'), [5.05, TABLE_H, r2(fireZ - 0.3)], 0);
  const fire = plan({ rows: FIRE_ROWS });
  // the tree stands close beside the house, where a fire can jump to it
  const tree = figureFor('tree');
  thing({ word: 'tree' }, tree, [-5.6, 0, fireZ - 3.5], 0);
  const front = fire.rows[1];
  let x = -front.w / 2;
  front.row.items.forEach((it, i) => {
    const sz = front.sizes[i];
    if ('word' in it) thing(it, sz.fig, [r2(x + sz.w / 2), 0, fireZ + 2], 0);
    x += sz.w + GAP_X;
  });
  sign('FIRE AND WATER', [-front.w / 2 - 1.6, 0, fireZ + 2.6], 0);

  // big rides out past the north-east corner, the store and a stone wall past the north-west
  thing({ word: 'dump truck' }, figureFor('dump truck'), [17, 0, r2(fireZ + 3)], 0);
  thing({ word: 'biplane' }, figureFor('biplane'), [19, 0, r2(fireZ - 9)], 0);
  sign('BIG RIDES', [11, 0, r2(fireZ + 6.5)], 0);
  structure('house', { w: 6, d: 5, stories: 1, wallMat: 'plaster', wallColor: '#bfe3f7', roof: 'flat', roofMat: 'concrete', roofColor: '#7a7f85', sign: 'STORE' }, 'store', [-18, 0, r2(fireZ - 5)], 0);
  structure('fence', { length: 6, style: 'stone', height: 1.6 }, 'wall', [-18, 0, r2(fireZ + 1.5)], 0);
  sign('SHOP AND WALL', [-11.5, 0, r2(fireZ + 5)], 0);

  // the welcome sign spans the avenue's mouth, low enough to see over
  sign('PHASE 1 DEMO', [0, 0, START_Z + 2], 0);
  // whose things are whose: an owner given by word is the first of that word (the man's phone; mind/memory.ts)
  for (const e of entities) {
    const o = e.state.owner;
    if (typeof o === 'string' && !entities.some((x) => x.id === o)) {
      const who = entities.find((x) => x.word === o);
      if (who) e.state.owner = who.id;
      else delete e.state.owner;
    }
  }
  return { slug, rev: 1, player: { pos: [0, 0, START_Z + 7], yaw: 0, pitch: 0 }, entities, createdAt: now, preset: 'phase1' };
}
