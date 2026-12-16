/**
 * The animation viewer (/anim): one code-drawn model at a time on a small stage, to flip through every word's act
 * click by click and rate it, two votes each a thumbs down, neutral or thumbs up and a comment: Motion (this click's
 * animation) and Look (how the word's model looks, one vote per word, shown on every click of it). Ratings are
 * stored on the server (/api/anim-ratings) for later rounds of animation work. Space steps on to the next
 * animation (every click of every word the filter wants, wrapping round).
 *
 * Every play starts from a fresh model: a new little world with just this thing, its setup run instantly (bread in
 * the toaster), the click entries before this one run instantly too (so the second click finds the toast the first
 * one made), then the chosen click plays live. Replays, resets and click changes are all that one step.
 */
import './anim.css';
import * as THREE from 'three';
import '../../shared/figure/catalog/index';
import type { Entity, Vec3, World } from '../../shared/types';
import { Engine, resolveFromFigure, type EngineEvent } from '../../shared/engine/index';
import { massClassFor } from '../../shared/engine/sizing';
import { getFigure } from '../../shared/figure/items';
import type { Figure } from '../../shared/figure/types';
import { SceneView } from '../render/scene';
import { sculptFor, unwantSculpt } from '../render/figure/cel';
import type { CameraPose } from '../app/camera';
import { fetchConfig } from '../net/api';
import { WordIndex } from './words';
import { nextStop } from './step';
import { LOOK, RatingStore, type Rating, type SaveState, type Score } from './ratings';

export type Filter = 'all' | 'unrated' | 'down' | 'commented';
/** The two votes: the motion of this click, the look of this word's model. */
export type VoteKind = 'motion' | 'look';
const FILTERS: Filter[] = ['all', 'unrated', 'down', 'commented'];
const PREFS_KEY = 'pw.anim';
const DEG = Math.PI / 180;
const STEP = 0.05;

declare global {
  interface Window {
    __anim?: AnimViewer;
  }
}

export async function startAnimViewer(canvas: HTMLCanvasElement, hudRoot: HTMLElement): Promise<void> {
  document.body.classList.add('anim-view');
  document.title = 'Animations - Paper World';
  const config = await fetchConfig().catch(() => null);
  if (config?.needsPasscode && !config.authed) await askPasscode(hudRoot);
  // the programs and models modes (1f): every offer on the set, and the generated models, to rate fast
  const mode = new URLSearchParams(location.search).get('mode');
  if (mode === 'programs' || mode === 'models') return (await import('./programs')).startProgramsViewer(canvas, hudRoot, mode, config);
  const words = new WordIndex();
  // a rating of a click past the end of a word's act (the act has since lost entries) is left out everywhere
  const ratings = new RatingStore((w) => words.clicks(w));
  const scene = new SceneView(canvas, config?.spriteVersion ?? 'dev', hudRoot);
  scene.look = 'cel';
  scene.sky.set('day', true);
  const viewer = new AnimViewer(canvas, scene, words, ratings, hudRoot);
  let problem: string | null = null;
  // without them nothing is sent (a rating then tries loading them again first), so nothing stored is overwritten unseen
  await ratings.load().catch((e: Error) => (problem = `${e.message}. Ratings will not be saved.`));
  viewer.start(problem);
  window.__anim = viewer;
}

interface Prefs {
  filter?: Filter;
  word?: string;
  auto?: boolean;
  steps?: boolean;
}

