// The phone check (design §7.7): profiles the engine's logic step in a town scene on a phone-sized page with the
// CPU slowed down, and reports what each part costs per step against the budget. Run against a server:
//   node scripts/phone-check.mjs http://localhost:8787/ [throttle=4] [seconds=15] [preset=village]
// Throttling is Chromium's CPU slowdown (a stand-in for a mid-range phone; the design assumes 3x); the numbers are
// JavaScript time inside the page, so a software GPU does not change them.
import { chromium, devices } from 'playwright';
import fs from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:8787/';
const throttle = Number(process.argv[3] ?? 4);
const seconds = Number(process.argv[4] ?? 15);
const preset = process.argv[5] ?? 'village';
const executablePath = process.env.PW_CHROMIUM ?? (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch({ executablePath, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
// the phone's page size and touch, drawn at 1x: the software GPU here is far slower than a phone's, and fewer pixels
// give more frames (and samples) without changing the logic step's cost
const ctx = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: Number(process.env.PHONE_DPR ?? 1) });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(new URL(`?preset=${preset}`, base).href, { waitUntil: 'networkidle' });
await page.waitForFunction(() => !!window.__game, null, { timeout: 60000 });
// let the first models build before measuring
await page.waitForTimeout(5000);
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });

await page.evaluate(() => {
  const g = window.__game;
  const e = g.engine;
  const stats = (window.__phoneStats = { step: [], scheduler: [], minds: [], offers: [], frames: [] });
  const wrap = (obj, name, key) => {
    const f = obj[name].bind(obj);
    obj[name] = (...a) => {
      const t = performance.now();
      const r = f(...a);
      stats[key].push(performance.now() - t);
      return r;
    };
  };
  wrap(e, 'logic', 'step');
  wrap(e.scheduler, 'update', 'scheduler');
  wrap(e.idle, 'tick', 'minds');
  // one offer query a frame for the player, where the build has offers (§2.6: phones run one query)
  const query = g.queryOffers;
  let last = performance.now();
  const frame = () => {
    const now = performance.now();
    stats.frames.push(now - last);
    last = now;
    if (query) {
      const t = performance.now();
      query(e, 'player', { radius: 8, limit: 6 });
      stats.offers.push(performance.now() - t);
    }
    if (!window.__phoneStop) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
});
await page.waitForTimeout(seconds * 1000);
const result = await page.evaluate(() => {
  window.__phoneStop = true;
  const s = window.__phoneStats;
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const pct = (a, p) => {
    if (!a.length) return 0;
    const b = [...a].sort((x, y) => x - y);
    return b[Math.min(b.length - 1, Math.floor(p * b.length))];
  };
  const row = (a) => ({ n: a.length, mean: +(a.length ? sum(a) / a.length : 0).toFixed(3), p95: +pct(a, 0.95).toFixed(3), max: +(a.length ? Math.max(...a) : 0).toFixed(3) });
  const w = window.__game.engine.world;
  return {
    entities: w.list().length,
    scripts: window.__game.engine.scheduler.scripts.size,
    step: row(s.step),
    scheduler: row(s.scheduler),
    minds: row(s.minds),
    offers: row(s.offers),
    frameMs: row(s.frames),
  };
});
console.log(JSON.stringify({ preset, throttle, seconds, device: 'Pixel 7', ...result, errors: errors.length }, null, 2));
await browser.close();
