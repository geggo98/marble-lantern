// Browser tests of the game screen of slice 4 (UI spec docs/plans/2026-12-15-online-ui.spec.md: flow 8; criteria 32 in full, 33 to 43, 58, 59, 60, 61, 65, 67, 69 and 84).
// The page is the real app under the policy of the network build, served against the real local signalling service (see online-ui.spec.ts). Two browser contexts play the two people: A challenges, B accepts.
// They pair through the screens first (as online-ui-challenge.spec.ts does), A challenges B to a new game, B accepts, and both land on the game screen without a click: the strip, the card "Players" with the
// help badges, the line where the advantage strip stands, the action bar and the note. Then each makes one move (criterion 32: "challenge, accept, start, and one move each"), A rebuilds the connection, Back
// does not change the live game (criterion 42), B resigns, and A reads the result card. Two runs: English and light on a desktop window, and German and dark on a phone window (criteria 58 and 59 in both
// languages and themes). A third run plays the game screen with the keyboard alone (criteria 37, 60 and 65): the board, "Rebuild connection", "Continue from here" in a live game (a new tab opens), and "End game"
// with both dialogs (the focus enters on "Cancel", Tab stays inside, Escape cancels and the focus returns to the opener; after "End game" the focus lands on the headline of the result card).
// Expected values: the criteria, the game spec's and the help spec's draft texts and the gallery; nothing is computed from the code under test.
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { join } from 'node:path';
import { guard, expectNoRegisteredViolations } from './csp-guard.ts';
import { line, scan } from './a11y-scan.ts';
import { instrument } from './online-instrument.ts';
import { mailboxWindow, usedMailbox } from './online-mailbox-window.ts';
import { freshService } from './online-service.ts';

freshService('test'); // one service per test: the service caps the live offers of one IP pseudonym, and every browser of a run is 127.0.0.1 (online-service.ts)

const APP = '/app/';
const CODE = /^\d{6}$/;
type Theme = 'light' | 'dark';

async function newContext(browser: Browser, reducedMotion: 'reduce' | 'no-preference', locale: string, theme: Theme): Promise<{ ctx: BrowserContext; p: Page }> {
  const ctx = await browser.newContext({ locale });
  await ctx.addInitScript(instrument);
  await ctx.addInitScript((t) => localStorage.setItem('ml.theme', t), theme);
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void ((window as unknown as { __copied: string }).__copied = t) } });
  });
  guard(ctx);
  const p = await ctx.newPage();
  p.setDefaultTimeout(45_000); // an action that cannot happen fails here, not at the end of the test
  await p.emulateMedia({ colorScheme: theme, reducedMotion });
  return { ctx, p };
}
const dialog = (p: Page) => p.getByRole('dialog');
const ownCode = async (p: Page): Promise<string> => (await p.locator('.ml-ol-code__digits .ml-visually-hidden').textContent())!.replaceAll(' ', '');

/** The parts of the game screen that slice 4 builds: what criteria 58 and 59 measure. */
const GAME_PARTS = '.ml-ol-conn--game, .ml-ol-gamenote, .ml-seats, .ml-play__adv[data-adv-state="line"], .ml-result, .ml-alert, .ml-ol-endacts, [role="dialog"]';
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
  }, GAME_PARTS);
