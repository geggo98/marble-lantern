// Browser tests of the screens of the online mode, slice 1 (UI spec docs/plans/2026-12-15-online-ui.spec.md: criteria 1, 2, 4, 7, 8, 9, 12 (the network tier loads only after a click), 14, 56, 58, 60, 69 and 77, and state 1.6;
// criterion 59, the automated accessibility scan, waits for the owner's answer to open question 8).
// The page is the real app (`/`) under the policy of the network build, served by the dev server of e2e/harness/vite.config.ts against the real local signalling service. What reaches the
// service is seen from outside (the browser context's request log and the `websocket` events), what the page constructs from inside (the init script `online-instrument.ts`).
// Expected values: the criteria and ADR 0007 ("What the app never does", items 1 and 13; rows S1 to S5, S11, S13); nothing is computed from the code under test.
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { CspGuard, expectNoRegisteredViolations, guard } from './csp-guard.ts';
import { line, scan } from './a11y-scan.ts';
import { instrument } from './online-instrument.ts';
import { SIGNAL_PORT } from './online-ports.ts';
import { freshService } from './online-service.ts';

freshService('test'); // one service per test: the service caps the live offers of one IP pseudonym, and every browser of a run is 127.0.0.1 (online-service.ts)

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

test('criterion 9 (D8, back/forward cache): a page that comes back from the cache is offline again and opens no socket; the cache is simulated by the two events a browser fires', async ({ browser }) => {
  // Oracle: ADR 0007, controls table, row "Go online, Go offline": "offline after every page load, a reload and a new tab included; not stored". A real restore cannot be forced here (Chromium keeps
  // no page that holds a Web Lock; WebKit has its own rules), so the test dispatches what the browser dispatches: `pagehide` and then `pageshow`, both with `persisted: true`.
  const { ctx, net } = await newContext(browser);
  const p = await ctx.newPage();
  await consent(p);
  await expect(p.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 30_000 });
  const before = net.service.length;
  await p.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await p.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect(chip(p)).toHaveText('Offline');
  await expect(p.getByRole('button', { name: 'Go online' })).toBeVisible();
  await p.waitForTimeout(5_000); // the backoff of the client would have reconnected within about 1 s
  expect(net.service.length, 'no new request or socket without a click').toBe(before);
  const open = await p.evaluate(() => (window as unknown as { __sockets: WebSocket[] }).__sockets.filter((s) => s.readyState < 2).length);
  expect(open).toBe(0);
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
  const { ctx } = await newContext(browser);
  const p = await ctx.newPage();
  await consent(p);
  await expect(p.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 30_000 });
  await p.goto(`${APP}#/online/privacy`);
  await expect(p.getByRole('switch', { name: 'Online mode' })).toBeChecked();
  const open = await p.evaluate(() => (window as unknown as { __sockets: WebSocket[] }).__sockets.filter((s) => s.readyState < 2).length);
  expect(open).toBeGreaterThan(0); // a socket is open before the switch; "0 open afterwards" below then shows that the switch closed it (net.service always holds the service's address, so it proves nothing)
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
  await p.locator('.ml-footer').getByRole('link', { name: 'Privacy notice and imprint', exact: true }).click();
  await expect(p.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
  await expect(p.getByRole('heading', { level: 2 })).toHaveCount(16);
  await p.goto(`${APP}#/about`);
  await p.locator('main').getByRole('link', { name: 'Privacy notice and imprint', exact: true }).click();
  await expect(p.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
  await p.goto(APP);
  await startGame(p);
  await p.getByRole('link', { name: 'Online', exact: true }).click();
  await dialog(p).getByRole('link', { name: 'Privacy notice', exact: true }).click();
  await expect(p.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
  expect(net.service).toEqual([]);
  expect(net.chunks).toEqual([]);
  expect(await databases(p)).not.toContain(DB);
  await ctx.close();
});

test('criterion 77: with the operator\'s details outside the repository no placeholder in angle or square brackets is left in layers 1 to 3, in both languages', async ({ browser }) => {
  for (const [locale, operator, version] of [['en-US', 'Test Operator', 'Text version 1.0 of Dec 26, 2026'], ['de-DE', 'Testbetreiber', 'Textversion 1.0 vom 26.12.2026']] as const) {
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

// ---- criteria 58, 60 and 69 and state 1.6: they hold "in every slice for the screens that slice adds" (UI spec, "Slices", below the table)

type Theme = 'light' | 'dark';
/** A context in a language and a theme (the app's own theme store, `ml.theme`), with the media features that the criteria name. */
async function screenContext(browser: Browser, locale: string, theme: Theme, reducedMotion: 'reduce' | 'no-preference' = 'no-preference'): Promise<{ ctx: BrowserContext; p: Page }> {
  const { ctx } = await newContext(browser, locale);
  await ctx.addInitScript((t) => localStorage.setItem('ml.theme', t), theme);
  const p = await ctx.newPage();
  await p.emulateMedia({ colorScheme: theme, reducedMotion });
  return { ctx, p };
}
const LANGUAGES = [
  { locale: 'en-US', turnOn: 'Turn on online mode', moreDetails: /More details/, notNow: 'Not now' },
  { locale: 'de-DE', turnOn: 'Online-Modus einschalten', moreDetails: /Mehr erfahren/, notNow: 'Jetzt nicht' },
] as const;
type Lang = (typeof LANGUAGES)[number];

/**
 * Walks every online screen of slice 1 with one visitor per screen: layer 1, layer 2, the off page, layer 3, the consent change (W-CHANGE), the lobby while connecting and online, "Online privacy"
 * with the mode on, W-OFF, the delete-all dialog and "Online privacy" with nothing stored.
 */
async function walkScreens(p: Page, lang: Lang, visit: (screen: string) => Promise<void>): Promise<void> {
  await p.goto(`${APP}#/online`);
  await expect(dialog(p)).toBeVisible();
  await visit('layer 1');
  await dialog(p).getByText(lang.moreDetails).click();
  // open the seven sections by a tap each: at 320 px, 200 % text and German the sticky foot of layer 1 used to cover the lower ones (SC 2.4.11, fixed in `OnlineDialog`; the test of that finding is above)
  for (const summary of await dialog(p).locator('details details > summary').all()) await summary.click();
  await expect(dialog(p).locator('details details[open]')).toHaveCount(7);
  await visit('layer 2');
  await dialog(p).getByRole('button', { name: lang.notNow }).click();
  await expect(dialog(p)).toHaveCount(0);
  await visit('off page');
  await p.goto(`${APP}#/privacy-notice`);
  await expect(p.getByRole('heading', { level: 2 })).toHaveCount(16);
  await visit('layer 3');
  await p.goto(`${APP}#/online`);
  await expect(dialog(p)).toBeVisible();
  await dialog(p).getByRole('button', { name: lang.turnOn, exact: true }).click();
  await expect(p.locator('.ml-ol-conn__title')).toBeVisible();
  await visit('lobby, connecting');
  await expect(chip(p)).toHaveText(/Online|Connecting|Verbindet/, { timeout: 30_000 });
  await expect(p.locator('.ml-ol-conn__act button').first()).toBeVisible();
  await visit('lobby');
  // W-CHANGE: the stored consent is older than the text of the app
  await p.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('marble-lantern-online');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('meta', 'readwrite');
      const st = tx.objectStore('meta');
      const g = st.get('consent');
      g.onsuccess = () => st.put({ ...g.result, consentVersion: 0 }, 'consent');
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  });
  await p.goto(`${APP}#/online`);
  await p.reload();
  await expect(dialog(p)).toBeVisible();
  await visit('W-CHANGE');
  await dialog(p).locator('.ml-ol-pair button').first().click(); // "Keep online mode on": the record is new, the tab stays offline
  await expect(dialog(p)).toHaveCount(0);
  await p.goto(`${APP}#/online/privacy`);
  await expect(p.getByRole('switch').first()).toBeVisible();
  await visit('online privacy');
  await p.getByRole('switch').first().click();
  await expect(dialog(p)).toBeVisible();
  await visit('W-OFF');
  await dialog(p).locator('.ml-ol-pair button').last().click(); // "Delete now"
  await expect(dialog(p).locator('.ml-ol-pair button')).toHaveCount(2);
  await visit('delete all');
  await dialog(p).locator('.ml-ol-pair button').first().click(); // the confirm button
  await expect(dialog(p)).toHaveCount(0);
  await expect.poll(() => databases(p)).not.toContain(DB); // the data are gone
  await visit('online privacy, nothing stored');
}

/** The part of the page that belongs to the online screens: its page, its dialogs and the chip. */
const SCOPE = 'main.ml-ol-page, [role="dialog"], .ml-ol-chip';
const TEXT_SPACING = 'html { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

async function applyZoomAndSpacing(p: Page): Promise<void> {
  await p.evaluate((css) => {
    document.documentElement.style.setProperty('font-size', '200%', 'important'); // 200 % text (SC 1.4.4)
    const sheet = new CSSStyleSheet(); // a constructed sheet: the page's policy for inline style elements does not apply to it
    sheet.replaceSync(css); // SC 1.4.12 text spacing
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }, TEXT_SPACING);
}

const visibleControls = (p: Page): Promise<{ what: string; w: number; h: number }[]> =>
  p.evaluate((scope) => {
    const out: { what: string; w: number; h: number }[] = [];
    for (const root of document.querySelectorAll(scope)) {
      for (const el of root.querySelectorAll<HTMLElement>('button, a, summary, input')) {
        if (el.closest('[inert]') || el.closest('details:not([open]) > :not(summary)')) continue;
        if (el.tagName === 'A' && el.closest('p, li')) continue; // an inline link is exempt (SC 2.5.8)
        const target = el instanceof HTMLInputElement && el.id ? (document.querySelector<HTMLElement>(`label[for="${el.id}"]`) ?? el) : el;
        const r = (el instanceof HTMLInputElement ? el : target).getBoundingClientRect();
        const rl = target.getBoundingClientRect();
        if (r.width === 0 && rl.width === 0) continue; // not rendered
        const w = Math.max(r.width, rl.width);
        const h = Math.max(r.height, rl.height);
        if (w < 43.5 || h < 43.5) out.push({ what: `${el.tagName.toLowerCase()} "${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 40)}"`, w: Math.round(w), h: Math.round(h) });
      }
    }
    return out;
  }, SCOPE);

const overflowing = (p: Page): Promise<string[]> =>
  p.evaluate((scope) => {
    const out: string[] = [];
    const de = document.documentElement;
    if (de.scrollWidth > de.clientWidth) out.push(`the page scrolls sideways: ${de.scrollWidth} > ${de.clientWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>(scope)) if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.tagName.toLowerCase()}.${el.className}: ${el.scrollWidth} > ${el.clientWidth}`);
    return out;
  }, SCOPE);

for (const lang of LANGUAGES) {
  for (const theme of ['light', 'dark'] as const) {
    test(`criterion 58 (${lang.locale}, ${theme}): no overflow at 320 px, at 200 % text and with the text spacing of SC 1.4.12, on every online screen; every control is 44 by 44 px (inline links excepted)`, async ({ browser }) => {
      const { ctx, p } = await screenContext(browser, lang.locale, theme);
      await p.setViewportSize({ width: 320, height: 640 });
      await p.goto(APP);
      await applyZoomAndSpacing(p);
      const bad: string[] = [];
      const seen: string[] = [];
      await walkScreens(p, lang, async (screen) => {
        seen.push(screen);
        await applyZoomAndSpacing(p); // a reload and a new document lose the settings
        for (const o of await overflowing(p)) bad.push(`${screen}: ${o}`);
        for (const c of await visibleControls(p)) bad.push(`${screen}: ${c.what} is ${c.w} by ${c.h} px`);
      });
      expect(seen).toHaveLength(11); // the walk reached every screen
      expect(bad, bad.join('\n')).toEqual([]);
      await ctx.close();
    });
    test(`criterion 69 (${lang.locale}, ${theme}): under prefers-reduced-motion: reduce no animation runs on an online screen, and each state still shows its text`, async ({ browser }) => {
      const { ctx, p } = await screenContext(browser, lang.locale, theme, 'reduce');
      const bad: string[] = [];
      const seen: string[] = [];
      await walkScreens(p, lang, async (screen) => {
        seen.push(screen);
        const running = await p.evaluate(() => document.getAnimations().map((a) => `${a.constructor.name} ${(a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? ''}`));
        if (running.length > 0) bad.push(`${screen}: ${running.join(', ')}`);
        const words = await p.locator(`${SCOPE}`).evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.trim()).join(' ').length);
        if (words < 20) bad.push(`${screen}: shows no text`);
      });
      expect(seen).toHaveLength(11);
      expect(bad, bad.join('\n')).toEqual([]);
      await ctx.close();
    });
  }
}

