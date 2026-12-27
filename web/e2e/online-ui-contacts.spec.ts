// Browser tests of the screens of slice 2 (UI spec docs/plans/2026-12-15-online-ui.spec.md: criteria 22 and 25 and, for the screens of this slice, 14, 58 and 69; states 5.1 to 5.3, 5.6 to 5.11, 6.1 to 6.3, 6.11, 4.x).
// The page is the real app under the policy of the network build, served against the real local signalling service (see online-ui.spec.ts). Two browser contexts play the two people: the inviter
// in the app, the invitee on the join page. What reaches the service is seen from outside (the request log and the `websocket` events), what the page constructs from inside (the init script
// `online-instrument.ts`). Expected values: the criteria, ADR 0006 (the texts C1 to C11; the own code is shown, the other's is typed) and ADR 0007 (D8: nothing connects before a click); nothing is
// computed from the code under test. The two codes are read from the two screens, as two people would read them out to each other.
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { line, scan } from './a11y-scan.ts';
import { appStylesheets, missingAppStyles } from './online-app-styles.ts';
import { guard, expectNoRegisteredViolations } from './csp-guard.ts';
import { instrument } from './online-instrument.ts';
import { mailboxWindow, usedMailbox } from './online-mailbox-window.ts';
import { SIGNAL_PORT } from './online-ports.ts';
import { freshService } from './online-service.ts';

freshService('test'); // one service per test: the service caps the live offers of one IP pseudonym, and every browser of a run is 127.0.0.1 (online-service.ts)

const APP = '/app/';
const DB = 'marble-lantern-online';
const CODE = /^\d{6}$/;

class NetLog {
  readonly service: string[] = [];
  constructor(ctx: BrowserContext) {
    ctx.on('request', (r) => {
      if (new URL(r.url()).port === String(SIGNAL_PORT)) this.service.push(r.url());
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
type Theme = 'light' | 'dark';
async function newContext(browser: Browser, locale = 'en-US', theme: Theme = 'light', reducedMotion: 'reduce' | 'no-preference' = 'no-preference'): Promise<{ ctx: BrowserContext; net: NetLog; p: Page }> {
  const ctx = await browser.newContext({ locale });
  await ctx.addInitScript(instrument);
  await ctx.addInitScript((t) => localStorage.setItem('ml.theme', t), theme);
  // copying records the link instead of using the clipboard of the machine: the test reads it back, as a person pastes it (Playwright cannot read the clipboard in every browser)
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void ((window as unknown as { __copied: string }).__copied = t) } });
  });
  guard(ctx);
  const net = new NetLog(ctx);
  const p = await ctx.newPage();
  await p.emulateMedia({ colorScheme: theme, reducedMotion });
  return { ctx, net, p };
}
const counts = (p: Page): Promise<{ ws: number; pc: number }> => p.evaluate(() => ({ ws: (window as unknown as { __wsCount: number }).__wsCount, pc: (window as unknown as { __pcCount: number }).__pcCount }));
const dialog = (p: Page) => p.getByRole('dialog');
const strip = (p: Page) => p.locator('.ml-ol-conn__title');
const databases = (p: Page): Promise<string[]> => p.evaluate(async () => (await indexedDB.databases()).map((d) => d.name ?? ''));

/**
 * Follows a link to the privacy notice on the join page and reads the new tab: the notice and the imprint (section 16) show with nothing over them, the tab stores nothing for the online mode and
 * constructs no socket and no peer connection, nothing reaches the service, and the join page stays as it is. Expected values: ADR 0007 row R2 (layer 3 without consent), decision D8 (only a click
 * connects), section 16 of docs/online-privacy-page.md with the values of the test build (playwright.online.config.ts).
 */