export class AnimViewer {
  readonly panel: HTMLDivElement;
  engine!: Engine;
  /** The model's entity id on the current stage (a fresh one each time the stage is rebuilt). */
  mainId = '';
  idx = 0;
  click = 0;
  filter: Filter = 'all';
  private autoNext = false;
  private gen = 0;
  private muted = false;
  private fig: Figure | null = null;
  private warnings: string[] = [];
  private shownKey = '';
  /* camera: an orbit round the model, framed to its size */
  private az = 0;
  private el = 0;
  private zoom = 1;
  private baseDist = 3;
  private halfH = 0.5;
  private readonly target = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();
  private readonly ray = new THREE.Raycaster();
  private prefetched: string[] = [];
  private suggestions: string[] = [];
  private pick = -1;
  private sayTimer: ReturnType<typeof setTimeout> | null = null;
  private urlTimer: ReturnType<typeof setTimeout> | null = null;
  /** The click is to play once the new stage's model is on screen (a frame or a few later, see loop). */
  private pendingPlay = false;
  private pendingSince = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    readonly scene: SceneView,
    readonly words: WordIndex,
    readonly ratings: RatingStore,
    root: HTMLElement,
  ) {
    this.panel = document.createElement('div');
    this.panel.className = 'anim-panel';
    this.panel.innerHTML = PANEL_HTML;
    root.appendChild(this.panel);
  }

  get word(): string {
    return this.words.words[this.idx];
  }

  /** Whether the current click is playing (for the Play button). */
  get playing(): boolean {
    return this.pendingPlay || !!this.engine?.busy;
  }

  start(problem: string | null): void {
    const prefs = loadPrefs();
    this.filter = prefs.filter && FILTERS.includes(prefs.filter) ? prefs.filter : 'all';
    this.autoNext = !!prefs.auto;
    (this.$('.anim-auto input') as HTMLInputElement).checked = this.autoNext;
    (this.$('.anim-steps') as HTMLDetailsElement).open = !!prefs.steps;
    this.wire();
    this.ratings.onSave = (s) => this.showSave(s);
    this.ratings.onChange = () => this.refreshRatings();
    if (problem) this.showSave({ state: 'error', msg: problem });
    // where to start: the link's word, else the last one looked at, else the first that the filter wants
    const q = new URLSearchParams(location.search);
    const asked = q.get('w');
    const start = asked && this.words.has(asked) ? asked : prefs.word && this.words.has(prefs.word) ? prefs.word : null;
    if (start) {
      const c = Number(q.get('c'));
      this.show(this.words.indexOf(start), asked === start && Number.isInteger(c) && c >= 1 ? c - 1 : undefined);
    } else {
      const first = this.matches(this.words.words[0]) ? 0 : this.scan(0, 1);
      this.show(first ?? 0);
    }
    this.loop();
  }

  /* ----- moving around ----- */

  /** Show a word (by index): fresh model, setup, then its first click (or `click`) plays. */
  show(idx: number, click?: number, play = true): void {
    this.ratings.flush();
    const word = this.words.words[idx];
    if (!word) return;
    const changed = idx !== this.idx || !this.fig;
    this.idx = idx;
    this.fig = getFigure(word);
    const n = this.words.clicks(word);
    this.click = Math.max(0, Math.min(n - 1, click ?? this.startClick(word)));
    if (changed) this.frame();
    this.restage(play);
    this.refresh();
    this.prefetch();
    // the link and the last word, once flipping pauses (Safari refuses too many history changes in a row)
    if (this.urlTimer) clearTimeout(this.urlTimer);
    this.urlTimer = setTimeout(() => {
      savePrefs({ word: this.word });
      try {
        history.replaceState(null, '', `/anim?w=${encodeURIComponent(this.word)}&c=${this.click + 1}`);
      } catch {
        /* throttled: the next pause tries again */
      }
    }, 250);
  }

  /** Next or previous word the filter wants (wrapping round). */
  nextWord(dir: 1 | -1, lastClick = false): void {
    const i = this.scan(this.idx, dir);
    if (i === null) {
      this.say(this.filter === 'all' ? 'No other words.' : `No other words are ${FILTER_NAMES[this.filter]}.`);
      return;
    }
    this.show(i, lastClick ? this.words.clicks(this.words.words[i]) - 1 : undefined);
  }

  /**
   * Space: the next (or previous) animation, through every click of every word the filter wants, wrapping round.
   * With a filter it stops only on the clicks the filter is about (an unrated one, a thumbs down, a comment); a word
   * that is wanted for its look alone opens on its first click (either way). With nothing else to go to it stays.
   */
  step(dir: 1 | -1): void {
    const w = (i: number) => this.words.words[i];
    const to = nextStop(
      { size: this.words.size, clicks: (i) => this.words.clicks(w(i)), matches: (i) => this.matches(w(i)), clickWanted: (i, c) => this.clickWanted(w(i), c) },
      this.idx,
      this.click,
      dir,
    );
    if (to) this.show(to.idx, to.click);
    else this.say(this.filter === 'all' ? 'No other animations.' : `No other words are ${FILTER_NAMES[this.filter]}.`);
  }

  /** Next or previous click entry; past the last (or first) it moves on to the next (or previous) word. */
  nextClick(dir: 1 | -1): void {
    const n = this.words.clicks(this.word);
    const c = this.click + dir;
    if (c < 0) this.nextWord(-1, true);
    else if (c >= n) this.nextWord(1);
    else this.show(this.idx, c);
  }

  /** Play the current click again from a fresh model. */
  play(): void {
    this.restage(true);
    this.refreshPlaying();
  }

  /** A fresh model with its setup (and the clicks before this one) run, waiting for Play. */
  reset(): void {
    this.restage(false);
    this.refreshPlaying();
  }

  /** A motion vote on this click (and, ticked, on to the next animation), or the look vote on this word's model. */
  rate(score: Score, kind: VoteKind = 'motion'): void {
    if (kind === 'look') {
      this.ratings.setScore(this.word, LOOK, score);
      return;
    }
    this.ratings.setScore(this.word, this.click, score);
    if (this.autoNext) {
      const at = `${this.idx}:${this.click}`;
      setTimeout(() => {
        if (`${this.idx}:${this.click}` === at) this.step(1);
      }, 350);
    }
  }

  setFilter(f: Filter): void {
    this.filter = f;
    savePrefs({ filter: f });
    this.refreshRatings();
    // a filter means "show me those": move on when this word is not one
    if (!this.matches(this.word)) this.nextWord(1);
  }

  /** Whether a word is one the filter wants: for one of its clicks' motion, or for its look. */
  matches(word: string): boolean {
    if (this.filter === 'all') return true;
    if (this.wanted(this.ratings.look(word))) return true;
    const n = this.words.clicks(word);
    for (let c = 0; c < n; c++) if (this.clickWanted(word, c)) return true;
    return false;
  }

  /** Whether the filter is about this click's motion vote. */
  private clickWanted(word: string, click: number): boolean {
    return this.filter === 'all' || this.wanted(this.ratings.get(word, click));
  }

  /** Whether the filter is about a vote (or the lack of one). */
  private wanted(r: Rating | undefined): boolean {
    if (this.filter === 'unrated') return (r?.score ?? null) === null;
    if (this.filter === 'down') return r?.score === -1;
    if (this.filter === 'commented') return !!r?.comment;
    return true;
  }

  /** The first (or last) click of a word the filter is about; the first (or last) of all when there is none. */
  private wantedClick(word: string, dir: 1 | -1): number {
    const n = this.words.clicks(word);
    for (let k = 0; k < n; k++) {
      const c = dir > 0 ? k : n - 1 - k;
      if (this.clickWanted(word, c)) return c;
    }
    return dir > 0 ? 0 : n - 1;
  }

  /** The click a word opens on: the first one the filter is about. */
  private startClick(word: string): number {
    return this.wantedClick(word, 1);
  }

  /** The next word index from `from` in `dir` the filter wants, or null when there is none. */
  private scan(from: number, dir: 1 | -1): number | null {
    const n = this.words.size;
    for (let k = 1; k <= n; k++) {
      const i = (((from + dir * k) % n) + n) % n;
      if (i === from) break;
      if (this.matches(this.words.words[i])) return i;
    }
    return null;
  }

  /* ----- the stage ----- */

  /** Build the stage afresh for the current word and click; `play` runs the click live. */
  private restage(play: boolean): void {
    const word = this.word;
    // what the last stage showed goes, its effects and bubbles with it
    if (this.engine) for (const e of this.engine.world.list()) this.scene.effects.stopEntity(e.id);
    const gen = ++this.gen;
    const id = `anim${gen}`;
    const res = resolveFromFigure(word);
    const world: World = { slug: 'anim', rev: 1, player: { pos: [0, 0, 4], yaw: 0, pitch: 0 }, entities: [], createdAt: 0, sky: 'day' };
    if (res) {
      const e: Entity = {
        id,
        word,
        label: word,
        sprite: { ...res.sprite },
        pos: [0, 0, 0],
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
        yaw: 0,
      };
      world.entities.push(e);
    }
    const engine = new Engine(world);
    engine.idle.enabled = false;
    engine.on((ev) => this.onEvent(ev, gen));
    this.engine = engine;
    this.mainId = id;
    this.warnings = [];
    this.placePlayer();
    this.muted = true;
    try {
      if (engine.setupAct(id)) settle(engine);
      for (let k = 0; k < this.click; k++) {
        this.runClick(k);
        settle(engine);
      }
    } finally {
      this.muted = false;
    }
    // the click starts once the scene has made this stage's model (its first gesture needs it there to play on)
    this.pendingPlay = play;
    this.pendingSince = performance.now();
    this.renderSteps();
  }

  private runClick(k: number): void {
    const e = this.engine.world.get(this.mainId);
    if (!e) return;
    if (this.fig?.act?.click?.length) {
      e.state.act_n = k;
      this.engine.act(this.mainId);
    } else this.engine.poke(this.mainId);
  }

  private onEvent(ev: EngineEvent, gen: number): void {
    if (gen !== this.gen) return;
    if (ev.type === 'warn') {
      // a step the engine could not run: worth knowing when rating
      this.warnings.push(`${ev.code}: ${ev.msg}`);
      if (!this.muted) this.renderSteps();
      return;
    }
    if (this.muted) return;
    const scene = this.scene;
    // effect keys restart with every stage's engine: keep each stage's apart
    if (ev.type === 'say') {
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

  /** Frame the camera to the model's size: big things from further away. */
  private frame(): void {
    const fig = this.fig;
    const h = fig?.heightM ?? 1;
    // a profile figure (vehicles, long animals) stands turned a quarter, its length along x
    const side = fig?.view === 'side';
    const hx = (side ? fig?.halfD : fig?.halfW) ?? 0.5;
    const hz = (side ? fig?.halfW : fig?.halfD) ?? 0.5;
    const cam = this.scene.camera;
    // a front-view thing faces +z; see a profile one from its side and nose
    this.az = side ? -32 * DEG : 24 * DEG;
    // low flat things (a rug, a pizza) from higher up
    this.el = h < 0.9 * Math.max(hx, hz) ? 38 * DEG : 14 * DEG;
    this.baseDist = fitDistance([hx, h / 2, hz], this.az, this.el, cam.fov, cam.aspect, 1.45);
    this.halfH = h / 2;
    this.zoom = 1;
    this.aim.set(0, this.halfH, 0);
    this.target.copy(this.aim);
    // the ground and the haze reach well past the model; a giant needs a bigger meadow
    const fogFar = Math.max(170, this.baseDist * 4);
    if (this.scene.scene.fog instanceof THREE.Fog) {
      this.scene.scene.fog.near = Math.max(30, this.baseDist * 1.6);
      this.scene.scene.fog.far = fogFar;
    }
    const ground = this.scene.scene.getObjectByName('ground');
    if (ground) ground.scale.setScalar(Math.max(1, fogFar / 180));
  }

  /** The camera this frame: an orbit round the model (it follows the model if an act walks it off). */
  private camPose(dt: number): CameraPose {
    const e = this.engine.world.get(this.mainId);
    if (e && !e.parent) {
      const p = this.engine.world.worldPos(e);
      this.aim.set(p[0], p[1] + this.halfH, p[2]);
    }
    this.target.lerp(this.aim, 1 - Math.exp(-dt * 4));
    // tiny things (an ant, a coin) are seen through a longer lens rather than from a centimetre away, where the
    // depth buffer and the ground's grain run out of precision
    const want = this.baseDist * this.zoom;
    const dist = Math.max(want, MIN_CAM_DIST);
    const ce = Math.cos(this.el);
    const t = this.target;
    const pos: Vec3 = [t.x + Math.sin(this.az) * ce * dist, t.y + Math.sin(this.el) * dist, t.z + Math.cos(this.az) * ce * dist];
    const cam = this.scene.camera;
    const near = Math.max(0.01, Math.min(0.05, dist * 0.02));
    const far = Math.max(400, dist * 8);
    const lens = dist / want;
    if (cam.near !== near || cam.far !== far || cam.zoom !== lens) {
      cam.near = near;
      cam.far = far;
      cam.zoom = lens;
      cam.updateProjectionMatrix();
    }
    pos[1] = Math.max(pos[1], 0.02);
    const dx = t.x - pos[0];
    const dy = t.y - pos[1];
    const dz = t.z - pos[2];
    return { pos, yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
  }

  /** The player stands by the camera (acts that come to you come toward the viewer). */
  private placePlayer(): void {
    const d = Math.min(40, Math.max(2, this.baseDist * this.zoom));
    const p = this.engine.world.player;
    p.pos = [this.aim.x + Math.sin(this.az) * d, 0, this.aim.z + Math.cos(this.az) * d];
    p.yaw = this.az;
  }

  /** Ask for the models next door, so flipping on finds them sculpted (and drop the last ask, if it is moot). */
  private prefetch(): void {
    const next: string[] = [];
    for (const dir of [1, -1] as const) {
      const i = this.scan(this.idx, dir);
      if (i !== null) next.push(this.words.words[i]);
    }
    for (const w of this.prefetched) if (w !== this.word && !next.includes(w)) unwantSculpt(w);
    next.forEach((w, k) => sculptFor(w, 6 + k * 3));
    this.prefetched = next;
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
      // a sculpted model appears when its sculpt is ready; a thing with no model (or a sculpt that never comes) waits a while at most
      if (this.pendingPlay && (this.scene.figures.has(this.mainId) || !this.fig || now - this.pendingSince > 5000)) {
        this.pendingPlay = false;
        this.runClick(this.click);
      }
      this.scene.render(cam, dt);
      this.refreshPlaying();
    };
    requestAnimationFrame(frame);
  }

  /* ----- input ----- */

  private wire(): void {
    const p = this.panel;
    p.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'prev-word') this.nextWord(-1);
      else if (act === 'next-word') this.nextWord(1);
      else if (act === 'prev-click') this.nextClick(-1);
      else if (act === 'next-click') this.nextClick(1);
      else if (act === 'play') this.play();
      else if (act === 'reset') this.reset();
      else if (act === 'next') this.step(1);
      else if (b.dataset.score !== undefined) this.rate(Number(b.dataset.score) as Score, b.closest<HTMLElement>('.anim-vote')?.dataset.kind === 'look' ? 'look' : 'motion');
      else if (b.dataset.filter) this.setFilter(b.dataset.filter as Filter);
      // a focused button would take the next Space press too
      b.blur();
    });
    (this.$('.anim-auto input') as HTMLInputElement).addEventListener('change', (e) => {
      const cb = e.target as HTMLInputElement;
      this.autoNext = cb.checked;
      savePrefs({ auto: this.autoNext });
      // like the buttons: a focused checkbox would take the next Space press
      cb.blur();
    });
    this.$('.anim-steps').addEventListener('toggle', (e) => savePrefs({ steps: (e.target as HTMLDetailsElement).open }));

    // the comments (one for the motion of this click, one for the look of this word): saved as you type (a moment
    // after you stop), Enter saves and leaves, Esc leaves
    const box = this.box('motion');
    const lookBox = this.box('look');
    for (const [b, kind] of [
      [box, 'motion'],
      [lookBox, 'look'],
    ] as const) {
      b.addEventListener('input', () => this.ratings.setComment(this.word, kind === 'look' ? LOOK : this.click, b.value));
      b.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape') {
          e.preventDefault();
          this.ratings.flush();
          b.blur();
        }
      });
      b.addEventListener('blur', () => this.ratings.flush());
    }

    // search with suggestions
    const input = this.$('.anim-search input') as HTMLInputElement;
    const list = this.$('.anim-suggest') as HTMLUListElement;
    const keyboard = matchMedia('(hover: hover)').matches;
    input.placeholder = `Search ${this.words.size.toLocaleString('en')} words${keyboard ? ' (/)' : ''}`;
    // a comment box is one short line until it is typed in (on a phone a small box at the end of its vote's row)
    for (const b of [box, lookBox]) b.placeholder = keyboard ? `💬 ${b.dataset.name} comment (${b.dataset.key}). Enter saves.` : '💬 Comment';
    const choose = (word: string | undefined) => {
      if (!word) return;
      input.value = '';
      this.suggest([]);
      input.blur();
      this.show(this.words.indexOf(word));
    };
    input.addEventListener('input', () => this.suggest(this.words.search(input.value)));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!this.suggestions.length) return;
        this.pick = (this.pick + (e.key === 'ArrowDown' ? 1 : -1) + this.suggestions.length) % this.suggestions.length;
        this.renderSuggest();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        choose(this.suggestions[Math.max(0, this.pick)] ?? this.words.search(input.value, 1)[0]);
      } else if (e.key === 'Escape') {
        input.value = '';
        this.suggest([]);
        input.blur();
      }
    });
    input.addEventListener('blur', () => setTimeout(() => this.suggest([]), 150));
    input.addEventListener('focus', () => this.suggest(this.words.search(input.value)));
    // a click picks (a touch that drags scrolls the list instead); holding the mouse down does not take the focus
    // from the input, so its blur does not hide the list first
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
      const li = (e.target as HTMLElement).closest('li');
      if (li) choose(li.dataset.word);
    });

    document.addEventListener('keydown', (e) => {
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('.modal')) return;
      const k = e.key;
      if (k === 'ArrowRight') this.nextWord(1);
      else if (k === 'ArrowLeft') this.nextWord(-1);
      else if (k === 'ArrowDown') this.nextClick(1);
      else if (k === 'ArrowUp') this.nextClick(-1);
      else if (k === ' ' || k === 'Spacebar') {
        // held down, the key repeats: one step per press is enough (sculpting a model takes a moment)
        if (!e.repeat) this.step(e.shiftKey ? -1 : 1);
      } else if (k === 'p' || k === 'P') this.play();
      else if (k === 'r' || k === 'R') this.reset();
      else if (k === '1') this.rate(-1);
      else if (k === '2') this.rate(0);
      else if (k === '3') this.rate(1);
      else if (k === '4') this.rate(-1, 'look');
      else if (k === '5') this.rate(0, 'look');
      else if (k === '6') this.rate(1, 'look');
      else if (k === 'c' || k === 'C') box.focus();
      else if (k === 'l' || k === 'L') lookBox.focus();
      else if (k === '/') input.focus();
      else return;
      e.preventDefault();
    });

    this.wireStage();
    window.addEventListener('pagehide', () => this.ratings.flush(true));
    window.addEventListener('beforeunload', (e) => {
      this.ratings.flush(true);
      // still on its way (or not saved at all): let the browser ask before the page goes
      if (this.ratings.pending) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  /** Drag to orbit, wheel or pinch to zoom, click or tap the model to play it again. */
  private wireStage(): void {
    const c = this.canvas;
    const pts = new Map<number, { x: number; y: number }>();
    let down: { x: number; y: number; t: number } | null = null;
    let dragged = false;
    let pinch0 = 0;
    let zoom0 = 1;
    const spread = () => {
      const [a, b] = [...pts.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture?.(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) {
        down = { x: e.clientX, y: e.clientY, t: performance.now() };
        dragged = false;
      } else if (pts.size === 2) {
        pinch0 = spread();
        zoom0 = this.zoom;
        dragged = true;
      }
    });
    c.addEventListener('pointermove', (e) => {
      const prev = pts.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        if (pinch0 > 0) this.zoom = clampZoom((zoom0 * pinch0) / Math.max(1, spread()));
        return;
      }
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) dragged = true;
      if (!dragged) return;
      this.az -= dx * 0.009;
      this.el = Math.max(-4 * DEG, Math.min(86 * DEG, this.el + dy * 0.007));
    });
    const up = (e: PointerEvent) => {
      if (!pts.delete(e.pointerId)) return;
      if (e.type === 'pointerup' && !pts.size && down && !dragged && performance.now() - down.t < 700 && this.hits(e.clientX, e.clientY)) this.play();
      if (!pts.size) down = null;
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoom = clampZoom(this.zoom * Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)));
      },
      { passive: false },
    );
  }

  /** Whether a screen point is on the model (or something of its act). */
  private hits(x: number, y: number): boolean {
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.scene.camera);
    const bodies: THREE.Object3D[] = [];
    for (const v of this.scene.figures.values()) if (v.root.visible) bodies.push(...v.pickables);
    return this.ray.intersectObjects(bodies, false).length > 0;
  }

  /* ----- the panel ----- */

  private $(sel: string): HTMLElement {
    return this.panel.querySelector(sel) as HTMLElement;
  }

  /** A vote's comment box. */
  private box(kind: VoteKind): HTMLTextAreaElement {
    return this.$(`.anim-vote[data-kind="${kind}"] .anim-comment`) as HTMLTextAreaElement;
  }

  /** Everything about the current word and click. */
  private refresh(): void {
    const word = this.word;
    const where = this.words.where(word);
    const n = this.words.clicks(word);
    this.$('.anim-name').textContent = word;
    this.$('.anim-where').textContent = [where.district, where.group].filter(Boolean).join(' · ');
    this.$('.anim-pos').textContent = `Word ${(this.idx + 1).toLocaleString('en')} of ${this.words.size.toLocaleString('en')}`;
    this.$('.anim-click').textContent = this.fig?.act?.click?.length ? `Click ${this.click + 1} of ${n}` : 'No act: a reaction';
    const key = `${word}\n${this.click}`;
    if (key !== this.shownKey) {
      this.shownKey = key;
      this.box('motion').value = this.ratings.get(word, this.click)?.comment ?? '';
      this.box('look').value = this.ratings.look(word)?.comment ?? '';
    }
    this.refreshRatings();
    this.refreshPlaying();
  }

  /** The rating buttons, the filter and the progress line. */
  private refreshRatings(): void {
    for (const kind of ['motion', 'look'] as const) {
      const r = kind === 'look' ? this.ratings.look(this.word) : this.ratings.get(this.word, this.click);
      for (const b of this.panel.querySelectorAll<HTMLButtonElement>(`.anim-vote[data-kind="${kind}"] .anim-rate button`))
        b.setAttribute('aria-pressed', String(r?.score !== undefined && r.score !== null && Number(b.dataset.score) === r.score));
      // the stored comment, unless it is being typed (it may arrive late: ratings that could not load at first)
      const box = this.box(kind);
      if (document.activeElement !== box && box.value !== (r?.comment ?? '')) box.value = r?.comment ?? '';
    }
    for (const b of this.panel.querySelectorAll<HTMLButtonElement>('.anim-filter button')) b.setAttribute('aria-pressed', String(b.dataset.filter === this.filter));
    // dots: one per click entry of this word, filled by its score
    const dots = this.$('.anim-dots');
    const n = this.words.clicks(this.word);
    let html = '';
    for (let c = 0; c < n; c++) {
      const s = this.ratings.get(this.word, c)?.score;
      html += `<i class="${s === 1 ? 'up' : s === 0 ? 'mid' : s === -1 ? 'down' : ''}${c === this.click ? ' at' : ''}"></i>`;
    }
    dots.innerHTML = html;
    const k = this.ratings.counts();
    const total = this.ratings.totalClicks;
    const num = (n: number) => n.toLocaleString('en');
    this.$('.anim-progress span').textContent = `Motion: ${num(k.scored)} of ${total === null ? '...' : num(total)} clicks rated (in ${num(k.words)} of ${num(this.words.size)} words). Look: ${num(k.looks.scored)} of ${num(this.words.size)} models rated.`;
    this.$('.anim-tally').textContent = `Motion 👍 ${k.up}  😐 ${k.mid}  👎 ${k.down}  💬 ${k.commented}\nLook 👍 ${k.looks.up}  😐 ${k.looks.mid}  👎 ${k.looks.down}  💬 ${k.looks.commented}`;
    (this.$('.anim-progress i') as HTMLElement).style.width = total ? `${Math.min(100, (100 * k.scored) / total).toFixed(1)}%` : '0';
  }

  private refreshPlaying(): void {
    const b = this.$('[data-act="play"]');
    const playing = this.playing;
    if (b.classList.contains('on') !== playing) {
      b.classList.toggle('on', playing);
      b.innerHTML = playing ? '&#9654; Playing' : '&#9654; Play';
    }
  }

  /** The act's steps as text (setup, then this click), with anything the engine skipped. */
  private renderSteps(): void {
    const ol = this.$('.anim-steps ol');
    const act = this.fig?.act;
    this.$('.anim-steps .setup').innerHTML = act?.setup?.length ? `<b>setup</b> ${esc(act.setup.map(fmtStep).join('; '))}` : '';
    const lines: string[] = [];
    const steps = act?.click?.[this.click];
    if (steps) for (const s of steps) lines.push(`<li>${esc(fmtStep(s))}</li>`);
    else lines.push('<li>a random reaction</li>');
    for (const w of this.warnings.slice(0, 4)) lines.push(`<li class="warn">${esc(w)}</li>`);
    ol.innerHTML = lines.join('');
  }

  private suggest(list: string[]): void {
    this.suggestions = list;
    this.pick = list.length ? 0 : -1;
    this.renderSuggest();
  }

  private renderSuggest(): void {
    const ul = this.$('.anim-suggest') as HTMLUListElement;
    ul.hidden = !this.suggestions.length;
    ul.innerHTML = this.suggestions
      .map((w, i) => {
        const where = this.words.where(w);
        const rated = this.ratings.of(w)?.size || this.ratings.look(w) ? ' rated' : '';
        return `<li role="option" data-word="${esc(w)}" class="${i === this.pick ? 'on' : ''}${rated}"><b>${esc(w)}</b><span>${esc(where.district)} · ${esc(where.group)}</span></li>`;
      })
      .join('');
  }

  private showSave(s: SaveState): void {
    const el = this.$('.anim-save');
    el.className = `anim-save ${s.state}`;
    el.textContent = s.state === 'saving' ? 'Saving...' : s.state === 'saved' ? 'Saved' : s.state === 'error' ? s.msg : '';
  }

  /** A short line under the title (a thing's words with nobody to say them, or a note). */
  private say(text: string): void {
    const el = this.$('.anim-msg');
    el.textContent = text;
    if (this.sayTimer) clearTimeout(this.sayTimer);
    this.sayTimer = setTimeout(() => (el.textContent = ''), 3000);
  }
}

