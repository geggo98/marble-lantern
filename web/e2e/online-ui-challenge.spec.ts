// Browser tests of the challenge screens of slice 3 (UI spec docs/plans/2026-12-15-online-ui.spec.md: flow 7; criteria 28, 30, 32, 58, 60, 69).
// The page is the real app under the policy of the online build, served against the real local signalling service (see online-ui.spec.ts). Two browser contexts play the two people: A challenges,
// B answers. They pair through the screens first (as online-ui-contacts.spec.ts does), then A challenges B: the first challenge is declined, the second is accepted and the game starts.
// Three runs: English and light with the mouse (the texts and the layout), German and dark with the mouse (criterion 58 in both languages and themes), English with the keyboard alone (criterion 60:
// challenge and accept, and the focus that returns to the opener).
// Expected values: the criteria, the game spec's draft texts and the gallery; nothing is computed from the code under test.
// The app lends its game host to the online code only with the game screen of slice 4 (`GAME_SCREEN_BUILT`, web/src/app/online-host.ts; review of slice 3, finding 1). Until then no entry point of
// the challenge exists in the app, and the first test says so; the three runs above start when the flag is on. They were run once with the flag on, for this slice.
// Not covered here: "one move each" of criterion 32. The board of an online game belongs to slice 4 (the board's moves go to `playLocal` through its slots); the moves over the real service are
// covered by the integration tests of `web/src/online/game/` (`vitest.integration.config.ts`). The spec records the deferral (section "Build order", slice 3).
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { guard, expectNoRegisteredViolations } from './csp-guard.ts';
import { line, scan } from './a11y-scan.ts';
import { instrument } from './online-instrument.ts';
import { SIGNAL_PORT } from './online-ports.ts';
import { GAME_SCREEN_BUILT } from '../src/app/online-host.ts';

const APP = '/app/';
const CODE = /^\d{6}$/;
class NetLog {
  readonly service: string[] = [];
  constructor(ctx: BrowserContext) {
    ctx.on('request', (r) => {
      if (new URL(r.url()).port === String(SIGNAL_PORT)) this.service.push(r.url());
    });
  }
}
type Theme = 'light' | 'dark';
async function newContext(browser: Browser, reducedMotion: 'reduce' | 'no-preference' = 'no-preference', locale = 'en-US', theme: Theme = 'light'): Promise<{ ctx: BrowserContext; net: NetLog; p: Page }> {
  const ctx = await browser.newContext({ locale });
  await ctx.addInitScript(instrument);
  await ctx.addInitScript((t) => localStorage.setItem('ml.theme', t), theme);
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void ((window as unknown as { __copied: string }).__copied = t) } });
  });
  guard(ctx);
  const net = new NetLog(ctx);
  const p = await ctx.newPage();
  await p.emulateMedia({ colorScheme: theme, reducedMotion });
  return { ctx, net, p };
}
const dialog = (p: Page) => p.getByRole('dialog');
const ownCode = async (p: Page): Promise<string> => (await p.locator('.ml-ol-code__digits .ml-visually-hidden').textContent())!.replaceAll(' ', '');
const typeCode = async (p: Page, code: string): Promise<void> => {
  await p.getByRole('textbox', { name: /^Code on .* device:$/ }).fill(code);
  await p.getByRole('button', { name: 'Check', exact: true }).click();
};
const gamesStored = (p: Page): Promise<number> =>
  p.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const open = indexedDB.open('marble-lantern-online');
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('games')) return resolve(0);
          const c = db.transaction('games').objectStore('games').count();
          c.onsuccess = () => (db.close(), resolve(c.result));
        };
        open.onerror = () => resolve(-1);
      }),
  );