const smallControls = (p: Page): Promise<string[]> =>
  p.evaluate((scope) => {
    const out: string[] = [];
    for (const root of document.querySelectorAll(scope)) {
      for (const el of root.querySelectorAll<HTMLElement>('button, a')) {
        if (el.closest('[inert]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        if (r.width < 43.5 || r.height < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 40)}" is ${Math.round(r.width)} by ${Math.round(r.height)} px`);
      }
    }
    return out;
  }, GAME_PARTS);
/** Checks the screen that stands now at 200 % text and with the text spacing of SC 1.4.12, and puts the page back. */
async function checkScreen(p: Page, screen: string, bad: string[]): Promise<void> {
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
/** The elements with `role="status"` of the page (criterion 67: exactly one). */
const liveRegions = (p: Page): Promise<string[]> => p.evaluate(() => [...document.querySelectorAll('[role="status"]')].map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''}`));
const animations = (p: Page): Promise<string[]> => p.evaluate(() => document.getAnimations().map((a) => `${a.constructor.name} ${(a as CSSAnimation).animationName ?? ''}`));
/** The screenshots for the comparison with the gallery: written only when `E2E_SHOTS` names a directory. */
const shot = async (p: Page, name: string, fullPage = false): Promise<void> => {
  if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, `${name}.png`), fullPage });
};
/** Where the board, the status line and the action bar stand (criterion 40: no state of the strip moves them). */
const layout = (p: Page): Promise<Record<string, { x: number; y: number; width: number; height: number } | null>> =>
  p.evaluate(() => {
    const box = (sel: string) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null;
    };
    return { board: box('.ml-play__boardwrap'), status: box('.ml-status'), bar: box('.ml-actionbar') ?? box('.ml-play__side > button') };
  });
const plies = async (p: Page): Promise<number> => Number(/(\d+)\//.exec((await p.locator('.ml-status__ply').textContent()) ?? '')?.[1] ?? -1);

test.afterEach(() => expectNoRegisteredViolations());

interface Words {
  locale: string;
  turnOn: string;
  online: string;
  invite: string;
  nameLabel: string;
  create: string;
  copy: string;
  joinName: string;
  cont: string;
  add: (name: string) => string;
  codeLabel: RegExp;
  check: string;
  waiting: RegExp;
  added: string;
  back: string;
  goOnline: string;
  challengeTo: (name: string) => string;
  send: string;
  accept: string;
  yourMove: string;
  waitingFor: (name: string) => string;
  direct: (name: string) => RegExp;
  badges: string[];
  line: RegExp;
  resign: string;
  endGame: string;
  undo: string;
  rebuild: string;
  resigned: (name: string) => string;
  newChallenge: string;
  cont2: string;
  copyLink: string;
  continueTitle: string;
  summary: RegExp;
}
const EN: Words = {
  locale: 'en-US',
  turnOn: 'Turn on online mode',
  online: 'You are online',
  invite: 'Invite a contact',
  nameLabel: 'Name for this contact',
  create: 'Create invite',
  copy: 'Copy link',
  joinName: 'Name for the person who invited you',
  cont: 'Continue',
  add: (n) => `Add ${n}`,
  codeLabel: /^Code on .* device:$/,
  check: 'Check',
  waiting: /^Code correct\. Waiting for/,
  added: 'Contact added.',
  back: 'Back to the lobby',
  goOnline: 'Go online',
  challengeTo: (n) => `Challenge ${n}`,
  send: 'Send challenge',
  accept: 'Accept',
  yourMove: 'Your move',
  waitingFor: (n) => `Waiting for ${n}'s move`,
  direct: (n) => new RegExp(`^(Direct connection to ${n}|Via Cloudflare)$`),
  badges: ['No help', 'Targets', 'AI help'],
  line: /^In an online game, the advantage bar and “Explain this position” count as AI help\./,
  resign: 'Resign',
  endGame: 'End game',
  undo: 'Undo',
  rebuild: 'Rebuild connection',
  resigned: (n) => `${n} resigned. You win.`,
  newChallenge: 'New challenge',
  cont2: 'Continue from here',
  copyLink: 'Copy link',
  continueTitle: 'Continue this game?',
  summary: /^(You|Anna): AI help in \d+ of \d+ (move|moves)$/,
};
const DE: Words = {
  locale: 'de-DE',
  turnOn: 'Online-Modus einschalten',
  online: 'Du bist online',
  invite: 'Kontakt einladen',
  nameLabel: 'Name für diesen Kontakt',
  create: 'Einladung erstellen',
  copy: 'Link kopieren',
  joinName: 'Name für die Person, die dich eingeladen hat',
  cont: 'Weiter',
  add: (n) => `${n} hinzufügen`,
  codeLabel: /^Code auf .* Gerät:$/,
  check: 'Prüfen',
  waiting: /^Code richtig\. Warte auf/,
  added: 'Kontakt hinzugefügt.',
  back: 'Zurück zur Lobby',
  goOnline: 'Online gehen',
  challengeTo: (n) => `${n} herausfordern`,
  send: 'Herausforderung senden',
  accept: 'Annehmen',
  yourMove: 'Du bist am Zug',
  waitingFor: (n) => `Warte auf den Zug von ${n}`,
  direct: (n) => new RegExp(`^(Direkte Verbindung zu ${n}|Über Cloudflare)$`),
  badges: ['Ohne Hilfe', 'Zielfelder', 'KI-Hilfe'],
  line: /^In einem Online-Spiel zählen der Vorteilsbalken und „Diese Stellung erklären“ als KI-Hilfe\./,
  resign: 'Aufgeben',
  endGame: 'Spiel beenden',
  undo: 'Rückgängig',
  rebuild: 'Verbindung neu aufbauen',
  resigned: (n) => `${n} hat aufgegeben. Du gewinnst.`,
  newChallenge: 'Neue Herausforderung',
  cont2: 'Ab hier weiterspielen',
  copyLink: 'Link kopieren',
  continueTitle: 'Dieses Spiel fortsetzen?',
  summary: /^(Du|Anna): KI-Hilfe bei \d+ von \d+ (Zug|Zügen)$/,
};

/** Two people pair through the screens and both are online (as in online-ui-challenge.spec.ts). */
async function pairAndGoOnline(a: { p: Page }, b: { p: Page }, w: Words): Promise<void> {
  await mailboxWindow(a.p);
  await a.p.goto(`${APP}#/online`);
  await dialog(a.p).getByRole('button', { name: w.turnOn, exact: true }).click();
  await expect(a.p.locator('.ml-ol-conn__title')).toHaveText(w.online, { timeout: 90_000 });
  await a.p.getByRole('button', { name: w.invite }).click();
  await a.p.getByRole('textbox', { name: w.nameLabel }).fill('Anna');
  await a.p.getByRole('button', { name: w.create }).click();
  await expect(a.p.getByRole('button', { name: w.copy })).toBeVisible({ timeout: 90_000 });
  await a.p.getByRole('button', { name: w.copy }).click();
  const link = await a.p.evaluate(() => (window as unknown as { __copied: string }).__copied);
  await b.p.goto(link);
  await b.p.getByRole('textbox', { name: w.joinName }).fill('Bea');
  await b.p.getByRole('button', { name: w.cont }).click();
  await dialog(b.p).getByRole('button', { name: w.turnOn, exact: true }).click();
  await expect(a.p.getByRole('heading', { level: 1 })).toHaveText(w.add('Anna'), { timeout: 60_000 });
  await expect(b.p.getByRole('heading', { level: 1 })).toHaveText(w.add('Bea'), { timeout: 60_000 });
  const [codeA, codeB] = [await ownCode(a.p), await ownCode(b.p)];
  expect(codeA).toMatch(CODE);
  const typeIn = async (p: Page, code: string): Promise<void> => {
    await p.getByRole('textbox', { name: w.codeLabel }).fill(code);
    await p.getByRole('button', { name: w.check, exact: true }).click();
  };
  await typeIn(b.p, codeA);
  await expect(b.p.locator('main').getByText(w.waiting)).toBeVisible({ timeout: 60_000 });
  await typeIn(a.p, codeB);
  await expect(a.p.getByText(w.added)).toBeVisible({ timeout: 60_000 });
  await expect(b.p.getByText(w.added)).toBeVisible({ timeout: 60_000 });
  usedMailbox();
  await a.p.getByRole('button', { name: w.back }).click();
  await b.p.getByRole('button', { name: w.back }).click();
  await b.p.getByRole('button', { name: w.goOnline }).click();
  await expect(b.p.locator('.ml-ol-conn__title')).toHaveText(w.online, { timeout: 90_000 });
}

/** One move of the person at the board: a tap on a piece that can move, then on one of its targets. Returns when the move is on the board. */
async function move(p: Page): Promise<void> {
  const before = await plies(p);
  const pieces = p.locator('[data-cell][aria-label*="your piece"], [data-cell][aria-label*="deine Figur"]');
  const targets = p.locator('[data-cell][aria-label*="target"], [data-cell][aria-label*="Zielfeld"]');
  const n = await pieces.count();
  let tapped = false;
  for (let i = n - 1; i >= 0 && !tapped; i--) {
    await pieces.nth(i).click({ force: true }); // the cells of the board overlap; the pieces at the back have no move: the board then shows no target
    if (await targets.first().waitFor({ state: 'visible', timeout: 400 }).then(() => true, () => false)) {
      await targets.first().click({ force: true });
      tapped = true;
    }
  }
  expect(tapped, 'a piece with a target was found').toBe(true);
  await expect.poll(() => plies(p), { timeout: 30_000 }).toBe(before + 1);
}

type Run = { w: Words; theme: Theme; phone: boolean; name: string };
const RUNS: Run[] = [
  { w: EN, theme: 'light', phone: false, name: 'criteria 32, 33, 35, 38, 41, 42, 43 and 59 (en-US, light, desktop)' },
  { w: DE, theme: 'dark', phone: true, name: 'criteria 58, 59 and 69 (de-DE, dark, 320 px)' },
];
for (const run of RUNS) {
  const { w, theme } = run;
  test(`${run.name}: two people pair, A challenges B, B accepts; both land on the game screen and make one move each; A rebuilds; B resigns`, async ({ browser }) => {
    test.setTimeout(540_000);
    const a = await newContext(browser, 'reduce', w.locale, theme); // reduced motion for the whole run (criterion 69)
    const b = await newContext(browser, 'no-preference', w.locale, theme);
    if (run.phone) await a.p.setViewportSize({ width: 320, height: 640 });
    const bad: string[] = [];
    const axe: string[] = [];
    const lower: string[] = [];
    const check = async (p: Page, screen: string): Promise<void> => {
      const r = await scan(p, screen, GAME_PARTS);
      axe.push(...r.failing.map(line));
      lower.push(...r.others.map(line));
      await checkScreen(p, screen, bad);
    };

    await pairAndGoOnline(a, b, w);
    const challengeButton = a.p.getByRole('button', { name: w.challengeTo('Anna') });
    await expect(challengeButton).toBeVisible({ timeout: 90_000 });

    // ---- A challenges, B accepts: the offline game of both is still on their boards until the game starts (it is the app's, not the lobby's)
    await challengeButton.click();
    await dialog(a.p).getByRole('button', { name: w.send }).click();
    await expect(dialog(b.p).getByRole('button', { name: w.accept })).toBeVisible({ timeout: 90_000 });
    await dialog(b.p).getByRole('button', { name: w.accept }).click();

    // ---- both land on the game screen with no click: the play screen of the app, not the lobby, and no question "Do you want to begin?"
    for (const person of [a, b]) {
      await expect(person.p.locator('.ml-play')).toBeVisible({ timeout: 120_000 });
      await expect(person.p.locator('.ml-status')).toBeVisible();
      await expect(person.p.getByRole('dialog')).toHaveCount(0);
    }
    // the strip: the path to the other player, one fixed row
    await expect(a.p.locator('.ml-ol-conn--game .ml-ol-conn__title')).toHaveText(w.direct('Anna'), { timeout: 60_000 });
    await expect(b.p.locator('.ml-ol-conn--game .ml-ol-conn__title')).toHaveText(w.direct('Bea'), { timeout: 60_000 });
    // criterion 33: every seat shows its help badge, the own seat too, and B reads what A uses
    // on a phone the card "Players" stands in the menu: it opens for the look and closes again
    const inCards = async <T,>(p: Page, fn: () => Promise<T>): Promise<T> => {
      const menu = p === a.p && run.phone;
      if (menu) await p.getByRole('button', { name: /^(Menu|Menü)$/ }).click();
      const r = await fn();
      if (menu) await p.keyboard.press('Escape');
      return r;
    };
    const badges = (p: Page): Promise<string[]> =>
      inCards(p, async () => {
        await expect(p.locator('.ml-seats__row')).toHaveCount(2);
        return p.locator('.ml-seats__row [data-help]').allTextContents();
      });
    const [mine, theirs] = [await badges(a.p), await badges(b.p)];
    expect(mine).toHaveLength(2);
    for (const text of [...mine, ...theirs]) expect(w.badges).toContain(text.trim());
    expect(theirs[1]!.trim()).toBe(mine[0]!.trim()); // B reads what A uses: the row of the co-player on B's screen is A, whose own badge is the same text
    // criterion 35: the line stands where the advantage strip stands (the default guide level shows no AI help)
    if (mine[0]!.trim() !== w.badges[2]) await expect(a.p.locator('.ml-play__adv[data-adv-state="line"]')).toHaveText(w.line);
    // criterion 41 and, since R15, criterion 86: the online action bar has its own Undo (the app's is gone), disabled before the first own move, and "Resign" and "End game"; criterion 38: "Rebuild connection" in the strip
    if (!run.phone) {
      await expect(a.p.locator('.ml-actionbar [data-undo], .ml-play__side [data-undo]')).toBeDisabled();
      // the app's own Undo is gone: the one button with the label of `online.game.undo` (UI spec, "Draft texts of 2026-12-18": "Undo", „Rückgängig“) is the online one; in English it has the app's label
      await expect(a.p.getByRole('button', { name: w.undo, exact: true })).toHaveCount(1);
      await expect(a.p.getByRole('button', { name: w.undo, exact: true })).toHaveAttribute('data-undo', '');
      await expect(a.p.getByRole('button', { name: w.resign, exact: true })).toBeVisible();
      await expect(a.p.getByRole('button', { name: w.endGame, exact: true })).toBeVisible();
    }
    await expect(a.p.getByRole('button', { name: w.rebuild })).toBeVisible();
    // criterion 67 and 69: one polite region says things, nothing runs under reduced motion
    expect(await liveRegions(a.p), 'the game screen has exactly one element with role="status"').toHaveLength(1);
    expect(await animations(a.p)).toEqual([]);
    await check(a.p, 'game screen, A');
    const steady = await layout(a.p); // criterion 40: the same boxes through every state below
    expect(steady.board).not.toBeNull();
    await shot(a.p, `8.1-${w.locale}-${theme}${run.phone ? '-phone' : ''}`); // for the comparison with the gallery (state 8.1)

    // ---- criterion 32: one move each. A (the host) moves first
    await expect(a.p.locator('.ml-status__who span')).toHaveText(w.yourMove, { timeout: 60_000 });
    await expect(b.p.locator('.ml-status__who span')).toHaveText(w.waitingFor('Bea'), { timeout: 60_000 });
    await move(a.p);
    await expect.poll(() => plies(b.p), { timeout: 60_000 }).toBe(1);
    await expect(b.p.locator('.ml-status__who span')).toHaveText(w.yourMove);
    await expect(a.p.locator('.ml-status__who span')).toHaveText(w.waitingFor('Anna'));
    await move(b.p);
    await expect.poll(() => plies(a.p), { timeout: 60_000 }).toBe(2);
    // the address holds the moves and the variant and no seat: one history entry for the game
    expect(a.p.url()).toMatch(/#g=v1\.[A-Za-z0-9_-]+(&[jct]=[a-z0-9]+)*$/); // moves, then the variant fields (here t=5)
    expect(a.p.url()).not.toMatch(/[&?]h=|&l=/);
    expect(await a.p.evaluate(() => location.hash)).toBe(await b.p.evaluate(() => location.hash));

    expect(await layout(a.p)).toEqual(steady); // criterion 40: a move and the note that comes and goes move nothing

    // ---- criterion 42: Back does not change a live game
    await a.p.goBack();
    await a.p.getByRole('link', { name: /^(Play|Spielen)$/ }).first().click();
    await expect(a.p.locator('.ml-status')).toBeVisible();
    expect(await plies(a.p)).toBe(2);

    // ---- criterion 38: "Rebuild connection" in `playing`: the game goes on; the moves stay (the SYNC carries them)
    await a.p.getByRole('button', { name: w.rebuild }).click();
    await expect(a.p.locator('.ml-ol-conn--game .ml-ol-conn__title')).toHaveText(w.direct('Anna'), { timeout: 120_000 });
    await expect.poll(() => plies(a.p), { timeout: 60_000 }).toBe(2);
    await expect.poll(() => plies(b.p), { timeout: 60_000 }).toBe(2);
    expect(await layout(a.p)).toEqual(steady); // criterion 40: the rebuild changes the strip and the note, not the place of the board
    await move(a.p); // and it plays on after the rebuild
    await expect.poll(() => plies(b.p), { timeout: 60_000 }).toBe(3);

    // ---- the end: B resigns (no question for "Resign"), A reads the card
    await b.p.getByRole('button', { name: w.resign, exact: true }).click();
    const card = a.p.locator('.ml-result');
    await expect(card.locator('.ml-result__headline')).toHaveText(w.resigned('Anna'), { timeout: 60_000 });
    const summary = await card.locator('[data-help-summary] li').allTextContents();
    expect(summary).toHaveLength(2);
    for (const s of summary) expect(s.trim()).toMatch(w.summary);
    await expect(a.p.locator('.ml-ol-endacts button')).toHaveText([w.newChallenge, w.cont2, w.copyLink, w.back]);
    expect(await liveRegions(a.p), 'the result card has exactly one element with role="status"').toHaveLength(1);
    await check(a.p, 'result card, A');
    await shot(a.p, `8.10-${w.locale}-${theme}${run.phone ? '-phone' : ''}`, true); // gallery state 8.10
    await a.p.locator('.ml-ol-endacts button', { hasText: w.cont2 }).click();
    await expect(a.p.getByRole('dialog')).toContainText(w.continueTitle);

    expect(bad, bad.join('\n')).toEqual([]);
    test.info().annotations.push({ type: 'moderate and minor findings of the scan (not failed)', description: lower.join('\n') || 'none' });
    expect(axe, axe.join('\n')).toEqual([]);
    await a.ctx.close();
    await b.ctx.close();
  });
}

/** Presses Tab until `target` has the focus; the test fails if the keyboard never reaches it (as in online-ui-challenge.spec.ts). */
async function tabTo(p: Page, target: Locator, max = 80): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await p.keyboard.press('Tab');
  }
  throw new Error(`the keyboard never reached ${String(target)}; the focus is on ${await focusOn(p)}`);
}
const focusOn = (p: Page): Promise<string> => p.evaluate(() => `${document.activeElement?.tagName.toLowerCase()} ${(document.activeElement as HTMLElement | null)?.innerText?.trim().slice(0, 40) ?? ''}`.trim());
/** The focus is inside the open dialog after each of `n` presses of Tab, then of Shift+Tab (criterion 65: Tab stays inside). */
async function tabStaysInside(p: Page, n: number): Promise<void> {
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < n; i++) {
      await p.keyboard.press(key);
      expect(await p.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null), `${key} ${i + 1}: the focus is inside the dialog; it is on ${await focusOn(p)}`).toBe(true);
    }
  }
}