// ---- SC 2.4.11 Focus Not Obscured (WCAG 2.2, level AA), a finding of criterion 58: at 320 px, 200 % text and in German the sticky foot of layer 1 (`.ml-ol-sticky`) must not hide a layer-2 summary that a player
// reaches. The first version of the walk of criterion 58 opened the seven sections by script because a click was intercepted by the foot (see the comment in `walkScreens`).
test('SC 2.4.11 (finding of criterion 58): at 320 px, 200 % text and in German the sticky foot of layer 1 covers no layer-2 summary: every summary can be tapped and, with the keyboard focus on it, lies in view above the foot', async ({ browser }) => {
  const { ctx, p } = await screenContext(browser, 'de-DE', 'light');
  await p.setViewportSize({ width: 320, height: 640 });
  await p.goto(`${APP}#/online`);
  await expect(dialog(p)).toBeVisible();
  await applyZoomAndSpacing(p);
  await dialog(p).getByText(/Mehr erfahren/).click({ timeout: 10_000 });
  const summaries = dialog(p).locator('details details > summary');
  await expect(summaries).toHaveCount(7);
  /** The element that a pointer at the centre of the summary would hit, named by its relation to the summary: 'summary' when it is the summary or inside it, else the first class of what covers it. */
  const hitAtCentre = (i: number): Promise<string> =>
    summaries.nth(i).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit !== null && el.contains(hit) ? 'summary' : `covered by ${hit?.tagName.toLowerCase()}.${hit?.className}`;
    });
  const bad: string[] = [];
  for (let i = 0; i < 7; i++) {
    const name = ((await summaries.nth(i).innerText()) || `summary ${i}`).slice(0, 40);
    await summaries.nth(i).focus(); // the keyboard: the browser scrolls the focused control into view, as it does for Tab
    const byKeyboard = await hitAtCentre(i);
    if (byKeyboard !== 'summary') bad.push(`${name}: after focus, ${byKeyboard}`);
    try {
      await summaries.nth(i).click({ timeout: 5_000 }); // a tap: Playwright fails when another element receives the pointer events
    } catch (e) {
      bad.push(`${name}: the tap fails: ${String(e).split('\n').find((l) => l.includes('intercepts pointer events')) ?? String(e).split('\n')[0]}`);
    }
  }
  expect(bad, bad.join('\n')).toEqual([]);
  await ctx.close();
});