async function readNoticeInNewTab(visitor: { ctx: BrowserContext; net: NetLog; p: Page }, link: Locator, stored: boolean): Promise<void> {
  const serviceBefore = visitor.net.service.length;
  const address = visitor.p.url();
  const opened = visitor.ctx.waitForEvent('page', { timeout: 15_000 });
  await link.click();
  const notice = await opened;
  await expect(notice.getByRole('heading', { level: 1 })).toHaveText('Privacy notice');
  expect(notice.url()).toMatch(/\/app\/#\/privacy-notice$/);
  const imprint = notice.getByRole('region', { name: '16. Imprint' });
  await imprint.scrollIntoViewIfNeeded();
  await expect(imprint).toContainText('Test Operator, 1 Example Street, Example City, operator@example.invalid');
  await notice.waitForTimeout(2_000); // anything the app opens or connects on its own happens after the first paint
  await expect(notice.getByRole('dialog')).toHaveCount(0);
  await imprint.getByRole('heading').click({ trial: true }); // nothing lies over the text
  expect(await counts(notice)).toEqual({ ws: 0, pc: 0 });
  expect((await databases(notice)).includes(DB)).toBe(stored);
  expect(visitor.net.service.length, 'the notice is read without the online mode: nothing reaches the service').toBe(serviceBefore);
  await notice.close();
  expect(visitor.p.url()).toBe(address);
}
const footerLink = (p: Page): Locator => p.locator('#join-root footer.ml-footer').getByRole('link', { name: 'Privacy notice and imprint', exact: true });

/** Layer 1 and its answer: the consent and the activation click of this page load; the strip then says that the tab is online. */
async function consentAndGoOnline(p: Page, turnOn = 'Turn on online mode', online = 'You are online'): Promise<void> {
  await p.goto(`${APP}#/online`);
  await expect(dialog(p)).toBeVisible();
  await dialog(p).getByRole('button', { name: turnOn, exact: true }).click();
  await expect(strip(p)).toHaveText(online, { timeout: 90_000 });
}
/** The code that the screen shows: the digits that a screen reader gets, without the space. */
const ownCode = async (p: Page): Promise<string> => (await p.locator('.ml-ol-code__digits .ml-visually-hidden').textContent())!.replaceAll(' ', '');
const typeCode = async (p: Page, code: string): Promise<void> => {
  await p.getByRole('textbox', { name: /^Code on .* device:$/ }).fill(code);
  await p.getByRole('button', { name: 'Check', exact: true }).click();
};

test.afterEach(() => expectNoRegisteredViolations());

test('criteria 22 and 25: two browsers pair through the screens by typing each other\'s code; both list the new contact; the join page starts offline and a used invite says so', async ({ browser }) => {
  const a = await newContext(browser);
  const b = await newContext(browser);
  const c = await newContext(browser);
  await mailboxWindow(a.p); // the budget of the service is shared with every test before this one, in any file
  // ---- A: online, invites "Anna"
  await consentAndGoOnline(a.p);
  await expect(a.p.getByText('No contacts yet')).toBeVisible();
  await a.p.getByRole('button', { name: 'Invite a contact' }).click();
  await a.p.getByRole('textbox', { name: 'Name for this contact' }).fill('Anna');
  await a.p.getByRole('button', { name: 'Create invite' }).click();
  await expect(a.p.getByRole('heading', { level: 1 })).toHaveText('Invite for Anna');
  await expect(a.p.locator('.ml-ol-qr svg[role="img"]')).toBeVisible({ timeout: 90_000 });
  await expect(a.p.getByRole('button', { name: 'Copy link' })).toBeVisible(); // criterion 19: the link and the QR code appear when the invite is open
  await a.p.getByRole('button', { name: 'Copy link' }).click();
  await expect(a.p.locator('.ml-ol-copy__tip')).toHaveText('Link copied');
  await expect(a.p.locator('.ml-ol-copy__tip')).toHaveText('', { timeout: 5_000 }); // it clears after 2 s
  const link = await a.p.evaluate(() => (window as unknown as { __copied: string }).__copied);
  expect(link).toMatch(/\/join\/#i=v1\.[A-Za-z0-9_-]{86}$/);
  // ---- B: the join page, first visit: offline, nothing stored, nothing requested before the taps
  await b.p.goto(link);
  await expect(b.p.getByRole('heading', { level: 1 })).toHaveText('You are invited to play online');
  await expect(b.p.getByText('This page must come from')).toBeVisible();
  expect(b.p.url()).not.toContain('#i='); // the fragment left the address bar
  await b.p.waitForTimeout(2_000);
  expect(b.net.service).toEqual([]);
  expect(await counts(b.p)).toEqual({ ws: 0, pc: 0 });
  expect(await databases(b.p)).not.toContain(DB);
  await readNoticeInNewTab(b, footerLink(b.p), false); // the footer link, before any tap on this page; the pairing below answers the same invite, so it survived
  await b.p.getByRole('textbox', { name: 'Name for the person who invited you' }).fill('Bea');
  await b.p.getByRole('button', { name: 'Continue' }).click(); // "Continue" opens layer 1
  await expect(dialog(b.p)).toBeVisible();
  expect(b.net.service).toEqual([]);
  // layer 3 from layer 1 keeps the invite (review finding, ui and shell security; ADR 0007 row R2: layer 3 is reachable from layer 1 before consent): the link opens the notice of the app in a new tab,
  // asks nothing of the service (D8), and this page, with its invite in memory, stays as it is. The tap on "Turn on online mode" below answers that same invite, so the pairing proves that it was not lost.
  await readNoticeInNewTab(b, dialog(b.p).getByRole('link', { name: 'Privacy notice', exact: true }).first(), false);
  await expect(dialog(b.p)).toBeVisible();
  expect(b.p.url()).toMatch(/\/join\/$/); // the fragment stays out of the address
  await dialog(b.p).getByRole('button', { name: 'Turn on online mode', exact: true }).click(); // its tap is the activation click and answers the invite
  // ---- both screens reach the comparison; each shows its own code and asks for the other's
  await expect(a.p.getByRole('heading', { level: 1 })).toHaveText('Add Anna', { timeout: 60_000 });
  await expect(b.p.getByRole('heading', { level: 1 })).toHaveText('Add Bea', { timeout: 60_000 });
  await expect(a.p.getByText('Compare codes with Anna.')).toBeVisible();
  const [codeA, codeB] = [await ownCode(a.p), await ownCode(b.p)];
  expect(codeA).toMatch(CODE);
  expect(codeB).toMatch(CODE);
  expect(codeA).not.toBe(codeB);
  const appCss = await appStylesheets(c.ctx, APP); // a third visitor reads which stylesheets the app holds
  expect((await missingAppStyles(b.p, appCss)).slice(0, 30), 'the code comparison of the join page').toEqual([]);
  // the own code is not selectable text and no field holds it; a wrong code costs a try and shows C7 with its count
  expect(await a.p.locator('.ml-ol-code__digits').evaluate((e) => getComputedStyle(e).userSelect)).toBe('none');
  await expect(a.p.getByText('This page must come from')).toHaveCount(0); // C3 on the inviter's screen, C4 on the invitee's
  await expect(a.p.getByText('Ask Anna to read out the web address')).toBeVisible();
  await expect(b.p.getByText('This page must come from')).toBeVisible();
  await typeCode(a.p, codeA); // the own code: C6, the entry does not count
  await expect(a.p.locator('.ml-ol-msg--bad')).toContainText("That is the code on your screen. Type the code that Anna's device shows."); // 6.5 is no alert (criterion 67)
  await expect(a.p.getByRole('alert')).toHaveCount(0);
  await expect(a.p.locator('.ml-ol-tries')).toHaveText('3 tries left');
  const wrong = codeB === '000000' ? '000001' : '000000';
  await typeCode(a.p, wrong);
  await expect(a.p.getByRole('alert')).toContainText('2 tries left.');
  // ---- the two people read their codes to each other
  await typeCode(b.p, codeA);
  await expect(b.p.locator('main').getByText(/^Code correct\. Waiting for/)).toBeVisible({ timeout: 60_000 });
  await typeCode(a.p, codeB);
  await expect(a.p.getByText('Contact added.')).toBeVisible({ timeout: 60_000 });
  await expect(b.p.getByText('Contact added.')).toBeVisible({ timeout: 60_000 });
  expect((await missingAppStyles(b.p, appCss)).slice(0, 30), '"Contact added" on the join page').toEqual([]);
  // ---- both list the new contact: A in its lobby, B in the app after "Back to the lobby"
  await a.p.getByRole('button', { name: 'Back to the lobby' }).click();
  await expect(a.p.locator('a.ml-ol-item__name', { hasText: 'Anna' })).toBeVisible();
  await b.p.getByRole('button', { name: 'Back to the lobby' }).click();
  await expect(b.p.locator('a.ml-ol-item__name', { hasText: 'Bea' })).toBeVisible({ timeout: 90_000 });
  expect(b.p.url()).toMatch(/\/app\/#\/online$/);
  // ---- the contact page: the contact can be renamed and deleted with the question of R6
  await a.p.locator('a.ml-ol-item__name', { hasText: 'Anna' }).click();
  await expect(a.p.getByRole('heading', { level: 1 })).toHaveText('Anna');
  await a.p.getByRole('button', { name: 'Rename contact' }).click();
  await a.p.getByRole('textbox', { name: 'Name' }).fill('Annika');
  await a.p.getByRole('button', { name: 'Save' }).click();
  await expect(a.p.getByRole('heading', { level: 1 })).toHaveText('Annika');
  await a.p.getByRole('button', { name: 'Delete this contact' }).click();
  await expect(dialog(a.p)).toBeVisible();
  await expect(dialog(a.p).getByRole('button', { name: 'Cancel' })).toBeFocused(); // no saved games: [Delete] [Cancel], starting on Cancel
  await dialog(a.p).getByRole('button', { name: 'Cancel' }).click();
  await expect(a.p.getByRole('button', { name: 'Delete this contact' })).toBeFocused(); // the focus returns to the opener
  // ---- C: the same invite again: the page starts offline; "Go online" is the click; the server says that the invite was used (state 5.11)
  await c.p.goto(link);
  await expect(c.p.getByRole('heading', { level: 1 })).toHaveText('You are invited to play online');
  await c.p.getByRole('textbox', { name: 'Name for the person who invited you' }).fill('Cy');
  await c.p.getByRole('button', { name: 'Continue' }).click();
  await dialog(c.p).getByRole('button', { name: 'Turn on online mode', exact: true }).click();
  await expect(c.p.getByRole('heading', { level: 1 })).toHaveText(/Invite already used|Invite not valid/, { timeout: 60_000 });
  await expect(c.p.getByRole('button', { name: 'Open the game' })).toBeVisible();
  await expect(footerLink(c.p)).toBeVisible(); // state 5.11 (or 5.10)
  expect((await missingAppStyles(c.p, appCss)).slice(0, 30), 'the used invite on the join page').toEqual([]);
  usedMailbox();
  for (const x of [a, b, c]) await x.ctx.close();
});

test('criterion 22: with consent the join page is offline until "Go online"; nothing connects before that click', async ({ browser }) => {
  const a = await newContext(browser);
  const b = await newContext(browser);
  await mailboxWindow(a.p);
  await consentAndGoOnline(a.p);
  await a.p.getByRole('button', { name: 'Invite a contact' }).click();
  await a.p.getByRole('textbox', { name: 'Name for this contact' }).fill('Anna');
  await a.p.getByRole('button', { name: 'Create invite' }).click();
  await expect(a.p.getByRole('button', { name: 'Copy link' })).toBeVisible({ timeout: 90_000 });
  await a.p.getByRole('button', { name: 'Copy link' }).click();
  const link = await a.p.evaluate(() => (window as unknown as { __copied: string }).__copied);
  // B has the consent of an earlier visit: the same context opened the app and said yes
  await consentAndGoOnline(b.p);
  await b.p.goto(link);
  await expect(b.p.getByRole('button', { name: 'Go online' })).toBeVisible();
  await expect(b.p.getByText('Online mode is on, but this page starts offline like every page.')).toBeVisible();
  await readNoticeInNewTab(b, footerLink(b.p), true); // with consent there is no sheet: the footer is the only way to the notice on this page
  const before = b.net.service.length;
  expect(await counts(b.p)).toEqual({ ws: 0, pc: 0 });
  await b.p.waitForTimeout(2_000);
  expect(b.net.service.length).toBe(before);
  await b.p.getByRole('button', { name: 'Go online' }).click(); // no name yet: nothing connects, the focus goes to the field
  await expect(b.p.getByRole('textbox', { name: 'Name for the person who invited you' })).toBeFocused();
  expect(await counts(b.p)).toEqual({ ws: 0, pc: 0 });
  await b.p.getByRole('textbox', { name: 'Name for the person who invited you' }).fill('Bea');
  await b.p.getByRole('button', { name: 'Go online' }).click();
  await expect(b.p.getByRole('heading', { level: 1 })).toHaveText('Add Bea', { timeout: 60_000 });
  expect((await counts(b.p)).ws).toBeGreaterThan(0);
  usedMailbox();
  await a.ctx.close();
  await b.ctx.close();
});

test('state 5.10: a link that is no invite shows "Invite not valid" and nothing connects; the same in German', async ({ browser }) => {
  for (const [locale, title, button] of [['en-US', 'Invite not valid', 'Open the game'], ['de-DE', 'Einladung ungültig', 'Zum Spiel']] as const) {
    const x = await newContext(browser, locale);
    await x.p.goto(`${APP}join/#i=v1.tooshort`);
    await expect(x.p.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(x.p.getByRole('button', { name: button })).toBeVisible();
    await expect(x.p.locator('#join-root footer.ml-footer a')).toHaveText(locale === 'de-DE' ? 'Datenschutz und Impressum' : 'Privacy notice and imprint');
    if (locale === 'en-US') await readNoticeInNewTab(x, footerLink(x.p), false);
    await x.p.waitForTimeout(1_500);
    expect(x.net.service).toEqual([]);
    expect(await counts(x.p)).toEqual({ ws: 0, pc: 0 });
    await x.ctx.close();
  }
});

// ---- criteria 58 and 69 for the screens of slice 2 that need no second person
const SCOPE = 'main.ml-ol-page, [role="dialog"], .ml-ol-chip, #join-root footer.ml-footer';
const TEXT_SPACING = 'html { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';
async function applyZoomAndSpacing(p: Page): Promise<void> {
  await p.evaluate((css) => {
    document.documentElement.style.setProperty('font-size', '200%', 'important');
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }, TEXT_SPACING);
}
const visibleControls = (p: Page): Promise<string[]> =>
  p.evaluate((scope) => {
    const out: string[] = [];
    for (const root of document.querySelectorAll(scope)) {
      for (const el of root.querySelectorAll<HTMLElement>('button, a, summary, input')) {
        if (el.closest('[inert]') || el.closest('details:not([open]) > :not(summary)')) continue;
        if (el.tagName === 'A' && el.closest('p, li') && !el.classList.contains('ml-ol-item__name')) continue;
        if (el.classList.contains('ml-ol-linkbutton')) continue; // a link inside running text (state 4.9) is exempt
        const target = el instanceof HTMLInputElement && el.id ? (document.querySelector<HTMLElement>(`label[for="${el.id}"]`) ?? el) : el;
        const r = (el instanceof HTMLInputElement ? el : target).getBoundingClientRect();
        const rl = target.getBoundingClientRect();
        if (r.width === 0 && rl.width === 0) continue;
        const w = Math.max(r.width, rl.width);
        const h = Math.max(r.height, rl.height);
        if (w < 43.5 || h < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 40)}" is ${Math.round(w)} by ${Math.round(h)} px`);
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

const LANGS = [
  { locale: 'en-US', turnOn: 'Turn on online mode', online: 'You are online', invite: 'Invite a contact', nameLabel: 'Name for this contact', create: 'Create invite', paste: 'Paste an invite link', cancel: 'Cancel', invalid: 'Invite not valid' },
  { locale: 'de-DE', turnOn: 'Online-Modus einschalten', online: 'Du bist online', invite: 'Kontakt einladen', nameLabel: 'Name für diesen Kontakt', create: 'Einladung erstellen', paste: 'Einladungslink einfügen', cancel: 'Abbrechen', invalid: 'Einladung ungültig' },
] as const;

/** The screens of slice 2 that one visitor reaches alone: the lobby without contacts, the name step, the open invite, the lobby with the open invite, the paste field, the join page (first visit and invalid). */
async function walk(p: Page, l: (typeof LANGS)[number], visit: (screen: string) => Promise<void>): Promise<void> {
  await mailboxWindow(p);
  await consentAndGoOnline(p, l.turnOn, l.online);
  await visit('lobby, no contacts');
  await p.getByRole('button', { name: l.invite, exact: true }).click();
  await expect(p.getByRole('textbox', { name: l.nameLabel })).toBeVisible();
  await visit('invite, name');
  await p.getByRole('textbox', { name: l.nameLabel }).fill('Anna');
  await p.getByRole('button', { name: l.create }).click();
  await expect(p.locator('.ml-ol-qr svg[role="img"]')).toBeVisible({ timeout: 90_000 });
  usedMailbox();
  await visit('invite, open');
  await p.locator('.ml-ol-back').click(); // the invite stays open and is listed under "Adding contacts"
  await expect(p.locator('.ml-ol-item__name', { hasText: 'Anna' })).toBeVisible();
  await visit('lobby, adding');
  await expect(p.getByRole('button', { name: l.paste })).toBeVisible();
  await p.getByRole('button', { name: l.paste }).click();
  await expect(dialog(p)).toBeVisible();
  await visit('paste');
  await dialog(p).getByRole('button', { name: l.cancel }).click();
  await p.goto(`${APP}join/#i=v1.tooshort`);
  await expect(p.getByRole('heading', { level: 1 })).toHaveText(l.invalid);
  await visit('join page, invalid');
  await p.goto(`${APP}join/#i=v1.${'A'.repeat(86)}`);
  await expect(p.getByRole('textbox')).toBeVisible();
  await visit('join page, first visit or offline');
}

for (const l of LANGS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`criterion 58 (${l.locale}, ${theme}): no overflow at 320 px, at 200 % text and with the text spacing, on the screens of slice 2; every control is 44 by 44 px (inline links excepted)`, async ({ browser }) => {
      const { ctx, p } = await newContext(browser, l.locale, theme);
      await p.setViewportSize({ width: 320, height: 640 });
      const bad: string[] = [];
      const seen: string[] = [];
      await walk(p, l, async (screen) => {
        seen.push(screen);
        await applyZoomAndSpacing(p);
        for (const o of await overflowing(p)) bad.push(`${screen}: ${o}`);
        for (const c of await visibleControls(p)) bad.push(`${screen}: ${c}`);
      });
      expect(seen).toHaveLength(7);
      expect(bad, bad.join('\n')).toEqual([]);
      await ctx.close();
    });
    test(`criterion 69 (${l.locale}, ${theme}): under prefers-reduced-motion: reduce no animation runs on the screens of slice 2, and each state still shows its text`, async ({ browser }) => {
      const { ctx, p } = await newContext(browser, l.locale, theme, 'reduce');
      const bad: string[] = [];
      const seen: string[] = [];
      await walk(p, l, async (screen) => {
        seen.push(screen);
        const running = await p.evaluate(() => document.getAnimations().map((a) => `${a.constructor.name} ${(a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? ''}`));
        if (running.length > 0) bad.push(`${screen}: ${running.join(', ')}`);
        const words = await p.locator(SCOPE).evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.trim()).join(' ').length);
        if (words < 20) bad.push(`${screen}: shows no text`);
      });
      expect(seen).toHaveLength(7);
      expect(bad, bad.join('\n')).toEqual([]);
      await ctx.close();
    });
  }
}

// ---- criterion 59 (decided by delegation on 2026-12-16, UI spec open question 8): an automated scan finds no serious or critical violation on the screens of slice 2. The screens that one visitor reaches alone
// are scanned in both languages and both themes; the screens that need a second person (a pairing takes about 5 minutes with the waits of the service's rate limit) in English and light and in German and dark.
for (const l of LANGS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`criterion 59 (${l.locale}, ${theme}) (decided by delegation): an automated scan finds no serious or critical violation on the screens of slice 2 that one visitor reaches alone`, async ({ browser }) => {
      const { ctx, p } = await newContext(browser, l.locale, theme);
      const found: string[] = [];
      const lower: string[] = [];
      const seen: string[] = [];
      await walk(p, l, async (screen) => {
        seen.push(screen);
        const r = await scan(p, screen);
        found.push(...r.failing.map(line));
        lower.push(...r.others.map(line));
      });
      test.info().annotations.push({ type: 'moderate and minor findings (not failed)', description: lower.join('\n') || 'none' });
      expect(seen).toHaveLength(7);
      expect(found, found.join('\n')).toEqual([]);
      await ctx.close();
    });
  }
}

// ---- criteria 58 and 69 for the screens of slice 2 that need a second person (review finding 4): the join page with consent, the code comparison (6.1 to 6.10), "Contact added" (6.11), the contact
// page with the rename field (4.4 to 4.7), the delete question (4.8), the replace question (6.12) and the ends of a pairing (6.9, 6.13). Two browser contexts pair three times: the first pairing
// adds the contact, the second ends after three wrong codes, the third meets the contact that exists and asks to replace it. One run checks both criteria: 320 px wide, with 200 % text and the
// text spacing, and under `prefers-reduced-motion: reduce`.
const PAIR = {
  'en-US': { goOnline: 'Go online', copy: 'Copy link', back: 'Back to the lobby', rename: 'Rename contact', renameLabel: 'Name', save: 'Save', del: 'Delete this contact', delConfirm: 'Delete', cancel: 'Cancel', keepOld: 'Keep old contact', failed: 'Pairing failed.' },
  'de-DE': { goOnline: 'Online gehen', copy: 'Link kopieren', back: 'Zurück zur Lobby', rename: 'Kontakt umbenennen', renameLabel: 'Name', save: 'Speichern', del: 'Diesen Kontakt löschen', delConfirm: 'Löschen', cancel: 'Abbrechen', keepOld: 'Alten Kontakt behalten', failed: 'Hinzufügen fehlgeschlagen.' },
} as const;
// The service lets one IP pseudonym use the mailbox 10 times in 60 s and both browsers of a test share the pseudonym of 127.0.0.1: a test that pairs waits for the budget before its first write
// (`mailboxWindow`) and marks its use (`usedMailbox`); the helper is shared by every spec file, see online-mailbox-window.ts.
const checkEntry = (p: Page) => p.locator('.ml-ol-inline').getByRole('button');
const enterCode = async (p: Page, code: string): Promise<void> => {
  await p.locator('input.ml-ol-entry').fill(code);
  await checkEntry(p).click();
};

/** Creates an invite on the lobby of `a` and returns its link, read from the copy hook. */
async function inviteLink(a: Page, l: (typeof LANGS)[number], who: string): Promise<string> {
  await a.getByRole('button', { name: l.invite, exact: true }).click();
  await a.getByRole('textbox', { name: l.nameLabel }).fill(who);
  await a.getByRole('button', { name: l.create }).click();
  await expect(a.locator('.ml-ol-qr svg[role="img"]')).toBeVisible({ timeout: 90_000 });
  await a.evaluate(() => void delete (window as unknown as { __copied?: string }).__copied);
  await a.locator('.ml-ol-copy button').first().click();
  await expect.poll(() => a.evaluate(() => (window as unknown as { __copied?: string }).__copied ?? ''), { timeout: 10_000 }).toMatch(/\/join\/#i=v1\./);
  return a.evaluate(() => (window as unknown as { __copied: string }).__copied);
}
/** B opens the link on a fresh page load (offline), names the inviter and taps "Go online"; both screens then show their code. */
async function joinAs(b: Page, a: Page, l: (typeof LANGS)[number], link: string, who: string): Promise<void> {
  const t = PAIR[l.locale];
  await b.goto('about:blank'); // a link that differs from the open one only in the fragment would not load the page anew
  await b.goto(link);
  await expect(b.getByRole('button', { name: t.goOnline })).toBeVisible();
  await b.locator('main input').fill(who);
  await b.getByRole('button', { name: t.goOnline }).click();
  await expect(a.locator('.ml-ol-code__digits')).toBeVisible({ timeout: 60_000 });
  await expect(b.locator('.ml-ol-code__digits')).toBeVisible({ timeout: 60_000 });
}

async function pairedWalk(a: Page, b: Page, l: (typeof LANGS)[number], visit: (screen: string, p: Page) => Promise<void>): Promise<void> {
  const t = PAIR[l.locale];
  await consentAndGoOnline(a, l.turnOn, l.online);
  await consentAndGoOnline(b, l.turnOn, l.online); // B has the consent of an earlier visit, so the join page below is the consented page (5.8)
  // ---- pairing 1: the contact is added
  await mailboxWindow(a);
  const link = await inviteLink(a, l, 'Anna');
  await b.goto(link);
  await expect(b.getByRole('button', { name: t.goOnline })).toBeVisible();
  await visit('join page, consented (5.8)', b);
  await b.locator('main input').fill('Bea');
  await b.getByRole('button', { name: t.goOnline }).click();
  await expect(a.locator('.ml-ol-code__digits')).toBeVisible({ timeout: 60_000 });
  await expect(b.locator('.ml-ol-code__digits')).toBeVisible({ timeout: 60_000 });
  await visit('comparison, inviter (6.1)', a);
  await visit('comparison, invitee (6.2)', b);
  const [codeA, codeB] = [await ownCode(a), await ownCode(b)];
  await enterCode(a, codeA);
  await expect(a.locator('.ml-ol-msg--bad')).toBeVisible();
  await visit('comparison, own code (6.5)', a);
  const wrong = ['000000', '000001', '000002', '000003'].filter((c) => c !== codeA && c !== codeB);
  await enterCode(a, wrong[0]!);
  await expect(a.locator('.ml-ol-tries')).toBeVisible();
  await visit('comparison, wrong code (6.7)', a);
  await enterCode(b, codeA);
  await expect(b.locator('.ml-ol-msg--good')).toBeVisible({ timeout: 60_000 });
  await visit('comparison, code correct (6.10)', b);
  await enterCode(a, codeB);
  await expect(a.locator('.ml-ol-msg--good', { hasText: /\S/ }).first()).toBeVisible({ timeout: 60_000 });
  await expect(a.locator('.ml-ol-item__name', { hasText: 'Anna' })).toBeVisible({ timeout: 60_000 });
  await visit('contact added, inviter (6.11)', a);
  await expect(b.locator('.ml-ol-item__name', { hasText: 'Bea' })).toBeVisible({ timeout: 60_000 });
  await visit('contact added, invitee (6.11)', b);
  usedMailbox();
  // ---- the contact page, the rename field and the delete question
  await a.getByRole('button', { name: t.back }).click();
  await a.locator('a.ml-ol-item__name', { hasText: 'Anna' }).click();
  await expect(a.getByRole('button', { name: t.rename })).toBeVisible();
  await visit('contact page (4.4)', a);
  await a.getByRole('button', { name: t.rename }).click();
  await expect(a.getByRole('textbox', { name: t.renameLabel })).toBeVisible();
  await visit('contact page, rename (4.5)', a);
  await a.getByRole('button', { name: t.save }).click();
  await expect(a.getByRole('button', { name: t.del })).toBeVisible();
  await a.getByRole('button', { name: t.del }).click();
  await expect(dialog(a)).toBeVisible();
  await visit('delete question (4.8)', a);
  await dialog(a).getByRole('button', { name: t.cancel }).click();
  // ---- pairing 2: the device of the contact exists already: the replace question (6.12)
  await a.locator('.ml-ol-back').click();
  await mailboxWindow(a);
  const link2 = await inviteLink(a, l, 'Anna2');
  await joinAs(b, a, l, link2, 'Bea2');
  const [codeA2, codeB2] = [await ownCode(a), await ownCode(b)];
  await enterCode(b, codeA2);
  await enterCode(a, codeB2);
  await expect(dialog(a)).toBeVisible({ timeout: 60_000 });
  await visit('replace question (6.12)', a);
  await dialog(a).getByRole('button', { name: t.keepOld }).click();
  usedMailbox();
  // ---- pairing 3: three wrong codes end it (6.9)
  await expect(a.getByRole('button', { name: t.back })).toBeVisible();
  await a.getByRole('button', { name: t.back }).click();
  await mailboxWindow(a);
  const link3 = await inviteLink(a, l, 'Anna3');
  await joinAs(b, a, l, link3, 'Bea3');
  const [codeA3, codeB3] = [await ownCode(a), await ownCode(b)];
  const wrong3 = ['000000', '000001', '000002', '000003', '000004'].filter((c) => c !== codeA3 && c !== codeB3);
  for (const c of wrong3.slice(0, 3)) await enterCode(a, c);
  await expect(a.getByRole('alert')).toBeVisible({ timeout: 60_000 });
  await visit('pairing ended after three wrong codes (6.9)', a);
  await expect(b.locator('.ml-ol-msg--bad')).toHaveText(t.failed, { timeout: 60_000 }); // the other device ends too, with C11 (6.13), which is no alert (criterion 67)
  await expect(b.getByRole('alert')).toHaveCount(0);
  await expect(b.getByRole('status')).toHaveText(t.failed);
  await visit('pairing ended, other device (6.13)', b);
  usedMailbox();
}

for (const l of LANGS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`criteria 58 and 69 (${l.locale}, ${theme}): the screens that need a second person: 320 px, 200 % text, the text spacing, 44 px targets, and no animation under reduced motion`, async ({ browser }) => {
      test.setTimeout(600_000); // three pairings and the waits between them (`mailboxWindow`)
      const a = await newContext(browser, l.locale, theme, 'reduce');
      const b = await newContext(browser, l.locale, theme, 'reduce');
      for (const x of [a, b]) await x.p.setViewportSize({ width: 320, height: 640 });
      const bad: string[] = [];
      const seen: string[] = [];
      await pairedWalk(a.p, b.p, l, async (screen, p) => {
        seen.push(screen);
        const running = await p.evaluate(() => document.getAnimations().map((x) => `${x.constructor.name} ${(x as CSSAnimation).animationName ?? (x as CSSTransition).transitionProperty ?? ''}`));
        if (running.length > 0) bad.push(`${screen}: animation under reduced motion: ${running.join(', ')}`);
        const words = await p.locator(SCOPE).evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.trim()).join(' ').length);
        if (words < 20) bad.push(`${screen}: shows no text`);
        await applyZoomAndSpacing(p);
        for (const o of await overflowing(p)) bad.push(`${screen}: ${o}`);
        for (const c of await visibleControls(p)) bad.push(`${screen}: ${c}`);
      });
      expect(seen).toHaveLength(14);
      expect(bad, bad.join('\n')).toEqual([]);
      await a.ctx.close();
      await b.ctx.close();
    });
  }
}

