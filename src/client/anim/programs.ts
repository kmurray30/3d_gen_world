/**
 * The viewer's programs and models modes (/anim?mode=programs, /anim?mode=models; design §2.6, §4.5, §8.4 1f):
 * every offer on the MVP set, played on a small stage, to rate fast. A rating should take about five seconds
 * (§12: some 1,100 of them): the offer plays as soon as its stage is on screen, one key or tap votes, and the next
 * one the filter wants comes up by itself.
 *
 * Programs: for each set word, the offers made to the standard actors (a man, a dog) as `GET
 * /api/offers/:word?actor=` serves them. The stage holds the thing and the actor (and any other word a role
 * names), on the client engine; the offer's program is learnt (`learnProgram`) and run with the offer's roles.
 * Shown: verb, word, rung, validated, the crowd's tally. Votes go to the votes API (target `program`, the offer's
 * hash); the owner also gets "regenerate". An offer with no program, or one that failed validation, says so and
 * cannot be rated (the "failing" filter lists them).
 *
 * Models: every generated model not retired (`GET /api/models`), alone on the stage, its first click played;
 * votes have target `model`.
 *
 * Keys: 1 thumbs down, 2 meh, 3 thumbs up (then on to the next), R replay, N or Space skip (Shift goes back),
 * Left and Right step through everything, G regenerate (owner).
 */
import * as THREE from 'three';
import '../../shared/figure/catalog/index';
import type { Entity, Vec3, World } from '../../shared/types';
import { Engine, resolveFromFigure, type EngineEvent } from '../../shared/engine/index';
import { massClassFor } from '../../shared/engine/sizing';
import { getFigure } from '../../shared/figure/items';
import { receiveModel, type ModelDelivery } from '../../shared/figure/model';
import type { Program } from '../../shared/program/schema';
import { coerceParams, generate, type GenName } from '../../shared/structure/index';
import { structureEntity } from '../../shared/structure/entity';
import { SceneView } from '../render/scene';
import type { CameraPose } from '../app/camera';
import type { ClientConfig } from '../net/api';
import SET from '../../../scripts/mvp-set.json';
import { deviceId, me, vote, votesFor } from '../net/votes';
import { fitDistance } from './viewer';
import { ACTORS, blocked, castOf, itemsOf, nextIndex, progress, rateable, stagePositions, tallyText, wanted, type ApiOffer, type Item, type ProgramFilter, type VoteInfo } from './programs-core';

type Mode = 'programs' | 'models';
type V = 'up' | 'meh' | 'down';
const KEY_VOTE: Record<string, V> = { '1': 'down', '2': 'meh', '3': 'up' };
const PREFS_KEY = 'pw.programs';
const DEG = Math.PI / 180;
/** After a vote, the next one comes up this soon (long enough to see the button take). */
const ADVANCE_MS = 300;

interface SetEntry {
  word: string;
  structure?: { gen: string; params?: Record<string, unknown>; seed?: number };
}
const SET_ENTRIES = SET as SetEntry[];

/** A generated model to rate. */
interface ModelItem extends ModelDelivery {
  status: string;
}

declare global {
  interface Window {
    __programs?: ProgramsViewer;
  }
}

export async function startProgramsViewer(canvas: HTMLCanvasElement, hudRoot: HTMLElement, mode: Mode, config: ClientConfig | null): Promise<void> {
  document.title = `${mode === 'models' ? 'Models' : 'Programs'} - Paper World`;
  const scene = new SceneView(canvas, config?.spriteVersion ?? 'dev', hudRoot);
  scene.look = 'cel';
  scene.sky.set('day', true);
  const v = new ProgramsViewer(canvas, scene, hudRoot, mode);
  window.__programs = v;
  await v.start();
}

