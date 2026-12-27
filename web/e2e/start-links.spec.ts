// The ways out of the start dialog in the offline build (playwright.config.ts): a real browser, the real history and the real layout.
// Oracle: the start-dialog design approved by the owner on 2026-12-27 (variant A) and the owner's requirements: a link never discards a running game, the focus lands on the target screen,
// no online text or request in the offline build, usable at 320 px and at 200 % text.
// Contribution: the browser layer of src/app/App.start-links.test.tsx: jsdom has neither the browser's fragment navigation nor layout.
import { expect, test } from '@playwright/test';
import { addCspSafeStyle, openApp, playHumanMove, plyOf, waitForHumanTurn, watchPageErrors } from './helpers';

const SHOT_DIR = process.env.SHOT_DIR ?? 'test-results/screens';
const dialog = '.ml-start';

test('the offline build offers "About" and "Benchmark", no online row; "About" opens with the focus on its heading, and Play asks again', async ({ page }) => {
  const errors = watchPageErrors(page);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await openApp(page, 'en', '', 'ask');
  await expect(page.locator(`${dialog} a`)).toHaveText(['About', 'Benchmark']);
  await expect(page.locator(dialog)).not.toContainText('Online');
  await expect(page.locator('[data-choice="begin-yes"]')).toBeFocused();
  await page.locator(`${dialog} a[href="#/about"]`).click();
  await expect(page.locator(dialog)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'About' })).toBeFocused();
  await page.getByRole('link', { name: 'Play', exact: true }).click();
  await expect(page.locator('[data-dialog="begin"]')).toBeVisible();
  expect(requests.filter((u) => /online|lobby/i.test(new URL(u).pathname)), 'requests for online code').toEqual([]);
  errors.expectNone();
});

test('a link of the dialog over a running game keeps the game: Back and the Play tab show it at its position', async ({ page }) => {
  const errors = watchPageErrors(page);
  await openApp(page, 'en', '', 'ask');
  await page.locator('[data-choice="begin-yes"]').click();
  await waitForHumanTurn(page);
  await playHumanMove(page);
  await expect.poll(() => plyOf(page)).toBe(2);
  await waitForHumanTurn(page);
  const url = page.url();
  const newGame = page.getByRole('button', { name: 'New game' }).first();

  await newGame.click();
  await page.locator(`${dialog} a[href="#/bench"]`).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Benchmark' })).toBeFocused();
  await page.goBack();
  await expect(page.locator(dialog)).toHaveCount(0);
  await expect.poll(() => plyOf(page)).toBe(2);
  expect(page.url()).toBe(url);

  await newGame.click();
  await page.locator(`${dialog} a[href="#/about"]`).click();
  await page.getByRole('link', { name: 'Play', exact: true }).click();
  await expect(page.locator(dialog)).toHaveCount(0);
  await expect.poll(() => plyOf(page)).toBe(2);
  expect(page.url()).toBe(url);
  await waitForHumanTurn(page);
  await playHumanMove(page);
  await expect.poll(() => plyOf(page)).toBe(4);
  errors.expectNone();
});

for (const [name, width, height, rootSize] of [
  ['320px', 320, 568, '100%'],
  ['text-200', 390, 844, '200%'],
  ['320px-text-200', 320, 568, '200%'],
] as const) {
  test(`${name}: no horizontal scroll, the links are reachable and at least 44 px high`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await openApp(page, 'de', '', 'ask');
    await addCspSafeStyle(page, `html { font-size: ${rootSize}; }`);
    const over = await page.evaluate(() => {
      const sheet = document.querySelector('.ml-start') as HTMLElement;
      return sheet.scrollWidth - sheet.clientWidth;
    });
    expect(over, 'sheet overflow').toBeLessThanOrEqual(0);
    for (const link of await page.locator(`${dialog} a`).all()) {
      await link.scrollIntoViewIfNeeded();
      await expect(link).toBeInViewport();
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(43.4);
    }
    await page.screenshot({ path: `${SHOT_DIR}/${info.project.name}-start-links-${name}.png`, animations: 'disabled' });
  });
}