for (const [l, theme] of [[LANGS[0], 'light'], [LANGS[1], 'dark']] as const) {
  test(`criterion 59 (${l.locale}, ${theme}) (decided by delegation): an automated scan finds no serious or critical violation on the screens of slice 2 that need a second person`, async ({ browser }) => {
    test.setTimeout(600_000); // three pairings and the waits between them (`mailboxWindow`)
    const a = await newContext(browser, l.locale, theme);
    const b = await newContext(browser, l.locale, theme);
    const found: string[] = [];
    const lower: string[] = [];
    const seen: string[] = [];
    await pairedWalk(a.p, b.p, l, async (screen, p) => {
      seen.push(screen);
      const r = await scan(p, screen);
      found.push(...r.failing.map(line));
      lower.push(...r.others.map(line));
    });
    test.info().annotations.push({ type: 'moderate and minor findings (not failed)', description: lower.join('\n') || 'none' });
    expect(seen).toHaveLength(14);
    expect(found, found.join('\n')).toEqual([]);
    await a.ctx.close();
    await b.ctx.close();
  });
}

// ---- criterion 60 for the screens of slice 2 (review finding 4): the keyboard alone (Tab, Enter, Escape, and typing into a field) goes through consent, invite, join, the code comparison, the paste
// dialog and the delete question; each dialog returns the focus to the control that opened it. The address of the invite link is the one thing that is not typed: the page opens it, as a browser does.
/**
 * Puts the keyboard at the top of the page, so that the next Tab walks the page from its start. The list pages have no focusable `main` (`p.locator('main').focus()` does nothing there), so the first
 * control of the header is the start. Why not rely on the wrap-around: Playwright's Firefox has no browser toolbar, and its Tab does not wrap at the end of the page (measured on 2026-12-16 on a page of the Online
 * tab: after the last control, "Dark" of the theme switch, 16 more Tabs stayed on it, while Chromium went round through the document and reached the header again). A target that lies before
 * the focus therefore needs this start; the order of the controls is the same in both browsers (compared control by control up to the last one).
 */