test('criteria 37, 60 and 65 (en-US, keyboard alone): move, rebuild, "Continue from here" in a live game and "End game", each with its dialog', async ({ browser }) => {
  test.setTimeout(540_000);
  const w = EN;
  const a = await newContext(browser, 'reduce', w.locale, 'light');
  const b = await newContext(browser, 'no-preference', w.locale, 'light');
  await pairAndGoOnline(a, b, w);
  // the start is not under test here (the runs above and online-ui-challenge.spec.ts do it): a tap answers
  await a.p.getByRole('button', { name: w.challengeTo('Anna') }).click({ timeout: 90_000 });
  await dialog(a.p).getByRole('button', { name: w.send }).click();
  await dialog(b.p).getByRole('button', { name: w.accept }).click({ timeout: 90_000 });
  for (const person of [a, b]) await expect(person.p.locator('.ml-play')).toBeVisible({ timeout: 120_000 });
  await expect(a.p.locator('.ml-status__who span')).toHaveText(w.yourMove, { timeout: 60_000 });
  await expect(a.p.locator('.ml-ol-conn--game .ml-ol-conn__title')).toHaveText(w.direct('Anna'), { timeout: 60_000 });
  await a.p.locator('main').focus(); // the keyboard starts at the top of the play screen

  // ---- a move with the keyboard alone: Tab to the board (one tab stop), PageDown to a piece that can move, Enter, PageDown to a target, Enter
  await tabTo(a.p, a.p.locator('[data-cell][tabindex="0"]'));
  const before = await plies(a.p);
  await a.p.keyboard.press('PageDown');
  await a.p.keyboard.press('Enter');
  await a.p.keyboard.press('PageDown');
  await a.p.keyboard.press('Enter');
  await expect.poll(() => plies(a.p), { timeout: 30_000 }).toBe(before + 1);
  await expect.poll(() => plies(b.p), { timeout: 60_000 }).toBe(before + 1);

  // ---- "Rebuild connection" with the keyboard: the game goes on
  await a.p.locator('main').focus(); // the strip stands before the board in reading order: Tab starts again at the top (Firefox does not wrap round the page as Chromium does)
  await tabTo(a.p, a.p.getByRole('button', { name: w.rebuild }));
  await a.p.keyboard.press('Enter');
  await expect(a.p.locator('.ml-ol-conn--game .ml-ol-conn__title')).toHaveText(w.direct('Anna'), { timeout: 120_000 });
  await expect.poll(() => plies(a.p), { timeout: 60_000 }).toBe(before + 1);

  // ---- criterion 37: "Continue from here" in a live game asks first, starting on "Cancel"; Escape cancels and the focus returns to the opener; the confirmation opens a new tab
  const contButton = a.p.getByRole('button', { name: w.cont2, exact: true });
  await tabTo(a.p, contButton);
  await a.p.keyboard.press('Enter');
  await expect(dialog(a.p)).toBeVisible();
  expect(await focusOn(a.p)).toBe('button Cancel');
  await tabStaysInside(a.p, 4);
  await a.p.keyboard.press('Escape');
  await expect(dialog(a.p)).toBeHidden();
  await expect(contButton).toBeFocused();
  await a.p.keyboard.press('Enter');
  await expect(dialog(a.p)).toBeVisible();
  await tabTo(a.p, dialog(a.p).getByRole('button', { name: 'Continue', exact: true }));
  const [tab] = await Promise.all([a.ctx.waitForEvent('page', { timeout: 30_000 }), a.p.keyboard.press('Enter')]);
  await tab.close(); // a tab starts offline (owner decision D8); nothing more is asked of it here
  await expect(dialog(a.p)).toBeHidden();

  // ---- criterion 60 "end game": the question starts on "Cancel", Tab stays inside, Escape cancels and the focus returns to "End game"
  const endButton = a.p.getByRole('button', { name: w.endGame, exact: true });
  await a.p.locator('main').focus(); // "End game" stands before "Continue from here" in reading order
  await tabTo(a.p, endButton);
  await a.p.keyboard.press('Enter');
  await expect(dialog(a.p)).toBeVisible();
  expect(await focusOn(a.p)).toBe('button Cancel');
  await tabStaysInside(a.p, 4);
  await a.p.keyboard.press('Escape');
  await expect(dialog(a.p)).toBeHidden();
  await expect(endButton).toBeFocused();
  // the confirmation: both buttons of the card go disabled, so the focus goes to the headline of the result card, where the screen reader reads how the game ended
  await a.p.keyboard.press('Enter');
  await tabTo(a.p, dialog(a.p).getByRole('button', { name: w.endGame, exact: true }));
  await a.p.keyboard.press('Enter');
  await expect(a.p.locator('.ml-result .ml-result__headline, .ml-alert .ml-alert__title').first()).toBeFocused({ timeout: 60_000 });
  expect(await liveRegions(a.p), 'one element with role="status" after the end too').toHaveLength(1);
  await a.p.keyboard.press('Tab');
  expect(await focusOn(a.p)).toBe(`button ${w.newChallenge}`); // the card's buttons follow in reading order
  await a.ctx.close();
  await b.ctx.close();
});

