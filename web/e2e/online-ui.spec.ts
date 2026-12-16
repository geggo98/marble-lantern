// Browser tests of the screens of the online mode, slice 1 (UI spec docs/plans/2026-12-15-online-ui.spec.md: criteria 1, 2, 4, 7, 8, 9, 12 (the network tier loads only after a click), 14, 56 and 77).
// The page is the real app (`/`) under the policy of the online build, served by the dev server of e2e/harness/vite.config.ts against the real local signalling service. What reaches the
// service is seen from outside (the browser context's request log and the `websocket` events), what the page constructs from inside (the init script `online-instrument.ts`).
// Expected values: the criteria and ADR 0007 ("What the app never does", items 1 and 13; rows S1 to S5, S11, S13); nothing is computed from the code under test.
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { CspGuard, expectNoRegisteredViolations, guard } from './csp-guard.ts';
import { instrument } from './online-instrument.ts';
import { SIGNAL_PORT } from './online-ports.ts';

const WATCH_MS = 30_000; // the spec's "for 30 s"
/** The chunks of the network tier in the built app: the network entry (with the pairing runner and the online game) and the transport. */
const NETWORK_TIER = /\/assets\/(network-entry|transport)-[A-Za-z0-9_-]+\.js$/;

class NetLog {
  readonly service: string[] = [];
  readonly chunks: string[] = [];
  constructor(ctx: BrowserContext) {
    ctx.on('request', (r) => {
      const u = new URL(r.url());
      if (u.port === String(SIGNAL_PORT)) this.service.push(r.url());
      if (NETWORK_TIER.test(u.pathname)) this.chunks.push(u.pathname);
    });
    const watch = (p: Page): void => {
      p.on('websocket', (ws) => {
        if (new URL(ws.url()).port === String(SIGNAL_PORT)) this.service.push(ws.url());
      });
    };
    ctx.on('page', watch);
    for (const p of ctx.pages()) watch(p);
  }
}

async function newContext(browser: Browser, locale = 'en-US'): Promise<{ ctx: BrowserContext; net: NetLog }> {
  const ctx = await browser.newContext({ locale });
  await ctx.addInitScript(instrument);
  guard(ctx);
  return { ctx, net: new NetLog(ctx) };
}
const counts = (p: Page): Promise<{ ws: number; pc: number }> => p.evaluate(() => ({ ws: (window as unknown as { __wsCount: number }).__wsCount, pc: (window as unknown as { __pcCount: number }).__pcCount }));
const chip = (p: Page) => p.locator('.ml-ol-chip');
const dialog = (p: Page) => p.getByRole('dialog');
const databases = (p: Page): Promise<string[]> => p.evaluate(async () => (await indexedDB.databases()).map((d) => d.name ?? ''));
const DB = 'marble-lantern-online';
/** The built app, under the base path of `online-global-setup.ts`. */
const APP = '/app/';

/**
 * Dismisses the dialog "Do you want to begin?" of a first visit by starting the game: the dialog makes the page behind it inert, so the tab "Online" cannot be clicked before (existing behaviour of
 * the app; an address with `#/online` opens the tab without it).
 */
async function startGame(p: Page): Promise<void> {
  const begin = p.locator('[data-choice="begin-yes"]');
  await expect(begin).toBeVisible();
  await begin.click();
  await expect(begin).toHaveCount(0);
}
/** Opens the app and the Online tab with a click on the tab, as a player does. */
async function openOnlineTab(p: Page): Promise<void> {
  await p.goto(APP);
  await expect(chip(p)).toHaveText('Offline');
  await startGame(p);
  await p.getByRole('link', { name: 'Online', exact: true }).click();
}
/** Layer 1 and its answer "Turn on online mode": the consent and the activation click of this page load. */
async function consent(p: Page): Promise<void> {
  await openOnlineTab(p);
  await expect(dialog(p)).toBeVisible();
  await dialog(p).getByRole('button', { name: 'Turn on online mode' }).click();
  await expect(chip(p)).toHaveText(/Online|Connecting/, { timeout: 30_000 });
}

test.afterEach(() => expectNoRegisteredViolations());

test('criterion 1: after a page load nothing reaches the service for 30 s, no chunk of the network tier loads, and the chip says "Offline"', async ({ browser }) => {
  const { ctx, net } = await newContext(browser);
  const p = await ctx.newPage();
  await p.goto(APP);
  await expect(chip(p)).toHaveText('Offline');
  await expect(p.getByRole('link', { name: 'Online', exact: true })).toBeVisible();
  for (let waited = 0; waited < WATCH_MS; waited += 5_000) {
    await p.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
    });
    await p.waitForTimeout(5_000);
  }
  expect(net.service).toEqual([]);
  expect(net.chunks).toEqual([]);
  expect(await counts(p)).toEqual({ ws: 0, pc: 0 });
  expect(await databases(p)).not.toContain(DB); // nothing is stored before the player acts
  await ctx.close();
});