// ---- criterion 59: the automated accessibility scan of every screen of slice 1 in both themes and both languages (decided by delegation on 2026-12-16, UI spec, open question 8)

test('criterion 59, negative control: the scan reports a button without a name as critical and a faint text as serious, and fails on an empty scope', async ({ browser }) => {
  const { ctx } = await newContext(browser);
  const p = await ctx.newPage();
  await p.goto(`${APP}#/privacy-notice`);
  await expect(p.getByRole('heading', { level: 2 })).toHaveCount(16);
  expect((await scan(p, 'clean page')).failing).toEqual([]); // the page as it ships
  await p.evaluate(() => {
    const main = document.querySelector('main.ml-ol-page')!;
    const empty = document.createElement('button'); // a button without an accessible name
    const faint = document.createElement('p');
    faint.textContent = 'A faint line that nobody can read';
    faint.style.setProperty('color', '#cccccc');
    faint.style.setProperty('background', '#ffffff');
    main.append(empty, faint);
  });
  const { failing } = await scan(p, 'broken page');
  expect(failing.map((f) => `${f.rule}:${f.impact}`).sort()).toEqual(['button-name:critical', 'color-contrast:serious']);
  await expect(scan(p, 'empty scope', '#no-such-element')).rejects.toThrow(/would check nothing/);
  await ctx.close();
});

