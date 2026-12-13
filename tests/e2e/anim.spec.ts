import { expect, test } from '@playwright/test';

/* eslint-disable @typescript-eslint/no-explicit-any */
// window.__anim is the animation viewer, exposed for tests (see src/client/anim/viewer.ts).
const kids = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const a = (window as any).__anim;
    return a.engine.world.children(a.mainId).map((e: any) => e.word);
  });

test('start screen -> Animations: search, setup, play, flip, rate with a comment, and the rating survives a reload', async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  // the projects run side by side on one database: each rates its own click entry of the toaster
  const click = isMobile ? 2 : 0;
  await page.goto('/');
  await page.fill('input[name=passcode]', 'test-pass');
  await page.press('input[name=passcode]', 'Enter');
  // a clean slate for that click (the e2e database outlives a run)
  expect((await page.request.put('/api/anim-ratings', { data: { word: 'toaster', click, score: null, comment: '' } })).status()).toBe(200);

  await page.click('button[data-start=anim]');
  await page.waitForURL((u) => u.pathname === '/anim');
  await page.waitForFunction(() => !!(window as any).__anim, null, { timeout: 30_000 });

  // search with suggestions
  await page.fill('.anim-search input', 'toaster');
  await expect(page.locator('.anim-suggest li[data-word="toaster"]')).toBeVisible();
  // a tap on a suggestion picks it (a drag would scroll the list); a keyboard takes the top one with Enter
  if (isMobile) await page.tap('.anim-suggest li[data-word="toaster"]');
  else await page.press('.anim-search input', 'Enter');
  await expect(page.locator('.anim-name')).toHaveText('toaster');
  await expect(page.locator('.anim-where')).toContainText('Kitchen');
  await expect(page.locator('.anim-click')).toHaveText('Click 1 of 3');
  await page.waitForURL((u) => u.searchParams.get('w') === 'toaster');

  // reset: a fresh toaster with its setup run, so bread sits in both slots
  await page.click('[data-act=reset]');
  expect(await kids(page)).toEqual(['slice of bread', 'slice of bread']);
  // play: the lever goes down and the bread comes up as toast, starting only once the fresh model is on screen
  await page.evaluate(() => {
    const a = (window as any).__anim;
    const run = a.runClick;
    a.runClick = function (this: any, k: number) {
      (window as any).__modelThere = a.scene.figures.has(a.mainId);
      return run.call(this, k);
    };
  });
  await page.click('[data-act=play]');
  expect(await page.evaluate(() => (window as any).__anim.playing)).toBe(true);
  await page.waitForFunction(() => {
    const a = (window as any).__anim;
    return a.engine.world.children(a.mainId).filter((e: any) => e.word === 'toast').length === 2;
  }, null, { timeout: 30_000 });
  expect(await page.evaluate(() => (window as any).__modelThere)).toBe(true);

  // flipping through clicks and words (keys on a keyboard, buttons on a phone)
  if (!isMobile) {
    // the auto-advance checkbox, ticked and unticked, does not keep the keys for itself
    await page.click('.anim-auto input');
    await page.click('.anim-auto input');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.anim-click')).toHaveText('Click 2 of 3');
    // the second click starts from what the first one made: toast in the slots
    expect(await kids(page)).toEqual(['toast', 'toast']);
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.anim-click')).toHaveText('Click 1 of 3');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.anim-name')).not.toHaveText('toaster');
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.anim-name')).toHaveText('toaster');
  } else {
    await page.click('[data-act=next-click]');
    await expect(page.locator('.anim-click')).toHaveText('Click 2 of 3');
    await page.click('[data-act=prev-click]');
    await expect(page.locator('.anim-click')).toHaveText('Click 1 of 3');
    await page.click('[data-act=next-click]');
    await page.click('[data-act=next-click]');
    await expect(page.locator('.anim-click')).toHaveText('Click 3 of 3');
  }

  // thumbs up and a comment, saved to the server
  await page.click('.anim-rate button[data-score="1"]');
  await expect(page.locator('.anim-rate button[data-score="1"]')).toHaveAttribute('aria-pressed', 'true');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/anim-ratings') && r.request().method() === 'PUT' && (r.request().postData() ?? '').includes('bounce'));
  await page.fill('.anim-comment', 'The lever could bounce back up.');
  await page.press('.anim-comment', 'Enter');
  expect((await saved).status()).toBe(200);
  await expect(page.locator('.anim-save')).toHaveText('Saved');

  // a reload comes back to the toaster with the rating and the comment (the link says where you are)
  await page.waitForURL((u) => u.searchParams.get('w') === 'toaster' && u.searchParams.get('c') === String(click + 1));
  await page.reload();
  await page.waitForFunction(() => !!(window as any).__anim, null, { timeout: 30_000 });
  await expect(page.locator('.anim-name')).toHaveText('toaster');
  await expect(page.locator('.anim-click')).toHaveText(`Click ${click + 1} of 3`);
  await expect(page.locator('.anim-rate button[data-score="1"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.anim-comment')).toHaveValue('The lever could bounce back up.');

  // and the main session can read it back
  const all = (await (await page.request.get('/api/anim-ratings')).json()) as { ratings: Array<{ word: string; click: number; score: number; comment: string }> };
  expect(all.ratings.find((r) => r.word === 'toaster' && r.click === click)).toMatchObject({ score: 1, comment: 'The lever could bounce back up.' });

  // the thumbs-down filter skips words without one
  await page.click('.anim-filter button[data-filter="down"]');
  await expect(page.locator('.anim-filter button[data-filter="down"]')).toHaveAttribute('aria-pressed', 'true');
  await page.click('.anim-filter button[data-filter="all"]');
  expect(errors).toEqual([]);
});
