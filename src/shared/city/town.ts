/**
 * The Town: every word in the vocabulary, at its real size, in the place you would find it. Venues (shops, halls,
 * fenced lots, open ground, houses with rooms) are grouped into zones, the zones into bands on a street grid:
 *
 *   north   wild (wilderness, campground)  |  farmland  |  fantasy (castle, wizard's tower, forest, graveyard)
 *           industry (works, base)          |  transport (garage, station, airport)
 *           residential (houses, backyards) |  downtown + civic round the plaza  |  parkland (park, zoo, stadium)
 *   south   waterfront (beach, harbour, aquarium), then the sea
 *
 * Streets run between rows of venues, avenues between zones. Signposts at the junctions point the way, standing
 * maps say where you are, people work in every venue and walk the streets. Pure and deterministic: the server
 * builds it once and caches it.
 */
import type { Entity, Vec3, World } from '../types';
import type { DecalResolver, Structure } from '../structure/types';
import { TerrainField, hillHeight, type PathSpec, type PadSpec, type RoadSpec, type SurfaceSpec, type TerrainSpec } from '../terrain/field';
import { Parts } from '../structure/build';
import { generate } from '../structure/index';
import { townBuilding } from '../structure/gen/house';
import { structureEntity } from '../structure/entity';
import { makeEntity, type SpriteResolver } from '../engine/make-entity';
import { Engine } from '../engine/index';
import { getFigure } from '../figure/items';
import { PLACES, type PlaceId, type Zone } from './places';
import { assignVenues, townItem, type Tag, type TownItem, type TownWord } from './items';
import { HOUSE_COLORS, planHouse, planVenue, type VenuePlan } from './venues';

export interface TownLot {
  x: number;
  z: number;
  w: number;
  d: number;
  yaw: number;
  title: string;
  zone: Zone;
  /** A house, backyard or a building on its own plot: drawn on the map but left out of its directory. */
  minor?: boolean;
}

/** What the standing maps draw. */
export interface TownMap {
  half: number;
  lots: TownLot[];
  streets: PathSpec[];
  plaza: { x: number; z: number; r: number };
  sea: { z: number };
}

// streets are a lane each way (about 5 m of road between narrow pavements), avenues a little wider; lots stand
// close side by side like a real street of shops
const STREET = 8.5;
const AVENUE = 11;
const LOT_GAP = 1.8;
const ROOM_PLACES: PlaceId[] = ['kitchen', 'living_room', 'bedroom', 'nursery', 'bathroom', 'laundry_garage'];
// north to south: the wilds and farms, the works and the airport, downtown with its parks, then the houses beside
// the harbour on the sea front
const BANDS: Zone[][] = [['wild', 'farmland', 'fantasy'], ['industry', 'transport'], ['downtown', 'parkland'], ['residential', 'waterfront']];
const PLAZA = 30;
/** Everyday people who walk the streets on top of the ones that work there. */
const WALKERS = ['man', 'woman', 'boy', 'girl', 'old man', 'old woman', 'teenager', 'tourist', 'jogger', 'businessman', 'student', 'grandmother', 'grandfather', 'mother', 'father', 'shopper'];

const mulberry = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface Region {
  zone: Zone;
  plans: VenuePlan[];
  /** Laid out: each plan's centre and yaw in the region's frame (origin top-left), and the region's size. */
  at: Array<{ plan: VenuePlan; x: number; z: number; yaw: number }>;
  streets: PathSpec[];
  w: number;
  d: number;
  /** Its last row faces a street along its south edge (else a strip of pavement). */
  southStreet: boolean;
}

/**
 * Rows of venues along streets: one row faces south onto a street, the next faces north onto the same street,
 * then a gap, then the next pair. `spacer` keeps an empty space in the middle of the first row (for the plaza).
 */