for (const lang of LANGUAGES) {
  for (const theme of ['light', 'dark'] as const) {
    test(`criterion 59 (${lang.locale}, ${theme}) (decided by delegation): an automated scan finds no serious or critical violation on any screen of slice 1`, async ({ browser }) => {
      const { ctx, p } = await screenContext(browser, lang.locale, theme);
      const found: string[] = [];
      const lower: string[] = [];
      const seen: string[] = [];
      await walkScreens(p, lang, async (screen) => {
        seen.push(screen);
        const r = await scan(p, screen);
        found.push(...r.failing.map(line));
        lower.push(...r.others.map(line));
      });
      test.info().annotations.push({ type: 'moderate and minor findings (not failed)', description: lower.join('\n') || 'none' });
      expect(seen).toHaveLength(11); // the walk reached every screen
      expect(found, found.join('\n')).toEqual([]);
      await ctx.close();
    });
  }
}

test('criterion 60: with the keyboard alone a player gives the consent; every dialog returns the focus to its opener, or to the heading of the page when the opener is gone', async ({ browser }) => {
  const { ctx } = await newContext(browser);
  const p = await ctx.newPage();
  const focused = (): Promise<string> => p.evaluate(() => `${document.activeElement?.tagName.toLowerCase()}:${(document.activeElement as HTMLElement | null)?.innerText?.trim().split('\n')[0] ?? ''}`);
  const tabTo = async (matches: (f: string) => boolean): Promise<void> => {
    for (let i = 0; i < 40; i++) {
      await p.keyboard.press('Tab');
      if (matches(await focused())) return;
    }
    throw new Error(`the keyboard never reached the control; the focus is on ${await focused()}`);
  };
  // consent: layer 1 opens by itself, "Not now" by Escape; the off page offers the way back, reached with Tab and answered with Enter
  await p.goto(`${APP}#/online`);
  await expect(dialog(p)).toBeVisible();
  await p.keyboard.press('Escape');
  await expect(dialog(p)).toHaveCount(0);
  await expect(p.getByRole('heading', { level: 1 })).toBeFocused(); // no opener: the heading
  await tabTo((f) => f.startsWith('button:Turn on online mode'));
  await p.keyboard.press('Enter');
  await expect(dialog(p)).toBeVisible();
  await p.keyboard.press('Escape');
  await expect(p.getByRole('button', { name: /Turn on online mode/ })).toBeFocused(); // the opener
  await p.keyboard.press('Enter');
  await expect(dialog(p)).toBeVisible();
  await tabTo((f) => f === 'button:Turn on online mode');
  await p.keyboard.press('Enter');
  await expect(chip(p)).toHaveText(/Online|Connecting/, { timeout: 30_000 });
  await expect(dialog(p)).toHaveCount(0);
  await expect(p.getByRole('heading', { level: 1 })).toBeFocused(); // the off page and its button are gone
  // "Online privacy": W-OFF and the delete-all dialog, by keyboard
  await p.goto(`${APP}#/online/privacy`);
  const sw = p.getByRole('switch', { name: 'Online mode' });
  await expect(sw).toBeChecked();
  await sw.focus();
  await p.keyboard.press('Space');
  await expect(dialog(p)).toContainText('Online mode is off.');
  await tabTo((f) => f === 'button:Delete now');
  await p.keyboard.press('Enter');
  await expect(dialog(p)).toContainText('Delete all online data?');
  await expect(dialog(p).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await p.keyboard.press('Enter'); // Cancel closes the whole chain
  await expect(dialog(p)).toHaveCount(0);
  await expect(sw).toBeFocused(); // the switch that opened W-OFF, not the vanished "Delete now"
  const del = p.getByRole('button', { name: 'Delete all online data' });
  await del.focus();
  await p.keyboard.press('Enter');
  await expect(dialog(p)).toBeVisible();
  await p.keyboard.press('Escape');
  await expect(del).toBeFocused();
  await p.keyboard.press('Enter');
  await dialog(p).getByRole('button', { name: 'Delete', exact: true }).focus();
  await p.keyboard.press('Enter');
  await expect(p.getByText('All online data on this device are deleted.')).toBeVisible();
  await expect(p.getByRole('heading', { level: 1 })).toBeFocused(); // the section with the opener is gone
  await ctx.close();
});

test('state 1.6: when the other tab that kept the app online is closed, this tab says it is offline now and offers "Go online"', async ({ browser }) => {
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
  await first.close();
  await expect(second.locator('.ml-ol-conn__title')).toHaveText('This tab is offline now', { timeout: 30_000 });
  await expect(second.locator('.ml-ol-conn__detail')).toHaveText('The other tab that kept this app online is closed or offline.');
  await expect(chip(second)).toHaveText('Offline');
  await expect(second.getByRole('button', { name: 'Go online' })).toBeVisible();
  expect(await counts(second)).toEqual({ ws: 0, pc: 0 }); // the follower never opened a socket, and it opens none by itself now
  await ctx.close();
});

// Owner's answer to open question 22 (2026-12-18). Oracle: UI spec, criterion 89: "A failed 'Go online' ... the strip ... show the title, the line of that reason and 'Try again'; the tab is `offline-default`; 'Try again' calls
// `goOnline()` once from the click; no chunk of the network tier loads before a later `ready`". The chunk of the transport is the one that fails to load (what a service-worker update can do to a lazy chunk). The test
// looks at the state of the strip and at its one button, not at words.
// Contribution: the click path of the gate failure `network-tier` through the real app, the strip with "Try again" and the retry.
test('criterion 89: a transport chunk that does not load fails "Go online" with a visible reason and "Try again"; nothing connects; once the chunk loads, "Try again" goes online', async ({ browser }) => {
  const { ctx, net } = await newContext(browser);
  const TRANSPORT = /\/assets\/transport-[A-Za-z0-9_-]+\.js$/;
  await ctx.route(TRANSPORT, (r) => r.abort());
  const p = await ctx.newPage();
  await openOnlineTab(p);
  await expect(dialog(p)).toBeVisible();
  await dialog(p).getByRole('button', { name: 'Turn on online mode' }).click();
  const failed = p.locator('.ml-ol-conn[data-state="activation-failed"]');
  await expect(failed).toBeVisible({ timeout: 30_000 });
  await expect(failed.locator('.ml-ol-conn__title')).not.toHaveText('');
  await expect(failed.locator('.ml-ol-conn__detail')).not.toHaveText('');
  await expect(failed.getByRole('button')).toHaveCount(1);
  await expect(chip(p)).toHaveText('Offline');
  expect(await counts(p)).toEqual({ ws: 0, pc: 0 });
  expect(net.service, 'nothing reached the service').toEqual([]);
  expect(net.chunks.filter((c) => /network-entry/.test(c)), 'the network entry did not load').toEqual([]);
  await ctx.unroute(TRANSPORT);
  await failed.getByRole('button').click();
  await expect(p.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 30_000 });
  await expect(p.locator('.ml-ol-conn[data-state="activation-failed"]')).toHaveCount(0);
  expect(net.chunks.some((c) => /network-entry/.test(c)), 'the network entry loaded after the retry').toBe(true);
  await ctx.close();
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