export class ProgramsViewer {
  readonly panel: HTMLDivElement;
  engine: Engine;
  items: Item[] = [];
  models: ModelItem[] = [];
  idx = -1;
  filter: ProgramFilter = 'unrated';
  word: string | null = null;
  owner = false;
  readonly votes = new Map<string, VoteInfo>();
  /** The stage's entity ids by role, and the program to run on it. */
  private ids: Record<string, string> = {};
  private program: Program | null = null;
  private warnings: string[] = [];
  private gen = 0;
  private pendingPlay = false;
  private pendingSince = 0;
  private advanceTimer: ReturnType<typeof setTimeout> | null = null;
  private msgTimer: ReturnType<typeof setTimeout> | null = null;
  private loading = '';
  /* camera: an orbit round the stage */
  private az = 24 * DEG;
  private el = 16 * DEG;
  private zoom = 1;
  private baseDist = 4;
  private readonly target = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();
  private halfH = 0.5;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    readonly scene: SceneView,
    root: HTMLElement,
    readonly mode: Mode,
  ) {
    document.body.classList.add('anim-view');
    this.panel = document.createElement('div');
    this.panel.className = 'anim-panel pv-panel';
    this.panel.innerHTML = panelHtml(mode);
    root.appendChild(this.panel);
    this.engine = new Engine(emptyWorld());
  }

  /** Programs: the offers' items; models: the models. Both share the index and the votes. */
  get size(): number {
    return this.mode === 'models' ? this.models.length : this.items.length;
  }

  async start(): Promise<void> {
    const prefs = loadPrefs();
    if (prefs.filter && ['unrated', 'failing', 'all'].includes(prefs.filter)) this.filter = prefs.filter;
    if (this.mode === 'models' && this.filter === 'failing') this.filter = 'unrated';
    this.word = new URLSearchParams(location.search).get('w') ?? prefs.word ?? null;
    deviceId();
    this.wire();
    this.loop();
    this.owner = (await me().catch(() => ({ owner: false }))).owner;
    this.panel.classList.toggle('owner', this.owner);
    if (this.mode === 'models') await this.loadModels();
    else await this.loadOffers();
    if (this.word && !this.items.some((it) => it.word === this.word)) this.word = null;
    this.renderWordList();
    await this.loadVotes();
    this.refresh();
    const first = nextIndex(this.list(), -1, 1, (it) => this.wants(it));
    if (first !== null) this.show(first);
    else this.say(this.size ? 'Nothing here for this filter.' : 'Nothing to rate yet.');
  }

  /* ----- loading ----- */

  /** Every set word's offers to each standard actor, a few requests at a time; the queue keeps the set's order. */
  private async loadOffers(): Promise<void> {
    const words = SET_ENTRIES.map((e) => e.word);
    const jobs = words.flatMap((w) => ACTORS.map((a) => ({ w, a })));
    const got = new Map<string, Item[]>();
    let done = 0;
    let failed = 0;
    let lastErr = '';
    const next = async (): Promise<void> => {
      for (let j = jobs.shift(); j; j = jobs.shift()) {
        try {
          const r = await fetch(`/api/offers/${encodeURIComponent(j.w)}?actor=${j.a}`, { cache: 'no-store' });
          if (!r.ok) throw new Error(`${r.status}`);
          const body = (await r.json()) as { offers?: ApiOffer[] };
          got.set(`${j.w}|${j.a}`, itemsOf(j.w, j.a, body.offers ?? []));
        } catch (e) {
          failed++;
          lastErr = (e as Error).message;
        }
        done++;
        this.loading = `Loading offers: ${done} of ${words.length * ACTORS.length}`;
        this.refreshProgress();
      }
    };
    await Promise.all(Array.from({ length: 6 }, next));
    this.items = words.flatMap((w) => ACTORS.flatMap((a) => got.get(`${w}|${a}`) ?? []));
    this.loading = '';
    if (failed) this.say(`${failed} offer lists did not load (${lastErr}).`, true);
  }

  private async loadModels(): Promise<void> {
    try {
      const r = await fetch('/api/models', { cache: 'no-store' });
      if (!r.ok) throw new Error(`${r.status}`);
      this.models = ((await r.json()) as { models: ModelItem[] }).models ?? [];
    } catch (e) {
      this.say(`The models did not load (${(e as Error).message}).`, true);
    }
  }

  private async loadVotes(): Promise<void> {
    const hashes = [...new Set(this.mode === 'models' ? this.models.map((m) => m.hash) : this.items.filter(rateable).map((it) => it.offer.hash!))];
    const target = this.mode === 'models' ? 'model' : 'program';
    for (let i = 0; i < hashes.length; i += 60) {
      try {
        const got = await votesFor(target, hashes.slice(i, i + 60));
        for (const [h, v] of Object.entries(got)) this.votes.set(h, v);
      } catch (e) {
        this.say(`Votes did not load (${(e as Error).message}): rating may not save.`, true);
        return;
      }
    }
  }

  /* ----- moving around ----- */

  private wants(it: Item): boolean {
    return wanted(it, this.filter, this.votes, this.mode === 'programs' ? this.word : null);
  }

  private list(): Item[] {
    return this.mode === 'models' ? this.models.map(modelAsItem) : this.items;
  }

  /** The next (or previous) item the filter wants; `all` steps through everything. */
  step(dir: 1 | -1, any = false): void {
    if (this.advanceTimer) clearTimeout(this.advanceTimer);
    this.advanceTimer = null;
    const list = this.list();
    const i = any ? (list.length ? (((this.idx + dir) % list.length) + list.length) % list.length : null) : nextIndex(list, this.idx, dir, (it) => this.wants(it));
    if (i === null) {
      this.say(this.filter === 'unrated' ? 'All rated here.' : 'No other one here.');
      return;
    }
    this.show(i);
  }

  show(i: number): void {
    this.idx = i;
    this.showSave('');
    this.stage();
    this.refresh();
    if (this.mode === 'programs' && this.items[i]) savePrefs({ word: this.word ?? undefined });
  }

  /** Play the current one again from a fresh stage. */
  replay(): void {
    this.stage();
    this.refresh();
  }

  setFilter(f: ProgramFilter): void {
    this.filter = f;
    savePrefs({ filter: f });
    this.refresh();
    const cur = this.list()[this.idx];
    if (!cur || !this.wants(cur)) this.step(1);
  }

  setWord(w: string | null): void {
    this.word = w;
    savePrefs({ word: w ?? '' });
    this.refresh();
    const cur = this.list()[this.idx];
    if (!cur || !this.wants(cur)) {
      const i = nextIndex(this.list(), -1, 1, (it) => this.wants(it));
      if (i !== null) this.show(i);
      else this.say('Nothing here for this filter.');
    }
  }

  /** A vote on the current program (or model), then on to the next. */
  async rate(v: V): Promise<void> {
    const it = this.list()[this.idx];
    if (!it) return;
    const why = this.mode === 'models' ? null : blocked(it);
    if (why) {
      this.say(`Cannot rate: ${why}.`);
      return;
    }
    const hash = it.offer.hash!;
    const was = this.votes.get(hash);
    // shown at once; the server's tally replaces it
    this.votes.set(hash, { tally: was?.tally ?? { n: 0, up: 0, meh: 0, down: 0, lo: 0, hi: 1 }, pinned: was?.pinned ?? false, retired: was?.retired ?? false, mine: v });
    this.refresh();
    const at = this.idx;
    this.advanceTimer = setTimeout(() => {
      if (this.idx === at) this.step(1);
    }, ADVANCE_MS);
    this.showSave('Saving...');
    try {
      const res = await vote(this.mode === 'models' ? 'model' : 'program', hash, v);
      this.votes.set(hash, { tally: res.tally, pinned: res.pinned, retired: res.retired, mine: v });
      this.showSave(res.retired ? (res.regenerating ? 'Saved: retired, regenerating' : 'Saved: retired') : res.pinned ? 'Saved: pinned' : 'Saved');
    } catch (e) {
      if (was) this.votes.set(hash, was);
      else this.votes.delete(hash);
      this.showSave(`Not saved: ${(e as Error).message}`, true);
    }
    this.refresh();
  }

  /** The owner's regenerate: a new program for this one's key, without a vote. */
  async regenerate(): Promise<void> {
    const it = this.list()[this.idx];
    if (!this.owner || this.mode !== 'programs' || !it?.offer.hash) return;
    this.showSave('Asking for a new program...');
    try {
      const r = await fetch(`/api/programs/${encodeURIComponent(it.offer.hash)}/regenerate`, { method: 'POST', headers: { 'X-Device': deviceId() } });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; job?: string; error?: string };
      if (!r.ok) throw new Error(j.error ?? `${r.status}`);
      this.showSave(`Regenerating${j.job ? ` (job ${j.job})` : ''}`);
    } catch (e) {
      this.showSave(`Not regenerated: ${(e as Error).message}`, true);
    }
  }

  /* ----- the stage ----- */

  /** A fresh little world for the current item: its things placed, its program learnt, to play once on screen. */
  private stage(): void {
    const it = this.list()[this.idx];
    for (const e of this.engine.world.list()) this.scene.effects.stopEntity(e.id);
    const gen = ++this.gen;
    const world = emptyWorld();
    this.ids = {};
    this.program = null;
    this.warnings = [];
    if (!it) {
      this.engine = new Engine(world);
      return;
    }
    if (this.mode === 'models') {
      const m = this.models[this.idx];
      if (!receiveModel(m)) this.warnings.push('this model does not build here');
      const e = entityFor('thing', m.word, [0, 0, 0], 0);
      if (e) world.entities.push(e);
      this.ids = { self: 'thing' };
    } else {
      const actorFig = getFigure(it.actor);
      const thingR = radiusOfWord(it.word);
      const pos = stagePositions(actorFig ? Math.max(actorFig.halfW, actorFig.halfD) : 0.5, thingR);
      const a = entityFor('actor', it.actor, pos.actor, 0);
      const t = entityFor('thing', it.word, pos.thing, pos.thingYaw);
      if (a) world.entities.push(a);
      if (t) world.entities.push(t);
      let k = 0;
      for (const [role, c] of Object.entries(castOf(it.offer.roles, it.word, it.actor))) {
        if (c === 'actor' || c === 'thing') this.ids[role] = c;
        else {
          const id = `extra${k}`;
          const x = (k % 2 ? -1 : 1) * (1.5 + Math.floor(k / 2));
          k++;
          const e = entityFor(id, c.word, [x, 0, pos.thing[2] / 2], 0);
          if (e) {
            world.entities.push(e);
            this.ids[role] = id;
          } else this.warnings.push(`role ${role}: no figure for "${c.word}"`);
        }
      }
    }
    const engine = new Engine(world);
    engine.fixedStep = true;
    engine.idle.enabled = false;
    engine.on((ev) => this.onEvent(ev, gen));
    this.engine = engine;
    if (this.mode === 'programs' && rateable(it)) {
      const body = it.offer.body as Program;
      if (engine.learnProgram(body)) this.program = body;
    }
    this.frame();
    this.pendingPlay = this.mode === 'models' || !!this.program;
    this.pendingSince = performance.now();
    this.renderSteps();
  }

  private play(): void {
    const e = this.engine;
    if (this.mode === 'models') {
      const thing = e.world.get('thing');
      const fig = thing ? getFigure(thing.word) : null;
      if (thing && fig?.act?.click?.length) {
        if (fig.act.setup?.length) e.setupAct('thing');
        thing.state.act_n = 0;
        e.act('thing');
      } else if (thing) e.poke('thing');
      return;
    }
    if (!this.program) return;
    if (!e.runProgram(this.program, this.ids)) this.warnings.push(`${this.program.verb} did not bind on this stage`);
    this.renderSteps();
  }

  private onEvent(ev: EngineEvent, gen: number): void {
    if (gen !== this.gen) return;
    const scene = this.scene;
    if (ev.type === 'warn') {
      this.warnings.push(`${ev.code}: ${ev.msg}`);
      this.renderSteps();
    } else if (ev.type === 'say') {
      if (ev.id && this.engine.world.has(ev.id)) {
        scene.bubbles.say(ev.id, ev.text, ev.dur);
        scene.talk(ev.id, Math.min(ev.dur, 0.35 + ev.text.length * 0.06));
      } else this.say(ev.text);
    } else if (ev.type === 'effect') scene.effects.start(`${gen}:${ev.key}`, ev.name, { entityId: ev.id, pos: ev.pos, dur: ev.dur, loop: ev.loop });
    else if (ev.type === 'effectStop') scene.effects.stop(`${gen}:${ev.key}`);
    else if (ev.type === 'remove') scene.effects.stopEntity(ev.id);
    else if (ev.type === 'poke') {
      if (ev.clip) scene.react(ev.id, ev.clip);
    } else if (ev.type === 'anim') scene.gesture(ev.id, ev.name);
  }

  /** Frame both things: the camera's distance from the box round them. */
  private frame(): void {
    let min: Vec3 = [Infinity, 0, Infinity];
    let max: Vec3 = [-Infinity, 0.5, -Infinity];
    for (const e of this.engine.world.list()) {
      const r = e.structure ? Math.max(e.structure.bounds.w, e.structure.bounds.d) / 2 : radiusOfWord(e.word) * e.scale;
      const h = e.structure ? e.structure.bounds.h : (getFigure(e.word)?.heightM ?? e.heightM) * e.scale;
      min = [Math.min(min[0], e.pos[0] - r), 0, Math.min(min[2], e.pos[2] - r)];
      max = [Math.max(max[0], e.pos[0] + r), Math.max(max[1], h), Math.max(max[2], e.pos[2] + r)];
    }
    if (!Number.isFinite(min[0])) {
      min = [-0.5, 0, -0.5];
      max = [0.5, 1, 0.5];
    }
    const half: [number, number, number] = [(max[0] - min[0]) / 2, max[1] / 2, (max[2] - min[2]) / 2];
    // aimed at the middle of the things (as the camera follows them), framed so the whole box fits from there
    const roots = this.engine.world.list().filter((e) => !e.parent);
    const cx = roots.length ? roots.reduce((a, e) => a + e.pos[0], 0) / roots.length : 0;
    const cz = roots.length ? roots.reduce((a, e) => a + e.pos[2], 0) / roots.length : 0;
    this.halfH = max[1] / 2;
    this.target.set(cx, this.halfH, cz);
    this.aim.copy(this.target);
    half[0] = Math.max(cx - min[0], max[0] - cx);
    half[2] = Math.max(cz - min[2], max[2] - cz);
    // nearly from the side, so the actor's face and the thing's front both show as one turns to the other
    this.az = 80 * DEG;
    this.el = max[1] < 0.9 * Math.max(half[0], half[2]) ? 34 * DEG : 22 * DEG;
    this.zoom = 1;
    const cam = this.scene.camera;
    this.baseDist = Math.max(0.6, fitDistance(half, this.az, this.el, cam.fov, cam.aspect, 1.3));
    const p = this.engine.world.player;
    p.pos = [this.target.x + Math.sin(this.az) * this.baseDist, 0, this.target.z + Math.cos(this.az) * this.baseDist];
  }

  /** The camera this frame: an orbit round the middle of the stage's things, following them as they move. */
  private camPose(dt: number): CameraPose {
    let n = 0;
    let x = 0;
    let z = 0;
    for (const e of this.engine.world.list()) {
      if (e.parent || e.local) continue;
      const p = this.engine.world.worldPos(e);
      x += p[0];
      z += p[2];
      n++;
    }
    if (n) this.aim.set(x / n, this.halfH, z / n);
    this.target.lerp(this.aim, 1 - Math.exp(-dt * 3));
    const dist = Math.max(0.35, this.baseDist * this.zoom);
    const ce = Math.cos(this.el);
    const t = this.target;
    const pos: Vec3 = [t.x + Math.sin(this.az) * ce * dist, Math.max(0.02, t.y + Math.sin(this.el) * dist), t.z + Math.cos(this.az) * ce * dist];
    const dx = t.x - pos[0];
    const dy = t.y - pos[1];
    const dz = t.z - pos[2];
    return { pos, yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
  }

  private loop(): void {
    let last = performance.now();
    const frame = (now: number) => {
      requestAnimationFrame(frame);
      if (document.hidden) {
        last = now;
        return;
      }
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      this.engine.update(dt);
      const cam = this.camPose(dt);
      this.scene.sync(this.engine.world, dt, cam);
      // the program starts once the scene has made the stage's things (a sculpt may take a moment; 4 s at most)
      if (this.pendingPlay) {
        const ready = this.engine.world.list().every((e) => e.structure || !getFigure(e.word) || this.scene.figures.has(e.id));
        if (ready || now - this.pendingSince > 4000) {
          this.pendingPlay = false;
          this.play();
        }
      }
      this.scene.render(cam, dt);
    };
    requestAnimationFrame(frame);
  }

  /* ----- input ----- */

  private $(sel: string): HTMLElement {
    return this.panel.querySelector(sel) as HTMLElement;
  }

  private wire(): void {
    this.panel.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      const act = b.dataset.act;
      if (b.dataset.vote) void this.rate(b.dataset.vote as V);
      else if (act === 'prev') this.step(-1, true);
      else if (act === 'next') this.step(1, true);
      else if (act === 'replay') this.replay();
      else if (act === 'skip') this.step(1);
      else if (act === 'regen') void this.regenerate();
      else if (b.dataset.filter) this.setFilter(b.dataset.filter as ProgramFilter);
      b.blur();
    });
    const sel = this.$('.pv-word') as HTMLSelectElement;
    sel.addEventListener('change', () => {
      this.setWord(sel.value || null);
      sel.blur();
    });
    document.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement | null;
      if (t && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) return;
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.modal')) return;
      const k = e.key;
      if (KEY_VOTE[k]) {
        if (!e.repeat) void this.rate(KEY_VOTE[k]);
      } else if (k === 'r' || k === 'R') this.replay();
      else if (k === 'n' || k === 'N' || k === ' ' || k === 'Spacebar') {
        if (!e.repeat) this.step(e.shiftKey ? -1 : 1);
      } else if (k === 'ArrowRight') this.step(1, true);
      else if (k === 'ArrowLeft') this.step(-1, true);
      else if (k === 'g' || k === 'G') void this.regenerate();
      else return;
      e.preventDefault();
    });
    // drag to turn, wheel to zoom, tap the stage to replay
    const c = this.canvas;
    let down: { x: number; y: number; moved: boolean } | null = null;
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture?.(e.pointerId);
      down = { x: e.clientX, y: e.clientY, moved: false };
    });
    c.addEventListener('pointermove', (e) => {
      if (!down) return;
      const dx = e.clientX - down.x;
      const dy = e.clientY - down.y;
      if (!down.moved && Math.hypot(dx, dy) < 6) return;
      down.moved = true;
      this.az -= e.movementX * 0.009;
      this.el = Math.max(-4 * DEG, Math.min(86 * DEG, this.el + e.movementY * 0.007));
    });
    c.addEventListener('pointerup', () => {
      if (down && !down.moved) this.replay();
      down = null;
    });
    c.addEventListener('pointercancel', () => (down = null));
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoom = Math.max(0.15, Math.min(6, this.zoom * Math.exp(e.deltaY * 0.0015)));
      },
      { passive: false },
    );
  }

  /* ----- the panel ----- */

  private refresh(): void {
    const it = this.list()[this.idx];
    const n = this.size;
    this.$('.anim-pos').textContent = n ? `${Math.max(0, this.idx) + 1} of ${n}` : '';
    if (!it) {
      this.$('.pv-verb').textContent = this.loading ? 'Loading...' : 'Nothing to show';
      this.$('.pv-who').textContent = '';
      this.$('.pv-meta').textContent = '';
      this.$('.pv-status').textContent = '';
    } else if (this.mode === 'models') {
      const m = this.models[this.idx];
      this.$('.pv-verb').textContent = m.word;
      this.$('.pv-who').textContent = `model ${m.hash}`;
      this.$('.pv-meta').textContent = m.status;
      this.$('.pv-status').textContent = '';
    } else {
      const o = it.offer;
      this.$('.pv-verb').textContent = o.verb.replace(/_/g, ' ');
      this.$('.pv-who').textContent = `${it.actor} → ${it.word}`;
      this.$('.pv-meta').textContent = [o.cls, o.hash ? `rung ${o.rung}` : null, o.hash ? (o.validated ? 'validated' : 'NOT validated') : null, o.hash ? o.hash.slice(0, 8) : null].filter(Boolean).join(' · ');
      const why = blocked(it);
      const st = this.$('.pv-status');
      st.textContent = why ? `Cannot rate: ${why}` : '';
      st.classList.toggle('bad', !!why);
    }
    const hash = it ? (this.mode === 'models' ? this.models[this.idx]?.hash : it.offer.hash) : null;
    const v = hash ? this.votes.get(hash) : undefined;
    this.$('.pv-tally').textContent = it ? tallyText(v) : '';
    const can = !!it && (this.mode === 'models' || rateable(it));
    for (const b of this.panel.querySelectorAll<HTMLButtonElement>('.pv-rate button')) {
      b.disabled = !can;
      b.setAttribute('aria-pressed', String(!!v?.mine && v.mine === b.dataset.vote));
    }
    const regen = this.$('[data-act="regen"]') as HTMLButtonElement;
    regen.hidden = this.mode !== 'programs';
    regen.disabled = !this.owner || !it?.offer.hash;
    for (const b of this.panel.querySelectorAll<HTMLButtonElement>('.anim-filter button')) b.setAttribute('aria-pressed', String(b.dataset.filter === this.filter));
    (this.$('.pv-word') as HTMLSelectElement).value = this.word ?? '';
    this.refreshProgress();
  }

  private refreshProgress(): void {
    const el = this.$('.anim-progress span');
    const bar = this.$('.anim-progress i');
    if (this.loading) {
      el.textContent = this.loading;
      return;
    }
    if (this.mode === 'models') {
      const rated = this.models.filter((m) => this.votes.get(m.hash)?.mine).length;
      el.textContent = `${rated} of ${this.models.length} models rated${this.models.length > rated ? `, about ${Math.ceil(((this.models.length - rated) * 5) / 60)} min left` : ''}.`;
      bar.style.width = this.models.length ? `${((100 * rated) / this.models.length).toFixed(1)}%` : '0';
      return;
    }
    const p = progress(this.items, this.votes);
    el.textContent = `${p.rated} of ${p.total} programs rated${p.total > p.rated ? `, about ${p.minutesLeft} min left at 5 s each` : ''}. ${p.offers} offers on the set, ${p.blocked} without a validated program.`;
    bar.style.width = p.total ? `${((100 * p.rated) / p.total).toFixed(1)}%` : '0';
  }

  private renderWordList(): void {
    const sel = this.$('.pv-word') as HTMLSelectElement;
    if (this.mode === 'models') {
      sel.hidden = true;
      return;
    }
    const counts = new Map<string, number>();
    for (const it of this.items) counts.set(it.word, (counts.get(it.word) ?? 0) + 1);
    sel.innerHTML = `<option value="">Every word (${this.items.length} offers)</option>${SET_ENTRIES.map((e) => `<option value="${esc(e.word)}">${esc(e.word)} (${counts.get(e.word) ?? 0})</option>`).join('')}`;
  }

  private renderSteps(): void {
    const ol = this.$('.anim-steps ol');
    const lines: string[] = [];
    const it = this.list()[this.idx];
    if (this.mode === 'programs' && it) {
      const roles = Object.entries(it.offer.roles).map(([r, v]) => `${r}=${v}`).join(', ');
      lines.push(`<li>roles: ${esc(roles)}</li>`);
      for (const p of it.offer.problems ?? []) lines.push(`<li class="warn">${esc(p)}</li>`);
      const steps = (it.offer.body as { steps?: unknown[] } | null)?.steps;
      if (steps) for (const s of steps.slice(0, 30)) lines.push(`<li>${esc(JSON.stringify(s).slice(0, 200))}</li>`);
    }
    for (const w of this.warnings.slice(0, 5)) lines.push(`<li class="warn">${esc(w)}</li>`);
    ol.innerHTML = lines.join('');
  }

  private showSave(text: string, bad = false): void {
    const el = this.$('.anim-save');
    el.className = `anim-save ${bad ? 'error' : 'saved'}`;
    el.textContent = text;
  }

  private say(text: string, sticky = false): void {
    const el = this.$('.anim-msg');
    el.textContent = text;
    if (this.msgTimer) clearTimeout(this.msgTimer);
    if (!sticky) this.msgTimer = setTimeout(() => (el.textContent = ''), 3000);
  }
}