function layoutRegion(zone: Zone, plans: VenuePlan[], spacer = 0, boulevard = 0, wantWidth = 0): Region {
  const area = plans.reduce((s, p) => s + (p.w + LOT_GAP) * (p.d + STREET / 2 + 1), 0) + spacer * spacer;
  const target = wantWidth || Math.max(50, Math.min(360, Math.sqrt(area)));
  const widest = Math.max(0, ...plans.map((p) => p.w + LOT_GAP));
  // with a gap up the middle (the boulevard, the plaza) each side must take the widest plan
  let width = Math.max(target, boulevard || spacer ? widest * 2 + Math.max(boulevard, spacer) + 3 : widest + 2);
  type Row = { left: VenuePlan[]; right: VenuePlan[]; gap: number; back: Map<VenuePlan, VenuePlan> };
  // rows of plans either side of the gap, each side only as full as it has room for; what does not fit starts
  // the next row
  const fill = (list: VenuePlan[], gap: number): Row[] => {
    const cap = gap ? (width - gap) / 2 - 1.5 : width - 1.5;
    const out: Row[] = [];
    let cur: Row = { left: [], right: [], gap, back: new Map() };
    let lw = 0, rw = 0;
    for (const p of list) {
      const need = p.w + LOT_GAP;
      if (lw + need <= cap || (!cur.left.length && !cur.right.length)) {
        cur.left.push(p);
        lw += need;
      } else if (gap && rw + need <= cap) {
        cur.right.push(p);
        rw += need;
      } else {
        out.push(cur);
        cur = { left: [p], right: [], gap, back: new Map() };
        lw = need;
        rw = 0;
      }
    }
    if (cur.left.length || cur.right.length) out.push(cur);
    return out;
  };
  // big ones first so rows come out even; the last row (the smallest things) faces the plaza across its gap
  const sorted = [...plans].sort((a, b) => b.d - a.d || b.w - a.w || a.key.localeCompare(b.key));
  let rows = fill(sorted, boulevard);
  if (spacer && rows.length) {
    const last = rows.pop()!;
    rows.push(...fill([...last.left, ...last.right], spacer));
  }
  // the first row's lots have their backs to the avenue north of the district, so a smaller lot can stand behind
  // one of them facing that avenue: the smallest lots of the later rows move up into those spaces, beside the
  // big ones, where they would have left the deep first row half empty
  if (!boulevard && !spacer && rows.length) {
    const first = rows[0];
    const depth = Math.max(...first.left.map((p) => p.d));
    for (let r = rows.length - 1; r >= 1; r--) {
      for (const p of [...rows[r].left].reverse()) {
        let best: VenuePlan | null = null;
        for (const f of first.left) {
          if (first.back.has(f) || f.w + 0.01 < p.w || f.d + LOT_GAP + p.d > depth) continue;
          if (!best || f.w - p.w < best.w - p.w) best = f;
        }
        if (!best) continue;
        first.back.set(best, p);
        rows[r].left.splice(rows[r].left.indexOf(p), 1);
      }
    }
    rows = rows.filter((row) => row.left.length || row.right.length);
    // and the district is only as wide as its widest row
    const used = Math.max(...rows.map((row) => row.left.reduce((s, p) => s + p.w + LOT_GAP, 0))) + 1.5;
    width = Math.max(24, Math.min(width, used));
  }
  const at: Region['at'] = [];
  const streets: PathSpec[] = [];
  // rows top to bottom, pairs facing each other across a street
  let z = 0;
  let boulevardEnd = 0;
  rows.forEach((row, i) => {
    const facesSouth = i % 2 === 0;
    const plazaRow = i === rows.length - 1 && spacer > 0;
    if (!plazaRow) boulevardEnd = z;
    // the plaza row is at least as deep as the plaza, so the plaza never reaches the row behind
    const depth = Math.max(...[...row.left, ...row.right].map((p) => p.d), plazaRow ? spacer : 0);
    const place = (p: VenuePlan, x: number) => {
      const cz = facesSouth ? z + depth - p.d / 2 : z + p.d / 2;
      at.push({ plan: p, x: x + p.w / 2, z: cz, yaw: facesSouth ? 0 : 180 });
      // a lot standing behind this one, facing the other way
      const b = row.back.get(p);
      if (b) at.push({ plan: b, x: x + p.w / 2, z: facesSouth ? z + b.d / 2 : z + depth - b.d / 2, yaw: facesSouth ? 180 : 0 });
    };
    if (row.gap) {
      // the left side ends at the gap, the right side starts after it
      let x = width / 2 - row.gap / 2 - row.left.reduce((s, p) => s + p.w + LOT_GAP, 0) + LOT_GAP / 2;
      for (const p of row.left) {
        place(p, x);
        x += p.w + LOT_GAP;
      }
      x = width / 2 + row.gap / 2 + LOT_GAP / 2;
      for (const p of row.right) {
        place(p, x);
        x += p.w + LOT_GAP;
      }
    } else {
      let x = (width - row.left.reduce((s, p) => s + p.w + LOT_GAP, 0) + LOT_GAP) / 2;
      for (const p of row.left) {
        place(p, x);
        x += p.w + LOT_GAP;
      }
    }
    z += depth;
    if (!plazaRow) boulevardEnd = z;
    if (facesSouth) {
      const sz = z + STREET / 2;
      // the plaza row's street stops either side of the plaza
      // each street runs on to the middle of the avenues either side, so it meets them
      if (plazaRow) for (const [a, b] of [[-AVENUE / 2, width / 2 - spacer / 2], [width / 2 + spacer / 2, width + AVENUE / 2]]) streets.push({ pts: [[a, sz], [b, sz]], width: STREET - 3.2 });
      else streets.push({ pts: [[-AVENUE / 2, sz], [width + AVENUE / 2, sz]], width: STREET - 3.2 });
      z += STREET;
    } else z += 2;
    if (!plazaRow) boulevardEnd = z;
  });
  // the boulevard runs up the middle as far as the plaza
  if (boulevard) streets.push({ pts: [[width / 2, -AVENUE / 2], [width / 2, spacer ? boulevardEnd : z]], width: boulevard - 3.2 });
  return { zone, plans, at, streets, w: width, d: Math.max(20, z), southStreet: rows.length > 0 && (rows.length - 1) % 2 === 0 && z >= 20 };
}

/** A building standing on a plot of its own (a bank's facade beside the bank, a skyscraper downtown). */
function plotPlan(it: TownItem): VenuePlan {
  const w = it.fx + 3, d = it.fz + 4;
  return { key: `plot:${it.word}`, place: it.venue, title: it.word.replace(/\b\w/g, (c) => c.toUpperCase()), w, d, shell: null, fittings: null, placed: [{ item: it, x: 0, y: 0, z: 0, yaw: 0 }], surfaces: [{ x: 0, z: 0, hw: w / 2, hd: d / 2, color: '#a6cf7a' }], afloat: [] };
}

/** A sign post with arrow boards pointing to places: `to` are world positions and names. */
function waysign(decals: Parts['decals'], to: Array<{ title: string; x: number; z: number; dist: number }>, here: { x: number; z: number }): ReturnType<Parts['finish']> {
  const b = new Parts(decals);
  b.box(0, 0, 0, 0.16, 3.4, 0.16, 'plank', '#5a3a22');
  b.box(0, 3.4, 0, 0.3, 0.2, 0.3, 'plank', '#3f2a1a');
  to.slice(0, 4).forEach((t, i) => {
    const dx = t.x - here.x, dz = t.z - here.z;
    // the board's long side points at the place: x of the part turned by rot
    const rot = (Math.atan2(-dz, dx) * 180) / Math.PI;
    const w = Math.min(3.2, 1.2 + t.title.length * 0.11);
    const r = (rot * Math.PI) / 180;
    const cx = (Math.cos(r) * (w / 2 + 0.1)), cz = (-Math.sin(r) * (w / 2 + 0.1));
    const y = 2.9 - i * 0.48;
    b.box(cx, y, cz, w, 0.36, 0.06, 'plank', i % 2 ? '#f2e6cf' : '#fff3d6', { rot });
    const label = `${t.title.toUpperCase().slice(0, 22)}  ${Math.round(t.dist / 10) * 10} M`;
    // text on both faces: the arrow points along the board, so it reads right on the face whose right is the tip
    const nx = Math.sin(r), nz = Math.cos(r);
    b.sign(`${label} →`, cx + nx * 0.04, y + 0.06, cz + nz * 0.04, 0.24, rot, '#fff3c4');
    b.sign(`← ${label}`, cx - nx * 0.04, y + 0.06, cz - nz * 0.04, 0.24, rot + 180, '#fff3c4');
  });
  return b.finish('waysign', { to: to.map((t) => t.title).join(', ') });
}