test('criteria 2, 12 and 56: the Online tab without consent shows layer 1 at once; "Not now" stores nothing; the network tier did not load', async ({ browser }) => {
  const { ctx, net } = await newContext(browser);
  const p = await ctx.newPage();
  await openOnlineTab(p);
  await expect(dialog(p)).toBeVisible();
  await expect(dialog(p)).toContainText('Play online with your contacts');
  await expect(dialog(p).getByRole('button', { name: 'Turn on online mode' })).not.toBeFocused();
  await expect(dialog(p).getByRole('button', { name: 'Not now' })).not.toBeFocused();
  await dialog(p).getByRole('button', { name: 'Not now' }).click();
  await expect(dialog(p)).toHaveCount(0);
  await expect(p.getByText('Offline play works as before.')).toBeVisible();
  expect(await databases(p)).not.toContain(DB);
  expect(net.service).toEqual([]);
  expect(net.chunks).toEqual([]);
  expect(await counts(p)).toEqual({ ws: 0, pc: 0 });
  await ctx.close();
});

test('criterion 4: "Turn on online mode" writes the consent and takes this tab online; before it no request leaves, and the network tier loads only after it', async ({ browser }) => {
  const { ctx, net } = await newContext(browser);
  const p = await ctx.newPage();
  await openOnlineTab(p);
  await expect(dialog(p)).toBeVisible();
  await p.waitForTimeout(1_000);
  expect(net.service).toEqual([]);
  expect(net.chunks).toEqual([]);
  await dialog(p).getByRole('button', { name: 'Turn on online mode' }).click();
  await expect(p.locator('.ml-ol-conn__title')).toHaveText(/You are online|Connecting/, { timeout: 30_000 });
  await expect(chip(p)).toHaveText(/Online|Connecting/);
  await expect.poll(() => net.service.length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(net.chunks.length).toBeGreaterThan(0); // the network tier loaded after the click
  expect(await databases(p)).toContain(DB);
  await ctx.close();
});

test('criterion 9: a reload and a new tab start offline; a click on "Go online" connects only that tab', async ({ browser }) => {
  const { ctx, net } = await newContext(browser);
  const first = await ctx.newPage();
  await consent(first);
  await expect(first.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 30_000 });
  const before = net.service.length;
  await first.reload();
  await expect(chip(first)).toHaveText('Offline');
  expect(await counts(first)).toEqual({ ws: 0, pc: 0 });
  const second = await ctx.newPage();
  await second.goto(APP);
  await expect(chip(second)).toHaveText('Offline');
  await second.waitForTimeout(3_000);
  expect(await counts(second)).toEqual({ ws: 0, pc: 0 });
  expect(net.service.length).toBe(before); // the reload and the new tab opened no connection by themselves
  await startGame(second);
  await second.getByRole('link', { name: 'Online', exact: true }).click();
  await expect(second.getByRole('button', { name: 'Go online' })).toBeVisible();
  expect(await counts(second)).toEqual({ ws: 0, pc: 0 });
  await second.getByRole('button', { name: 'Go online' }).click();
  await expect(second.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 30_000 });
  await ctx.close();
});

test('criterion 9: a second tab after "Go online" shows the follower line and no "Challenge"; "Play online in this tab" takes the connection over', async ({ browser }) => {
  const { ctx } = await newContext(browser);
  const first = await ctx.newPage();
  await consent(first);
  await expect(first.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 30_000 });
  const second = await ctx.newPage();
  await second.goto(APP);
  await startGame(second);
  await second.getByRole('link', { name: 'Online', exact: true }).click();
  await second.getByRole('button', { name: 'Go online' }).click();
  await expect(second.locator('.ml-ol-conn__title')).toHaveText('Online through another tab', { timeout: 30_000 });
  await expect(second.getByRole('button', { name: /Challenge/ })).toHaveCount(0);
  expect(await counts(second)).toEqual({ ws: 0, pc: 0 }); // a follower opens no socket
  await second.getByRole('button', { name: 'Play online in this tab' }).click();
  await expect(second.locator('.ml-ol-conn__title')).toHaveText(/You are online|Connecting/, { timeout: 30_000 });
  await ctx.close();
});

