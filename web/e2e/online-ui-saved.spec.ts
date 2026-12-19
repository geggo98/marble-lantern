// Browser tests of the finished games and of "Continue this game?" (UI spec docs/plans/2026-12-15-online-ui.spec.md, slice 5: flows 11 and 12; criteria 44, 45, 46, 48, 49, 51, 58, 59 and 69).
// The page is the real app under the policy of the network build, served against the real local signalling service (see online-ui.spec.ts). A first page load gives the consent (the database of the device then exists);
// the test plants finished games into that database, as the store would have written them (every record is valid for `validGame`), and loads the app afresh: the list of finished games must show them with no click
// on "Go online", with no request to the service and with no chunk of the network tier, also after the network is cut. The games are prefixes of the legal game `TWO_PLAYER_WIN` (a win of side 0 at ply 119), so
// that the engine of the app accepts the address that "Open" goes to.
// Expected values: the criteria, the gallery states 11.1, 11.2, 11.10, 12.1 to 12.4, 12.8 and the spec's rules of "Saved games without the online mode"; nothing is computed from the code under test.
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page, PlaywrightWorkerArgs, PlaywrightWorkerOptions } from '@playwright/test';
import { guard, expectNoRegisteredViolations } from './csp-guard.ts';
import { line, scan } from './a11y-scan.ts';
import { TWO_PLAYER_WIN } from './fixtures.ts';
import { instrument } from './online-instrument.ts';
import { SIGNAL_PORT } from './online-ports.ts';
import { mailboxWindow, usedMailbox } from './online-mailbox-window.ts';
import { freshService } from './online-service.ts';
import { CHROMIUM_ARGS } from './online-browser-args.ts';

freshService('test'); // one service per test: the service caps the live offers of one IP pseudonym, and every browser of a run is 127.0.0.1 (online-service.ts)

const APP = '/app/';
const DB = 'marble-lantern-online';
const NETWORK_TIER = /\/assets\/(network-entry|transport)-[A-Za-z0-9_-]+\.js$/;
type Theme = 'light' | 'dark';

/** The first `n` moves of a game payload: 14 bits each, big-endian, zero-padded to whole bytes, base64url (the game URL's packing, written here from its description). */
function takeMoves(payload: string, n: number): string {
  const bytes = Buffer.from(payload, 'base64url');
  const out = Buffer.alloc(Math.ceil((n * 14) / 8));
  for (let i = 0; i < n * 14; i++) out[i >> 3]! |= ((bytes[i >> 3]! >> (7 - (i & 7))) & 1) << (7 - (i & 7));
  return out.toString('base64url');
}
/** The stored levels: two bits per move, the first move in the high bits, base64url (0 none, 1 targets, 2 ai, 3 not recorded). */
function levelsText(levels: number[]): string {
  const out = Buffer.alloc(Math.ceil(levels.length / 4));
  levels.forEach((l, i) => void (out[i >> 2]! |= l << (6 - 2 * (i & 3))));
  return out.toString('base64url');
}
interface Planted {
  id: string;
  label: string;
  plies: number;
}
/** A finished game as the store holds it, ended `agoMs` before now. `ai` lists the indexes of the moves made with AI help. */
function record(n: number, label: string, o: { plies: number; agoMs: number; reason: string; kind?: 'new' | 'continued'; startPly?: number; ai?: number[]; contactGone?: boolean }): Record<string, unknown> {
  const at = Date.now() - o.agoMs;
  const levels = Array.from({ length: o.plies }, (_, i) => (i < (o.startPly ?? 0) ? 3 : o.ai?.includes(i) ? 2 : 0));
  const contactId = Buffer.alloc(32, 100 + n).toString('base64url');
  return {
    id: Buffer.alloc(16, n).toString('base64url'),
    role: 'host',
    players: 2,
    hostSeat: 0,
    seats: [{ kind: 'local' }, { kind: 'contact', contactId: o.contactGone ? null : contactId, label }],
    contactIds: o.contactGone ? [] : [contactId],
    variant: { jump: 'adjacent', rows: 4, camps: 'closed' },
    kind: o.kind ?? 'new',
    startPly: o.startPly ?? 0,
    moves: o.plies === TWO_PLAYER_WIN.plies ? TWO_PLAYER_WIN.moves : takeMoves(TWO_PLAYER_WIN.moves, o.plies),
    help: levelsText(levels),
    pendingHelp: 0,
    status: 'over',
    end: { reason: o.reason, at },
    createdAt: at - 60_000,
    updatedAt: at,
  };
}
const HOUR = 3_600_000;
const DAY = 86_400_000;
const GAMES = [
  record(1, 'Grandma', { plies: TWO_PLAYER_WIN.plies, agoMs: HOUR, reason: 'board', ai: [117] }), // ended on the board, side 0 (this side) won; the move before ply 118 was made with AI help
  record(2, 'Climbing club', { plies: 13, agoMs: 30 * HOUR, reason: 'left', kind: 'continued', startPly: 9 }),
  record(3, 'Office', { plies: 41, agoMs: 14 * DAY, reason: 'opponent-resigned' }),
];