const fromTop = (p: Page): Promise<void> => p.locator('a.ml-brand').focus();
/** Presses Tab until `target` has the focus; the test fails if the keyboard never reaches it, so a control that Tab skips is found. */
async function tabTo(p: Page, target: Locator, max = 60): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await p.keyboard.press('Tab');
  }
  throw new Error(`the keyboard never reached ${String(target)}; the focus is on ${await p.evaluate(() => `${document.activeElement?.tagName.toLowerCase()} ${(document.activeElement as HTMLElement | null)?.innerText?.trim().slice(0, 40) ?? ''}`)}`);
}
const keyboardClick = async (p: Page, target: Locator): Promise<void> => {
  await tabTo(p, target);
  await p.keyboard.press('Enter');
};
async function keyboardConsent(p: Page): Promise<void> {
  await p.goto(`${APP}#/online`);
  await expect(dialog(p)).toBeVisible();
  await keyboardClick(p, dialog(p).getByRole('button', { name: 'Turn on online mode', exact: true }));
  await expect(strip(p)).toHaveText('You are online', { timeout: 90_000 });
}
const keyboardCode = async (p: Page, code: string): Promise<void> => {
  await tabTo(p, p.locator('input.ml-ol-entry'));
  await p.keyboard.type(code);
  await p.keyboard.press('Enter');
};