/** A model as an item, so the stepping and filters work the same (models always have a program to rate). */
function modelAsItem(m: ModelItem): Item {
  return { key: m.hash, word: m.word, actor: 'man', offer: { verb: m.word, cls: 'interact', roles: { self: 'thing' }, hash: m.hash, body: m.body, rung: 4, validated: true } };
}

function emptyWorld(): World {
  return { slug: 'programs', rev: 1, player: { pos: [0, 0, 6], yaw: 0, pitch: 0 }, entities: [], createdAt: 0, sky: 'day' };
}

/** A set word's ground radius: its figure's, else its structure's. */
function radiusOfWord(word: string): number {
  const f = getFigure(word);
  if (f) return Math.max(f.halfW, f.halfD);
  const s = structureOf(word);
  return s ? Math.max(s.bounds.w, s.bounds.d) / 2 : 0.5;
}

const structures = new Map<string, ReturnType<typeof generate>>();
const decals = (word: string) => (word === 'door' ? { file: 'door.webp', w: 261, h: 399 } : word === 'window' ? { file: 'window.webp', w: 312, h: 373 } : null);
/** A set structure word's structure, as mvp-set.json pins it (built once). */
function structureOf(word: string): ReturnType<typeof generate> {
  if (structures.has(word)) return structures.get(word)!;
  const st = SET_ENTRIES.find((e) => e.word === word)?.structure;
  const s = st ? generate(st.gen, coerceParams(st.gen as GenName, st.params ?? {}), st.seed ?? 7, decals) : null;
  structures.set(word, s);
  return s;
}