async function newContext(browser: Browser, reducedMotion: 'reduce' | 'no-preference', locale: string, theme: Theme): Promise<{ ctx: BrowserContext; p: Page; net: { service: string[]; chunks: string[] } }> {
  const ctx = await browser.newContext({ locale });
  await ctx.addInitScript(instrument);
  await ctx.addInitScript((t) => localStorage.setItem('ml.theme', t), theme);
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void ((window as unknown as { __copied: string }).__copied = t) } });
  });
  guard(ctx);
  const net = { service: [] as string[], chunks: [] as string[] };
  ctx.on('request', (r) => {
    const u = new URL(r.url());
    if (u.port === String(SIGNAL_PORT)) net.service.push(r.url());
    if (NETWORK_TIER.test(u.pathname)) net.chunks.push(u.pathname);
  });
  ctx.on('page', (page) => page.on('websocket', (ws) => new URL(ws.url()).port === String(SIGNAL_PORT) && net.service.push(ws.url())));
  const p = await ctx.newPage();
  p.setDefaultTimeout(45_000);
  await p.emulateMedia({ colorScheme: theme, reducedMotion });
  return { ctx, p, net };
}
/**
 * Waits until Playwright has reported everything that the page made so far, so that a test may clear its log of requests and sockets and read afterwards only what the next page makes.
 * Why: Playwright delivers the events of a page some milliseconds after the page made the request or the socket, and in Firefox after later calls of the test returned (measured on 2026-12-16: `plant()` returned
 * with the page's own count of sockets at 1 and the 'websocket' event arrived 2 ms later; in other runs the late event was the request of `network-entry-*.js`). A test that cleared its log in that gap and then
 * reloaded found the old page's socket or chunk in the log of the new page and reported a request that the new page never made (its own counters were 0).
 * The page may be "Connecting" (the chip says so) before it has made its socket, so the count of what it made is taken only after it has made one (measured under load on 2026-12-16: the count was 0, the
 * test cleared the log, and the socket and its event followed within 2 ms). The caller must have taken the page online or connecting, or this waits for a socket that never comes.
 * Limits: it counts the sockets to the service and the chunks of the network tier that this document made, by the page's own counters (`online-instrument.ts`) and its resource timing.
 */
async function reported(p: Page, net: { service: string[]; chunks: string[] }): Promise<void> {
  const sockets = (): Promise<number> => p.evaluate((port) => (window as unknown as { __sockets: { url: string }[] }).__sockets.filter((s) => new URL(s.url).port === port).length, String(SIGNAL_PORT));
  await expect.poll(sockets, { message: 'the page has made its socket to the service' }).toBeGreaterThan(0);
  const made = await p.evaluate(
    ({ re, port }) => {
      const w = window as unknown as { __sockets: { url: string }[] };
      return {
        sockets: w.__sockets.filter((s) => new URL(s.url).port === port).length,
        chunks: performance.getEntriesByType('resource').filter((e) => new RegExp(re).test(new URL(e.name).pathname)).length,
      };
    },
    { re: NETWORK_TIER.source, port: String(SIGNAL_PORT) },
  );
  await expect
    .poll(() => net.service.filter((u) => u.startsWith('ws')).length >= made.sockets && net.chunks.length >= made.chunks, { message: `Playwright reported ${net.service.length} requests and ${net.chunks.length} chunks; the page made ${made.sockets} sockets and ${made.chunks} chunks` })
    .toBe(true);
}
/** What the document that is open now made: its sockets to the service and its chunks of the network tier. Unlike the log, it cannot hold an event of the page before a reload. */
const madeByThisDocument = (p: Page): Promise<{ sockets: number; chunks: string[] }> =>
  p.evaluate(
    ({ re, port }) => {
      const w = window as unknown as { __sockets: { url: string }[] };
      return {
        sockets: w.__sockets.filter((s) => new URL(s.url).port === port).length,
        chunks: performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname).filter((n) => new RegExp(re).test(n)),
      };
    },
    { re: NETWORK_TIER.source, port: String(SIGNAL_PORT) },
  );
const dialog = (p: Page) => p.getByRole('dialog');
const plant = (p: Page, records: Record<string, unknown>[]): Promise<void> =>
  p.evaluate(
    (rs) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('marble-lantern-online');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('games', 'readwrite');
          for (const r of rs) tx.objectStore('games').put(r);
          tx.oncomplete = () => (db.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
    records,
  );
const stored = (p: Page): Promise<string[]> =>
  p.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('marble-lantern-online');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction('games').objectStore('games').getAll();
          all.onsuccess = () => (db.close(), resolve((all.result as { seats: { label?: string }[] }[]).map((r) => r.seats[1]!.label ?? '').sort()));
        };
      }),
  );
const rows = (p: Page) => p.locator('ul.ml-ol-games > li');
const overflowing = (p: Page): Promise<string[]> =>
  p.evaluate((scope) => {
    const out: string[] = [];
    const de = document.documentElement;
    if (de.scrollWidth > de.clientWidth) out.push(`the page scrolls sideways: ${de.scrollWidth} > ${de.clientWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>(scope)) {
      if (el.scrollWidth <= el.clientWidth + 1) continue;
      const wide = [...el.querySelectorAll<HTMLElement>('*')].filter((c) => c.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).slice(0, 4).map((c) => `${c.tagName.toLowerCase()}.${c.getAttribute('class') ?? ''}`);
      out.push(`${el.tagName.toLowerCase()}.${el.className}: ${el.scrollWidth} > ${el.clientWidth} (${wide.join(' ; ')})`);
    }
    return out;
  }, 'main.ml-ol-page, [role="dialog"]');
const smallControls = (p: Page): Promise<string[]> =>
  p.evaluate((scope) => {
    const out: string[] = [];
    for (const root of document.querySelectorAll(scope)) {
      for (const el of root.querySelectorAll<HTMLElement>('button, a')) {
        if (el.closest('[inert]') || el.closest('.ml-ol-toc')) continue;
        // the name of a contact in the lobby is a stretched link: its `::after` covers the whole row (`.ml-ol-item__name::after { inset: 0 }`), so the row is the target that a finger meets
        const r = (el.classList.contains('ml-ol-item__name') ? el.closest<HTMLElement>('.ml-ol-item') : null)?.getBoundingClientRect() ?? el.getBoundingClientRect();
        if (r.width === 0) continue;
        if (r.width < 43.5 || r.height < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" is ${Math.round(r.width)} by ${Math.round(r.height)} px`);
      }
    }
    return out;
  }, 'main.ml-ol-page, [role="dialog"]');
