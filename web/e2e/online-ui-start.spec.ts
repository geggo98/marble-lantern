// The ways out of the start dialog in the network build (playwright.online.config.ts, the built app under the policy that ships).
// Oracle: the start-dialog design approved by the owner on 2026-12-27 (variant A); ADR 0007, D8: nothing connects, preloads or prefetches online code before the player asks, so the dialog
// itself loads no chunk of the online mode and sends nothing; the owner's requirements: a link never discards a running game, the focus lands on the target screen, 320 px and 200 % text.
// Contribution: the browser layer of src/app/App.start-links.test.tsx for the signal build: the lazy tier, the real history and the real layout.
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expectNoRegisteredViolations, guard } from './csp-guard.ts';
import { addCspSafeStyle, playHumanMove, plyOf, waitForHumanTurn } from './helpers.ts';
import { instrument } from './online-instrument.ts';
import { SIGNAL_PORT } from './online-ports.ts';
import { freshService } from './online-service.ts';

freshService('test');

const APP = '/app/';
/** The chunks of the online mode that the app loads on demand: the local tier and the network tier. */
const ONLINE_CHUNK = /\/assets\/(local-entry|network-entry|transport)-[A-Za-z0-9_-]+\.(js|css)$/;
const SHOT_DIR = process.env.SHOT_DIR ?? 'test-results/screens';

async function open(browser: Browser, hash = ''): Promise<{ ctx: BrowserContext; page: Page; service: string[]; chunks: string[] }> {
  const ctx = await browser.newContext({ locale: 'en-US' });
  await ctx.addInitScript(instrument);
  guard(ctx);
  const service: string[] = [];
  const chunks: string[] = [];
  ctx.on('request', (r) => {
    const u = new URL(r.url());
    if (u.port === String(SIGNAL_PORT)) service.push(r.url());
    if (ONLINE_CHUNK.test(u.pathname)) chunks.push(u.pathname);
  });
  const page = await ctx.newPage();
  page.on('websocket', (ws) => {
    if (new URL(ws.url()).port === String(SIGNAL_PORT)) service.push(ws.url());
  });
  await page.goto(`${APP}${hash}`);
  await expect(page.locator('[data-dialog="begin"]')).toBeVisible();
  return { ctx, page, service, chunks };
}

test.afterEach(() => expectNoRegisteredViolations());

test('the dialog loads and sends nothing of the online mode; its row opens the lobby, which is still offline', async ({ browser }) => {
  const { ctx, page, service, chunks } = await open(browser);
  await expect(page.locator('.ml-start a')).toHaveText(['About', 'Online: with friends over the internet', 'Benchmark', 'Privacy notice and imprint']);
  const row = page.locator('.ml-start a[href="#/online"]');
  await expect(row).toHaveAccessibleDescription('Opens the online lobby. You stay offline until you select “Go online” there.');
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await row.focus();
  await page.waitForTimeout(1500); // a request that a late script or an idle prefetch would send
  expect(chunks, 'online chunks while the dialog is open').toEqual([]);
  expect(service).toEqual([]);
  await row.press('Enter');
  await expect(page.locator('[data-dialog="begin"]')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(chunks.some((c) => c.includes('/local-entry-')), 'control: the listener sees the local tier load with the lobby').toBe(true);
  expect(chunks.filter((c) => !c.includes('/local-entry-')), 'the network tier waits for "Go online"').toEqual([]);
  expect(service).toEqual([]);
  await expect(page.locator('.ml-ol-chip')).toHaveText('Offline');
  // the lobby of a first visit may ask at once: then the sheet holds the focus, otherwise the heading does
  await expect.poll(() => page.evaluate(() => (document.activeElement?.closest('[role="dialog"]') ? 'sheet' : document.activeElement?.tagName))).toMatch(/^(sheet|H1)$/);
  await ctx.close();
});

test('the privacy notice from the dialog: the focus is on its heading', async ({ browser }) => {
  const { ctx, page, service } = await open(browser);
  await page.locator('.ml-start a[href="#/privacy-notice"]').click();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  expect(service).toEqual([]);
  await ctx.close();
});

test('over a running game the row keeps the game: the Play tab shows it at its position', async ({ browser }) => {
  const { ctx, page } = await open(browser);
  await page.locator('[data-choice="begin-yes"]').click();
  await waitForHumanTurn(page);
  await playHumanMove(page);
  await expect.poll(() => plyOf(page)).toBe(2);
  await waitForHumanTurn(page);
  const url = page.url();
  await page.getByRole('button', { name: 'New game' }).first().click();
  await page.locator('.ml-start a[href="#/online"]').click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.goto(`${url.split('#')[0]}#/play`);
  await expect(page.locator('[data-dialog="begin"]')).toHaveCount(0);
  await expect.poll(() => plyOf(page)).toBe(2);
  await ctx.close();
});

for (const [name, width, height, rootSize] of [
  ['320px', 320, 568, '100%'],
  ['320px-text-200', 320, 568, '200%'],
] as const) {
  test(`${name}: no horizontal scroll in the dialog, its links are reachable and at least 44 px high`, async ({ browser }) => {
    const { ctx, page } = await open(browser);
    await page.setViewportSize({ width, height });
    await addCspSafeStyle(page, `html { font-size: ${rootSize}; }`);
    expect(await page.evaluate(() => { const s = document.querySelector('.ml-start') as HTMLElement; return s.scrollWidth - s.clientWidth; })).toBeLessThanOrEqual(0);
    for (const link of await page.locator('.ml-start a').all()) {
      await link.scrollIntoViewIfNeeded();
      await expect(link).toBeInViewport();
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(43.4);
    }
    await page.screenshot({ path: `${SHOT_DIR}/network-start-links-${name}.png`, animations: 'disabled' });
    await ctx.close();
  });
}
