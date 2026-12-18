import { repairEnabled, watchRepairs } from './app/repair';
import { setTownMap } from './render/textures';
import type { TownMap } from '../shared/city/town';
import '../shared/figure/catalog/index';
import type { Entity, TimeOfDay, Vec3, World } from '../shared/types';
import { TIMES_OF_DAY } from '../shared/types';
import { Engine } from '../shared/engine/index';
import { DevConsole } from './ui/dev-console';
import { compactWorld, fetchConfig, receiveModels, streamNdjson, type ClientConfig } from './net/api';
import { costLine } from './net/votes';
import { WorldStore, openWorld } from './app/state';
import { CONTRACT, type Step2 } from '../shared/program/schema';
import { starterWorld } from '../shared/engine/presets';
import { defaultSprite, renderHeight } from '../shared/engine/sizing';
import { SceneView } from './render/scene';
import * as THREE from 'three';
import { setSculptDetail, sculptStats } from './render/figure/cel';
import { setTransientSource } from './render/figure/view';
import { NameTags } from './render/labels';
import { DesktopInput } from './input/desktop';
import { TouchInput } from './input/touch';
import { PlayerController } from './app/player';
import { ANGLES, CameraRig, LOOKS, loadViewSettings, saveViewSettings, type ViewMode } from './app/camera';
import { Hud } from './ui/hud';
import { WorldsPanel } from './ui/worlds-panel';
import { createWorld, displayName, goToWorld, lastWorld, listWorlds, presetWorldSlug, recordVisit, rememberPresetWorld, takeFreshFlag } from './app/worlds';
import { GameSounds } from './audio/sounds';
import { SOUND_MODES } from './audio/mixer';
import { Traffic, setTrafficLook } from './traffic';
import { DriveButton, DriveController, drawDistance, driveInput, townSprites } from './drive';
import { queryOffers, warmOffers } from '../shared/engine/offers';
import { getOffAction, planActions, runAction, type ActionSlot } from '../shared/engine/player-actions';
import { swingAction } from '../shared/engine/swing';
import { anchorSetOf } from '../shared/program/rel';
import { ActionBar, buttonsOf } from './ui/actions';
import { TalkChips } from './ui/talk';
import { TalkController } from './app/talk';
import type { TalkSuggestions } from '../shared/talk';
import { warmGaits } from '../shared/engine/gait';
import { joltOf } from '../shared/engine/viewmodel';
import { PLAYER_BODY, REACH_M, bodyEye, bodySpecFor, headroom, partBoxes } from '../shared/engine/body';
import { Hijack } from './app/hijack';
import { RideControl } from './app/ride';
import { seatEye } from './app/body-eye';

declare global {
  interface Window {
    __game?: {
      world: World;
      engine: Engine;
      scene: SceneView;
      player: PlayerController;
      store: WorldStore;
      camera: CameraRig;
      ride: RideControl;
      sounds: GameSounds;
      traffic: Traffic | null;
      drive: DriveController | null;
      /** Sculpt jobs done, models loaded from the device's cache, worker time (for profiling). */
      sculpt: typeof sculptStats;
      /** What the actor can do nearby (design §2.6), for the console and the phone check. */
      queryOffers: typeof queryOffers;
      /** The dialogue chips' controller (app/talk.ts). */
      talk: TalkController;
      /** The action buttons as pressed (for scripted checks of what the player sees): a slot, or the start of a
       *  button's label ("Light "). */
      press: (slot: ActionSlot | string, target?: string, at?: Vec3) => string | null;
    };
  }
}

const VIEW_NAMES: Record<ViewMode, string> = { first: '1st person', third: '3rd person', free: 'free cam' };

/** What a phone player is told about the controls. */
const TOUCH_HINT = 'Bottom-left pad: walk (past the ring to run). Drag anywhere else to look. Tap a thing, or look at it, and use the buttons. Tap your own hands (or empty air) to swing what you hold.';