/** The camera never comes closer than this (metres); smaller things get a longer lens instead. */
const MIN_CAM_DIST = 0.35;

/**
 * How far away a camera at azimuth `az` and elevation `el` (radians) must stand from the centre of a box of these
 * half extents so the whole box fits in view with `margin` to spare (`fov` vertical, degrees).
 */
export function fitDistance(half: [number, number, number], az: number, el: number, fov: number, aspect: number, margin = 1.2): number {
  const b = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
  const f = [-b[0], -b[1], -b[2]];
  const r = [Math.cos(az), 0, -Math.sin(az)];
  // up = right x forward
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const tanV = Math.tan(((fov / 2) * Math.PI) / 180);
  const tanH = tanV * Math.max(0.3, aspect);
  let d = 0;
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1]) {
        const c = [sx * half[0], sy * half[1], sz * half[2]];
        const along = c[0] * f[0] + c[1] * f[1] + c[2] * f[2];
        const x = Math.abs(c[0] * r[0] + c[1] * r[1] + c[2] * r[2]);
        const y = Math.abs(c[0] * u[0] + c[1] * u[1] + c[2] * u[2]);
        // depth of the corner in front of the camera is d + along
        d = Math.max(d, (margin * x) / tanH - along, (margin * y) / tanV - along, -along + Math.hypot(...half) * 0.1);
      }
  return d;
}