/** A stage entity for a word: a code-drawn figure, else a set structure; null when neither. */
function entityFor(id: string, word: string, pos: Vec3, yaw: number): Entity | null {
  const res = resolveFromFigure(word);
  if (res) {
    return {
      id,
      word,
      label: word,
      sprite: { ...res.sprite },
      pos: [...pos] as Vec3,
      flip: false,
      scale: 1,
      heightM: res.heightM,
      tilt: 0,
      state: {},
      effects: [],
      kind: res.kind,
      solid: res.solid,
      massClass: massClassFor(res.kind, res.heightM),
      huge: res.huge,
      createdAt: 0,
      yaw,
    };
  }
  const s = structureOf(word);
  return s ? structureEntity(id, word, s, pos, yaw, 0) : null;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

interface Prefs {
  filter?: ProgramFilter;
  word?: string;
}

function loadPrefs(): Prefs {
  try {
    return (JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Prefs) ?? {};
  } catch {
    return {};
  }
}

function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...p }));
  } catch {
    /* private mode */
  }
}

function panelHtml(mode: Mode): string {
  const tab = (m: string, label: string, href: string) => `<a href="${href}"${m === mode ? ' aria-current="page"' : ''}>${label}</a>`;
  const vb = (v: V, cls: string, emoji: string, label: string, key: string) =>
    `<button type="button" data-vote="${v}" class="${cls}" title="${label} (${key})" aria-label="${label}">${emoji}<small>${key}</small></button>`;
  return `
  <div class="anim-top">
    <a class="anim-home" href="/" title="Back to the start">&larr;</a>
    <h1>${mode === 'models' ? 'Models' : 'Programs'}</h1>
    <nav class="pv-modes" aria-label="Viewer mode">${tab('clicks', 'Clicks', '/anim')}${tab('programs', 'Programs', '/anim?mode=programs')}${tab('models', 'Models', '/anim?mode=models')}</nav>
    <span class="anim-pos"></span>
  </div>
  <div class="anim-word">
    <button type="button" class="nav" data-act="prev" title="Previous (Left arrow)" aria-label="Previous">&#9664;</button>
    <div class="anim-title"><b class="anim-name pv-verb"></b><span class="pv-who"></span><span class="anim-where pv-meta"></span><span class="anim-msg" aria-live="polite"></span></div>
    <button type="button" class="nav" data-act="next" title="Next (Right arrow)" aria-label="Next">&#9654;</button>
  </div>
  <div class="pv-status" aria-live="polite"></div>
  <div class="anim-rate pv-rate">${vb('down', 'down', '👎', 'Thumbs down', '1')}${vb('meh', 'mid', '😐', 'Meh', '2')}${vb('up', 'up', '👍', 'Thumbs up', '3')}</div>
  <div class="pv-tally"></div>
  <div class="anim-save" aria-live="polite"></div>
  <div class="anim-actions">
    <button type="button" class="act" data-act="replay" title="Play it again (R, or tap the stage)">&#8634; Replay</button>
    <button type="button" class="act" data-act="skip" title="Skip to the next (N or Space; Shift goes back)">Skip &#9197;</button>
    <button type="button" class="act pv-owner" data-act="regen" title="Owner: write a new program for this one (G)">&#9881; Regenerate</button>
  </div>
  <div class="anim-filter" role="group" aria-label="Which ones">
    <button type="button" data-filter="unrated" title="Not rated by you yet">Unrated</button>
    ${mode === 'programs' ? '<button type="button" data-filter="failing" title="No program, or not validated">Failing</button>' : ''}
    <button type="button" data-filter="all" title="Everything">All</button>
  </div>
  <select class="pv-word" name="pv-word" aria-label="Which word"></select>
  <div class="anim-progress"><div class="bar"><i></i></div><span></span></div>
  <p class="anim-keys"><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> down, meh, up (then the next) <kbd>R</kbd> replay <kbd>N</kbd>/<kbd>Space</kbd> skip <kbd>&larr;</kbd><kbd>&rarr;</kbd> step through all <kbd>G</kbd> regenerate (owner). Drag to turn, wheel to zoom, tap the stage to replay.</p>
  <details class="anim-steps"><summary>Program</summary><ol></ol></details>
`;
}