const SCOPE = '[role="dialog"], .ml-ol-toast';
const overflowing = (p: Page): Promise<string[]> =>
  p.evaluate((scope) => {
    const out: string[] = [];
    const de = document.documentElement;
    if (de.scrollWidth > de.clientWidth) out.push(`the page scrolls sideways: ${de.scrollWidth} > ${de.clientWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>(scope)) {
      if (el.scrollWidth <= el.clientWidth + 1) continue;
      // name the widest children, so that the failure points at the element that overflows
      const wide = [...el.querySelectorAll<HTMLElement>('*')].filter((c) => c.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).slice(0, 4).map((c) => `${c.tagName.toLowerCase()}.${c.getAttribute('class') ?? ''}`);
      out.push(`${el.tagName.toLowerCase()}.${el.className}: ${el.scrollWidth} > ${el.clientWidth} (${wide.join(' ; ')})`);
    }
    return out;
  }, SCOPE);
const smallControls = (p: Page): Promise<string[]> =>
  p.evaluate((scope) => {
    const out: string[] = [];
    for (const root of document.querySelectorAll(scope)) {
      for (const el of root.querySelectorAll<HTMLElement>('button, a, input')) {
        if (el.closest('[inert]') || el.classList.contains('ml-ol-linkbutton')) continue;
        const target = el instanceof HTMLInputElement && el.id ? (document.querySelector<HTMLElement>(`label[for="${el.id}"]`) ?? el) : el;
        const r = target.getBoundingClientRect();
        const r2 = el.getBoundingClientRect();
        if (r.width === 0 && r2.width === 0) continue;
        if (Math.max(r.width, r2.width) < 43.5 || Math.max(r.height, r2.height) < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 40)}" is ${Math.round(r.width)} by ${Math.round(r.height)} px`);
      }
    }
    return out;
  }, SCOPE);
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
const animations = (p: Page): Promise<string[]> => p.evaluate(() => document.getAnimations().map((a) => `${a.constructor.name} ${(a as CSSAnimation).animationName ?? ''}`));

test.afterEach(() => expectNoRegisteredViolations());

/** The words that the runs read off the screen, typed from the gallery, the game spec's draft texts and the catalogs' sources; the German ones are the texts of the German catalog. */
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
  decline: string;
  accept: string;
  show: string;
  changeGame: string;
  incomingTitle: (name: string) => string;
  title: (name: string) => string;
  kindNew: string;
  ipTitle: (name: string) => string;
  ipBox: (name: string) => string;
  ipDirect: (name: string) => string;
  waitingFor: (name: string) => RegExp;
  declined: (name: string) => string;
  noticeNew: (name: string) => string;
  noticeStays: string;
  incomingNew: (name: string) => string;
  presence: string | null;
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
  decline: 'Decline',
  accept: 'Accept',
  show: 'Show',
  changeGame: 'Change the game',
  incomingTitle: (n) => `${n} challenges you`,
  title: (n) => `Challenge ${n}`,
  kindNew: 'New game',
  ipTitle: (n) => `Your IP address in games with ${n}`,
  ipBox: (n) => `Hide my IP address in games with ${n}`,
  ipDirect: (n) => `Direct: ${n} sees your IP address`,
  waitingFor: (n) => new RegExp(`You challenged ${n} to a new game\\. Waiting for the answer\\. The challenge ends in \\d+ seconds?\\.`),
  declined: (n) => `${n} declined.`,
  noticeNew: (n) => `${n} challenges you to a new game.`,
  noticeStays: 'Your game against the engine stays as it is.',
  incomingNew: (n) => `${n} challenges you to a new game.`,
  presence: 'Online',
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
  decline: 'Ablehnen',
  accept: 'Annehmen',
  show: 'Ansehen',
  changeGame: 'Spiel ändern',
  incomingTitle: (n) => `${n} fordert dich heraus`,
  title: (n) => `${n} herausfordern`,
  kindNew: 'Neues Spiel',
  ipTitle: (n) => `Deine IP-Adresse in Spielen mit ${n}`,
  ipBox: (n) => `Meine IP-Adresse in Spielen mit ${n} verbergen`,
  ipDirect: (n) => `Direkt: ${n} sieht deine IP-Adresse`,
  waitingFor: (n) => new RegExp(`Du hast ${n} zu einem neuen Spiel herausgefordert\\. Warte auf die Antwort\\. Die Herausforderung endet in \\d+ Sekunden?\\.`),
  declined: (n) => `${n} hat abgelehnt.`,
  noticeNew: (n) => `${n} fordert dich zu einem neuen Spiel heraus.`,
  noticeStays: 'Dein Spiel gegen die Engine bleibt, wie es ist.',
  incomingNew: (n) => `${n} fordert dich zu einem neuen Spiel heraus.`,
  presence: null,
};

