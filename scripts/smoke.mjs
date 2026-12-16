// Quick interaction check against a running server: node scripts/smoke.mjs http://localhost:8787/
import { chromium, devices } from 'playwright';
import fs from 'node:fs';

// ?preset skips the start screen; the page sets window.__game once a world is up
const url = new URL('?preset=village', process.argv[2] ?? 'http://localhost:8787/').href;
const out = process.argv[3] ?? 'test-results/smoke';
fs.mkdirSync(out, { recursive: true });
const executablePath = process.env.PW_CHROMIUM ?? (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch({ executablePath, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const pos = (page) => page.evaluate(() => window.__game.engine.world.player.pos.map((v) => +v.toFixed(2)));
const ready = (page) => page.waitForFunction(() => !!window.__game, null, { timeout: 30000 });

{
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: 'networkidle' });
  await ready(page);
  await page.waitForTimeout(500);
  const before = await pos(page);
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(600);
  await page.keyboard.up('KeyW');
  const after = await pos(page);
  console.log('desktop W:', before, '->', after, 'errors:', errors.length);
  await page.keyboard.press('Slash');
  const focused = await page.evaluate(() => document.activeElement?.tagName);
  console.log('slash focuses input:', focused === 'INPUT');
}
{
  const context = await browser.newContext({ ...devices['iPhone 14'] });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  await ready(page);
  await page.waitForTimeout(500);
  const before = await pos(page);
  // joystick drag on the left side: push "forward" for ~600ms
  const cdp = await context.newCDPSession(page);
  const touch = async (type, x, y) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', 80, 420);
  for (let i = 1; i <= 12; i++) {
    await touch('touchMove', 80, 420 - i * 5);
    await page.waitForTimeout(50);
  }
  await touch('touchEnd', 80, 360);
  const after = await pos(page);
  console.log('iphone joystick:', before, '->', after);
  await page.screenshot({ path: `${out}/iphone.png` });
}
await browser.close();