/** A standing map of the town on two legs, with "you are here" marked where it stands (drawn by the client). */
function mapBoard(decals: Parts['decals'], x: number, z: number, yaw: number): ReturnType<Parts['finish']> {
  const b = new Parts(decals);
  for (const s of [-1, 1]) b.box(s * 1.7, 0, 0, 0.14, 3.0, 0.14, 'metal', '#2f3d52');
  b.box(0, 0.6, 0, 3.6, 2.4, 0.12, 'metal', '#2f3d52');
  b.decal(0, 0.68, 0.07, { file: null, w: 800, h: 520 }, 3.4, 2.24, 0, { text: `@map:${Math.round(x)},${Math.round(z)},${Math.round(yaw)}`, color: '#ffffff' });
  b.decal(0, 0.68, -0.07, { file: null, w: 800, h: 520 }, 3.4, 2.24, 180, { text: `@map:${Math.round(x)},${Math.round(z)},${Math.round(yaw + 180)}`, color: '#ffffff' });
  b.sign('YOU ARE HERE', 0, 3.08, 0.07, 0.22, 0, '#fff3c4');
  return b.finish('citymap', {});
}

export function townWorld(words: TownWord[], tags: Record<string, Tag>, resolve: SpriteResolver, decals: DecalResolver, now = 0): World & { town: TownMap } {
  const rng = mulberry(20261113);
  // 1. every word as an item with its venue and spot
  const items = words.map((w) => townItem(w, tags[w.word]));
  const streetItems = items.filter((it) => it.venue === 'street' && it.spot !== 'building');
  const skyItems = items.filter((it) => it.venue === 'sky');
  const roomItems = items.filter((it) => ROOM_PLACES.includes(it.venue) && it.spot !== 'building');
  // a shed or a tree house stays in its backyard
  const yardItems = items.filter((it) => it.venue === 'backyard');
  // whole buildings (a barn, a bank, a lighthouse) never go inside a shop, hall or house: they stand on plots of
  // their own in the zone of the place they belong to; in outdoor venues (a farm's barn) they stay put
  const indoor = (p: PlaceId) => ['shop', 'hall', 'house'].includes(PLACES[p].kind) || p === 'street';
  const plots = items.filter((it) => it.spot === 'building' && indoor(it.venue));
  const venueItems = items.filter((it) => !plots.includes(it) && it.venue !== 'street' && it.venue !== 'sky' && it.venue !== 'backyard' && !ROOM_PLACES.includes(it.venue));
  const venues = assignVenues(venueItems);

  // 2. a plan per venue
  const byZone = new Map<Zone, VenuePlan[]>();
  const addPlan = (zone: Zone, p: VenuePlan) => byZone.set(zone, [...(byZone.get(zone) ?? []), p]);
  for (const [key, v] of [...venues].sort((a, b) => a[0].localeCompare(b[0]))) {
    const plan = planVenue(key, v.place, v.items, decals, rng);
    if (key.includes('#')) plan.title = `${plan.title} ${key.split('#')[1]}`;
    addPlan(PLACES[v.place].zone, plan);
  }
  for (const it of plots) {
    const zone = it.venue === 'street' ? 'downtown' : PLACES[it.venue].zone;
    addPlan(zone === 'sky' ? 'downtown' : zone, plotPlan(it));
  }
  // houses: rooms shared out so each house has two or three rooms and about 30 things; each house a backyard
  const byRoom = new Map<PlaceId, TownItem[]>();
  for (const it of roomItems) byRoom.set(it.venue, [...(byRoom.get(it.venue) ?? []), it]);
  const roomChunks: Array<{ place: PlaceId; items: TownItem[] }> = [];
  for (const [place, list] of [...byRoom].sort((a, b) => a[0].localeCompare(b[0]))) {
    const n = Math.max(1, Math.ceil(list.length / 14));
    for (let i = 0; i < n; i++) roomChunks.push({ place, items: list.filter((_, k) => k % n === i) });
  }
  const houseCount = Math.max(1, Math.ceil(roomChunks.length / 3));
  const houses: Array<Array<{ place: PlaceId; items: TownItem[] }>> = Array.from({ length: houseCount }, () => []);
  // deal rooms round so each house gets a mix (a kitchen, a bedroom, a bathroom...)
  roomChunks.forEach((r, i) => houses[i % houseCount].push(r));
  houses.forEach((rooms, i) => {
    if (!rooms.length) return;
    addPlan('residential', planHouse(`house#${i + 1}`, rooms, decals, HOUSE_COLORS[i % HOUSE_COLORS.length]));
  });
  const yards = Math.max(1, Math.ceil(yardItems.length / 8));
  for (let i = 0; i < yards; i++) {
    const list = yardItems.filter((_, k) => k % yards === i);
    if (!list.length) continue;
    const p = planVenue(`backyard#${i + 1}`, 'backyard', list, decals, rng);
    p.title = 'Backyard';
    addPlan('residential', p);
  }

  // 3. regions, bands and the plaza between downtown and the waterfront
  const regions = new Map<Zone, Region>();
  // every district's width is its share of its band, by area, with the town about square: so the districts of a
  // band come out about as deep as each other, with no land left over beside the shallow ones
  const plansOf = (zone: Zone) => (zone === 'downtown' ? [...(byZone.get('downtown') ?? []), ...(byZone.get('civic') ?? [])] : (byZone.get(zone) ?? []));
  const areaOf = (zone: Zone) => plansOf(zone).reduce((s, p) => s + (p.w + LOT_GAP) * (p.d + STREET / 2 + 1), 0) + (zone === 'downtown' ? PLAZA * PLAZA : 0);
  const kept = BANDS.map((band) => band.filter((zone) => plansOf(zone).length || zone === 'downtown' || zone === 'waterfront'));
  const townW = Math.sqrt(kept.flat().reduce((s, z) => s + areaOf(z), 0) * 1.25);
  for (const band of kept) {
    const bandArea = band.reduce((s, z) => s + areaOf(z), 0) || 1;
    for (const zone of band) {
      const want = Math.max(40, (townW * areaOf(zone)) / bandArea);
      regions.set(zone, layoutRegion(zone, plansOf(zone), zone === 'downtown' ? PLAZA : 0, zone === 'downtown' ? 9 : 0, want));
    }
  }
  // place bands north to south; within a band, regions west to east, the band centred on the downtown column
  const placed: Array<{ region: Region; ox: number; oz: number }> = [];
  const bandSpan: Array<[number, number]> = [];
  const bandsLaid: Array<{ zones: Region[]; d: number }> = BANDS.map((b) => {
    const zones = b.map((z) => regions.get(z)).filter((r): r is Region => !!r);
    return { zones, d: Math.max(0, ...zones.map((r) => r.d)) };
  }).filter((b) => b.zones.length);
  const totalD = bandsLaid.reduce((s, b) => s + b.d, 0) + AVENUE * (bandsLaid.length - 1);
  let oz = -totalD / 2;
  const avenues: PathSpec[] = [];
  let plazaZ = 0;
  let minX = 0, maxX = 0;
  for (const band of bandsLaid) {
    const widths = band.zones.map((r) => r.w);
    const total = widths.reduce((s, w) => s + w, 0) + AVENUE * (band.zones.length - 1);
    // centre the band on downtown when it has downtown, else on its own middle
    const di = band.zones.findIndex((r) => r.zone === 'downtown');
    let ox = di >= 0 ? -(widths.slice(0, di).reduce((s, w) => s + w, 0) + AVENUE * di) - widths[di] / 2 : -total / 2;
    // the west edge of the band has a road too
    avenues.push({ pts: [[ox - AVENUE / 2, oz - AVENUE / 2], [ox - AVENUE / 2, oz + band.d + AVENUE / 2]], width: AVENUE - 3.2 });
    for (const r of band.zones) {
      // a district shorter than its band sits against the avenue north of it (the lots at the back of its first row
      // face that avenue); downtown and the waterfront sit on the south edge, by the plaza and the sea
      placed.push({ region: r, ox, oz: r.zone === 'downtown' || r.zone === 'waterfront' ? oz + band.d - r.d : oz });
      minX = Math.min(minX, ox);
      maxX = Math.max(maxX, ox + r.w);
      ox += r.w + AVENUE;
      avenues.push({ pts: [[ox - AVENUE / 2, oz - AVENUE / 2], [ox - AVENUE / 2, oz + band.d + AVENUE / 2]], width: AVENUE - 3.2 });
    }
    bandSpan.push([placed[placed.length - band.zones.length].ox, ox - AVENUE]);
    if (band.zones.some((r) => r.zone === 'downtown')) plazaZ = oz + band.d + AVENUE / 2;
    oz += band.d + AVENUE;
  }
  // an avenue along the south of each band, as long as that band and the next one need
  let bz = -totalD / 2;
  bandsLaid.forEach((band, i) => {
    bz += band.d + AVENUE;
    const [a0, a1] = bandSpan[i];
    const [b0, b1] = bandSpan[i + 1] ?? bandSpan[i];
    avenues.push({ pts: [[Math.min(a0, b0) - AVENUE, bz - AVENUE / 2], [Math.max(a1, b1) + AVENUE, bz - AVENUE / 2]], width: AVENUE - 3.2 });
  });
  // and one along the north edge
  avenues.push({ pts: [[bandSpan[0][0] - AVENUE, -totalD / 2 - AVENUE / 2], [bandSpan[0][1] + AVENUE, -totalD / 2 - AVENUE / 2]], width: AVENUE - 3.2 });
  const southEdge = oz - AVENUE;
  // the plaza sits on the avenue south of downtown, centred on x = 0
  // north of the avenue along downtown's south edge (and its pavement), not half across it
  const plaza = { x: 0, z: plazaZ - AVENUE / 2 - PLAZA / 2 + 2, r: PLAZA / 2 - 2 };
  const half = Math.ceil(Math.max(Math.abs(minX), Math.abs(maxX), totalD / 2) + 30);
  for (const a of avenues) for (const p of a.pts) p[0] = Math.max(-half + 10, Math.min(half - 10, p[0]));

  // 4. the ground: gentle rolling hills that die away toward the sea front, every lot and the plaza on a level pad
  // at the height of the hill under it, and the streets riding over the hills on smooth grades
  const seaZ = southEdge + AVENUE + 6;
  const terrain: TerrainSpec = {
    seed: 11,
    size: Math.ceil(half + 60),
    // most of the town stands on level pads, so a coarse grid does (a fine one would be half a million vertices)
    step: 3,
    waterLevel: -0.6,
    hillAmp: 5,
    hillScale: 90,
    rim: 8,
    rimFrom: half + 10,
    hillFade: { z: seaZ - 6, width: 90 },
    pads: [],
    roads: [],
    rivers: [],
    ponds: [],
    paths: [],
  };
  const hillAt = (x: number, z: number) => Math.round(hillHeight(terrain, x, z) * 10) / 10;
  const padOf = new Map<VenuePlan, number>();
  const pads: PadSpec[] = terrain.pads;
  const streets: PathSpec[] = [...avenues];
  // each district is one level terrace at the height of the hill under its middle (lots side by side never step
  // up or down against each other, and its own streets are level too); the avenues between take up the slopes
  const levelOf = new Map<PathSpec, number>();
  let plazaH: number | null = null;
  for (const { region, ox, oz: rz } of placed) {
    const h = hillAt(ox + region.w / 2, rz + region.d / 2);
    if (region.zone === 'downtown') plazaH = h;
    for (const s of region.streets) {
      const st: PathSpec = { pts: s.pts.map(([x, z]) => [x + ox, z + rz] as [number, number]), width: s.width };
      streets.push(st);
      levelOf.set(st, h);
    }
    for (const { plan, x, z, yaw } of region.at) {
      padOf.set(plan, h);
      pads.push({ x: x + ox, z: z + rz, hw: plan.w / 2 + 0.8, hd: plan.d / 2 + 0.8, rot: yaw, h, blend: 7 });
    }
  }
  plazaH ??= hillAt(plaza.x, plaza.z);
  // (the town paints its own paved plaza, so this pad only levels the ground)
  pads.push({ x: plaza.x, z: plaza.z, r: plaza.r + 1.5, h: plazaH, blend: 6, bare: true });
  const lotPads = pads.slice();
  /** An avenue's height beside the terraces near it (their mean, nearer ones counting more), else the hill's. */
  const besideTerraces = (x: number, z: number): number => {
    let s = 0, wsum = 0;
    for (const p of lotPads) {
      const d = p.r !== undefined ? Math.max(0, Math.hypot(x - p.x, z - p.z) - p.r) : Math.hypot(Math.max(0, Math.abs(x - p.x) - (p.hw ?? 0)), Math.max(0, Math.abs(z - p.z) - (p.hd ?? 0)));
      if (d > 14) continue;
      const w = 1 / (d + 1);
      s += w * p.h;
      wsum += w;
    }
    return wsum ? s / wsum : hillAt(x, z);
  };
  // streets as roads: points every 6 m; a district's own streets at its level, the avenues beside the terraces
  // they pass (or over the hills where there are none), smoothed into easy grades
  for (const st of streets) {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i + 1 < st.pts.length; i++) {
      const [ax, az] = st.pts[i];
      const [bx, bz] = st.pts[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 6));
      for (let k = 0; k < n; k++) pts.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n]);
    }
    pts.push(st.pts[st.pts.length - 1]);
    const level = levelOf.get(st);
    const raw = pts.map(([x, z]) => level ?? besideTerraces(x, z));
    const road: RoadSpec = { width: st.width + 2.4, bare: true, pts: pts.map(([x, z], i) => {
      let s = 0, c = 0;
      for (let k = Math.max(0, i - 4); k <= Math.min(raw.length - 1, i + 4); k++) (s += raw[k]), c++;
      return [x, z, Math.round((s / c) * 100) / 100] as [number, number, number];
    }) };
    terrain.roads.push(road);
  }
  /** The ground at a spot, as the game will have it (its grid, so a thing on a slope neither floats nor sinks):
   *  for things on the pavements, the plaza, the junctions. Made on first use, once the sea is in. */
  let field: TerrainField | null = null;
  const groundAt = (x: number, z: number) => Math.round((field ??= new TerrainField(terrain)).height(x, z) * 100) / 100;

  // 5. entities
  const entities: Entity[] = [];
  const surfaces: SurfaceSpec[] = [];
  const lots: TownLot[] = [];
  let n = 0;
  const id = (p: string) => `${p}_${n++}`;
  const toWorld = (X: number, Z: number, yaw: number, x: number, z: number): [number, number] => {
    const r = (yaw * Math.PI) / 180;
    return [X + x * Math.cos(r) + z * Math.sin(r), Z - x * Math.sin(r) + z * Math.cos(r)];
  };
  const thing = (it: TownItem, x: number, y: number, z: number, yaw: number, pre = 'a'): Entity => {
    const e = makeEntity({ id: id(pre), word: it.word, kind: it.kind, heightM: it.fig ? it.fig.heightM : it.h, pos: [Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(z * 100) / 100] }, resolve, now);
    e.heightM = Math.round((it.fig ? it.fig.heightM : it.h / it.scale) * 1000) / 1000;
    e.scale = Math.round(it.scale * 1000) / 1000;
    e.yaw = Math.round(yaw);
    e.state = { stay: true };
    entities.push(e);
    return e;
  };
  const afloat: Array<{ items: TownItem[]; x: number }> = [];
  for (const { region, ox, oz: rz } of placed) {
    for (const { plan, x, z, yaw } of region.at) {
      const X = x + ox, Z = z + rz;
      const lotH = padOf.get(plan) ?? 0;
      lots.push({ x: Math.round(X), z: Math.round(Z), w: Math.round(plan.w), d: Math.round(plan.d), yaw, title: plan.title, zone: region.zone, ...(plan.key.startsWith('plot:') || plan.title === 'House' || plan.title === 'Backyard' ? { minor: true } : {}) });
      if (plan.shell) entities.push(structureEntity(id('bldg'), plan.title.toLowerCase(), townBuilding(plan.shell, decals), [X, lotH, Z], yaw, now, plan.title.toLowerCase()));
      if (plan.fittings) entities.push(structureEntity(id('fit'), 'fittings', plan.fittings, [X, lotH, Z], yaw, now, 'fittings'));
      for (const sf of plan.surfaces) {
        const [sx, sz] = toWorld(X, Z, yaw, sf.x, sf.z);
        surfaces.push({ x: sx, z: sz, hw: sf.hw, hd: sf.hd, rot: yaw, color: sf.color, ...(sf.edge ? { edge: sf.edge } : {}), ...(sf.marks ? { marks: sf.marks } : {}) });
      }
      for (const p of plan.placed) {
        const [wx, wz] = toWorld(X, Z, yaw, p.x, p.z);
        thing(p.item, wx, lotH + p.y, wz, yaw + p.yaw);
      }
      if (plan.afloat.length) afloat.push({ items: plan.afloat, x: X });
    }
  }

  // 5. the sea south of the waterfront (past its avenue and a strip of shore), with boats moored in rows and big
  // swimmers offshore
  let seaFar = seaZ + 120;
  // each venue's boats sit in front of it, groups side by side along the shore (never on top of each other): a
  // trunk pier from the shore down the group's west side, a dock across the head of each row, and a finger pier
  // beside each boat
  const plank = (len: number, alongZ: boolean): Structure => {
    const pier = new Parts(decals);
    pier.box(0, -0.2, 0, alongZ ? 2.2 : len, 0.35, alongZ ? len : 2.2, 'plank', '#a0784e');
    for (let k = 0; k * 6 < len; k++) for (const sd of [-1, 1]) pier.box(alongZ ? sd * 1.0 : -len / 2 + k * 6 + 1, -2.2, alongZ ? -len / 2 + k * 6 + 1 : sd * 1.0, 0.25, 2.2, 0.25, 'plank', '#6b4a2b');
    return pier.finish('pier', {});
  };
  const ROW = 180;
  let cursor = -Infinity;
  for (const group of [...afloat].sort((p, q) => p.x - q.x)) {
    const startX = Math.max(group.x - ROW / 2, cursor);
    let x = 0, rowZ = seaZ + 8, rowDepth = 0, widest = 0;
    const boats = group.items.filter((it) => !(it.fig?.rig === 'fish' || it.kind === 'animal')).sort((a, b) => b.fz - a.fz);
    const swimmers = group.items.filter((it) => it.fig?.rig === 'fish' || it.kind === 'animal');
    const dock = (z: number, w: number) => entities.push(structureEntity(id('pier'), 'pier', plank(w, false), [startX - 2 + w / 2, 0, z], 0, now, 'pier'));
    let rowW = 0;
    for (const it of boats) {
      const along = it.fx + 6;
      if (x + along > ROW && x > 0) {
        dock(rowZ - 1, rowW + 2);
        rowZ += rowDepth + 12;
        x = 0;
        rowDepth = 0;
      }
      const bx = startX + x + along / 2;
      // a finger pier from the row's dock out past the boat, in the gap beside it
      const pl = it.fz + 5;
      entities.push(structureEntity(id('pier'), 'pier', plank(pl, true), [bx - it.fx / 2 - 1.8, 0, rowZ - 1 + pl / 2], 0, now, 'pier'));
      const e = thing(it, bx, -0.75, rowZ + it.fz / 2 + 2, 0);
      e.state.afloat = true;
      seaFar = Math.max(seaFar, rowZ + it.fz + 2);
      x += along;
      rowW = Math.max(rowW, x);
      widest = Math.max(widest, x);
      rowDepth = Math.max(rowDepth, it.fz);
    }
    if (boats.length) {
      dock(rowZ - 1, rowW + 2);
      // the trunk pier from the shore to the last row's dock
      const tl = rowZ - 1 - seaZ + 2;
      entities.push(structureEntity(id('pier'), 'pier', plank(tl, true), [startX - 2, 0, seaZ - 1 + tl / 2], 0, now, 'pier'));
    }
    let sx = 0;
    const swimZ = rowZ + rowDepth + 18;
    for (const it of swimmers) {
      const e = thing(it, startX + sx + it.fx / 2, -0.6 - it.h * 0.45, swimZ + it.fz / 2, 90);
      e.state.afloat = true;
      seaFar = Math.max(seaFar, swimZ + it.fz);
      sx += it.fx + 10;
    }
    cursor = startX + Math.max(widest, sx, 40) + 16;
  }

  // the land goes on past the sea's far shore: its final size, set now (the hills settle toward the edge, so the
  // ground under anything placed from here on depends on it)
  const size = Math.ceil(Math.max(half + 60, seaFar + 70));
  terrain.size = size;
  // the sea reaches past the farthest boat
  const ponds: TerrainSpec['ponds'] = [{ x: 0, z: (seaZ + seaFar + 24) / 2, rx: half + 40, rz: (seaFar + 24 - seaZ) / 2, rot: 0, depth: 3 }];
  terrain.ponds = ponds;

  /** How far a spot is from a segment of a street's centre line. */
  const segDist = (x: number, z: number, [ax, az]: number[], [bx, bz]: number[]) => {
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    return Math.hypot(x - ax - dx * t, z - az - dz * t);
  };
  // 6. street things along the avenues: furniture on the pavement, vehicles at the kerb, people walking
  const kerb: Array<{ x: number; z: number; yaw: number }> = [];
  for (const s of avenues) {
    const [[x0, z0], [x1, z1]] = s.pts as Array<[number, number]>;
    const len = Math.hypot(x1 - x0, z1 - z0);
    const ux = (x1 - x0) / len, uz = (z1 - z0) / len;
    for (let t = 14; t < len - 14; t += 7)
      for (const side of [-1, 1]) {
        const x = x0 + ux * t - uz * side * (s.width / 2 + 1.4), z = z0 + uz * t + ux * side * (s.width / 2 + 1.4);
        // not in the mouth of a side street: a van parked there sticks into the cars turning in and out
        if (streets.some((o) => o !== s && o.pts.some((_, k) => k > 0 && segDist(x, z, o.pts[k - 1], o.pts[k]) < o.width / 2 + 7))) continue;
        kerb.push({ x, z, yaw: (Math.atan2(ux, uz) * 180) / Math.PI + (side > 0 ? 90 : -90) });
      }
  }
  // keep clear of the plaza
  const free = kerb.filter((k) => Math.hypot(k.x - plaza.x, k.z - plaza.z) > plaza.r + 4);
  const stride = Math.max(1, Math.floor(free.length / Math.max(1, streetItems.length + 1)));
  streetItems.forEach((it, i) => {
    const k = free[(i * stride + Math.floor(stride / 2)) % free.length];
    if (!k) return;
    const vehicle = it.spot === 'parked';
    const big = Math.max(it.fx, it.fz);
    // vehicles park in the road along the kerb, their long side along the road; the rest stand on the pavement.
    // k.yaw faces the road: a thing at that yaw has its footprint's x along the road and its z across it
    const along = it.fx >= it.fz;
    const yaw = vehicle ? (along ? k.yaw : k.yaw + 90) : k.yaw;
    // anything else big (an awning, a skip) steps back from the kerb so it stays off the road
    // (a vehicle hugs the kerb: its side is a hand's width in from the road's edge, 1.4 m in from the spot)
    const back = vehicle ? 1.7 + (along ? it.fz : it.fx) / 2 : big > 2 ? -(big / 2 - 1) : 0;
    const r = (k.yaw * Math.PI) / 180;
    const sx = k.x + Math.sin(r) * back, sz = k.z + Math.cos(r) * back;
    const e = thing(it, sx, groundAt(sx, sz), sz, yaw, 'st');
    if (it.spot === 'person') e.state.wander = true;
  });
  // extra people out and about
  const walkers = WALKERS.filter((w) => getFigure(w));
  for (let i = 0; i < 48 && walkers.length; i++) {
    const k = free[(i * 37 + 11) % free.length];
    if (!k) break;
    const word = walkers[i % walkers.length];
    const f = getFigure(word)!;
    const px = k.x + (rng() - 0.5) * 2, pz = k.z + (rng() - 0.5) * 2;
    const e = makeEntity({ id: id('ped'), word, kind: 'human', heightM: f.heightM, pos: [px, groundAt(px, pz), pz] }, resolve, now);
    e.yaw = Math.round(k.yaw + 90 * (rng() < 0.5 ? 1 : -1));
    e.state = { stay: true, wander: true };
    entities.push(e);
  }

  // 7. the sky: clouds, balloons, the moon and friends float over the middle of town
  skyItems.forEach((it, i) => {
    const a = i * 2.39996;
    const r = 30 + Math.sqrt(i) * 22;
    const kx = Math.cos(a) * r, kz = plaza.z - 60 + Math.sin(a) * r * 0.8;
    thing(it, kx, groundAt(kx, kz) + 22 + (i % 5) * 5, kz, Math.round(rng() * 360), 'sky');
  });

  // 8. the plaza: fountain, benches, lamps, the town's name, a map and a signpost
  surfaces.push({ x: plaza.x, z: plaza.z, hw: plaza.r, hd: plaza.r, color: '#d9caa6', edge: '#8e8a82', marks: 'tiles' });
  const fountain = generate('fountain', { r: 4, tiers: 2 }, 3, decals);
  if (fountain) entities.push(structureEntity('plaza_fountain', 'fountain', fountain, [plaza.x, plazaH, plaza.z], 0, now, 'fountain'));
  for (const [dx, dz, yaw] of [[-9, 6, 90], [9, 6, -90], [-9, -6, 90], [9, -6, -90]] as Array<[number, number, number]>) {
    const bench = generate('bench', {}, 5, decals);
    if (bench) entities.push(structureEntity(id('bench'), 'bench', bench, [plaza.x + dx, groundAt(plaza.x + dx, plaza.z + dz), plaza.z + dz], yaw, now, 'bench'));
  }
  for (const [dx, dz] of [[-plaza.r + 2, -plaza.r + 2], [plaza.r - 2, -plaza.r + 2], [-plaza.r + 2, plaza.r - 2], [plaza.r - 2, plaza.r - 2]]) {
    const lamp = generate('lamppost', {}, 5, decals);
    if (lamp) entities.push(structureEntity(id('lamp'), 'lamppost', lamp, [plaza.x + dx, groundAt(plaza.x + dx, plaza.z + dz), plaza.z + dz], 0, now, 'lamppost'));
  }
  const name = generate('signboard', { text: 'WELCOME TO EVERYTOWN' }, 1, decals);
  if (name) entities.push(structureEntity('plaza_sign', 'sign', name, [plaza.x, groundAt(plaza.x, plaza.z + plaza.r - 4), plaza.z + plaza.r - 4], 0, now, 'welcome to everytown'));

  // 9. signposts at junctions, maps at the plaza and at each zone's way in
  const venuesSeen = lots.filter((l) => l.title !== 'House' && l.title !== 'Backyard');
  const junctions: Array<{ x: number; z: number }> = [];
  for (const a of avenues) for (const b2 of avenues) {
    const [[ax0, az0], [ax1, az1]] = a.pts as Array<[number, number]>;
    const [[bx0, bz0], [bx1, bz1]] = b2.pts as Array<[number, number]>;
    if (ax0 === ax1 && bz0 === bz1) {
      const x = ax0, z = bz0;
      // on the corner of the pavements (between the road's edge and the lots, which start at the kerb)
      if (z >= Math.min(az0, az1) && z <= Math.max(az0, az1) && x >= Math.min(bx0, bx1) && x <= Math.max(bx0, bx1)) junctions.push({ x: x + AVENUE / 2 - 0.75, z: z + AVENUE / 2 - 0.75 });
    }
  }
  junctions.push({ x: plaza.x + 6, z: plaza.z - plaza.r + 3 });
  const pointTo = (here: { x: number; z: number }) => {
    const dist = (l: TownLot) => Math.hypot(l.x - here.x, l.z - here.z);
    const near = venuesSeen.filter((l) => dist(l) > 20).sort((a, b) => dist(a) - dist(b));
    // two nearby places, and two farther ones in other directions
    const picks: TownLot[] = near.slice(0, 2);
    for (const l of near.slice(2).reverse()) {
      if (picks.length >= 4) break;
      const ang = Math.atan2(l.z - here.z, l.x - here.x);
      if (picks.every((p) => Math.abs(Math.atan2(p.z - here.z, p.x - here.x) - ang) > 0.9) && !picks.some((p) => p.title === l.title)) picks.push(l);
    }
    return picks.map((l) => ({ title: l.title, x: l.x, z: l.z, dist: dist(l) }));
  };
  for (const j of junctions) {
    const s = waysign(decals, pointTo(j), j);
    entities.push(structureEntity(id('signpost'), 'signpost', s, [j.x, groundAt(j.x, j.z), j.z], 0, now, 'signpost'));
  }
  // the plaza's map stands on the plaza (its south edge is the avenue's middle), the districts' inside their edge
  const mapsAt: Array<{ x: number; z: number; yaw: number }> = [{ x: plaza.x - 8, z: plaza.z + plaza.r - 11, yaw: 0 }];
  // each district's map stands just inside its south edge, beside the middle, clear of the avenue
  for (const { region, ox, oz: rz } of placed) mapsAt.push({ x: ox + region.w / 2 + (region.zone === 'downtown' ? PLAZA / 2 + 6 : 4), z: rz + region.d - (region.southStreet ? 0 : 1), yaw: 0 });
  for (const mp of mapsAt) entities.push(structureEntity(id('map'), 'map', mapBoard(decals, mp.x, mp.z, mp.yaw), [mp.x, groundAt(mp.x, mp.z), mp.z], mp.yaw, now, 'map'));

  // 10. trees along the avenues, between the things on the pavements (they share one model each, and are only
  // scenery: no name tags)
  const TREES = ['tree', 'pine tree', 'tree', 'bush'].filter((w) => getFigure(w));
  if (TREES.length) {
    let ti = 0;
    for (const s of avenues) {
      const [[x0, z0], [x1, z1]] = s.pts as Array<[number, number]>;
      const len = Math.hypot(x1 - x0, z1 - z0);
      const ux = (x1 - x0) / len, uz = (z1 - z0) / len;
      for (let t = 17.5; t < len - 10; t += 14)
        for (const side of [-1, 1]) {
          const x = x0 + ux * t - uz * side * (s.width / 2 + 0.85), z = z0 + uz * t + ux * side * (s.width / 2 + 0.85);
          if (Math.hypot(x - plaza.x, z - plaza.z) < plaza.r + 3) continue;
          if (junctions.some((j) => Math.hypot(j.x - x, j.z - z) < AVENUE)) continue;
          // nor where a street comes in
          if (streets.some((o) => o !== s && o.pts.some((_, k) => k > 0 && segDist(x, z, o.pts[k - 1], o.pts[k]) < o.width / 2 + 1.6))) continue;
          const word = TREES[ti++ % TREES.length];
          const f = getFigure(word)!;
          const e = makeEntity({ id: id('tree'), word, kind: 'object', heightM: f.heightM, pos: [Math.round(x * 100) / 100, groundAt(x, z), Math.round(z * 100) / 100] }, resolve, now);
          e.yaw = Math.round(rng() * 360);
          e.state = { stay: true, display: true };
          entities.push(e);
        }
    }
  }

  // 10b. little woods on the open land between the districts, in clumps (where a smooth noise is high), never on a
  // lot, a street or the plaza
  const GROVE = ['tree', 'pine tree', 'birch tree', 'bush', 'pine tree', 'tree', 'bush'].filter((w) => getFigure(w));
  if (GROVE.length && lots.length) {
    const gx0 = Math.min(...lots.map((l) => l.x - l.w / 2)) - 25, gx1 = Math.max(...lots.map((l) => l.x + l.w / 2)) + 25;
    const gz0 = Math.min(...lots.map((l) => l.z - l.d / 2)) - 25, gz1 = seaZ - 14;
    const hash = (i: number, j: number) => {
      let h = (i * 374761393 + j * 668265263) ^ 0x5bd1e995;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    const noise = (x: number, z: number) => {
      const fx = x / 38, fz = z / 38, i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
      const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
      return (hash(i, j) * (1 - su) + hash(i + 1, j) * su) * (1 - sv) + (hash(i, j + 1) * (1 - su) + hash(i + 1, j + 1) * su) * sv;
    };
    const clear = (x: number, z: number) => {
      if (Math.hypot(x - plaza.x, z - plaza.z) < plaza.r + 6) return false;
      for (const l of lots) {
        const side = Math.abs(l.yaw % 180) === 90;
        if (Math.abs(x - l.x) < (side ? l.d : l.w) / 2 + 3 && Math.abs(z - l.z) < (side ? l.w : l.d) / 2 + 3) return false;
      }
      for (const s of streets) for (let k = 1; k < s.pts.length; k++) if (segDist(x, z, s.pts[k - 1], s.pts[k]) < s.width / 2 + 3) return false;
      return true;
    };
    let gi = 0;
    for (let x = gx0; x <= gx1 && gi < 320; x += 7)
      for (let z = gz0; z <= gz1 && gi < 320; z += 7) {
        const px = x + (rng() - 0.5) * 5, pz = z + (rng() - 0.5) * 5;
        if (noise(px, pz) < 0.58 || !clear(px, pz)) continue;
        const word = GROVE[gi++ % GROVE.length];
        const f = getFigure(word)!;
        const k = Math.round((0.8 + rng() * 0.45) * 100) / 100;
        const e = makeEntity({ id: id('tree'), word, kind: 'object', heightM: f.heightM * k, pos: [Math.round(px * 100) / 100, groundAt(px, pz), Math.round(pz * 100) / 100] }, resolve, now);
        e.scale = k;
        e.yaw = Math.round(rng() * 360);
        e.state = { stay: true, display: true };
        entities.push(e);
      }
  }

  // 11. the ground spec, finished: the sea, which it carves out of the land, and what is painted on it
  terrain.ponds = ponds;
  terrain.streets = streets;
  terrain.surfaces = surfaces;
  terrain.paintHalf = size;
  // you start at the south side of the plaza, on its paving: in from the street along its edge (cars use it), and
  // short of the fountain
  let startZ = plaza.z + plaza.r - 1;
  while (startZ > plaza.z + 6 && streets.some((o) => o.pts.some((_, k) => k > 0 && segDist(plaza.x, startZ, o.pts[k - 1], o.pts[k]) < o.width / 2 + 1.5))) startZ -= 0.5;
  const world: World & { town: TownMap } = {
    slug: 'town',
    rev: 1,
    player: { pos: [plaza.x, groundAt(plaza.x, startZ), startZ], yaw: 0, pitch: 0 },
    entities,
    createdAt: now,
    preset: 'town',
    terrain,
    town: { half: size, lots, streets, plaza, sea: { z: seaZ } },
  };
  // 11. acts that set things up (bread in the toaster, milk in the fridge) run once in a headless engine
  const engine = new Engine(world);
  engine.fixedStep = true;
  engine.idle.enabled = false;
  let setups = 0;
  for (const e of world.entities) if (!e.structure && engine.setupAct(e.id)) setups++;
  if (setups) for (let t = 0; t < 6; t += 0.1) engine.update(0.1);
  const out = engine.world.toWorld() as World & { town: TownMap };
  out.town = world.town;
  const before = new Set(world.entities.map((e) => e.id));
  for (const e of out.entities) {
    if (e.structure) continue;
    e.state.stay = true;
    // what a setup made (the bread in a toaster) is marked, so the town's own things can be told apart
    if (!before.has(e.id)) e.state.setup = true;
  }
  return out;
}

export const _test = { layoutRegion, waysign };
void ([] as Vec3[]);