// The service lets one IP pseudonym write to mailboxes 10 times in 60 s, and both browsers of a test share the pseudonym of 127.0.0.1: a pairing starts when 62 s have passed since the last one ended.
let lastMailboxUse = 0;
const mailboxWindow = async (p: Page): Promise<void> => {
  const wait = lastMailboxUse + 62_000 - Date.now();
  if (wait > 0) await p.waitForTimeout(wait);
};

/** Presses Tab until `target` has the focus; the test fails if the keyboard never reaches it. */
async function tabTo(p: Page, target: Locator, max = 80): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await p.keyboard.press('Tab');
  }
  throw new Error(`the keyboard never reached ${String(target)}; the focus is on ${await p.evaluate(() => `${document.activeElement?.tagName.toLowerCase()} ${(document.activeElement as HTMLElement | null)?.innerText?.trim().slice(0, 40) ?? ''}`)}`);
}
const focusOn = (p: Page): Promise<string> => p.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText?.trim() ?? '');

/** Two people pair through the screens, both are online, and A sees B online in the lobby. Returns when "Challenge" could stand there. */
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
  lastMailboxUse = Date.now();
  await a.p.getByRole('button', { name: w.back }).click();
  await b.p.getByRole('button', { name: w.back }).click(); // the join page is its own page: the app starts offline (D8), so B goes online with a click
  await b.p.getByRole('button', { name: w.goOnline }).click();
  await expect(b.p.locator('.ml-ol-conn__title')).toHaveText(w.online, { timeout: 90_000 });
}

test('slice 3 without the game screen: the app lends no game host, so the lobby offers no "Challenge" and no notice can stand (review finding 1; UI spec, "Build order")', async ({ browser }) => {
  test.skip(GAME_SCREEN_BUILT, 'the entry points of the challenge appear with the game screen of slice 4');
  test.setTimeout(420_000);
  const a = await newContext(browser);
  const b = await newContext(browser);
  await pairAndGoOnline(a, b, EN);
  await expect(a.p.locator('li', { hasText: 'Anna' })).toBeVisible();
  await a.p.waitForTimeout(5_000); // the presence of the contact has arrived by now: a "Challenge" that was going to appear would stand
  await expect(a.p.getByRole('button', { name: /^Challenge / })).toHaveCount(0);
  await a.ctx.close();
  await b.ctx.close();
});

