import { expect, test, type Page } from '@playwright/test';

/* eslint-disable @typescript-eslint/no-explicit-any */
async function enterVillage(page: Page): Promise<void> {
  await page.goto('/?preset=village');
  await page.fill('input[name=passcode]', 'test-pass');
  await page.press('input[name=passcode]', 'Enter');
  await page.waitForURL(/\/w\/[a-z]+-[a-z]+-\d{4}/);
  await page.waitForFunction(() => !!(window as any).__game);
}

test('village preset: structures load, views cycle, walls fade, the player walks into a house', async ({ page, isMobile }) => {
  // a whole generated village under a software GPU: slow frames, so this long walk-through gets more time
  test.setTimeout(210_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await enterVillage(page);
  const gens: string[] = await page.evaluate(() => (window as any).__game.engine.world.list().filter((e: any) => e.structure).map((e: any) => e.structure.gen));
  for (const g of ['bunker', 'gingerbread', 'house', 'lighthouse', 'witch_hut', 'yard', 'bridge']) expect(gens).toContain(g);
  const nStructures = gens.length;
  // structures are drawn with their own views, and the world has terrain with water
  await page.waitForFunction((n) => (window as any).__game.scene.structures.size === n, nStructures);
  expect(await page.evaluate(() => !!(window as any).__game.engine.world.terrain)).toBe(true);
  expect(await page.evaluate(() => !!(window as any).__game.scene.scene.getObjectByName('water'))).toBe(true);

  // view toolbar: first -> third -> free -> first; angle cycles in third person; walls toggle
  await page.click('button[data-view=view]');
  expect(await page.evaluate(() => (window as any).__game.camera.mode)).toBe('third');
  await expect(page.locator('button[data-view=view] .v')).toHaveText('3rd person');
  await page.click('button[data-view=angle]');
  await expect(page.locator('button[data-view=angle] .v')).toHaveText('bird');
  await page.click('button[data-view=walls]');
  await expect(page.locator('button[data-view=walls] .v')).toHaveText('solid');
  await page.click('button[data-view=walls]');
  await page.click('button[data-view=view]');
  expect(await page.evaluate(() => (window as any).__game.camera.mode)).toBe('free');
  await page.click('button[data-view=view]');
  expect(await page.evaluate(() => (window as any).__game.camera.mode)).toBe('first');
  // the choice is remembered on this device
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pw.view')!).angle)).toBe(2);

  if (!isMobile) {
    // hotkeys
    await page.keyboard.press('KeyV');
    expect(await page.evaluate(() => (window as any).__game.camera.mode)).toBe('third');
    await page.keyboard.press('KeyV');
    await page.keyboard.press('KeyV');
    expect(await page.evaluate(() => (window as any).__game.camera.mode)).toBe('first');

    // stand in front of house_1's doorway (found from the wall part with an opening), walk forward, end up inside
    await page.evaluate(() => {
      const g = (window as any).__game;
      const h = g.engine.world.get('house_1');
      const p = g.engine.world.player;
      const rot = (v: number[], deg: number) => {
        const c = Math.cos((deg * Math.PI) / 180);
        const s = Math.sin((deg * Math.PI) / 180);
        return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
      };
      // the doorway is the opening from the floor (windows have holes too, higher up)
      const isDoorway = (o: any) => !o.y;
      const wall = h.structure.parts.find((q: any) => q.t === 'wall' && q.openings?.some(isDoorway));
      const door = rot([wall.openings.find(isDoorway).at, 0, 0], wall.rot ?? 0).map((v, i) => v + wall.pos[i]);
      const out = rot([0, 0, 1], wall.rot ?? 0);
      const start = door.map((v, i) => v + out[i] * 1.6);
      const w = rot(start, h.yaw).map((v, i) => v + h.pos[i]);
      const wd = rot(door, h.yaw).map((v, i) => v + h.pos[i]);
      p.pos = [w[0], 0, w[2]];
      p.yaw = Math.atan2(-(wd[0] - w[0]), -(wd[2] - w[2]));
    });
    // inside its four walls by half a metre, in the house's own frame (standing in the doorway is not inside: with
    // quick frames the walk could stop on the threshold and the next step go along the front of the house)
    const isInside = () => {
      const g = (window as any).__game;
      const h = g.engine.world.get('house_1');
      const p = g.engine.world.player.pos;
      const r = (h.yaw * Math.PI) / 180;
      const dx = p[0] - h.pos[0];
      const dz = p[2] - h.pos[2];
      const lx = dx * Math.cos(r) - dz * Math.sin(r);
      const lz = dx * Math.sin(r) + dz * Math.cos(r);
      const walls = h.structure.parts.filter((q: any) => q.t === 'wall');
      const xs = walls.filter((w: any) => Math.abs((w.rot ?? 0) % 180) === 90).map((w: any) => w.pos[0]);
      const zs = walls.filter((w: any) => (w.rot ?? 0) % 180 === 0).map((w: any) => w.pos[2]);
      return lx > Math.min(...xs) + 0.5 && lx < Math.max(...xs) - 0.5 && lz > Math.min(...zs) + 0.5 && lz < Math.max(...zs) - 0.5;
    };
    await page.keyboard.down('KeyW');
    await page.waitForFunction(isInside, null, { timeout: 10000 }).catch(() => undefined);
    await page.keyboard.up('KeyW');
    expect(await page.evaluate(isInside)).toBe(true);

    // walk at a wall from inside: blocked, still inside
    await page.keyboard.down('KeyA');
    await page.waitForTimeout(1500);
    await page.keyboard.up('KeyA');
    const stillInside = await page.evaluate(() => {
      const g = (window as any).__game;
      const h = g.engine.world.get('house_1');
      const p = g.engine.world.player.pos;
      return Math.hypot(p[0] - h.pos[0], p[2] - h.pos[2]) < Math.hypot(h.structure.bounds.w, h.structure.bounds.d) / 2;
    });
    expect(stillInside).toBe(true);

    // on the bunker's first patio the ground is raised
    const bunkerBase = await page.evaluate(() => {
      const g = (window as any).__game;
      const b = g.engine.world.get('bunker_1');
      g.engine.world.player.pos = [b.pos[0], b.pos[1] + 3.4, b.pos[2]];
      return b.pos[1];
    });
    await page.waitForFunction((base) => (window as any).__game.engine.playerGround > base + 3, bunkerBase, { timeout: 8000 }).catch(() => undefined);
    expect(await page.evaluate(() => (window as any).__game.engine.playerGround)).toBeGreaterThan(bunkerBase + 3);
  }

  // a mock command that builds a custom structure streams a build step and the scene shows it
  await page.fill('.cmd input', 'build a wizard tower with a crooked hat');
  await page.press('.cmd input', 'Enter');
  // script time only advances as fast as frames come, and two software-rendered browsers make frames slow
  await page.waitForFunction((n) => (window as any).__game.scene.structures.size === n + 1, nStructures, { timeout: 45000 });
  await page.waitForFunction(() => !(window as any).__game.engine.busy, null, { timeout: 45000 });
  const tower = await page.evaluate(() => (window as any).__game.engine.world.list().find((e: any) => e.structure?.gen === 'custom'));
  expect(tower.scale).toBeCloseTo(1, 2);

  // time of day: the button cycles it, a command can set it, and it is saved with the world
  await page.click('button[data-view=time]');
  await expect(page.locator('button[data-view=time] .v')).toHaveText('sunset');
  await page.fill('.cmd input', 'it gets dark');
  await page.press('.cmd input', 'Enter');
  await page.waitForFunction(() => (window as any).__game.engine.world.sky === 'night', null, { timeout: 45000 });
  await expect(page.locator('button[data-view=time] .v')).toHaveText('night');
  // wait for the save to reach the server before reloading
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const g = (window as any).__game;
          const r = await fetch(`/api/worlds/${g.engine.world.slug}`);
          return ((await r.json()) as { world: { sky?: string } }).world.sky;
        }),
      { timeout: 20000, intervals: [500] },
    )
    .toBe('night');
  await page.reload();
  await page.waitForFunction(() => !!(window as any).__game);
  expect(await page.evaluate(() => (window as any).__game.engine.world.sky)).toBe('night');
  expect(await page.evaluate(() => (window as any).__game.engine.world.preset)).toBe('village');
  expect(await page.evaluate(() => !!(window as any).__game.engine.world.terrain)).toBe(true);
  expect(errors).toEqual([]);
});
