// Browser tests of the screens of slice 2 (UI spec docs/plans/2026-12-15-online-ui.spec.md: criteria 22 and 25 and, for the screens of this slice, 14, 58 and 69; states 5.1 to 5.3, 5.6 to 5.11, 6.1 to 6.3, 6.11, 4.x).
// The page is the real app under the policy of the online build, served against the real local signalling service (see online-ui.spec.ts). Two browser contexts play the two people: the inviter
// in the app, the invitee on the join page. What reaches the service is seen from outside (the request log and the `websocket` events), what the page constructs from inside (the init script
// `online-instrument.ts`). Expected values: the criteria, ADR 0006 (the texts C1 to C11; the own code is shown, the other's is typed) and ADR 0007 (D8: nothing connects before a click); nothing is
// computed from the code under test. The two codes are read from the two screens, as two people would read them out to each other.
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { guard, expectNoRegisteredViolations } from './csp-guard.ts';
import { instrument } from './online-instrument.ts';
import { SIGNAL_PORT } from './online-ports.ts';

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
  await b.p.getByRole('textbox', { name: 'Name for the person who invited you' }).fill('Bea');
  await b.p.getByRole('button', { name: 'Continue' }).click(); // "Continue" opens layer 1
  await expect(dialog(b.p)).toBeVisible();
  expect(b.net.service).toEqual([]);
  await dialog(b.p).getByRole('button', { name: 'Turn on online mode', exact: true }).click(); // its tap is the activation click and answers the invite
  // ---- both screens reach the comparison; each shows its own code and asks for the other's
  await expect(a.p.getByRole('heading', { level: 1 })).toHaveText('Add Anna', { timeout: 60_000 });
  await expect(b.p.getByRole('heading', { level: 1 })).toHaveText('Add Bea', { timeout: 60_000 });
  await expect(a.p.getByText('Compare codes with Anna.')).toBeVisible();
  const [codeA, codeB] = [await ownCode(a.p), await ownCode(b.p)];
  expect(codeA).toMatch(CODE);
  expect(codeB).toMatch(CODE);
  expect(codeA).not.toBe(codeB);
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
  for (const x of [a, b, c]) await x.ctx.close();
});

test('criterion 22: with consent the join page is offline until "Go online"; nothing connects before that click', async ({ browser }) => {
  const a = await newContext(browser);
  const b = await newContext(browser);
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
  await a.ctx.close();
  await b.ctx.close();
});

test('state 5.10: a link that is no invite shows "Invite not valid" and nothing connects; the same in German', async ({ browser }) => {
  for (const [locale, title, button] of [['en-US', 'Invite not valid', 'Open the game'], ['de-DE', 'Einladung ungültig', 'Zum Spiel']] as const) {
    const x = await newContext(browser, locale);
    await x.p.goto(`${APP}join/#i=v1.tooshort`);
    await expect(x.p.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(x.p.getByRole('button', { name: button })).toBeVisible();
    await x.p.waitForTimeout(1_500);
    expect(x.net.service).toEqual([]);
    expect(await counts(x.p)).toEqual({ ws: 0, pc: 0 });
    await x.ctx.close();
  }
});

// ---- criteria 58 and 69 for the screens of slice 2 that need no second person
const SCOPE = 'main.ml-ol-page, [role="dialog"], .ml-ol-chip';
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
  await consentAndGoOnline(p, l.turnOn, l.online);
  await visit('lobby, no contacts');
  await p.getByRole('button', { name: l.invite, exact: true }).click();
  await expect(p.getByRole('textbox', { name: l.nameLabel })).toBeVisible();
  await visit('invite, name');
  await p.getByRole('textbox', { name: l.nameLabel }).fill('Anna');
  await p.getByRole('button', { name: l.create }).click();
  await expect(p.locator('.ml-ol-qr svg[role="img"]')).toBeVisible({ timeout: 90_000 });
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