/** Run a stage's engine until its acts are done (at most `max` seconds), then a moment more for things to land. */
function settle(engine: Engine, max = 20): void {
  for (let t = 0; t < max && engine.busy; t += STEP) engine.update(STEP);
  for (let i = 0; i < 10; i++) engine.update(STEP);
}

/** Whether a key press goes into a text box (where the viewer's single-key shortcuts must not fire). */
function typing(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  return t instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(t.type);
}

function clampZoom(z: number): number {
  return Math.max(0.12, Math.min(8, z));
}

/** One act step as a line of text: `operate lever to down`, `say "Ding!"`, `together: ... + ...`. */
export function fmtStep(s: unknown): string {
  if (!s || typeof s !== 'object') return String(s);
  const x = s as Record<string, unknown>;
  if (x.op === 'par' && Array.isArray(x.do)) return `together: ${x.do.map(fmtStep).join(' + ')}`;
  const bits = [String(x.op)];
  for (const [k, v] of Object.entries(x)) {
    if (k === 'op' || (k === 'id' && v === 'self')) continue;
    if (k === 'text') bits.push(JSON.stringify(v));
    else bits.push(`${k} ${typeof v === 'object' ? JSON.stringify(v).replace(/"/g, '') : String(v)}`);
  }
  return bits.join(' ');
}

