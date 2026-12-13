import { expect, test } from '@playwright/test';

/* eslint-disable @typescript-eslint/no-explicit-any */
test('Everytown traffic: cars full of people drive the streets, and you can take one and drive it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard driving; the Drive button is the same toggle');
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await page.fill('input[name=passcode]', 'test-pass');
  await page.press('input[name=passcode]', 'Enter');
  await page.click('button[data-start=town]');
  await page.waitForURL((u) => u.pathname === '/town');
  await page.waitForFunction(() => !!(window as any).__game?.traffic, null, { timeout: 90_000 });

  // cars of all sorts, each with people in its seats
  const cars = await page.evaluate(() => {
    const g = (window as any).__game;
    return g.traffic.cars.map((c: any) => ({ id: c.id, word: c.e.word, riders: g.engine.world.children(c.id).filter((k: any) => k.anchor?.startsWith('@')).length }));
  });
  expect(cars.length).toBeGreaterThanOrEqual(20);
  for (const c of cars) expect(c.riders).toBeGreaterThanOrEqual(1);
  expect(new Set(cars.map((c: any) => c.word)).size).toBeGreaterThan(3);

  // they drive: step the traffic and see them go (a software renderer draws the town slowly)
  const moved = await page.evaluate(() => {
    const g = (window as any).__game;
    const before = new Map(g.traffic.cars.map((c: any) => [c.id, [c.x, c.z]]));
    for (let i = 0; i < 100; i++) {
      g.traffic.update(0.05, g.engine.world.player.pos);
      g.engine.update(0.05);
    }
    return g.traffic.cars.filter((c: any) => {
      const b = before.get(c.id) as number[] | undefined;
      return b && Math.hypot(c.x - b[0], c.z - b[1]) > 5;
    }).length;
  });
  expect(moved).toBeGreaterThan(cars.length / 2);

  // take a car out of traffic: its driver gets out, you are at the wheel, and it leaves the traffic
  const took = await page.evaluate(() => {
    const g = (window as any).__game;
    const c = g.traffic.cars[0];
    const driver = g.engine.world.children(c.id).find((k: any) => Math.hypot(...k.pos) < 1e-6);
    const hx = Math.sin(c.heading), hz = Math.cos(c.heading);
    g.engine.world.player.pos = [c.x - hz * (c.hw + 0.8), c.e.pos[1], c.z + hx * (c.hw + 0.8)];
    const ok = g.drive.toggle();
    const d = driver ? g.engine.world.get(driver.id) : null;
    return { ok, active: g.drive.active, id: c.id, inTraffic: !!g.traffic.get(c.id), driverSeated: !!d?.parent, you: g.engine.world.children(c.id).some((k: any) => k.state.you) };
  });
  expect(took).toMatchObject({ ok: true, active: true, inTraffic: false, driverSeated: false, you: true });
  await expect(page.locator('.drive-btn')).toHaveText(/Get out/);
  // E gets you out beside it; the car stays where it is
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('KeyE');
  await page.waitForFunction(() => !(window as any).__game.drive.active, null, { timeout: 10_000 });
  const out = await page.evaluate((id) => {
    const g = (window as any).__game;
    const e = g.engine.world.get(id);
    const p = g.engine.world.player.pos;
    return { d: Math.hypot(p[0] - e.pos[0], p[2] - e.pos[2]), parked: g.traffic.parked.has(id) };
  }, took.id);
  expect(out.d).toBeLessThan(8);
  expect(out.parked).toBe(true);

  // standing beside it, E takes the wheel again: drive mode, the chase camera, W drives it
  const parked = took.id;
  await expect(page.locator('.drive-btn')).toHaveText(/Drive the .*\(E\)/, { timeout: 10_000 });
  await page.keyboard.press('KeyE');
  await page.waitForFunction(() => (window as any).__game.drive.active, null, { timeout: 10_000 });
  const start = await page.evaluate((id) => [...(window as any).__game.engine.world.get(id).pos], parked);
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(1500);
  await page.keyboard.up('KeyW');
  // and the same controls stepped directly (a slow renderer gives few frames)
  const drove = await page.evaluate(
    ({ id, start }) => {
      const g = (window as any).__game;
      const keyed = Math.hypot(g.engine.world.get(id).pos[0] - start[0], g.engine.world.get(id).pos[2] - start[2]);
      const e = g.engine.world.get(id);
      const away = () => Math.hypot(e.pos[0] - start[0], e.pos[2] - start[2]);
      let total = keyed;
      // forward, or (parked nose to tail with another car) backward
      for (const throttle of [1, -1, 1]) {
        for (let i = 0; i < 45; i++) g.drive.update(1 / 30, { throttle, steer: 0, handbrake: false });
        total = Math.max(total, away());
      }
      const p = g.engine.world.player.pos;
      return { keyed, total, withCar: Math.hypot(p[0] - e.pos[0], p[2] - e.pos[2]) };
    },
    { id: parked, start },
  );
  expect(drove.keyed).toBeGreaterThan(0.2);
  expect(drove.total).toBeGreaterThan(2);
  expect(drove.withCar).toBeLessThan(0.01);
  await page.keyboard.press('KeyE');
  await page.waitForFunction(() => !(window as any).__game.drive.active, null, { timeout: 10_000 });
  expect(errors).toEqual([]);
});
