// Screenshots of the Phase 1 demo world: an overview, each station from the avenue, the far end, and first person.
//   node scripts/shots-demo.mjs http://localhost:8787 test-results/demo [look]
import { chromium } from 'playwright';
import fs from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:8787';
const out = process.argv[3] ?? 'test-results/demo';
const lookName = process.argv[4];
fs.mkdirSync(out, { recursive: true });
const executablePath = process.env.PW_CHROMIUM ?? (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch({ executablePath, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(`${base}/?preset=phase1`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => !!window.__game);
await page.addStyleTag({ content: '.lock-overlay, .toasts { display: none !important; }' });
if (lookName) await page.evaluate((l) => { window.__game.setLook?.(l); }, lookName);
await page.waitForTimeout(2500);

const shot = async (name, wait = 900) => {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: `${out}/${name}.png` });
  console.log(`saved ${name}`);
};
const look = (pos, yaw, pitch) => page.evaluate(([p, y, pt]) => { const g = window.__game; g.camera.teleport(p, y, pt, g.engine.world.player); }, [pos, yaw, pitch]);
const lookAt = async (target, from) => {
  const dx = target[0] - from[0];
  const dy = target[1] - from[1];
  const dz = target[2] - from[2];
  await look(from, Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
};

await lookAt([0, 0, 0], [0, 40, 56]);
await shot('00-overview', 2500);
// each station: stand on the far side of the avenue and look across at its sign's neighbourhood
const signs = await page.evaluate(() => window.__game.engine.world.list().filter((e) => e.word === 'sign').map((e) => ({ id: e.id, label: e.label, pos: e.pos, yaw: e.yaw ?? 0 })));
for (const s of signs) {
  if (s.label === 'phase 1 demo') continue;
  const a = (s.yaw * Math.PI) / 180;
  // a station's sign stands at its end nearest the spawn, so its middle is a few metres further north (-z)
  const target = Math.abs(s.yaw) === 90 ? [s.pos[0] - Math.sin(a) * 2, 0.6, s.pos[2] - 4.5] : [0, 1, s.pos[2] - 3];
  const from = [target[0] + Math.sin(a) * 9, 3.6, target[2] + Math.cos(a) * 9 + 1.5];
  await lookAt(target, from);
  await shot(`10-${s.label.replace(/[^a-z0-9]+/g, '-')}`);
}
// first person at the spawn, looking up the avenue
await page.evaluate(() => {
  const g = window.__game;
  g.camera.setMode('first', g.engine.world.player);
  g.engine.world.player.yaw = 0;
  g.engine.world.player.pitch = -0.05;
});
await shot('20-first-person', 1500);
console.log(`console errors: ${errors.length ? errors.slice(0, 5).join(' | ') : 'none'}`);
await browser.close();