export async function startApp(canvas: HTMLCanvasElement, hudRoot: HTMLElement): Promise<void> {
  // the animation viewer: one model at a time, every act to play and rate (src/client/anim)
  if (location.pathname === '/anim') return (await import('./anim/viewer')).startAnimViewer(canvas, hudRoot);
  const coarse = isTouchFirst();
  const hud = new Hud(hudRoot, {
    onCommand: (text) => void onCommand(text),
    onUndo: () => void onUndo(),
    onReset: () => void onReset(),
    onShare: () => void onShare(),
    onWorlds: () => worldsPanel?.open(),
    onView: () => (click(), cycleView()),
    onAngle: () => (click(), cycleAngle()),
    onWalls: () => (click(), toggleWalls()),
    onLook: () => (click(), cycleLook()),
    onTime: () => (click(), cycleTime()),
    onSound: () => cycleSound(),
    costLine: () => costLine(),
  });
  let sounds: GameSounds | undefined;
  const click = () => sounds?.ui('click');
  let worldsPanel: WorldsPanel | undefined;
  const config: ClientConfig = await fetchConfig().catch(() => ({ spriteVersion: 'dev', llm: 'offline', needsPasscode: false, authed: true }));
  if (config.needsPasscode && !config.authed) {
    await hud.askPasscode(async (code) => {
      const r = await fetch('/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passcode: code }) });
      return r.ok;
    });
  }
  let world!: World;
  let created = false;
  let fresh = false;
  // the Town: every thing, real size, where you would find it; shared and read-only
  const atlas = location.pathname === '/town' || location.pathname === '/atlas';
  try {
    // the bare address asks where to go: a demo, a fresh meadow, the Atlas, or the last world
    const q = new URLSearchParams(location.search);
    if (atlas) {
      hud.setStatus('Building the town...');
      const r = await fetch('/api/town');
      if (!r.ok) throw new Error(`could not load the town (${r.status})`);
      world = ((await r.json()) as { world: World & { town?: TownMap } }).world;
      setTownMap((world as World & { town?: TownMap }).town ?? null);
      hud.setStatus('');
    } else if (!/^\/w\//.test(location.pathname) && !q.get('preset') && q.get('new') !== '1') {
      const last = lastWorld();
      const known = last ? listWorlds().find((w) => w.slug === last) : undefined;
      const choice = await hud.chooseStart(known ? displayName(known) : null);
      if (choice === 'phase1' || choice === 'village' || choice === 'gallery') {
        const pick = await presetWorldSlug(choice);
        fresh = pick.created;
        history.replaceState(null, '', `/w/${pick.slug}${location.search}`);
      } else if (choice === 'meadow') {
        history.replaceState(null, '', `/w/${await createWorld()}${location.search}`);
        fresh = true;
      } else if (choice === 'town') {
        location.assign('/town');
        return;
      } else if (choice === 'anim') {
        location.assign('/anim');
        return;
      }
    }
    if (!atlas) ({ world, created } = await openWorld());
    created ||= fresh;
    if (world.preset === 'phase1' || world.preset === 'village' || world.preset === 'gallery') rememberPresetWorld(world.preset, world.slug);
  } catch (e) {
    hud.toast(`${(e as Error).message}. Playing offline.`, 'error', 6000);
    world = starterWorld('local', (_word, kind) => defaultSprite(kind));
  }
  const slug = world.slug;
  let targetId: string | undefined;
  /** Where on the target the player clicked or tapped (world coords), when they did: the evil button reads
   *  someone's behind from it (program/mischief.ts `lookZone`). */
  let targetAt: Vec3 | undefined;
  let busy = false;
  // seeded by the world (its seed, else its slug), so every client of a world draws the same random numbers
  const engine = new Engine(world);
  // logic runs in fixed 1/30 s steps however long frames are, as on the server and in the validation harness, so
  // the same commands end in the same places on every machine; drawing slides between steps (design §7.6)
  engine.fixedStep = true;
  // figures read their walk cycle and wheel turns from the engine's moves
  setTransientSource((id) => engine.world.transient.get(id));
  sounds = new GameSounds(engine);
  const store = new WorldStore(engine, world, {
    onSaved: () => (atlas ? undefined : recordVisit(slug, engine.world.size)),
    onConflict: () => hud.toast('This world changed somewhere else, so it was reloaded.', 'info', 5000),
    onError: (msg) => hud.toast(msg, 'error'),
  });
  store.readOnly = atlas;
  // figures breathe and blink by themselves; in the town only the people out walking (and near you) wander
  if (atlas) engine.idle.filter = (e) => e.state.wander === true && Math.hypot(e.pos[0] - engine.world.player.pos[0], e.pos[2] - engine.world.player.pos[2]) < 60;
  const scene = new SceneView(canvas, config.spriteVersion, hudRoot);
  if (atlas) {
    // thousands of things: small things are drawn near, big things far (a person to ~90 m, a bus ~130 m, a
    // tower or a ship a few hundred), buildings further still; far models use their coarse versions, and the fog
    // only closes in at the edge of all that
    scene.cullRadius = coarse ? 30 : 46;
    scene.cullPerMetre = coarse ? 16 : 26;
    scene.cullFar = coarse ? 150 : 260;
    scene.cullStructures = coarse ? 220 : 380;
    scene.scene.fog = new THREE.Fog(scene.scene.fog!.color, scene.cullStructures * 0.45, scene.cullStructures * 1.05);
    scene.camera.far = scene.cullStructures * 1.6;
    scene.camera.updateProjectionMatrix();
    setSculptDetail(coarse ? 0.45 : 0.6);
    scene.nameTags = new NameTags(hudRoot, coarse ? 5.5 : 7.5, coarse ? 14 : 24);
  }
  // which drawings come apart into paper pieces (a tiny list; drawings load their rigs as they appear)
  await scene.rigs.init();
  const rigOf = (file: string) => scene.rigs.rigOf(file);
  engine.rigs = rigOf;
  const player = new PlayerController(engine.world.player);
  player.radius = () => engine.world.radius;
  player.resolveCollisions = (pos) => {
    engine.collidePlayer(pos);
    return engine.playerGround;
  };
  scene.setAvatar(config.avatar ?? { word: 'you', sprite: defaultSprite('human'), heightM: 1.5 });
  // a command that makes you do something moves a body like your avatar (engine/body.ts)
  engine.bodySpec = bodySpecFor(config.avatar?.word, config.avatar?.heightM ?? 1.5);
  const hijack = new Hijack();
  const rideCtl = new RideControl();
  let holdOn = false;
  /** What the player's body sat on last frame ('' standing, null no body): when it changes the view glides. */
  let seatWas: string | null = null;
  if (!atlas) recordVisit(slug, engine.world.size);
  if (atlas) {
    hud.toast('Welcome to Everytown: every thing there is, real size, where you would find it. Shops downtown, the zoo and parks east, houses west, the airport and works north, the harbour south. Signposts and maps show the way; click anything to see what it does.', 'info', 11000);
  } else if (created || takeFreshFlag(slug)) {
    const welcome: Record<string, string> = {
      phase1: 'The Phase 1 demo: the 89 things the new engine is built on. Walk up the avenue: the kitchen, seats, doors and switches, rides, critters, and a house to set on fire at the far end. Click things, or type what happens.',
      gallery: 'The visuals demo. Each thing stands three times: its old sprite, a paper cutout, and 3D. Click or tap them to make them react.',
      village: 'Welcome to the village. Walk into the houses, climb the bunker. V switches the view, L the look.',
    };
    hud.toast(welcome[world.preset ?? ''] ?? 'New world. The menu has Worlds to switch, and Copy link to share this one.', 'info', world.preset === 'phase1' ? 10000 : 7000);
  }
  const leave = async (): Promise<void> => {
    if (busy) throw new Error('Wait for the current command to finish first.');
    await store.save(true).catch(() => undefined);
  };
  worldsPanel = new WorldsPanel(hudRoot, slug, {
    onNew: async (preset) => {
      await leave();
      goToWorld(await createWorld(preset), true);
    },
    onOpen: async (target) => {
      await leave();
      goToWorld(target);
    },
  });

  /* ----- view: camera modes, angles, wall fading ----- */
  const rig = new CameraRig();
  rig.ground = (x, z) => engine.world.ground(x, z);
  rig.radius = () => engine.world.radius;
  const settings = loadViewSettings();
  rig.setAngle(settings.angle, engine.world.player);
  rig.setMode(settings.mode, engine.world.player);
  scene.fadeWalls = settings.fade;
  scene.look = atlas && settings.look === 'sprites' ? 'cel' : settings.look;
  // the look is drawing only: the engine simulates the same models in every look (riders in a car's seats hide
  // in the pictures look, which draws no seats)
  setTrafficLook(scene.look === 'sprites');
  const LOOK_NAMES = { sprites: 'sprites', paper: 'paper', origami: 'origami', toon: '3D', cel: 'cel' } as const;
  const refreshViewLabels = () => {
    const sound = sounds!.mixer.soundMode;
    hud.setViewLabels({ view: VIEW_NAMES[rig.mode], angle: rig.mode === 'third' ? ANGLES[rig.angle].name : '-', walls: scene.fadeWalls ? 'fade' : 'solid', look: LOOK_NAMES[scene.look], time: engine.world.sky, sound: sound === 'all' ? 'on' : sound === 'off' ? 'off' : 'no music' });
    saveViewSettings({ mode: rig.mode, angle: rig.angle, fade: scene.fadeWalls, look: scene.look });
  };
  const cycleLook = () => {
    scene.look = LOOKS[(LOOKS.indexOf(scene.look) + 1) % LOOKS.length];
    setTrafficLook(scene.look === 'sprites');
    hud.toast(
      scene.look === 'sprites'
        ? 'Look: the original sprites.'
        : scene.look === 'paper'
          ? 'Look: code-drawn paper cutouts, for the things that have one so far.'
          : scene.look === 'origami'
            ? 'Look: folded origami, for the things that have one so far.'
            : scene.look === 'cel'
              ? 'Look: sculpted cel-shaded models, for the things that have one so far.'
              : 'Look: code-drawn 3D, for the things that have one so far.',
      'info',
      2500,
    );
    refreshViewLabels();
  };
  /** Time of day lives in the world (saved and shared with the link); the button and T cycle it. */
  const cycleTime = () => {
    const order: TimeOfDay[] = ['day', 'sunset', 'night', 'dawn'];
    const next = order[(order.indexOf(engine.world.sky) + 1) % order.length];
    engine.setSky(next);
    store.markDirty();
    hud.toast(next === 'night' ? 'Night falls. Lamps and windows light up.' : `It is ${next === 'day' ? 'daytime' : next}.`, 'info', 1800);
    refreshViewLabels();
  };
  void TIMES_OF_DAY;
  const cycleView = () => {
    const mode = rig.cycleMode(engine.world.player);
    hud.toast(mode === 'first' ? 'First person.' : 'Third person. R cycles the angle.', 'info', 2500);
    refreshViewLabels();
  };
  const cycleAngle = () => {
    const a = rig.cycleAngle(engine.world.player);
    hud.toast(`Camera: ${a.name}.`, 'info', 1500);
    refreshViewLabels();
  };
  const toggleWalls = () => {
    scene.fadeWalls = !scene.fadeWalls;
    hud.toast(scene.fadeWalls ? 'Walls in the way fade out.' : 'Walls stay solid.', 'info', 1500);
    refreshViewLabels();
  };
  /** Sound: everything, effects without music, or off (remembered on this device); the button and M. */
  const cycleSound = () => {
    const m = sounds!.mixer;
    m.unlock();
    m.setSoundMode(SOUND_MODES[(SOUND_MODES.indexOf(m.soundMode) + 1) % SOUND_MODES.length]);
    click();
    hud.toast(m.soundMode === 'all' ? 'Sound and music on.' : m.soundMode === 'off' ? 'Sound off.' : 'Sound on, music off.', 'info', 1500);
    refreshViewLabels();
  };
  refreshViewLabels();

  /** Each typed command's text, by its script id (a failed chain's repair names it, app/repair.ts). */
  const typed = new Map<string, string>();
  // model repair of a chain that failed part way: off unless the page asks (?repair=1) and the server allows it
  if (repairEnabled(location.search)) {
    watchRepairs(
      engine,
      async (t) => !busy && runStream(`/api/worlds/${slug}/command`, { command: t, context: compactWorld(engine, targetId, 40, rigOf), contract: CONTRACT }, 'fixing...', t),
      (cmd) => typed.get(cmd),
    );
  }
  const onCommand = (text: string) => {
    store.pushUndo();
    sounds?.ui('send');
    return runStream(`/api/worlds/${slug}/command`, { command: text, context: compactWorld(engine, targetId, 40, rigOf), contract: CONTRACT }, 'thinking...', text);
  };
  const onUndo = async () => {
    if (busy) {
      hud.toast('Wait for the current command to finish.', 'info', 1500);
      return;
    }
    hud.toast((await store.undo()) ? 'Undid the last command.' : 'Nothing to undo.', 'info', 1500);
  };
  const onReset = async () => {
    if (busy) return;
    await store.reset();
    hud.toast(engine.world.list().some((e) => e.structure) ? 'Back to the village as it was.' : 'Back to the starter meadow.', 'info', 2000);
  };
  const onShare = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      hud.toast('Link copied. Open it anywhere to continue this world.', 'info', 3000);
    } catch {
      hud.toast(location.href, 'info', 6000);
    }
  };
  /**
   * A command's (or a hand-written script's, or a talk turn's) stream: its steps go into one script as they arrive.
   * A talk turn's script starts with the player's own line (`talk.first`), and `talk.onStep` sees each step.
   * False when it did not run (another was running).
   */
  const runStream = async (url: string, body: unknown, label: string, text?: string, talk?: { first: Step2; onStep: (step: Step2) => void }): Promise<boolean> => {
    if (busy) {
      hud.toast('Still working on the last one...', 'info', 1500);
      return false;
    }
    busy = true;
    hud.setBusy(true);
    hud.setStatus(label);
    const script = engine.open(undefined, text, { actor: 'player', verb: talk ? 'talk' : 'command' });
    if (text !== undefined) typed.set(script.id, text);
    if (talk) engine.append(script, talk.first);
    let count = 0;
    try {
      await streamNdjson(url, body, (ev) => {
        if (ev.t === 'model') {
          // a generated model, before the first step that uses its word (§4.8)
          receiveModels([ev]);
        } else if (ev.t === 'program') {
          // a program the ladder chose, before the call that pins it: binding happens here (§4.8)
          engine.learnProgram(ev.body);
        } else if (ev.t === 'step') {
          engine.append(script, ev.step, ev.res);
          talk?.onStep(ev.step);
          count++;
          hud.setStatus(`${label} (${count})`);
        } else if (ev.t === 'done' && ev.reason === 'contract') {
          // the server runs another contract: this page is out of date (§4.8)
          location.reload();
        } else if (ev.t === 'error' || ev.t === 'warn') {
          console.warn(`[command ${ev.t}]`, ev.msg);
        } else if (ev.t === 'done') {
          if (ev.steps === 0) {
            sounds?.ui('error');
            hud.toast(ev.reason === 'no json' ? 'The model did not answer with actions. Try again.' : 'Nothing happened. Try rephrasing.', 'error');
          } else if (!talk) sounds?.ui('done');
        }
      });
    } catch (e) {
      sounds?.ui('error');
      hud.toast(`Could not run that: ${(e as Error).message}`, 'error');
    } finally {
      engine.seal(script);
      busy = false;
      hud.setBusy(false);
      hud.setStatus('');
    }
    return true;
  };
  engine.on((ev) => {
    if (ev.type === 'say') {
      if (ev.id === 'player') {
        // the player's own line (a talk turn): over their body when one is drawn, else over the avatar or low in
        // the middle of the view (render/labels.ts)
        const onBody = !!engine.body && rig.mode !== 'first';
        scene.bubbles.say(onBody ? PLAYER_BODY : 'player', ev.text, ev.dur);
        if (onBody) scene.talk(PLAYER_BODY, Math.min(ev.dur, 0.35 + ev.text.length * 0.06));
      } else if (ev.id && engine.world.has(ev.id)) {
        scene.bubbles.say(ev.id, ev.text, ev.dur);
        scene.talk(ev.id, Math.min(ev.dur, 0.35 + ev.text.length * 0.06));
      }
      else hud.toast(ev.text, 'say', ev.dur * 1000);
    } else if (ev.type === 'warn') {
      // a full world is the player's news; the rest are for whoever made the act or the command
      if (ev.code === 'WORLD_FULL') hud.toast(ev.msg, 'error');
      else console.warn(`[${ev.code}]`, ev.msg, ev.cause);
    }
    else if (ev.type === 'effect') scene.effects.start(ev.key, ev.name, { entityId: ev.id, pos: ev.pos, dur: ev.dur, loop: ev.loop });
    else if (ev.type === 'effectStop') scene.effects.stop(ev.key);
    else if (ev.type === 'remove') scene.effects.stopEntity(ev.id);
    // a click: the reaction the engine picked (its line was said with it); things running their own act move by it
    else if (ev.type === 'poke') {
      if (ev.clip) scene.react(ev.id, ev.clip);
    }
    // gestures and whole-body moves from scripts and acts: code-drawn figures act them out with a clip
    else if (ev.type === 'anim') {
      scene.gesture(ev.id, ev.name);
      // in first person the player's own body is not drawn: a nod, a stomp or a spin of theirs dips the view
      // instead (their hands, when they do something, are drawn in it: scene.ts updateHands)
      if (ev.id === PLAYER_BODY && rig.mode === 'first') scene.bodyBeat = 1;
      // something done to the player themselves (a zap): their hands jolt
      if (rig.mode === 'first') scene.joltHands(joltOf(ev));
    }
    else if (ev.type === 'sky') refreshViewLabels();
  });
  if (new URLSearchParams(location.search).get('dev') === '1') {
    new DevConsole(hudRoot, (steps: Step2[]) => void runStream(`/api/worlds/${slug}/script`, { steps, context: compactWorld(engine, targetId, 40, rigOf) }, 'script...'));
  }

  /** A point of the window in normalised device coords. */
  const ndc = (x: number, y: number): [number, number] => [(x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1];
  const desktop = new DesktopInput(canvas);
  /** Swing what is held where the player faces (engine/swing.ts, universal rule 20): through the point looked at,
   *  when the crosshair is on something. False with empty hands (or riding, or mid-cooldown with nothing held). */
  const swingHeld = (): boolean => {
    if (drive?.active || !swingAction(engine)) return false;
    const hit = scene.pickPart(0, 0);
    const before = engine.swinging;
    // an undo point for a new swing, not for each of a chain's
    if (!before) store.pushUndo();
    if (engine.swing(hit?.point ?? null)) click();
    planAt = 0;
    return true;
  };
  desktop.onLockedClick = () => {
    // with something in hand a click swings it, like any action game (F still interacts with what is looked at)
    if (swingHeld()) return;
    // the crosshair, in the middle of the view, is never on your own hands (their stance keeps the middle clear), so
    // neither this nor the crosshair's target, every frame, spends the milliseconds looking for them
    const hit = scene.pickPart(0, 0);
    if (hit) engine.poke(hit.id, hit.piece);
  };
  desktop.onFreeClick = (x, y) => {
    // poke whatever was clicked (the piece of it, on a paper puppet; nothing on your own hands in first person, drawn
    // over what they hide), then lock the pointer so the click also starts looking around
    const [nx, ny] = ndc(x, y);
    const hit = scene.handsCover(nx, ny) ? null : scene.pickPart(nx, ny);
    if (hit) engine.poke(hit.id, hit.piece);
    // with the mouse free, the action buttons act on what was last clicked
    targetId = hit?.id;
    targetAt = hit?.point;
    hud.setTarget(hit ? (engine.world.get(hit.id)?.label ?? null) : null);
    return false;
  };
  const touch = coarse ? new TouchInput(canvas, hudRoot) : null;
  if (coarse) hudRoot.classList.add('touch');
  // the action buttons (pick up, put it in, eat, interact) on what you look at and what you carry
  /** A thing tapped on a phone stays the target a while, until you walk off from it. */
  let tapped: { id: string; at: number } | null = null;
  let planAt = 0;
  /** Where the player looks on the target: the crosshair's ray when it is on it (the middle of the view), else
   *  where they clicked or tapped it. What is put down, thrown, poured or put in goes to it (universal rule 19),
   *  and it is logged with the input it steers, so a replay aims the same without reading the view. */
  const aimPoint = (): Vec3 | undefined => {
    if (!targetId) return undefined;
    const mid = scene.pickPart(0, 0);
    if (mid && mid.id === targetId) return mid.point;
    return targetAt;
  };
  const pressAction = (slot: ActionSlot) => {
    if (drive?.active) return;
    const a = planActions(engine, targetId, aimPoint())[slot];
    if (!a?.run || a.disabled) return;
    click();
    runAction(engine, a.run, () => store.pushUndo());
    planAt = 0;
  };
  const actionBar = new ActionBar(hudRoot, pressAction, !coarse);
  // three lines to say to a person or an animal looked at, above the buttons (app/talk.ts)
  const talkUrl = `/api/worlds/${slug}/talk`;
  const talk = new TalkController({
    engine,
    chips: new TalkChips(actionBar.root, (i) => pickLine(i), !coarse),
    context: (id) => compactWorld(engine, id, 40, rigOf),
    suggest: async (body) => {
      const r = await fetch(talkUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`talk ${r.status}`);
      return (await r.json()) as TalkSuggestions;
    },
    say: (body, first, onStep) => {
      if (busy) {
        hud.toast('Still working on the last one...', 'info', 1500);
        return Promise.resolve(false);
      }
      store.pushUndo();
      const who = engine.world.get(body.target);
      return runStream(talkUrl, { ...body, contract: CONTRACT }, 'listening...', `say "${body.line}" to ${who?.label || who?.word || body.target}`, { first, onStep });
    },
    now: () => performance.now(),
  });
  const pickLine = (i: number) => {
    if (drive?.active) return;
    if (talk.pick(i)) click();
  };
  // Everytown's traffic, and driving any car you walk up to (E, or the Drive button)
  let traffic: Traffic | null = null;
  let drive: DriveController | null = null;
  let driveButton: DriveButton | null = null;
  const streets = atlas ? (world as World & { town?: TownMap }).town?.streets : undefined;
  if (streets) {
    const sprite = townSprites(engine);
    traffic = new Traffic(engine, streets, { viewDistance: (e) => drawDistance(scene, e), sprite });
    traffic.spawnAll(engine.world.player.pos);
    drive = new DriveController(engine, traffic, {
      avatarWord: config.avatar?.word ?? 'you',
      sprite,
      onChange: (driving) => {
        if (driving)
          hud.setHint(coarse ? 'Left thumb: drive and steer (pull back to brake and reverse). Right thumb: look.' : 'W/S drive and brake, A/D steer, Space handbrake, E get out, mouse looks round');
        else if (coarse) hud.setHint(TOUCH_HINT);
        else desktop.onLockChange?.(desktop.locked);
      },
      onCrash: (k) => (scene.effects.shake = Math.max(scene.effects.shake, 0.35 * k)),
      onMessage: (text) => hud.toast(text, 'info', 2000),
    });
    driveButton = new DriveButton(hudRoot, () => drive?.toggle(), !coarse);
  }
  if (!coarse) {
    // no overlay over the scene: the hint line says what a click does while the mouse is free
    const hint = (locked: boolean) =>
      hud.setHint(
        locked
          ? 'WASD walk, Shift run, Space jump, click or F to interact (click swings what you hold, H too), Q pick up or drop, G use, X eat or throw, 1 2 3 say a line, / type, Tab frees the mouse. V view, R angle, B walls, L look, T time, M sound'
          : 'Click the scene to look around. WASD walk, / type, Q F G X the action buttons, 1 2 3 the lines to say, V view, R angle, B walls, L look, T time, M sound',
      );
    hint(false);
    desktop.onLockChange = hint;
    desktop.onLockError = () => hud.toast('Could not capture the mouse. Click the scene again.', 'error');
    desktop.onRequestCommand = () => hud.focusInput();
    desktop.onHotkey = (code) => {
      if (code === 'KeyV') cycleView();
      else if (code === 'KeyR') cycleAngle();
      else if (code === 'KeyB') toggleWalls();
      else if (code === 'KeyL') cycleLook();
      else if (code === 'KeyT') cycleTime();
      else if (code === 'KeyM') cycleSound();
      else if (code === 'KeyE') {
        // riding (app/ride.ts): E gets off; else it gets in or out of a car in the town
        const off = getOffAction(engine);
        if (!off) drive?.toggle();
        else if (off.run) runAction(engine, off.run, () => store.pushUndo());
      } else if (code === 'KeyF') pressAction('interact');
      else if (code === 'KeyQ') pressAction('hold');
      else if (code === 'KeyG') pressAction('use');
      else if (code === 'KeyH') swingHeld();
      else if (code === 'KeyX') pressAction('extra');
      else if (code === 'KeyZ') pressAction('evil');
      else if (/^(Digit|Numpad)[123]$/.test(code)) pickLine(Number(code.slice(-1)) - 1);
    };
  } else {
    hud.setHint(TOUCH_HINT);
  }

  if (touch) {
    touch.onTap = (x, y) => {
      const [nx, ny] = ndc(x, y);
      // a tap on your own hands (first person, drawn over what they hide) is on them: nothing is poked, and the
      // target stays what it was
      // (with something in them, the tap swings it: engine/swing.ts)
      if (scene.handsCover(nx, ny)) {
        swingHeld();
        return;
      }
      const hit = scene.pickPart(nx, ny);
      const id = hit?.id ?? null;
      if (hit) engine.poke(hit.id, hit.piece);
      // a tap on nothing at all, with something in hand, swings it too
      else if (swingHeld()) return;
      const e = id ? engine.world.get(id) : undefined;
      targetId = e?.id;
      targetAt = e ? hit?.point : undefined;
      tapped = e ? { id: e.id, at: performance.now() } : null;
      hud.setTarget(e ? e.label : null);
      planAt = 0;
    };
  }

  /**
   * What a phone player looks at, with a little aim assist: of the things within 5 m ahead, the one drawn nearest
   * the middle of the view (within a fifth of the screen), so the toaster on a table is the toaster, not the table;
   * else whatever is in the middle of the view within 5 m (a house's door); else the nearest thing ahead within
   * 2.5 m.
   */
  const aim = new THREE.Vector3();
  const insideOther = (t: Entity): boolean => {
    const host = t.parent && t.anchor?.startsWith('@') ? engine.world.get(t.parent) : undefined;
    const a = host ? anchorSetOf(host)?.set.list.find((x) => x.name === t.anchor!.slice(1)) : undefined;
    return !!a && (a.type === 'slot' || a.type === 'inside');
  };
  const lookTarget = (): string | undefined => {
    const w = engine.world;
    const p = w.player;
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    const W = window.innerWidth, H = window.innerHeight;
    const reach = 0.2 * Math.min(W, H);
    let best: { id: string; px: number } | null = null;
    let ahead: { id: string; d: number } | null = null;
    for (const t of w.entities.values()) {
      // a thing inside another (the slice in the toaster's slot) is the other's: aim at the toaster
      if (t.hidden || t.local || t.id === p.held || t.structure || insideOther(t) || t.id === PLAYER_BODY || t.parent === PLAYER_BODY || t.id.startsWith('mischief_')) continue;
      const q = w.worldPos(t);
      const dx = q[0] - p.pos[0], dz = q[2] - p.pos[2];
      const d = Math.hypot(dx, dz);
      if (d > REACH_M || d < 0.05 || (dx * fx + dz * fz) / d < 0.3) continue;
      if (d < 2.5 && (dx * fx + dz * fz) / d > 0.6 && (!ahead || d < ahead.d)) ahead = { id: t.id, d };
      // its middle on the screen
      aim.set(q[0], q[1] + renderHeight(t) * 0.5, q[2]).project(scene.camera);
      if (aim.z > 1) continue;
      const px = Math.hypot(aim.x * W * 0.5, aim.y * H * 0.5) + d * 4;
      if (px < reach && (!best || px < best.px)) best = { id: t.id, px };
    }
    if (best) return best.id;
    const id = scene.pick(0, 0);
    const e = id ? w.get(id) : undefined;
    if (e && !e.local) {
      const q = w.worldPos(e);
      if (Math.hypot(q[0] - p.pos[0], q[2] - p.pos[2]) < REACH_M) return e.id;
    }
    return ahead?.id;
  };

  let last = performance.now();
  let paused = false;
  let faceDir: [number, number] | null = null;
  scene.sky.set(engine.world.sky, true);
  document.addEventListener('visibilitychange', () => {
    paused = document.hidden;
    last = performance.now();
  });

  /**
   * The parts of the code-drawn things near the body (not it, nor what it holds) as boxes, with the box round each
   * (`whole`, for a thing under 3 m: a tree is only its solid parts), and whether it is what the body sits on.
   */
  /** The underside of the lowest thing hanging over a seated body's eye (the top bunk over the bottom one). */
  const ceilingOver = (b: Entity, at: Vec3, eye: Vec3): number => {
    let low = Infinity;
    for (const t of engine.world.list()) {
      if (t.id === b.id || t.parent === b.id || t.hidden || t.structure) continue;
      const q = engine.world.renderPos(t);
      const r = t.heightM * t.scale;
      if (Math.abs(q[0] - at[0]) > r + 1.5 || Math.abs(q[2] - at[2]) > r + 1.5) continue;
      low = Math.min(low, headroom(partBoxes(t, q), eye[0], eye[2], at[1] + 0.3));
    }
    return low;
  };

  const loop = (now: number) => {
    requestAnimationFrame(loop);
    if (paused) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const move = touch ? touch.moveAxis() : desktop.moveAxis();
    const look = touch ? touch.consumeLook() : desktop.consumeLook();
    const sens = touch ? 0.005 : 0.0022;
    const p = engine.world.player;
    const [lo, hi] = rig.pitchLimits;
    player.pitchLimits = [lo, hi];
    let moving = false;
    let driving = !!drive?.active;
    // on a horse, a bike or in a car (app/ride.ts): the pad steers it, and only Get off gets down
    const wasSteering = rideCtl.steering;
    const steering = rideCtl.input(engine, move, !touch && desktop.sprint, !driving && rig.drivesPlayer, look, dt);
    if (steering && !wasSteering) hud.toast(coarse ? 'The pad steers. Push past the ring to go fast.' : 'WASD steers, Shift goes fast, E gets off.', 'info', 2500);
    // a command moving your body: your walking fights it, and enough of that breaks free (app/hijack.ts)
    const fight = driving || steering ? 'none' : hijack.update(engine, dt, rig.drivesPlayer ? move : [0, 0]);
    if (fight === 'free') hud.toast('You break free.', 'info', 1600);
    else if (fight === 'resist') {
      if (!holdOn) hud.toast('Hold on...', 'info', 1000);
      holdOn = true;
      scene.effects.shake = Math.max(scene.effects.shake, 0.1);
    } else if (hijack.struggle === 0) holdOn = false;
    if (driving) {
      drive!.update(dt, driveInput(move, desktop.upAxis > 0));
      desktop.consumeJump();
      // the car can go away under you (a command removed it, an undo): on foot from here
      driving = !!drive?.active;
    } else if (engine.body && !engine.rooted) {
      // sat on something, or taken somewhere by a command of yours: you go with the body and look round as you
      // like (nothing turns the view but you)
      desktop.consumeJump();
      if (!engine.mount && rig.drivesPlayer) {
        p.yaw -= look[0] * sens;
        p.pitch = Math.max(lo, Math.min(hi, p.pitch - look[1] * sens));
      }
    } else if (rig.drivesPlayer) {
      // (a body doing something where you stand goes where you walk: engine/body.ts)
      const before: [number, number] = [p.pos[0], p.pos[2]];
      player.update(dt, move, look, sens, desktop.sprint, desktop.consumeJump());
      const dx = p.pos[0] - before[0];
      const dz = p.pos[2] - before[1];
      if (Math.hypot(dx, dz) > 1e-4) {
        moving = true;
        faceDir = [dx, dz];
      }
    } else {
      desktop.consumeJump();
      engine.collidePlayer();
    }
    // riding a horse, a bike, a car: the camera follows the ride as it is drawn (app/ride.ts); sat on something,
    // the first-person eye is the body's (app/body-eye.ts); put on it or off it, the view glides there
    const riding = driving ? null : rideCtl.view(engine, p);
    const body = driving ? undefined : engine.body;
    const seat = body ? (body.parent ?? '') : null;
    if (seat !== seatWas && (seat || seatWas)) rig.glide();
    seatWas = seat;
    rig.eye = null;
    if (body?.parent && !riding) {
      const at = engine.world.renderPos(body);
      const eye = bodyEye(body, at);
      rig.eye = seatEye({ root: at, eye, heightM: body.heightM * body.scale, ground: engine.world.ground(at[0], at[2]), ceiling: ceilingOver(body, at, eye) });
    }
    const cam = driving ? drive!.camera(dt, look, sens) : rig.update(dt, riding ?? p, look, sens, { move, up: desktop.upAxis, fast: desktop.sprint });
    if (riding) p.pitch = riding.pitch;
    if (drive) driveButton?.set(drive.tick(dt), driving);
    if (!coarse) {
      if (desktop.locked) {
        const id = scene.pick(0, 0);
        const e = id ? engine.world.get(id) : undefined;
        targetId = e?.id;
        hud.setTarget(e ? e.label : null);
        hud.setCrosshair(true, !!e);
      } else hud.setCrosshair(false, false);
    } else if (now - planAt > 120) {
      // on a phone: a tapped thing while it is near and recent, else what is in the middle of the view, else the
      // nearest thing ahead within reach
      const pp = engine.world.player.pos;
      const near = (id: string, r: number) => {
        const t = engine.world.get(id);
        if (!t) return false;
        const q = engine.world.worldPos(t);
        return Math.hypot(q[0] - pp[0], q[2] - pp[2]) < r;
      };
      if (tapped && (now - tapped.at > 8000 || !near(tapped.id, 4))) tapped = null;
      const id = tapped?.id ?? lookTarget();
      if (id !== targetId) {
        targetId = id;
        targetAt = undefined;
        hud.setTarget(id ? (engine.world.get(id)?.label ?? null) : null);
      }
      hud.setCrosshair(rig.mode === 'first', !!id);
    }
    if (now - planAt > 120) {
      planAt = now;
      actionBar.set(driving ? {} : buttonsOf(planActions(engine, targetId, aimPoint())));
      // (not to what they ride: that one is under them)
      talk.update(driving || targetId === engine.mount?.id ? undefined : targetId);
    }
    // cars stay round what is drawn: the camera (it flies free of you in the free view)
    traffic?.update(dt, cam.pos);
    engine.update(dt);
    // on a ride in first person: the eye at the rider's eyes, its bob eased, turned with the ride
    const b = rig.mode === 'first' && !driving ? engine.body : undefined;
    const rideNow = b ? rideCtl.view(engine, p) : null;
    if (b && rideNow) {
      cam.pos = rideCtl.eye(bodyEye(b, engine.world.renderPos(b)), dt);
      cam.yaw = rideNow.yaw;
      cam.pitch = p.pitch;
    }
    scene.hideBody = rig.mode === 'first' && !driving && !!engine.body;
    // the player's own speech bubble hangs over the avatar's head when it is drawn
    scene.bubbles.playerTop = rig.showsAvatar && !driving && !engine.body ? [p.pos[0], p.pos[1] + (config.avatar?.heightM ?? 1.5) + 0.3, p.pos[2]] : null;
    // gaits and the offer table fill in a little each frame, so a first walk or a first query near new things
    // never stalls a frame mid-play
    warmGaits(engine, 1);
    warmOffers(engine, 1);
    store.tick();
    if (scene.sky.time !== engine.world.sky) {
      scene.sky.set(engine.world.sky);
      refreshViewLabels();
    }
    scene.setTerrain(engine.world.terrain);
    scene.sync(engine.world, dt, cam);
    scene.updateAvatar(p, rig.showsAvatar && !driving && !engine.body, moving, faceDir, cam, dt);
    scene.updateHands(rig.mode === 'first' && !driving, moving && player.onGround, cam, dt);
    scene.updateFades(cam, p, rig.mode !== 'first' || driving);
    scene.render(cam, dt);
    sounds!.update({
      dt,
      ears: cam.pos,
      yaw: cam.yaw,
      feet: p.pos,
      grounded: player.onGround,
      jumped: player.jumped,
      landed: player.landed,
      standing: player.ground,
      walking: rig.drivesPlayer && !driving,
      glow: scene.sky.glow,
    });
  };
  requestAnimationFrame(loop);
  void sounds.mixer.load().then(refreshViewLabels);
  window.__game = { world, engine, scene, player, store, camera: rig, ride: rideCtl, sounds, traffic, drive, sculpt: sculptStats, queryOffers, talk, press: (slot, target, at) => {
    const plan = planActions(engine, target, at);
    const a = slot in plan ? plan[slot as ActionSlot] : Object.values(plan).find((b) => b?.label.startsWith(slot));
    if (!a?.run || a.disabled) return null;
    runAction(engine, a.run);
    return a.label;
  } };
}

/** Phones and tablets: coarse pointer, or touch points without hover. Touch laptops keep desktop controls. */
function isTouchFirst(): boolean {
  if (matchMedia('(pointer: coarse)').matches) return true;
  return navigator.maxTouchPoints > 0 && !matchMedia('(hover: hover)').matches;
}