test('criterion 7: turning the switch off closes the connection before W-OFF shows; closing W-OFF keeps the data', async ({ browser }) => {
  const { ctx, net } = await newContext(browser);
  const p = await ctx.newPage();
  await consent(p);
  await expect(p.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 30_000 });
  await p.goto(`${APP}#/online/privacy`);
  await expect(p.getByRole('switch', { name: 'Online mode' })).toBeChecked();
  const open = await p.evaluate(() => (window as unknown as { __sockets: WebSocket[] }).__sockets.filter((s) => s.readyState < 2).length);
  expect(open + net.service.length).toBeGreaterThan(0);
  await p.getByRole('switch', { name: 'Online mode' }).click();
  await expect(dialog(p)).toContainText('Online mode is off.');
  expect(await p.evaluate(() => (window as unknown as { __sockets: WebSocket[] }).__sockets.filter((s) => s.readyState < 2).length)).toBe(0);
  expect(await databases(p)).toContain(DB);
  await p.keyboard.press('Escape'); // closing W-OFF without a choice counts as "Keep for later"
  await expect(dialog(p)).toHaveCount(0);
  expect(await databases(p)).toContain(DB);
  await expect(p.getByRole('switch', { name: 'Online mode' })).not.toBeChecked();
  await expect(p.getByRole('button', { name: 'Delete all online data' })).toBeVisible();
  await ctx.close();
});

test('criterion 8: "Delete all online data" starts on "Cancel"; after deleting, "Online privacy" shows state 2.11', async ({ browser }) => {
  const { ctx } = await newContext(browser);
  const p = await ctx.newPage();
  await consent(p);
  await expect(p.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 30_000 });
  await p.goto(`${APP}#/online/privacy`);
  await p.getByRole('button', { name: 'Delete all online data' }).click();
  await expect(dialog(p)).toContainText('Delete all online data?');
  await expect(dialog(p).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog(p).getByRole('button', { name: 'Cancel' }).click();
  expect(await databases(p)).toContain(DB);
  await p.getByRole('button', { name: 'Delete all online data' }).click();
  await dialog(p).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(p.getByText('All online data on this device are deleted.')).toBeVisible();
  await expect(p.getByRole('button', { name: 'Delete all online data' })).toHaveCount(0);
  expect(await databases(p)).not.toContain(DB);
  await ctx.close();
});

test('criterion 56: layer 3 opens from the footer, from the About page and from layer 1, without consent, without a request and without the network tier', async ({ browser }) => {
  const { ctx, net } = await newContext(browser);
  const p = await ctx.newPage();
  await p.goto(APP);
  await startGame(p);
  await p.locator('.ml-footer').getByRole('link', { name: 'Privacy notice' }).click();
  await expect(p.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
  await expect(p.getByRole('heading', { level: 2 })).toHaveCount(16);
  await p.goto(`${APP}#/about`);
  await p.locator('main').getByRole('link', { name: 'Privacy notice' }).click();
  await expect(p.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
  await p.goto(APP);
  await startGame(p);
  await p.getByRole('link', { name: 'Online', exact: true }).click();
  await dialog(p).getByRole('link', { name: 'Privacy notice' }).click();
  await expect(p.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
  expect(net.service).toEqual([]);
  expect(net.chunks).toEqual([]);
  expect(await databases(p)).not.toContain(DB);
  await ctx.close();
});

test('criterion 77: with the operator\'s details outside the repository no placeholder in angle or square brackets is left in layers 1 to 3, in both languages', async ({ browser }) => {
  for (const [locale, operator, version] of [['en-US', 'Test Operator', 'Text version 1.0 of Dec 15, 2026'], ['de-DE', 'Testbetreiber', 'Textversion 1.0 vom 15.12.2026']] as const) {
    const { ctx } = await newContext(browser, locale);
    const p = await ctx.newPage();
    await p.goto(`${APP}#/online`); // the address opens the tab; the start dialog of a first visit does not cover it
    const layer1 = await dialog(p).innerText();
    expect(layer1).toContain(operator);
    expect(layer1).toContain(version);
    await dialog(p).getByText(/More details|Mehr erfahren/).click();
    for (const summary of await dialog(p).locator('details details > summary').all()) await summary.click();
    const layer12 = await dialog(p).innerText();
    expect(layer12).not.toMatch(/<[a-z ]+>|\[(n|r|date|link|DPF date)\]/);
    await p.goto(`${APP}#/privacy-notice`);
    await expect(p.getByRole('heading', { level: 2 })).toHaveCount(16);
    const notice = await p.locator('main').innerText();
    expect(notice).toContain(operator);
    expect(notice).not.toMatch(/<[a-z ]+>|\[(n|r|date|DPF date)\]/);
    await ctx.close();
  }
});

test('negative control (CSP): the guard of this suite fires on a violation of the app page', async ({ browser }) => {
  const ctx = await browser.newContext();
  const g = new CspGuard(ctx);
  const p = await ctx.newPage();
  await p.goto(APP);
  await p.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__injected = 1';
    document.head.appendChild(s);
  });
  await expect.poll(() => g.violations.some((v) => v.source === 'event' && v.directive === 'script-src-elem')).toBe(true);
  await ctx.close();
});
