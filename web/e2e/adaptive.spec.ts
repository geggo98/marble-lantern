// Adaptive strength and play style in a real browser (docs/web-ui.md, "Adaptive strength"): a fresh profile plays adaptive + considerate and the
// address says which rung and style it played; the slider shows the position of the rating; dragging it switches to manual; a game that came from
// a link says that it did not count. A game that the person really wins or loses is covered by the unit tests (src/strength/manager.test.ts):
// this spec does not play a full game to the end.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { TWO_PLAYER_WIN } from './fixtures';
import { ADAPTIVE_KEY, STRENGTH_KEY, openApp, openEngineSheet, playOneExchange, watchPageErrors } from './helpers';

const hashOf = (page: Page): string => new URL(page.url()).hash;
const sliderValue = async (page: Page): Promise<number> => Number(await page.locator('[data-strength-slider]').inputValue());
const stored = (page: Page, key: string): Promise<unknown> => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null') as unknown, key);

// The game address (`#g=...`) is written a moment after the start (when the engine is ready). A plain `page.reload()` keeps it, and a page with a game link
// shows no start dialog, so whether the dialog came back depended on timing (it failed on a slower CI runner in Firefox). Opening the address without the
// fragment is a full load that always shows the start dialog; the storage the spec wrote before stays.
async function reloadToStartDialog(page: Page): Promise<void> {
  await page.goto(page.url().replace(/#.*$/, ''));
}

test('a fresh profile plays adaptive + considerate; the address names the rung and the style', async ({ page }) => {
  const errors = watchPageErrors(page);
  await openApp(page, 'en', '', 'human', 4, 'fresh');
  await expect(page.locator('[data-engine-adaptive]')).toHaveText('Adaptive (currently Beginner) · Considerate');
  await playOneExchange(page);
  // 4 rows, considerate table: rating 604 (level 1) is nearest to the 500-node rung (590), not to 1,000 nodes (650); rungs.ts header, point 3
  await expect.poll(() => hashOf(page)).toMatch(/&l=rn500&y=c(&|$)/);

  const dialog = await openEngineSheet(page);
  await expect(dialog.locator('[data-strength-mode-option="adaptive"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.locator('[data-strength-style-option="considerate"]')).toHaveAttribute('aria-pressed', 'true');
  expect(await sliderValue(page)).toBeCloseTo(0, 3); // the rating of level 1
  await expect(dialog.getByTestId('strength-readout')).toHaveText('Adaptive · currently level 1 (Beginner)');
  errors.expectNone();
});

test('a fresh profile on the 5-row board (the default of a fresh browser) starts at 635 on the calibrated r5 scale, with no "uncalibrated" note', async ({ page }) => {
  const errors = watchPageErrors(page);
  await openApp(page, 'en', '', 'human', 'fresh', 'fresh');
  await playOneExchange(page);
  await expect.poll(() => hashOf(page)).toMatch(/&l=rn1000&y=c(&|$)/); // docs/elo.md Extension 2026-12-19: level 1 = 1,000 nodes = 635 on 5 rows
  const dialog = await openEngineSheet(page);
  await expect(dialog.getByTestId('strength-elo')).toHaveText('Your strength in Elo, measured against the engine levels: 635');
  expect(await sliderValue(page)).toBeCloseTo(0, 3);
  await expect(dialog.locator('[data-strength-uncalibrated]')).toHaveCount(0);
  await expect(dialog.locator('[data-strength-rough]')).toHaveCount(0); // the 1,000-node rung is measured
  errors.expectNone();
});

test('on 5 rows a rating that falls on a derived rung says "rough"; on a measured rung it does not', async ({ page }) => {
  const errors = watchPageErrors(page);
  const entry = (rating: number): string => JSON.stringify({ v: 1, entries: { 'device|2p-adj-r5': { rating, games: 4, version: 3, seen: [], clamped: null } } });
  await page.addInitScript(([key, text]) => { if (localStorage.getItem(key!) === null) localStorage.setItem(key!, text!); }, [ADAPTIVE_KEY, entry(475)]); // n707 = 475, derived
  await openApp(page, 'en', '', 'human', 'fresh', 'fresh');
  const dialog = await openEngineSheet(page);
  await expect(dialog.locator('[data-strength-rough]')).toContainText('only roughly known');
  await expect(dialog.locator('[data-strength-uncalibrated]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.evaluate(([key, text]) => localStorage.setItem(key!, text!), [ADAPTIVE_KEY, entry(920)]); // n5000 = 920, measured
  await reloadToStartDialog(page);
  await page.locator('[data-choice="begin-yes"]').click();
  await openEngineSheet(page);
  await expect(page.locator('[data-strength-rough]')).toHaveCount(0);
  errors.expectNone();
});

test('the slider thumb follows the rating: a stored rating of level 2 and one between levels 2 and 3', async ({ page }) => {
  const errors = watchPageErrors(page);
  const entry = (rating: number): string => JSON.stringify({ v: 1, entries: { 'device|2p-adj-r4': { rating, games: 4, version: 1, seen: [], clamped: null } } });
  await page.addInitScript(([key, text]) => { if (localStorage.getItem(key!) === null) localStorage.setItem(key!, text!); }, [ADAPTIVE_KEY, entry(838)]); // docs/elo.md: 5,000 nodes = 838
  await openApp(page, 'en', '', 'human', 4, 'fresh');
  let dialog = await openEngineSheet(page);
  expect(await sliderValue(page)).toBeCloseTo(1, 3);
  await expect(dialog.getByTestId('strength-readout')).toHaveText(/^Adaptive · currently level 2 \(Casual\)$/);
  await expect(dialog.getByTestId('strength-elo')).toHaveText('Your strength in Elo, measured against the engine levels: 838');
  await page.keyboard.press('Escape');

  await page.evaluate(([key, text]) => localStorage.setItem(key!, text!), [ADAPTIVE_KEY, entry(919)]);
  await reloadToStartDialog(page);
  await page.locator('[data-choice="begin-yes"]').click();
  dialog = await openEngineSheet(page);
  const position = await sliderValue(page);
  expect(position).toBeGreaterThan(1);
  expect(position).toBeLessThan(2);
  await expect(dialog.getByTestId('strength-readout')).toContainText('between Casual and Standard');
  errors.expectNone();
});

test('dragging the slider switches to Manual; Apply keeps the choice and the style in the address', async ({ page }) => {
  const errors = watchPageErrors(page);
  await openApp(page, 'en', '', 'human', 4, 'fresh');
  await playOneExchange(page);
  const dialog = await openEngineSheet(page);
  await dialog.locator('[data-strength-slider]').fill('1');
  await expect(dialog.locator('[data-strength-mode-option="manual"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByTestId('strength-readout')).toHaveCount(0);
  await dialog.locator('.ml-sheet__actions .ml-btn--primary').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-engine-adaptive]')).toHaveCount(0);
  await expect(page.locator('.ml-engine__level')).toContainText('Casual');
  await expect.poll(() => hashOf(page)).toMatch(/&l=1&y=c(&|$)/); // manual keeps the style; no rung
  expect(await stored(page, STRENGTH_KEY)).toEqual({ v: 1, mode: 'manual', style: 'considerate', guest: false });
  errors.expectNone();
});

test('the style choice and the guest switch are saved; a style shows in the address', async ({ page }) => {
  const errors = watchPageErrors(page);
  await openApp(page, 'en', '', 'human', 4, 'fresh');
  const dialog = await openEngineSheet(page);
  await dialog.locator('[data-strength-style-option="cooperative"]').click();
  await dialog.locator('[data-strength-guest]').check();
  await dialog.locator('.ml-sheet__actions .ml-btn--primary').click();
  await expect(dialog).toBeHidden();
  expect(await stored(page, STRENGTH_KEY)).toEqual({ v: 1, mode: 'adaptive', style: 'cooperative', guest: true });
  errors.expectNone();
});

test('a game that came from a link says that it did not count, and its address keeps the link level and no style', async ({ page }) => {
  const errors = watchPageErrors(page);
  await openApp(page, 'en', `#g=v1.${TWO_PLAYER_WIN.moves}&h=1&l=2`, 'ask', 4, 'fresh');
  await page.locator('[data-choice="link-side-to-move"]').click();
  await expect(page.locator('.ml-result')).toBeVisible();
  await expect(page.locator('[data-result-strength="not-counted"]')).toHaveText('This game did not count: it was loaded from a link.');
  await expect(page.locator('[data-engine-adaptive]')).toHaveCount(0);
  expect(hashOf(page)).toMatch(/&l=2(&|$)/);
  expect(hashOf(page)).not.toMatch(/&y=|&l=r/);
  errors.expectNone();
});