test('R15, criteria 86 and 87 (en-US): A takes back a move after a question; B reads the warning; both cards offer the position after the take-back and the original position; a button opens "Continue this game?"', async ({ browser }) => {
  test.setTimeout(540_000);
  const w = EN;
  const a = await newContext(browser, 'reduce', w.locale, 'light');
  const b = await newContext(browser, 'no-preference', w.locale, 'light');
  await pairAndGoOnline(a, b, w);
  await a.p.getByRole('button', { name: w.challengeTo('Anna') }).click({ timeout: 90_000 });
  await dialog(a.p).getByRole('button', { name: w.send }).click();
  await dialog(b.p).getByRole('button', { name: w.accept }).click({ timeout: 90_000 });
  for (const person of [a, b]) await expect(person.p.locator('.ml-play')).toBeVisible({ timeout: 120_000 });
  await expect(a.p.locator('.ml-status__who span')).toHaveText(w.yourMove, { timeout: 60_000 });
  const undo = (p: Page) => p.locator('[data-undo]');

  // A moves at ply 0, B at ply 1, A at ply 2: Undo of A is enabled from A's first move on and B's from B's first move on (help spec, criterion 52)
  await expect(undo(a.p)).toBeDisabled();
  await move(a.p);
  await expect.poll(() => plies(b.p), { timeout: 60_000 }).toBe(1);
  await expect(undo(a.p)).toBeEnabled();
  await expect(undo(b.p)).toBeDisabled();
  await move(b.p);
  await expect.poll(() => plies(a.p), { timeout: 60_000 }).toBe(2);
  await move(a.p);
  await expect.poll(() => plies(b.p), { timeout: 60_000 }).toBe(3);

  // ---- the question starts on "Cancel"; "Cancel" changes nothing and sends nothing
  await undo(a.p).click();
  await expect(dialog(a.p)).toBeVisible();
  expect(await focusOn(a.p)).toBe('button Cancel');
  await dialog(a.p).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog(a.p)).toBeHidden();
  expect(await plies(a.p)).toBe(3);
  await expect(a.p.locator('.ml-alert, .ml-result')).toHaveCount(0);
  await expect(b.p.locator('.ml-alert, .ml-result')).toHaveCount(0);

  // ---- the confirmation: A's last own move (ply 2) and everything after it is taken back; both cards stand, each with two restart buttons
  await undo(a.p).click();
  await dialog(a.p).locator('button:not([data-autofocus])').click(); // the confirming button; "Cancel" carries the focus mark
  const cardA = a.p.locator('.ml-alert');
  const cardB = b.p.locator('.ml-alert');
  await expect(cardA.locator('[data-restart] button')).toHaveCount(2, { timeout: 60_000 });
  await expect(cardB.locator('[data-restart] button')).toHaveCount(2, { timeout: 60_000 });
  await expect(cardA.locator('[data-restart] button').first()).toBeFocused(); // the position after the take-back is the default (R15, Part G)
  await expect(cardB.locator('[data-restart] button').first()).toBeFocused();
  expect(await plies(a.p)).toBe(2); // the board of the side that took back shows the position after the take-back
  expect(await plies(b.p)).toBe(3); // the co-player's board keeps what it had; its second button is that original position
  expect(await liveRegions(a.p), 'one element with role="status" after the take-back').toHaveLength(1);
  expect(await liveRegions(b.p)).toHaveLength(1);
  // A and B read different headings: the own card and the warning
  expect(await cardA.locator('.ml-alert__title').textContent()).not.toBe(await cardB.locator('.ml-alert__title').textContent());

  // ---- B continues from the original position: the dialog "Continue this game?" opens at ply 3 (the existing flow of states 11.x)
  await cardB.locator('[data-restart] button').nth(1).click();
  await expect(dialog(b.p)).toContainText(w.continueTitle);
  await a.ctx.close();
  await b.ctx.close();
});
