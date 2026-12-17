import { figureOfEntity } from '../../shared/engine/transform';
import { figureFor } from '../../shared/figure/items';
import { FACE_KINDS, type Rig } from '../../shared/rig';
import type { CompactWorld, StreamEvent } from '../../shared/schema';
import type { Engine } from '../../shared/engine/index';
import { entityLine } from '../../shared/engine/world-line';
import { clockText, goalLine } from '../../shared/engine/agenda';
import { renderHeight } from '../../shared/engine/sizing';
import { PLAYER_BODY } from '../../shared/engine/body';
import { describeParts } from '../../shared/structure/joints';
import type { Entity } from '../../shared/types';
import { receiveModel, type ModelDelivery } from '../../shared/figure/model';
import { memoryFields } from '../../shared/mind/memory';

export interface ClientConfig {
  spriteVersion: string;
  llm: string;
  needsPasscode: boolean;
  authed: boolean;
  /** The player's own cutout for third person; absent offline. */
  avatar?: { word: string; sprite: { file: string | null; w: number; h: number }; heightM: number };
}

export async function fetchConfig(): Promise<ClientConfig> {
  const r = await fetch('/api/config');
  if (!r.ok) throw new Error(`config ${r.status}`);
  return (await r.json()) as ClientConfig;
}

/**
 * Build and register generated models (design §4.8) before anything spawns or binds them: a world's load brings
 * the ones its things need, a command's stream sends each before the step that uses it. Returns the words taken.
 */
export function receiveModels(list: readonly ModelDelivery[] | undefined): string[] {
  const out: string[] = [];
  for (const d of list ?? []) if (receiveModel(d)) out.push(d.word);
  return out;
}

/** One word's generated model as this world sees it (`GET /api/models/:word`), registered; false when there is none. */
export async function fetchModel(word: string, slug: string): Promise<boolean> {
  const r = await fetch(`/api/models/${encodeURIComponent(word)}?world=${encodeURIComponent(slug)}`);
  if (!r.ok) return false;
  return !!receiveModel((await r.json()) as ModelDelivery);
}

/** POST a JSON body and consume an NDJSON response line by line. */
export async function streamNdjson(url: string, body: unknown, onEvent: (ev: StreamEvent) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) {
    let msg = `${res.status}`;
    try {
      const j = (await res.json()) as { error?: string; detail?: string };
      msg = j.error ?? msg;
      if (j.detail) msg += `: ${j.detail}`;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        onEvent(JSON.parse(line) as StreamEvent);
      } catch {
        /* skip malformed line */
      }
    }
  }
  if (buf.trim()) {
    try {
      onEvent(JSON.parse(buf) as StreamEvent);
    } catch {
      /* ignore */
    }
  }
}

/** The pieces of a rigged drawing a command can name: limbs, head, hat, tail, wheels... (not the face marks). */
function partsOf(rig: Rig | undefined): string[] | undefined {
  if (!rig) return undefined;
  const parts = rig.pieces.filter((p) => p.parent && !FACE_KINDS.includes(p.kind)).map((p) => p.id);
  return parts.length ? parts.slice(0, 32) : undefined;
}

/** A built thing's moving pieces with their states, and what can come off it: "door (closed)", "roof". */
function structureParts(e: Entity): string[] | undefined {
  const parts = describeParts(e).map((p) => p.slice(0, 32));
  return parts.length ? parts.slice(0, 32) : undefined;
}

/**
 * What the model gets to see: the nearest entities with rounded positions, no coordinates for the model to copy,
 * and each one's world line (design §6.1): its size, anchors, flags and what a person can do with it (offers).
 */
export function compactWorld(engine: Engine, target?: string, limit = 40, rigOf: (file: string) => Rig | undefined = () => undefined): CompactWorld {
  const model = engine.world;
  const p = model.player.pos;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  // the player's body (engine/body.ts) is the player: not a thing in the world line, and what it holds they hold
  const bodyHeld = model.children(PLAYER_BODY).find((c) => /^@(hand|chest)/.test(c.anchor ?? ''))?.id;
  const held = model.player.held ?? bodyHeld;
  const entities = model
    .list()
    .filter((e) => e.id !== PLAYER_BODY)
    .map((e) => ({ e, pos: model.worldPos(e) }))
    .sort((a, b) => Math.hypot(a.pos[0] - p[0], a.pos[2] - p[2]) - Math.hypot(b.pos[0] - p[0], b.pos[2] - p[2]))
    .slice(0, limit)
    .map(({ e, pos }) => ({
      id: e.id,
      word: e.word,
      kind: e.kind,
      // height above the ground under it, so things on a hill are not reported as floating
      pos: [r1(pos[0]), r1(e.parent ? pos[1] : pos[1] - model.ground(pos[0], pos[2])), r1(pos[2])] as [number, number, number],
      h: r1(renderHeight(e)),
      parent: e.parent === PLAYER_BODY ? undefined : e.parent,
      state: Object.keys(e.state).length ? e.state : undefined,
      effects: e.effects.length ? e.effects : undefined,
      structure: e.structure ? { gen: e.structure.gen, params: e.structure.params } : undefined,
      // a model lists the pieces that come off it (none: nothing to take off), a picture its cut-out pieces
      parts: e.structure ? structureParts(e) : figureOfEntity(e) ? figurePieces(e) : partsOf(e.sprite.file ? rigOf(e.sprite.file) : undefined),
      ...entityLine(engine, e),
      // how it feels about those it remembers, and what the target remembers (shared/mind/memory.ts)
      ...memoryFields(engine, e, target),
    }));
  // who is busy, the goals kept and the clock (agenda.ts), where the engine keeps them
  const busy = (engine.busyActors?.() ?? []).filter((id) => id !== PLAYER_BODY).slice(0, 16);
  const goals = (model.agenda ?? []).filter((g) => g.state !== 'done').slice(-12).map(goalLine);
  return {
    player: { pos: [r1(p[0]), r1(p[1] - model.ground(p[0], p[2])), r1(p[2])], yaw: Math.round(model.player.yaw * 100) / 100, ...(held ? { held } : {}) },
    target,
    entities,
    ...(model.clock !== undefined ? { clock: clockText(model.clock) } : {}),
    ...(busy.length ? { busy } : {}),
    ...(goals.length ? { goals } : {}),
  };
}

/** A code-drawn thing's pieces that come off (its moving parts and places are in its anchors). */
function figurePieces(e: Entity): string[] | undefined {
  // the engine's own lookup: in the sprites Look things are pictures, with their cut-out pieces instead
  const fig = figureOfEntity(e);
  const parts = fig ? fig.parts.filter((p) => p.piece && p.parent).map((p) => p.name).slice(0, 32) : [];
  return parts.length ? parts : undefined;
}