const FILTER_NAMES: Record<Filter, string> = { all: 'here', unrated: 'unrated', down: 'thumbs down', commented: 'commented' };

/**
 * One vote's row: its name and what it is about, the three buttons (keys `keys`), and its comment box (key `key`),
 * one line until you type in it.
 */
function voteHtml(kind: VoteKind, name: string, short: string, about: string, keys: [string, string, string], key: string): string {
  const btn = (score: number, cls: string, emoji: string, label: string, k: string) =>
    `<button type="button" data-score="${score}" class="${cls}" title="${name}: ${label.toLowerCase()} (${k})" aria-label="${name}: ${label}">${emoji}<small>${k}</small></button>`;
  return `<section class="anim-vote" data-kind="${kind}" aria-label="${name} vote" title="${name}: ${about}">
    <div class="anim-vote-head"><b>${name}</b><span>${short}</span></div>
    <div class="anim-rate">${btn(-1, 'down', '👎', 'Thumbs down', keys[0])}${btn(0, 'mid', '😐', 'Neutral', keys[1])}${btn(1, 'up', '👍', 'Thumbs up', keys[2])}</div>
    <textarea class="anim-comment" name="anim-comment-${kind}" maxlength="1000" rows="1" data-name="${name}" data-key="${key}" aria-label="${name} comment" title="${name} comment (${key}). Enter saves, Esc leaves the box."></textarea>
  </section>`;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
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

/** The passcode, when the viewer is opened directly (the start screen asks for it otherwise). */
function askPasscode(root: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<form class="card passform"><h2>Paper World</h2><p>Enter the passcode to see and rate the animations.</p>
      <input type="password" name="passcode" autocomplete="current-password" placeholder="passcode" />
      <button type="submit">Enter</button><div class="passerr"></div></form>`;
    root.appendChild(modal);
    const form = modal.querySelector('form')!;
    const input = modal.querySelector('input')!;
    const err = modal.querySelector('.passerr')!;
    setTimeout(() => input.focus(), 50);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const r = await fetch('/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passcode: input.value }) }).catch(() => null);
      if (r?.ok) {
        modal.remove();
        resolve();
      } else {
        err.textContent = 'That is not it. Try again.';
        input.select();
      }
    });
  });
}

const PANEL_HTML = `
  <div class="anim-top">
    <a class="anim-home" href="/" title="Back to the start">&larr;</a>
    <h1>Animations</h1>
    <nav class="pv-modes" aria-label="Viewer mode"><a href="/anim" aria-current="page">Clicks</a><a href="/anim?mode=programs">Programs</a><a href="/anim?mode=models">Models</a></nav>
    <div class="anim-search">
      <input type="search" name="anim-search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" aria-label="Search words" />
      <ul class="anim-suggest" role="listbox" hidden></ul>
    </div>
    <span class="anim-pos"></span>
  </div>
  <div class="anim-word">
    <button type="button" class="nav" data-act="prev-word" title="Previous word (Left arrow)" aria-label="Previous word">&#9664;</button>
    <div class="anim-title"><b class="anim-name"></b><span class="anim-where"></span><span class="anim-msg" aria-live="polite"></span></div>
    <button type="button" class="nav" data-act="next-word" title="Next word (Right arrow)" aria-label="Next word">&#9654;</button>
  </div>
  <div class="anim-clickrow">
    <button type="button" class="nav small" data-act="prev-click" title="Previous click (Up arrow)" aria-label="Previous click">&#9650;</button>
    <div class="anim-clickinfo"><span class="anim-click"></span><span class="anim-dots"></span></div>
    <button type="button" class="nav small" data-act="next-click" title="Next click (Down arrow)" aria-label="Next click">&#9660;</button>
  </div>
  <div class="anim-actions">
    <button type="button" class="act" data-act="play" title="Play it again (P, or click the model)">&#9654; Play</button>
    <button type="button" class="act" data-act="reset" title="Fresh model, setup run again (R)">&#8634; Reset</button>
    <button type="button" class="act" data-act="next" title="Next animation (Space; Shift+Space goes back)">Next &#9197;</button>
  </div>
  ${voteHtml('motion', 'Motion', 'this click', 'this click&rsquo;s animation', ['1', '2', '3'], 'C')}
  ${voteHtml('look', 'Look', 'the model', 'how the model looks (one vote per word)', ['4', '5', '6'], 'L')}
  <div class="anim-save" aria-live="polite"></div>
  <div class="anim-filter" role="group" aria-label="Which words">
    <button type="button" data-filter="all" title="Every word">All</button>
    <button type="button" data-filter="unrated" title="Words with a click's motion or the model's look not rated yet">Unrated</button>
    <button type="button" data-filter="down" title="Words with a thumbs down, motion or look" aria-label="Thumbs down">👎</button>
    <button type="button" data-filter="commented" title="Words with a comment, motion or look">Commented</button>
  </div>
  <label class="anim-auto"><input type="checkbox" /> Next animation after a motion vote</label>
  <p class="anim-keys"><kbd>Space</kbd> next animation (<kbd>Shift</kbd>+<kbd>Space</kbd> back) <kbd>&larr;</kbd><kbd>&rarr;</kbd> word <kbd>&uarr;</kbd><kbd>&darr;</kbd> click <kbd>P</kbd> play again <kbd>R</kbd> reset <kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> motion <kbd>4</kbd><kbd>5</kbd><kbd>6</kbd> look <kbd>C</kbd> motion comment <kbd>L</kbd> look comment <kbd>/</kbd> search. Drag to turn, wheel or pinch to zoom.</p>
  <div class="anim-progress"><div class="bar"><i></i></div><span></span><div class="anim-tally"></div></div>
  <details class="anim-steps"><summary>Steps</summary><div class="setup"></div><ol></ol></details>
`;