/** Checks the screen that stands now at 200 % text and with the text spacing of SC 1.4.12, and puts the page back (as the other browser tests of the online screens do). */
async function reflow(p: Page, screen: string, bad: string[]): Promise<void> {
  for (const c of await smallControls(p)) bad.push(`${screen}: ${c}`);
  await p.evaluate(() => {
    document.documentElement.style.setProperty('font-size', '200%', 'important');
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('html { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }');
    (window as unknown as { __sheets: CSSStyleSheet[] }).__sheets = [...document.adoptedStyleSheets];
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  for (const o of await overflowing(p)) bad.push(`${screen}: ${o}`);
  await p.evaluate(() => {
    document.documentElement.style.removeProperty('font-size');
    document.adoptedStyleSheets = (window as unknown as { __sheets: CSSStyleSheet[] }).__sheets;
  });
}
const animations = (p: Page): Promise<string[]> => p.evaluate(() => document.getAnimations().map((a) => `${a.constructor.name} ${(a as CSSAnimation).animationName ?? ''}`));
const liveRegions = (p: Page): Promise<number> => p.evaluate(() => document.querySelectorAll('[role="status"]').length);

test.afterEach(() => expectNoRegisteredViolations());

interface Words {
  locale: string;
  turnOn: string;
  finished: string;
  count3: string;
  won: string;
  open: (game: string) => RegExp;
  copy: (game: string) => RegExp;
  del: (game: string) => RegExp;
  undo: string;
  deleted: (name: string) => string;
  deleteAll: string;
  deleteAllTitle: string;
  cancel: string;
  title: string;
  ply: (k: number, n: number) => string;
  source: string;
  back: string;
  two: string;
  challenge: string;
  mark: string;
  reload: string;
  goOnline: string;
  chip: RegExp;
}
const EN: Words = {
  locale: 'en-US', turnOn: 'Turn on online mode', finished: 'Finished games', count3: '3 games on this device', won: 'You won',
  open: (g) => new RegExp(`^Open \\(game with ${g}`), copy: (g) => new RegExp(`^Copy link \\(game with ${g}`), del: (g) => new RegExp(`^Delete \\(game with ${g}`),
  undo: 'Undo', deleted: (n) => `Game with ${n} deleted.`, deleteAll: 'Delete all finished games', deleteAllTitle: 'Delete all finished games?', cancel: 'Cancel',
  title: 'Continue this game?', ply: (k, n) => `Ply ${k} of ${n}`, source: 'From your game with Grandma', back: 'Back', two: 'Two players on this device', challenge: 'Challenge a contact', mark: 'AI',
  reload: 'Was this an online game? Go online to resume it.', goOnline: 'Go online', chip: /^(Online|Connecting)/,
};
const DE: Words = {
  locale: 'de-DE', turnOn: 'Online-Modus einschalten', finished: 'Beendete Spiele', count3: '3 Spiele auf diesem Gerät', won: 'Du hast gewonnen',
  open: (g) => new RegExp(`^Öffnen \\(Spiel mit ${g}`), copy: (g) => new RegExp(`^Link kopieren \\(Spiel mit ${g}`), del: (g) => new RegExp(`^Löschen \\(Spiel mit ${g}`),
  undo: 'Rückgängig', deleted: (n) => `Spiel mit ${n} gelöscht.`, deleteAll: 'Alle beendeten Spiele löschen', deleteAllTitle: 'Alle beendeten Spiele löschen?', cancel: 'Abbrechen',
  title: 'Dieses Spiel fortsetzen?', ply: (k, n) => `Halbzug ${k} von ${n}`, source: 'Aus deinem Spiel mit Grandma', back: 'Zurück', two: 'Zu zweit an diesem Gerät', challenge: 'Einen Kontakt herausfordern', mark: 'KI',
  reload: 'War das ein Online-Spiel? Geh online, um es fortzusetzen.', goOnline: 'Online gehen', chip: /^(Online|Verbinde)/,
};

type Run = { w: Words; theme: Theme; phone: boolean; name: string };
const RUNS: Run[] = [
  { w: EN, theme: 'light', phone: false, name: 'en-US, light, desktop' },
  { w: DE, theme: 'dark', phone: true, name: 'de-DE, dark, 320 px' },
];
for (const run of RUNS) {
  const { w, theme } = run;
  test(`criteria 44, 45, 46, 48, 49, 51, 58, 59 and 69 (${run.name}): the finished games on the device alone, Delete with Undo, Copy link, Open with the step control and the AI mark, the line after a reload`, async ({ browser }) => {
    test.setTimeout(300_000);
    const { ctx, p, net } = await newContext(browser, 'reduce', w.locale, theme);
    if (run.phone) await p.setViewportSize({ width: 320, height: 640 });
    const bad: string[] = [];
    const axe: string[] = [];
    const lower: string[] = [];
    const check = async (screen: string): Promise<void> => {
      const r = await scan(p, screen);
      axe.push(...r.failing.map(line));
      lower.push(...r.others.map(line));
      await reflow(p, screen, bad);
    };

    // ---- the consent of a first page load creates the database; the games are planted into it (as the store wrote them); then the app loads afresh, offline by default
    await p.goto(`${APP}#/online`);
    await dialog(p).getByRole('button', { name: w.turnOn, exact: true }).click();
    await expect(p.locator('.ml-ol-chip')).toHaveText(w.chip, { timeout: 60_000 });
    await plant(p, GAMES);
    await reported(p, net); // the page before the reload has made a socket and loaded the network tier; the log must hold them before it is cleared
    net.service.length = 0;
    net.chunks.length = 0;
    await p.reload();
    await expect(p.locator('.ml-ol-chip')).toHaveText(/^(Offline|Offline)$/);

    // ---- criterion 79 / state 11.9: the row "Finished games" with its count stands in the lobby of this offline tab
    const rowLink = p.getByRole('link', { name: new RegExp(`^${w.finished}`) });
    await expect(rowLink).toContainText(w.count3, { timeout: 30_000 });
    await check('lobby, offline, with the row');

    // ---- criterion 44: the list shows the stored games with no click on "Go online", with the network cut, and sends nothing
    await ctx.setOffline(true);
    await rowLink.click();
    await expect(p.locator('h1')).toHaveText(w.finished);
    await expect(rows(p)).toHaveCount(3);
    expect(await p.evaluate(() => [...document.querySelectorAll('[role="status"]')].map((e) => e.outerHTML.slice(0, 160))), 'the list page has exactly one element with role="status"').toHaveLength(1);
    expect(net.service, 'no request to the signal service').toEqual([]);
    expect(net.chunks, 'no chunk of the network tier').toEqual([]);
    expect(await madeByThisDocument(p), 'the page itself made no socket and loaded no chunk of the network tier since the reload').toEqual({ sockets: 0, chunks: [] });
    expect(await animations(p)).toEqual([]);
    // criterion 45: who, how it ended, new or continued, when, until when; every button names its game
    const first = rows(p).nth(0);
    await expect(first.locator('.ml-ol-game__name')).toHaveText('Grandma');
    await expect(first.locator('.ml-ol-game__res')).toHaveText(w.won);
    await expect(first.locator('p.ml-ol-muted')).toHaveCount(2);
    await expect(first.getByRole('button', { name: w.open('Grandma') })).toBeVisible();
    await expect(first.getByRole('button', { name: w.copy('Grandma') })).toBeVisible();
    await expect(first.getByRole('button', { name: w.del('Grandma') })).toBeVisible();
    await expect(rows(p).nth(1).locator('.ml-ol-kind')).toContainText(run.w === EN ? 'Continued from ply 9' : 'Fortgesetzt ab Halbzug 9');
    await check('list of finished games');

    // ---- criterion 48: "Copy link" copies the game address: moves and variant only, no name, no game ID, no contact
    await first.getByRole('button', { name: w.copy('Grandma') }).click();
    const copied = await p.evaluate(() => (window as unknown as { __copied: string }).__copied);
    expect(copied.endsWith(`#g=v1.${TWO_PLAYER_WIN.moves}`)).toBe(true);
    expect(copied).not.toMatch(/Grandma|[&?]h=|&l=|&s=/);
    await expect(first.locator('.ml-ol-game__tip')).toHaveText(run.w === EN ? 'Link copied' : 'Link kopiert');
    expect(net.chunks, 'Copy link loads no chunk of the network tier').toEqual([]);

    // ---- criterion 46: Delete removes the row and shows the notice with "Undo" (the focus on it); Undo brings the row back; leaving the list writes the deletion
    await rows(p).nth(2).getByRole('button', { name: w.del('Office') }).click();
    await expect(rows(p).nth(2)).toContainText(w.deleted('Office'));
    await expect(p.getByRole('button', { name: w.undo })).toBeFocused();
    await check('list with the notice of a deleted game');
    expect(await stored(p)).toEqual(['Climbing club', 'Grandma', 'Office']); // nothing is written yet
    await p.getByRole('button', { name: w.undo }).click();
    await expect(rows(p)).toHaveCount(3);
    await expect(rows(p).nth(2).getByRole('button', { name: w.del('Office') })).toBeFocused();
    expect(await stored(p)).toEqual(['Climbing club', 'Grandma', 'Office']);
    // a page that closes before the write keeps the game
    await rows(p).nth(2).getByRole('button', { name: w.del('Office') }).click();
    await ctx.setOffline(false);
    await p.reload();
    await expect(rows(p)).toHaveCount(3);
    expect(await stored(p)).toEqual(['Climbing club', 'Grandma', 'Office']);
    // leaving the list writes it
    await rows(p).nth(2).getByRole('button', { name: w.del('Office') }).click();
    await p.getByRole('link', { name: /^(Online|Online)$/, exact: true }).first().click(); // the way back to the lobby leaves the list
    await expect.poll(() => stored(p), { timeout: 15_000 }).toEqual(['Climbing club', 'Grandma']);
    await p.getByRole('link', { name: new RegExp(`^${w.finished}`) }).click();
    await expect(rows(p)).toHaveCount(2);

    // ---- state 12.4: "Delete all" asks first and starts on "Cancel" (not run to the end: the games are still needed below)
    await p.getByRole('button', { name: w.deleteAll }).click();
    await expect(dialog(p)).toContainText(w.deleteAllTitle);
    await expect(dialog(p).getByRole('button', { name: w.cancel })).toBeFocused();
    await check('delete all finished games');
    await dialog(p).getByRole('button', { name: w.cancel }).click();
    await expect(dialog(p)).toBeHidden();

    // ---- criteria 49 and 51: "Open" shows the dialog with the step control at the default ply (the game ended with a win, so one ply earlier), the source and the AI mark of that ply
    await rows(p).nth(0).getByRole('button', { name: w.open('Grandma') }).click();
    await expect(dialog(p)).toContainText(w.title);
    await expect(dialog(p).locator('output.ml-start__stepper-value')).toHaveText(w.ply(118, 119), { timeout: 30_000 });
    await expect(dialog(p)).toContainText(w.source);
    await expect(dialog(p).locator('[data-move-mark]')).toHaveText(w.mark);
    await expect(dialog(p).getByRole('button', { name: w.two })).toBeVisible();
    await expect(dialog(p).getByRole('button', { name: w.challenge })).toBeVisible({ timeout: 30_000 }); // the online mode is on
    await expect(dialog(p).getByText(w.reload)).toHaveCount(0); // a click on "Open" is no reload
    expect(net.chunks, 'Open loads no chunk of the network tier either').toEqual([]);
    await check('Continue this game?, from a finished game');
    await dialog(p).getByRole('button', { name: w.back, exact: true }).click();
    await expect(dialog(p).locator('output.ml-start__stepper-value')).toHaveText(w.ply(117, 119));
    await expect(dialog(p).locator('[data-move-mark]')).toHaveCount(0); // the move before ply 117 was made without AI help

    // ---- criterion 49 (the same address after a reload shows no AI marks) and state 11.10: the line "Was this an online game?" with "Go online"
    await p.reload();
    await expect(dialog(p)).toContainText(w.title);
    await expect(dialog(p).locator('output.ml-start__stepper-value')).toHaveText(w.ply(118, 119), { timeout: 30_000 });
    await expect(dialog(p)).not.toContainText(w.source);
    await expect(dialog(p).locator('[data-move-mark]')).toHaveCount(0);
    await expect(dialog(p).getByText(w.reload)).toBeVisible({ timeout: 30_000 });
    await check('Continue this game? after a reload');
    expect(net.service, 'a reload of the app sends nothing before the click').toEqual([]);
    await dialog(p).getByRole('button', { name: w.goOnline, exact: true }).click(); // the click of D8
    await expect(p.locator('.ml-ol-chip')).toHaveText(w.chip, { timeout: 60_000 });
    await expect(p).toHaveURL(/#\/online$/);

    expect(bad, bad.join('\n')).toEqual([]);
    test.info().annotations.push({ type: 'moderate and minor findings of the scan (not failed)', description: lower.join('\n') || 'none' });
    expect(axe, axe.join('\n')).toEqual([]);
    await ctx.close();
  });
}

test('criterion 44: with the online mode off and the data kept, and with the mode paused, the list still shows the games', async ({ browser }) => {
  test.setTimeout(180_000);
  const { ctx, p, net } = await newContext(browser, 'no-preference', 'en-US', 'light');
  await p.goto(`${APP}#/online`);
  await dialog(p).getByRole('button', { name: 'Turn on online mode', exact: true }).click();
  await expect(p.locator('.ml-ol-chip')).toHaveText(/^(Online|Connecting)/, { timeout: 60_000 });
  // connected, not only connecting: the consent below is lowered at once, and a page that has not yet created its transport then finds the stale consent and makes no socket at all (`reported` below waits for one)
  await expect(p.locator('.ml-ol-chip')).toHaveText(/^Online/, { timeout: 60_000 });
  await plant(p, GAMES);
  // paused: the stored consent text is older than the current one
  await p.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('marble-lantern-online');
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('meta', 'readwrite');
          const store = tx.objectStore('meta');
          const get = store.get('consent');
          get.onsuccess = () => store.put({ ...get.result, consentVersion: get.result.consentVersion - 1 }, 'consent');
          tx.oncomplete = () => (db.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await reported(p, net);
  net.service.length = 0;
  net.chunks.length = 0; // the activation click of the consent loaded the network tier; the page loads that follow are what is under test
  await p.reload();
  await p.goto(`${APP}#/online/games`);
  await p.reload();
  await expect(rows(p)).toHaveCount(3);
  await expect(p.getByRole('dialog')).toHaveCount(0); // a list of the device asks for no consent
  // off, data kept: the mode is switched off on "Online privacy" (the stored consent is current again first)
  await p.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('marble-lantern-online');
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('meta', 'readwrite');
          const store = tx.objectStore('meta');
          const get = store.get('settings');
          get.onsuccess = () => store.put({ ...get.result, onlineMode: false }, 'settings');
          tx.oncomplete = () => (db.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await p.reload();
  await expect(rows(p)).toHaveCount(3);
  await p.goto(`${APP}#/online/privacy`);
  await expect(p.getByRole('link', { name: /^Finished games · 3 games on this device$/ })).toBeVisible();
  expect(net.service, 'no request to the signal service with the mode off or paused').toEqual([]);
  expect(net.chunks).toEqual([]);
  await ctx.close();
});

// ---- a game that stopped when the page reloaded (states 8.19, 8.20, 11.10; criterion 52). Two people pair through the screens, A challenges B, B accepts, and A reloads the page in the live game.
// The reloaded page is offline (D8): the address brings the position back with the dialog and the line "Was this an online game?"; its "Go online" opens the lobby, which lists the game as stopped; only "Resume"
// connects the game again, and "End game" asks first. Expected values: the game spec, "Reload, other tabs and suspended games", and the gallery 8.19, 8.20.
const CODE = /^\d{6}$/;
const ownCode = async (p: Page): Promise<string> => (await p.locator('.ml-ol-code__digits .ml-visually-hidden').textContent())!.replaceAll(' ', '');
async function pairAndGoOnline(a: Page, b: Page): Promise<void> {
  await mailboxWindow(a);
  await a.goto(`${APP}#/online`);
  await dialog(a).getByRole('button', { name: 'Turn on online mode', exact: true }).click();
  await expect(a.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 90_000 });
  await a.getByRole('button', { name: 'Invite a contact' }).click();
  await a.getByRole('textbox', { name: 'Name for this contact' }).fill('Anna');
  await a.getByRole('button', { name: 'Create invite' }).click();
  await expect(a.getByRole('button', { name: 'Copy link' })).toBeVisible({ timeout: 90_000 });
  await a.getByRole('button', { name: 'Copy link' }).click();
  const link = await a.evaluate(() => (window as unknown as { __copied: string }).__copied);
  await b.goto(link);
  await b.getByRole('textbox', { name: 'Name for the person who invited you' }).fill('Bea');
  await b.getByRole('button', { name: 'Continue' }).click();
  await dialog(b).getByRole('button', { name: 'Turn on online mode', exact: true }).click();
  await expect(a.getByRole('heading', { level: 1 })).toHaveText('Add Anna', { timeout: 60_000 });
  await expect(b.getByRole('heading', { level: 1 })).toHaveText('Add Bea', { timeout: 60_000 });
  const [codeA, codeB] = [await ownCode(a), await ownCode(b)];
  expect(codeA).toMatch(CODE);
  const typeIn = async (p: Page, code: string): Promise<void> => {
    await p.getByRole('textbox', { name: /^Code on .* device:$/ }).fill(code);
    await p.getByRole('button', { name: 'Check', exact: true }).click();
  };
  await typeIn(b, codeA);
  await expect(b.locator('main').getByText(/^Code correct\. Waiting for/)).toBeVisible({ timeout: 60_000 });
  await typeIn(a, codeB);
  await expect(a.getByText('Contact added.')).toBeVisible({ timeout: 60_000 });
  await expect(b.getByText('Contact added.')).toBeVisible({ timeout: 60_000 });
  usedMailbox();
  await a.getByRole('button', { name: 'Back to the lobby' }).click();
  await b.getByRole('button', { name: 'Back to the lobby' }).click();
  await b.getByRole('button', { name: 'Go online' }).click();
  await expect(b.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 90_000 });
}
const plies = async (p: Page): Promise<number> => Number(/(\d+)\//.exec((await p.locator('.ml-status__ply').textContent()) ?? '')?.[1] ?? -1);
async function move(p: Page): Promise<void> {
  const before = await plies(p);
  const pieces = p.locator('[data-cell][aria-label*="your piece"]');
  const targets = p.locator('[data-cell][aria-label*="target"]');
  const n = await pieces.count();
  let tapped = false;
  for (let i = n - 1; i >= 0 && !tapped; i--) {
    await pieces.nth(i).click({ force: true });
    if (await targets.first().waitFor({ state: 'visible', timeout: 400 }).then(() => true, () => false)) {
      await targets.first().click({ force: true });
      tapped = true;
    }
  }
  expect(tapped, 'a piece with a target was found').toBe(true);
  await expect.poll(() => plies(p), { timeout: 30_000 }).toBe(before + 1);
}

// The tests that pair two browsers run in a browser of their own, closed at their end. Without that, the next test of this file (the keyboard test) failed in about two of four runs on its first `page.goto`: the
// document request left the browser only after 20 to 45 s (net log: no request for 22 s after the two contexts of the pairing test had closed; a probe of the server answered in under 0.1 s meanwhile), and the
// test sat just under its 45 s limit. The cause is the closing of the mDNS sockets of the peer connections on the network service's one IO thread (online-browser-args.ts); the own browser passes the same flag.
// `browser.close` took about 12 s after such a test. Playwright cannot give one test its own worker from inside a `describe` (`test.use({ launchOptions })` is refused there), so the test launches and closes the browser itself.
async function inOwnBrowser(playwright: PlaywrightWorkerArgs['playwright'], browserName: NonNullable<PlaywrightWorkerOptions['browserName']>, run: (browser: Browser) => Promise<void>): Promise<void> {
  const browser = await playwright[browserName].launch(browserName === 'chromium' ? { args: CHROMIUM_ARGS } : {});
  try {
    await run(browser);
  } finally {
    await browser.close();
  }
}
for (const theme of ['light', 'dark'] as const) {
  test(`criterion 52 (en-US, ${theme}): a game that stopped at a reload shows in the lobby after "Go online"; "Resume" connects it again; "End game" asks first and the game is a finished one then`, async ({ playwright, browserName }) => {
    test.setTimeout(540_000);
    await inOwnBrowser(playwright, browserName, (browser) => pairingTest(browser, theme));
  });
}
async function pairingTest(browser: Browser, theme: Theme): Promise<void> {
  const a = await newContext(browser, 'no-preference', 'en-US', theme);
  const b = await newContext(browser, 'no-preference', 'en-US', theme);
  await pairAndGoOnline(a.p, b.p);
  await a.p.getByRole('button', { name: 'Challenge Anna' }).click({ timeout: 90_000 });
  await dialog(a.p).getByRole('button', { name: 'Send challenge' }).click();
  await dialog(b.p).getByRole('button', { name: 'Accept' }).click({ timeout: 90_000 });
  for (const person of [a, b]) await expect(person.p.locator('.ml-play')).toBeVisible({ timeout: 120_000 });
  await expect(a.p.locator('.ml-status__who span')).toHaveText('Your move', { timeout: 60_000 });
  await move(a.p);
  await expect.poll(() => plies(b.p), { timeout: 60_000 }).toBe(1);

  // ---- A reloads in the live game: the page starts offline, the address brings the position back, and the dialog says that the game can be resumed after "Go online"
  await reported(a.p, a.net);
  a.net.service.length = 0;
  await a.p.reload();
  await expect(dialog(a.p)).toContainText('Continue this game?');
  await expect(dialog(a.p).getByText('Was this an online game? Go online to resume it.')).toBeVisible({ timeout: 30_000 });
  expect(a.net.service, 'a reloaded page sends nothing before the click').toEqual([]);
  await dialog(a.p).getByRole('button', { name: 'Go online', exact: true }).click();
  await expect(a.p.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 90_000 });

  // ---- the lobby lists the game as stopped; it does not connect by itself
  const card = a.p.locator('.ml-ol-suspended');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.locator('h2')).toHaveText('Game with Anna');
  await expect(card).toContainText('Your game with Anna stopped when this page closed or reloaded.');
  const r = await scan(a.p, `lobby with a stopped game (${theme})`);
  expect(r.failing.map(line), r.failing.map(line).join('\n')).toEqual([]);
  // criterion 58 on the card (state 8.19): 320 px wide, 200 % text, the text spacing, 44 px targets
  await a.p.setViewportSize({ width: 320, height: 640 });
  const bad: string[] = [];
  await reflow(a.p, `lobby with a stopped game (${theme}, 320 px)`, bad);
  expect(bad, bad.join('\n')).toEqual([]);
  await a.p.setViewportSize({ width: 1280, height: 720 });

  // ---- "End game" asks first, starting on "Cancel"; "Cancel" leaves the game as it is
  await card.getByRole('button', { name: 'End game' }).click();
  await expect(dialog(a.p)).toContainText('End the game with Anna?');
  await expect(dialog(a.p).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog(a.p).getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toBeVisible();

  // ---- "Resume" connects the game again: the board shows the stored history and the game goes on
  await card.getByRole('button', { name: 'Resume' }).click();
  await expect(a.p.locator('.ml-play')).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => plies(a.p), { timeout: 60_000 }).toBe(1);
  await expect(a.p.locator('.ml-ol-conn--game .ml-ol-conn__title')).toHaveText(/^(Direct connection to Anna|Via Cloudflare)$/, { timeout: 120_000 });
  await expect(b.p.locator('.ml-ol-conn--game .ml-ol-conn__title')).toHaveText(/^(Direct connection to Bea|Via Cloudflare)$/, { timeout: 120_000 });
  await move(b.p);
  await expect.poll(() => plies(a.p), { timeout: 60_000 }).toBe(2);

  // ---- a second reload, and this time "End game": the question, then the other player reads that A left
  await a.p.reload();
  await dialog(a.p).getByRole('button', { name: 'Go online', exact: true }).click({ timeout: 60_000 });
  await expect(a.p.locator('.ml-ol-suspended')).toBeVisible({ timeout: 90_000 });
  await a.p.locator('.ml-ol-suspended').getByRole('button', { name: 'End game' }).click();
  await dialog(a.p).getByRole('button', { name: 'End game', exact: true }).click();
  await expect(a.p.locator('.ml-ol-suspended')).toHaveCount(0, { timeout: 30_000 });
  // the card and its button have gone: the focus goes to the heading of the lobby, not to <body> (SC 2.4.3; review of slice 5)
  await expect(a.p.locator('main.ml-ol-page h1')).toBeFocused();
  // the game that was ended is a finished game now: the row of the lobby counts it, and the list names it
  await expect(a.p.getByRole('link', { name: /^Finished games/ })).toContainText('1 game on this device', { timeout: 30_000 });
  await a.p.getByRole('link', { name: /^Finished games/ }).click();
  await expect(a.p.locator('ul.ml-ol-games > li')).toHaveCount(1);
  await expect(a.p.locator('ul.ml-ol-games .ml-ol-game__res')).toHaveText('You left');
  await a.ctx.close();
  await b.ctx.close();
}

// ---- states 11.7, 11.9 and 12.2 to 11.9 on the way (rows 11.7 and 11.9 of the UI spec; criteria 58 and 59): from a finished game, "Open", "Challenge a contact", the lobby with the banner while the tab is offline, "Go online",
// "Challenge" on a contact, and the dialog of the challenge with the chosen ply. The pairing runs in English (the pairing screens are not under test here); the language of the run is set after it. The device is
// planted with the finished games of the other tests; the contact is a real one. Nothing is sent: the test ends on "Cancel" of the challenge dialog.
// Expected values: the gallery states 11.7 and 11.9 and the catalogs' texts "Continue from ply {k} with a contact", "Challenge {name}", "Continued game", "from ply {k}", typed here, not read from the code.
const CHALLENGE_RUNS = [
  { name: 'en-US, light, desktop', lang: 'en', theme: 'light' as const, phone: false, banner: 'Continue from ply 118 with a contact', challenge: 'Challenge a contact', goOnline: 'Go online', to: 'Challenge Anna', title: 'Challenge Anna', kind: 'Continued game', ply: 'from ply 118', cancel: 'Cancel', open: /^Open \(game with Grandma/, finished: /^Finished games/ },
  { name: 'de-DE, dark, 320 px', lang: 'de', theme: 'dark' as const, phone: true, banner: 'Ab Halbzug 118 mit einem Kontakt weiterspielen', challenge: 'Einen Kontakt herausfordern', goOnline: 'Online gehen', to: 'Anna herausfordern', title: 'Anna herausfordern', kind: 'Fortgesetztes Spiel', ply: 'ab Halbzug 118', cancel: 'Abbrechen', open: /^Öffnen \(Spiel mit Grandma/, finished: /^Beendete Spiele/ },
];
for (const run of CHALLENGE_RUNS) {
  test(`criteria 58 and 59, rows 11.7 and 11.9 (${run.name}): a finished game, "Challenge a contact", the lobby with the banner offline and online, "Challenge" on a contact, the dialog with the chosen ply`, async ({ playwright, browserName }) => {
    test.setTimeout(540_000);
    await inOwnBrowser(playwright, browserName, async (browser) => {
      const a = await newContext(browser, 'reduce', 'en-US', run.theme);
      const b = await newContext(browser, 'reduce', 'en-US', run.theme);
      const bad: string[] = [];
      const axe: string[] = [];
      const lower: string[] = [];
      const check = async (screen: string): Promise<void> => {
        const r = await scan(a.p, `${screen} (${run.name})`);
        axe.push(...r.failing.map(line));
        lower.push(...r.others.map(line));
        await reflow(a.p, `${screen} (${run.name})`, bad);
      };
      await pairAndGoOnline(a.p, b.p);
      await plant(a.p, GAMES);
      // the language and the width of the run: the app reads its language from the device, and the page starts offline after the reload (D8)
      await a.p.evaluate((lang) => localStorage.setItem('ml.language', lang), run.lang);
      if (run.phone) await a.p.setViewportSize({ width: 320, height: 640 });
      await reported(a.p, a.net);
      a.net.service.length = 0;
      await a.p.goto(`${APP}#/online/games`);
      await a.p.reload();
      await expect(rows(a.p)).toHaveCount(3);

      // ---- "Open" the finished game, then "Challenge a contact"
      await rows(a.p).nth(0).getByRole('button', { name: run.open }).click();
      await expect(dialog(a.p).getByRole('button', { name: run.challenge })).toBeVisible({ timeout: 30_000 });
      await dialog(a.p).getByRole('button', { name: run.challenge }).click();

      // ---- state 11.7: the lobby with the banner, the tab still offline: the strip offers "Go online", and nothing has gone to the service
      await expect(a.p.locator('.ml-ol-banner')).toContainText(run.banner, { timeout: 30_000 });
      await expect(a.p.getByRole('button', { name: run.goOnline, exact: true })).toBeVisible();
      expect(a.net.service, 'the challenge button of the dialog sends nothing to the service').toEqual([]);
      await check('lobby with the banner, offline (11.7)');

      // ---- state 11.9: "Go online" connects; the contact offers "Challenge" and the banner stays
      await a.p.getByRole('button', { name: run.goOnline, exact: true }).click();
      await expect(a.p.getByRole('button', { name: run.to })).toBeVisible({ timeout: 90_000 });
      await expect(a.p.locator('.ml-ol-banner')).toContainText(run.banner);
      await check('lobby with the banner, online (11.9)');

      // ---- "Challenge" opens the dialog with the start ply of the position
      await a.p.getByRole('button', { name: run.to }).click();
      await expect(dialog(a.p).locator('h2').first()).toHaveText(run.title);
      await expect(dialog(a.p).locator('.ml-ol-kind')).toContainText(run.kind);
      await expect(dialog(a.p).locator('.ml-ol-kind')).toContainText(run.ply);
      await check('challenge dialog with the start ply');
      await dialog(a.p).getByRole('button', { name: run.cancel }).click();
      await expect(dialog(a.p)).toBeHidden();

      expect(bad, bad.join('\n')).toEqual([]);
      test.info().annotations.push({ type: 'moderate and minor findings of the scan (not failed)', description: lower.join('\n') || 'none' });
      expect(axe, axe.join('\n')).toEqual([]);
      await a.ctx.close();
      await b.ctx.close();
    });
  });
}

// ---- criteria 60 and 65 for slice 5: the keyboard alone through the list, Delete with Undo, "Delete all" and the dialog with its step control; each dialog moves the focus in, keeps Tab inside, closes on Escape and returns the focus
const focusOn = (p: Page): Promise<string> => p.evaluate(() => `${document.activeElement?.tagName.toLowerCase()} ${(document.activeElement as HTMLElement | null)?.innerText?.trim().slice(0, 40) ?? ''}`.trim());
/**
 * Puts the keyboard at the top of the page, so that the next Tab walks the page from its start. The list pages have no focusable `main` (`p.locator('main').focus()` does nothing there), so the first
 * control of the header is the start. Why not rely on the wrap-around: Playwright's Firefox has no browser toolbar, and its Tab does not wrap at the end of the page (measured on 2026-12-16 on a page of the Online
 * tab: after the last control, "Dark" of the theme switch, 16 more Tabs stayed on it, while Chromium went round through the document and reached the header again). A target that lies before
 * the focus therefore needs this start; the order of the controls is the same in both browsers (compared control by control up to the last one).
 */
const fromTop = (p: Page): Promise<void> => p.locator('a.ml-brand').focus();
async function tabTo(p: Page, target: import('@playwright/test').Locator, max = 80): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await p.keyboard.press('Tab');
  }
  throw new Error(`the keyboard never reached ${String(target)}; the focus is on ${await focusOn(p)}`);
}
async function tabStaysInside(p: Page, n: number): Promise<void> {
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < n; i++) {
      await p.keyboard.press(key);
      expect(await p.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null), `${key} ${i + 1}: the focus is inside the dialog; it is on ${await focusOn(p)}`).toBe(true);
    }
  }
}
test('criteria 60 and 65 (en-US, keyboard alone): the list, Delete and Undo, "Delete all finished games" and "Continue this game?" with its step control', async ({ browser }) => {
  test.setTimeout(240_000);
  const { ctx, p } = await newContext(browser, 'no-preference', 'en-US', 'light');
  await p.goto(`${APP}#/online`);
  await dialog(p).getByRole('button', { name: 'Turn on online mode', exact: true }).click();
  await expect(p.locator('.ml-ol-chip')).toHaveText(/^(Online|Connecting)/, { timeout: 60_000 });
  await plant(p, GAMES);
  await p.goto(`${APP}#/online/games`);
  await p.reload();
  await expect(rows(p)).toHaveCount(3);

  // ---- Delete with Enter: the focus stands on "Undo"; Enter on it restores the row and the focus returns to its "Delete"
  const del = rows(p).nth(1).getByRole('button', { name: /^Delete \(game with Climbing club/ });
  await fromTop(p);
  await tabTo(p, del);
  await p.keyboard.press('Enter');
  await expect(p.getByRole('button', { name: 'Undo' })).toBeFocused();
  await p.keyboard.press('Enter');
  await expect(rows(p)).toHaveCount(3);
  await expect(rows(p).nth(1).getByRole('button', { name: /^Delete \(game with Climbing club/ })).toBeFocused();

  // ---- "Delete all finished games": the question starts on "Cancel", Tab stays inside, Escape cancels and the focus returns to the opener
  const all = p.getByRole('button', { name: 'Delete all finished games' });
  await tabTo(p, all);
  await p.keyboard.press('Enter');
  await expect(dialog(p)).toBeVisible();
  expect(await focusOn(p)).toBe('button Cancel');
  await tabStaysInside(p, 4);
  await p.keyboard.press('Escape');
  await expect(dialog(p)).toBeHidden();
  await expect(all).toBeFocused();
  expect(await stored(p)).toEqual(['Climbing club', 'Grandma', 'Office']);

  // ---- "Open" with the keyboard: the dialog takes the focus, the step control works with Enter, Tab stays inside
  const open = rows(p).nth(0).getByRole('button', { name: /^Open \(game with Grandma/ });
  await fromTop(p);
  await tabTo(p, open);
  await p.keyboard.press('Enter');
  await expect(dialog(p)).toContainText('Continue this game?');
  await expect(dialog(p).locator('output.ml-start__stepper-value')).toHaveText('Ply 118 of 119', { timeout: 30_000 });
  expect(await p.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null)).toBe(true);
  await tabTo(p, dialog(p).getByRole('button', { name: 'Back', exact: true }));
  await p.keyboard.press('Enter');
  await expect(dialog(p).locator('output.ml-start__stepper-value')).toHaveText('Ply 117 of 119');
  // Forward back to the default ply reaches the end of the history with the focus on Forward: the button must not drop the focus to <body> (SC 2.4.3; review of slice 5)
  await tabTo(p, dialog(p).getByRole('button', { name: 'Forward', exact: true }));
  await p.keyboard.press('Enter');
  await expect(dialog(p).locator('output.ml-start__stepper-value')).toHaveText('Ply 118 of 119');
  expect(await p.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null), `the focus is inside the dialog after Forward reached the end; it is on ${await focusOn(p)}`).toBe(true);
  await expect(dialog(p).getByRole('button', { name: 'Forward', exact: true })).toBeFocused();
  await tabStaysInside(p, 6);

  // ---- "Delete all finished games" to the end with the keyboard: the button leaves the page with the last game, so the focus must go to the heading of the empty list, not to <body> (SC 2.4.3; review of slice 5)
  await p.goto(`${APP}#/online/games`);
  await p.reload();
  await expect(rows(p)).toHaveCount(3);
  await fromTop(p);
  await tabTo(p, p.getByRole('button', { name: 'Delete all finished games' }));
  await p.keyboard.press('Enter');
  await expect(dialog(p)).toBeVisible();
  await tabTo(p, dialog(p).getByRole('button', { name: 'Delete all', exact: true }));
  await p.keyboard.press('Enter');
  await expect(dialog(p)).toBeHidden();
  await expect(p.getByRole('heading', { name: 'No finished games yet' })).toBeFocused();
  expect(await stored(p)).toEqual([]);
  await ctx.close();
});