type Run = { w: Words; theme: Theme; how: 'mouse' | 'keyboard'; name: string };
const RUNS: Run[] = [
  { w: EN, theme: 'light', how: 'mouse', name: 'criteria 28, 30, 58, 59, 69 (en-US, light)' },
  { w: DE, theme: 'dark', how: 'mouse', name: 'criteria 58, 59 and 69 (de-DE, dark)' },
  { w: EN, theme: 'light', how: 'keyboard', name: 'criterion 60 (en-US, keyboard alone)' },
];
for (const run of RUNS) {
  const { w, theme, how } = run;
  test(`${run.name}: two people pair, A challenges B, B declines; A challenges again, B sees the notice on another page, answers from the lobby; the game starts`, async ({ browser }) => {
    test.skip(!GAME_SCREEN_BUILT, 'the app lends its game host with the game screen of slice 4 (review finding 1)');
    test.setTimeout(480_000);
    const a = await newContext(browser, 'reduce', w.locale, theme); // reduced motion for the whole run (criterion 69); A is also a phone (criterion 58)
    const b = await newContext(browser, 'no-preference', w.locale, theme);
    if (how === 'mouse') await a.p.setViewportSize({ width: 320, height: 640 });
    const bad: string[] = [];
    // criterion 59 (decided by delegation on 2026-12-16): the scan of each screen that criterion 58 measures, in the settled state; the two mouse runs are the two languages and the two themes
    const axe: string[] = [];
    const lower: string[] = [];
    const check = async (p: Page, screen: string): Promise<void> => {
      if (how !== 'mouse') return;
      const r = await scan(p, screen, SCOPE);
      axe.push(...r.failing.map(line));
      lower.push(...r.others.map(line));
      await checkScreen(p, screen, bad);
    };
    /** The answer of a person: a tap, or the keyboard alone (Tab to the control, Enter). */
    const press = async (p: Page, target: Locator): Promise<void> => {
      if (how === 'mouse') return target.click();
      await tabTo(p, target);
      await p.keyboard.press('Enter');
    };

    await pairAndGoOnline(a, b, w);
    // each sees the other online: only then "Challenge" is there (state 4.1)
    const challengeButton = a.p.getByRole('button', { name: w.challengeTo('Anna') });
    await expect(challengeButton).toBeVisible({ timeout: 90_000 });
    if (w.presence) await expect(a.p.locator('li', { hasText: 'Anna' }).locator('.ml-ol-presence')).toHaveText(w.presence);

    if (how === 'keyboard') {
      // criterion 60: the dialog opens on the first control of its content, never on "Go offline" of the strip; Escape closes it and the focus returns to the button that opened it
      await press(a.p, challengeButton);
      await expect(dialog(a.p)).toBeVisible();
      expect(await focusOn(a.p)).toBe(w.changeGame);
      await a.p.keyboard.press('Escape');
      await expect(dialog(a.p)).toBeHidden();
      await expect(challengeButton).toBeFocused();
      await a.p.keyboard.press('Enter');
      await expect(dialog(a.p)).toBeVisible();
    } else {
      await challengeButton.click();
    }

    // ---- the first challenge: W-IP with an unticked box (7.1); A waits (7.5); B's dialog (7.9) says first that the game is new, then declines
    await expect(dialog(a.p)).toBeVisible();
    await expect(dialog(a.p).locator('h2')).toHaveText(w.title('Anna'));
    await expect(dialog(a.p).locator('.ml-ol-kind')).toHaveText(w.kindNew);
    await expect(dialog(a.p)).toContainText(w.ipTitle('Anna'));
    await expect(dialog(a.p).getByRole('checkbox', { name: w.ipBox('Anna') })).not.toBeChecked();
    await check(a.p, 'challenge dialog (7.1)');
    expect(await animations(a.p)).toEqual([]);
    await press(a.p, dialog(a.p).getByRole('button', { name: w.send }));
    await expect(dialog(a.p)).toContainText(w.waitingFor('Anna'), { timeout: 60_000 });
    const waitingText = dialog(a.p).locator('p', { hasText: /Anna/ }).filter({ has: a.p.locator('.ml-spinner') });
    expect(await waitingText.first().evaluate((el) => el.closest('[role="status"], [role="alert"], [aria-live]') === null)).toBe(true); // criterion 29: the seconds are no live region
    await check(a.p, 'challenge waiting (7.5)');
    expect(await animations(a.p)).toEqual([]); // criterion 69: the spinner stands still
    await expect(dialog(b.p).locator('h2')).toHaveText(w.incomingTitle('Bea'), { timeout: 60_000 });
    const body = await dialog(b.p).locator('.ml-ol-sheet__body').evaluate((el) => [...el.children].map((c) => c.className));
    expect(body.findIndex((c) => c.includes('ml-ol-kind--new'))).toBeLessThan(body.findIndex((c) => c.includes('ml-ol-facts'))); // criterion 27: the kind first
    await expect(dialog(b.p)).toContainText(w.incomingNew('Bea'));
    await expect(dialog(b.p)).toContainText(w.ipTitle('Bea'));
    await expect(dialog(b.p).getByRole('button', { name: w.accept })).toBeVisible();
    await check(b.p, 'incoming dialog (7.9)');
    if (how === 'keyboard') expect(await b.p.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('dialog'); // an incoming challenge preselects no answer
    await press(b.p, dialog(b.p).getByRole('button', { name: w.decline }));
    await expect(dialog(a.p).locator('.ml-ol-msg')).toHaveText(w.declined('Anna'), { timeout: 60_000 });
    await check(a.p, 'declined (7.6)');
    if (how === 'keyboard') expect(await focusOn(a.p)).toBe(w.back);
    await press(a.p, dialog(a.p).getByRole('button', { name: w.back }));
    await expect(dialog(a.p)).toBeHidden();
    if (how === 'keyboard') await expect(challengeButton).toBeFocused(); // the focus returns to the opener of the dialog, not to the control of an earlier sheet

    // ---- the second challenge: A's first choice was stored (criterion 28: one line, no notice); B is on "Online privacy": the notice stands over the page and moves nothing (criterion 30)
    await b.p.goto(`${APP}#/online/privacy`);
    await expect(b.p.getByRole('heading', { level: 1 })).toBeVisible();
    const before = await b.p.getByRole('heading', { level: 1 }).boundingBox();
    // game spec, rule 3: a newer CHALLENGE of the same contact is taken at most once in 10,000 ms; the app drops one that comes sooner
    await b.p.waitForTimeout(10_500);
    await press(a.p, challengeButton);
    await expect(dialog(a.p).locator('.ml-ol-line')).toContainText(w.ipDirect('Anna'));
    await expect(dialog(a.p).getByRole('checkbox')).toHaveCount(0);
    await press(a.p, dialog(a.p).getByRole('button', { name: w.send }));
    const notice = b.p.locator('.ml-ol-toast');
    await expect(notice).toBeVisible({ timeout: 90_000 });
    await expect(notice).toContainText(w.noticeNew('Bea'));
    await expect(notice).toContainText(w.noticeStays);
    // the sentence of the notice reaches the one polite region of the page (review finding 3), once
    await expect(b.p.locator('[role="status"]').filter({ hasText: w.noticeNew('Bea') })).toHaveCount(1);
    expect(await b.p.getByRole('heading', { level: 1 }).boundingBox()).toEqual(before); // nothing moved
    await expect(b.p.getByRole('dialog')).toHaveCount(0); // non-modal
    await check(b.p, 'notice (7.10)');
    await press(b.p, notice.getByRole('button', { name: w.show }));
    await expect(dialog(b.p).locator('h2')).toHaveText(w.incomingTitle('Bea'));
    expect(b.p.url()).toMatch(/#\/online$/);
    await expect(dialog(b.p).locator('.ml-ol-ip')).toBeVisible(); // B has stored no choice for Bea yet (it declined): W-IP shows, and accepting stores it
    await press(b.p, dialog(b.p).getByRole('button', { name: w.accept }));

    // ---- the game starts: the steps (7.11) show on A, then the dialogs go; both devices stored the game
    await expect.poll(async () => (await gamesStored(a.p)) + (await gamesStored(b.p)), { timeout: 120_000 }).toBeGreaterThanOrEqual(2);
    await expect(dialog(a.p)).toHaveCount(0, { timeout: 120_000 });
    await expect(dialog(b.p)).toHaveCount(0, { timeout: 120_000 });
    expect(bad, bad.join('\n')).toEqual([]);
    if (how === 'mouse') {
      test.info().annotations.push({ type: 'moderate and minor findings of the scan (not failed)', description: lower.join('\n') || 'none' });
      expect(axe, axe.join('\n')).toEqual([]);
    }
    await a.ctx.close();
    await b.ctx.close();
  });
}