test('criterion 60: the keyboard alone goes through consent, invite, join and the code comparison, and the paste and delete dialogs return the focus to their openers', async ({ browser }) => {
  test.setTimeout(300_000);
  const a = await newContext(browser);
  const b = await newContext(browser);
  await mailboxWindow(a.p);
  await keyboardConsent(a.p);
  await keyboardConsent(b.p);
  // ---- A: invite
  await keyboardClick(a.p, a.p.getByRole('button', { name: 'Invite a contact', exact: true }));
  await expect(a.p.getByRole('heading', { level: 1 })).toHaveText('Invite a contact');
  await expect(a.p.getByRole('heading', { level: 1 })).toBeFocused(); // the new screen takes the focus on its heading
  await tabTo(a.p, a.p.getByRole('textbox', { name: 'Name for this contact' }));
  await a.p.keyboard.type('Anna');
  await a.p.keyboard.press('Enter'); // Enter in the field creates the invite
  await expect(a.p.locator('.ml-ol-qr svg[role="img"]')).toBeVisible({ timeout: 90_000 });
  await keyboardClick(a.p, a.p.getByRole('button', { name: 'Copy link' }));
  await expect.poll(() => a.p.evaluate(() => (window as unknown as { __copied?: string }).__copied ?? ''), { timeout: 10_000 }).toMatch(/\/join\/#i=v1\./);
  const link = await a.p.evaluate(() => (window as unknown as { __copied: string }).__copied);
  // ---- B: join
  await b.p.goto(link);
  await tabTo(b.p, b.p.getByRole('textbox', { name: 'Name for the person who invited you' }));
  await b.p.keyboard.type('Bea');
  await keyboardClick(b.p, b.p.getByRole('button', { name: 'Go online' }));
  await expect(a.p.locator('.ml-ol-code__digits')).toBeVisible({ timeout: 60_000 });
  await expect(b.p.locator('.ml-ol-code__digits')).toBeVisible({ timeout: 60_000 });
  // ---- the code comparison: each types the code of the other, then Enter checks
  const [codeA, codeB] = [await ownCode(a.p), await ownCode(b.p)];
  await keyboardCode(b.p, codeA);
  await expect(b.p.locator('main').getByText(/^Code correct\. Waiting for/)).toBeVisible({ timeout: 60_000 });
  await keyboardCode(a.p, codeB);
  await expect(a.p.getByText('Contact added.')).toBeVisible({ timeout: 60_000 });
  // ---- the lobby: the paste dialog returns the focus to "Paste an invite link"
  await keyboardClick(a.p, a.p.getByRole('button', { name: 'Back to the lobby' }));
  await expect(a.p.locator('a.ml-ol-item__name', { hasText: 'Anna' })).toBeVisible();
  const paste = a.p.getByRole('button', { name: 'Paste an invite link' });
  await keyboardClick(a.p, paste);
  await expect(dialog(a.p)).toBeVisible();
  await a.p.keyboard.press('Escape');
  await expect(dialog(a.p)).toHaveCount(0);
  await expect(paste).toBeFocused();
  // ---- the contact page and the delete question: Escape returns the focus to the opener; the question starts on "Cancel"; "Delete" answers it
  await fromTop(a.p); // the focus stands on "Paste an invite link", which lies after the contact in the page
  await keyboardClick(a.p, a.p.locator('a.ml-ol-item__name', { hasText: 'Anna' }));
  await expect(a.p.getByRole('heading', { level: 1 })).toHaveText('Anna');
  const del = a.p.getByRole('button', { name: 'Delete this contact' });
  await keyboardClick(a.p, del);
  await expect(dialog(a.p)).toBeVisible();
  await expect(dialog(a.p).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await a.p.keyboard.press('Escape');
  await expect(dialog(a.p)).toHaveCount(0);
  await expect(del).toBeFocused();
  await a.p.keyboard.press('Enter');
  await expect(dialog(a.p)).toBeVisible();
  await keyboardClick(a.p, dialog(a.p).getByRole('button', { name: 'Delete', exact: true }));
  await expect(a.p.getByRole('heading', { level: 1 })).toHaveText('Online');
  await expect(a.p.getByRole('heading', { level: 1 })).toBeFocused(); // the opener is gone with the contact page: the heading of the lobby
  await expect(a.p.locator('a.ml-ol-item__name', { hasText: 'Anna' })).toHaveCount(0);
  usedMailbox();
  await a.ctx.close();
  await b.ctx.close();
});
