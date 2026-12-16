// Phase 1d looks and particles, for review: state looks (toast, char, wet, frost, melt) in every look, a burning
// house, the kernel switch, and 200 burning things drawn in one particle draw call.
//   node scripts/shots-1d-looks.mjs http://localhost:8787 docs/review/1d-looks
// Builds its scenes from local things (outside the world's cap and its minds) beside the village, sets their
// meters by hand (the kernel is not needed), and reads renderer.info for the draw calls.
import { chromium } from 'playwright';
import fs from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:8787';
const out = process.argv[3] ?? 'docs/review/1d-looks';
fs.mkdirSync(out, { recursive: true });
const executablePath = process.env.PW_CHROMIUM ?? (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch({ executablePath, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const context = await browser.newContext({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 600)); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(`${base}/?preset=village`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => !!window.__game, null, { timeout: 60000 });
await page.addStyleTag({ content: '#hud, .lock-overlay, .toasts { display: none !important; }' });
await page.waitForTimeout(2000);

// the pictures look draws each word's own sprite, at its own height
const manifest = JSON.parse(fs.readFileSync(new URL('../assets/manifest.json', import.meta.url), 'utf8')).words;
const sprites = {};
for (const [word, alt] of [['slice of bread', 'bread'], ['cheese'], ['snowball'], ['teddy bear'], ['dog'], ['chair'], ['bucket'], ['book']]) {
  const m = manifest[word] ?? manifest[alt];
  sprites[word] = { sprite: { file: m.f, w: m.w, h: m.h }, heightM: m.hm };
}

// helpers in the page: make local things on a stage, set their meters, aim the camera
await page.evaluate((sprites) => {
  const g = window.__game;
  const w = g.engine.world;
  const h = {};
  h.mk = (id, word, x, z, extra = {}) => {
    const e = { id, word, label: word, ...sprites[word], pos: [x, w.ground(x, z), z], flip: false, scale: 1, tilt: 0, state: {}, effects: [], kind: 'object', solid: false, massClass: 'light', huge: false, createdAt: 0, yaw: 0, local: true, ...extra };
    w.add(e);
    return e;
  };
  h.clear = (prefix) => { for (const e of w.list()) if (e.id.startsWith(prefix)) w.remove(e.id); };
  h.look = (target, from) => {
    const [dx, dy, dz] = [target[0] - from[0], target[1] - from[1], target[2] - from[2]];
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.atan2(dy, Math.hypot(dx, dz));
    g.camera.teleport(from, yaw, pitch, w.player);
    window.__cam = { pos: from, yaw, pitch };
  };
  h.calls = () => {
    const s = g.scene;
    s.renderer.render(s.scene, s.camera);
    return s.renderer.info.render.calls;
  };
  window.__t = h;
  // every frame, the page's own and those stepped by hand below, draws from the camera set here (the free
  // camera's own update would otherwise nudge it between pictures)
  const sync = g.scene.sync.bind(g.scene);
  const render = g.scene.render.bind(g.scene);
  g.scene.sync = (m, dt, cam) => sync(m, dt, window.__cam ?? cam);
  g.scene.render = (cam, dt) => render(window.__cam ?? cam, dt);
}, sprites);

const shot = async (name, wait = 1200) => {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: `${out}/${name}.png` });
  console.log(`saved ${out}/${name}.png`);
};
// wait for every cel model to be sculpted and swapped in
const settle = async (ms = 2500) => {
  await page.waitForTimeout(ms);
  for (let i = 0; i < 60; i++) {
    const pending = await page.evaluate(() => window.__game.scene.figures.size && [...window.__game.scene.figures.values()].some((f) => f.celPending));
    if (!pending) break;
    await page.waitForTimeout(500);
  }
};

// ---- the stage: an open patch of the village's meadow, everything else hidden while we shoot
const STAGE = [40, 34];
await page.evaluate(() => { for (const e of window.__game.engine.world.list()) if (!e.structure) e.hidden = true; });

const LOOKS = ['cel', 'toon', 'paper', 'origami', 'sprite'];
for (const look of LOOKS) {
  // row A: bread browning 0 / 0.5 / 1.0, cheese melt 0 / 0.8, snowball melt 0 / 0.8
  await page.evaluate(([look, [sx, sz]]) => {
    const t = window.__t;
    t.clear('t_');
    const row = [
      ['slice of bread', 4, {}],
      ['slice of bread', 4, { sim: { brown: 0.5, temp: 130 }, state: { toasted: true } }],
      ['slice of bread', 4, { sim: { brown: 1, temp: 130 }, state: { toasted: true, burnt: true } }],
      ['cheese', 2.5, {}],
      ['cheese', 2.5, { sim: { melt: 0.8, temp: 70 } }],
      ['snowball', 4, {}],
      ['snowball', 4, { sim: { melt: 0.8, temp: 5 } }],
    ];
    row.forEach(([word, scale, extra], i) => t.mk(`t_a${i}`, word, sx - 1.65 + i * 0.55, sz, { scale, look, ...extra }));
    const y = window.__game.engine.world.ground(sx, sz);
    t.look([sx, y + 0.2, sz], [sx, y + 0.75, sz + 2.1]);
  }, [look, STAGE]);
  await settle();
  await shot(`a-toast-melt-${look}`);
  // row B: teddy plain / wet / frosted, dog wet / frosted, chair charred and burning
  await page.evaluate(([look, [sx, sz]]) => {
    const t = window.__t;
    t.clear('t_');
    const row = [
      ['teddy bear', 1, {}],
      ['teddy bear', 1, { sim: { wet: 1 }, state: { wet: true } }],
      ['teddy bear', 1, { sim: { frost: 1, temp: -10 }, state: { frozen: true } }],
      ['dog', 0.8, { sim: { wet: 1 }, state: { wet: true }, yaw: 90 }],
      ['dog', 0.8, { sim: { frost: 1, temp: -10 }, state: { frozen: true }, yaw: 90 }],
      ['chair', 0.6, { sim: { char: 0.7, temp: 600 }, state: { on_fire: true }, effects: ['fire', 'smoke'] }],
    ];
    row.forEach(([word, scale, extra], i) => t.mk(`t_b${i}`, word, sx - 2 + i * 0.8, sz, { scale, look, ...extra }));
    const y = window.__game.engine.world.ground(sx, sz);
    t.look([sx, y + 0.3, sz], [sx, y + 0.9, sz + 2.7]);
  }, [look, STAGE]);
  await settle();
  await shot(`b-wet-frost-char-${look}`);
}

// ---- the kernel switch: the same row with rules.kernel = false draws every thing plain
await page.evaluate(() => { window.__game.engine.world.rules.kernel = false; });
await shot('b-kernel-off-sprite', 1500);
await page.evaluate(() => { delete window.__game.engine.world.rules.kernel; window.__t.clear('t_'); });

// headless frames are slow (a frame can take seconds, and its step is clamped to 0.1 s), so particles are run
// forward by hand before a picture: `steps` scene updates of `dt` each, then a render
const step = (steps, dt = 0.05) => page.evaluate(([steps, dt]) => {
  const g = window.__game;
  for (let i = 0; i < steps; i++) g.scene.sync(g.engine.world, dt, window.__cam);
  g.scene.render(window.__cam, 0);
}, [steps, dt]);
const still = async (name) => {
  await step(60);
  await page.screenshot({ path: `${out}/${name}.png` });
  console.log(`saved ${out}/${name}.png`);
};

// ---- a burning house beside a plain one
await page.evaluate(() => {
  const g = window.__game;
  const w = g.engine.world;
  for (const e of w.list()) if (e.structure) e.hidden = !['house_1', 'house_2'].includes(e.id);
  const y = w.ground(-7.5, 14.5);
  window.__t.look([-7.5, y + 3, 14.5], [-3, y + 6, 27]);
});
await page.waitForTimeout(2500);
await still('c-house-before');
await page.evaluate(() => {
  const h = window.__game.engine.world.get('house_1');
  h.sim = { char: 0.7, temp: 600 };
  h.state.on_fire = true;
  h.effects = ['fire', 'smoke'];
});
await still('c-house-char-0.7-on-fire-near');
await page.evaluate(() => {
  const w = window.__game.engine.world;
  const y = w.ground(0, 15);
  window.__t.look([0, y + 3, 15], [0, y + 7, 36]);
});
await still('c-house-char-0.7-on-fire');
await page.evaluate(() => {
  const w = window.__game.engine.world;
  const h = w.get('house_1');
  h.state.on_fire = false;
  h.effects = [];
  h.sim = { char: 1 };
  const y = w.ground(-7.5, 14.5);
  window.__t.look([-7.5, y + 3, 14.5], [-3, y + 6, 27]);
});
await still('c-house-burnt-out');

// ---- 200 burning things: one draw call for every particle
const setup = await page.evaluate(async ([sx, sz]) => {
  const g = window.__game;
  const w = g.engine.world;
  const t = window.__t;
  for (const e of w.list()) if (e.structure) e.hidden = true;
  const y = w.ground(sx, sz);
  t.look([sx, y, sz - 12], [sx, y + 8, sz + 6]);
  await new Promise((r) => setTimeout(r, 2500));
  const particles = g.scene.scene.getObjectByName('particles');
  const before = { calls: t.calls(), particlesVisible: particles.visible };
  // time the particle system's own update in every frame from here on
  const fx = g.scene.effects;
  const times = (window.__fxTimes = []);
  const update = fx.update.bind(fx);
  fx.update = (...a) => {
    const t0 = performance.now();
    update(...a);
    times.push(performance.now() - t0);
  };
  const words = ['chair', 'teddy bear', 'bucket', 'book', 'slice of bread'];
  // a grid on dry ground (the meadow here has a stream through it)
  const spots = [];
  for (let r = 0; r < 40 && spots.length < 200; r++) for (let c = 0; c < 20 && spots.length < 200; c++) {
    const x = sx - 9.5 + c;
    const z = sz - 2 - r * 1.3;
    if (!w.wet(x, z, 0.6)) spots.push([x, z]);
  }
  for (let i = 0; i < spots.length; i++) {
    const [x, z] = spots[i];
    const word = words[i % words.length];
    t.mk(`f_${i}`, word, x, z, { scale: word === 'slice of bread' ? 3 : 1, sim: { char: 0.4, temp: 600 }, state: { on_fire: true }, effects: ['fire', 'smoke'] });
  }
  return before;
}, STAGE);
await settle(3000);
await still('d-200-burning-things');
const fires = await page.evaluate(() => {
  const g = window.__game;
  const s = g.scene;
  const fx = s.effects;
  const particles = s.scene.getObjectByName('particles');
  const withParticles = window.__t.calls();
  particles.visible = false;
  s.renderer.render(s.scene, s.camera);
  const without = s.renderer.info.render.calls;
  particles.visible = true;
  let meshesNamedParticles = 0;
  let sprites = 0;
  s.scene.traverse((o) => {
    if (o.name === 'particles') meshesNamedParticles++;
    if (o.isSprite && o.visible) sprites++;
  });
  const times = window.__fxTimes.slice().sort((a, b) => a - b);
  return {
    withParticles,
    without,
    particleCalls: withParticles - without,
    meshesNamedParticles,
    visibleSprites: sprites,
    instancesDrawn: particles.geometry.instanceCount,
    emitters: fx.emitterCount,
    live: fx.liveCount(),
    share: fx.share,
    burning: g.engine.world.list().filter((e) => e.state.on_fire).length,
    updateMs: { frames: times.length, median: times[Math.floor(times.length / 2)], p95: times[Math.floor(times.length * 0.95)], max: times[times.length - 1] },
  };
});
console.log('200 fires:', JSON.stringify({ before: setup, ...fires }));
fs.writeFileSync(`${out}/measurements.json`, JSON.stringify({ before: setup, ...fires }, null, 2) + '\n');
console.log(`console errors: ${errors.length ? errors.slice(0, 5).join(' | ') : 'none'}`);
await browser.close();
