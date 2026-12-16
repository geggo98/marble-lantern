// Browser tests of the challenge screens of slice 3 (UI spec docs/plans/2026-12-15-online-ui.spec.md: flow 7; criteria 28, 30, 32 and, for the screens of this slice, 14, 58 and 69).
// The page is the real app under the policy of the online build, served against the real local signalling service (see online-ui.spec.ts). Two browser contexts play the two people: A challenges,
// B answers. They pair through the screens first (as online-ui-contacts.spec.ts does), then A challenges B: the first challenge is declined, the second is accepted and the game starts.
// Expected values: the criteria, the game spec's draft texts and the gallery; nothing is computed from the code under test.
// Not covered here: "one move each" of criterion 32. The board of an online game belongs to slice 4 (the board's moves go to `playLocal` through its slots); the moves over the real service are
// covered by the integration tests of `web/src/online/game/` (`vitest.integration.config.ts`).
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { guard, expectNoRegisteredViolations } from './csp-guard.ts';
import { instrument } from './online-instrument.ts';
import { SIGNAL_PORT } from './online-ports.ts';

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
async function newContext(browser: Browser, reducedMotion: 'reduce' | 'no-preference' = 'no-preference'): Promise<{ ctx: BrowserContext; net: NetLog; p: Page }> {
  const ctx = await browser.newContext({ locale: 'en-US' });
  await ctx.addInitScript(instrument);
  await ctx.addInitScript(() => localStorage.setItem('ml.theme', 'light'));
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void ((window as unknown as { __copied: string }).__copied = t) } });
  });
  guard(ctx);
  const net = new NetLog(ctx);
  const p = await ctx.newPage();
  await p.emulateMedia({ colorScheme: 'light', reducedMotion });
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
      const wide = [...el.querySelectorAll<HTMLElement>('*')].filter((c) => c.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).slice(0, 4).map((c) => `${c.tagName.toLowerCase()}.${c.className instanceof SVGAnimatedString ? '' : c.className}`);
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

test('criteria 28, 30, 32, 58, 69: two people pair, A challenges B, B declines; A challenges again, B sees the notice on another page, answers from the lobby; the game starts', async ({ browser }) => {
  test.setTimeout(420_000);
  const a = await newContext(browser, 'reduce'); // reduced motion for the whole run (criterion 69); A is also a phone (criterion 58)
  const b = await newContext(browser);
  await a.p.setViewportSize({ width: 320, height: 640 });
  const bad: string[] = [];

  // ---- the two pair through the screens (criterion 25 does this in full; here it is the way to two contacts)
  await a.p.goto(`${APP}#/online`);
  await dialog(a.p).getByRole('button', { name: 'Turn on online mode', exact: true }).click();
  await expect(a.p.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 90_000 });
  await a.p.getByRole('button', { name: 'Invite a contact' }).click();
  await a.p.getByRole('textbox', { name: 'Name for this contact' }).fill('Anna');
  await a.p.getByRole('button', { name: 'Create invite' }).click();
  await expect(a.p.getByRole('button', { name: 'Copy link' })).toBeVisible({ timeout: 90_000 });
  await a.p.getByRole('button', { name: 'Copy link' }).click();
  const link = await a.p.evaluate(() => (window as unknown as { __copied: string }).__copied);
  await b.p.goto(link);
  await b.p.getByRole('textbox', { name: 'Name for the person who invited you' }).fill('Bea');
  await b.p.getByRole('button', { name: 'Continue' }).click();
  await dialog(b.p).getByRole('button', { name: 'Turn on online mode', exact: true }).click();
  await expect(a.p.getByRole('heading', { level: 1 })).toHaveText('Add Anna', { timeout: 60_000 });
  await expect(b.p.getByRole('heading', { level: 1 })).toHaveText('Add Bea', { timeout: 60_000 });
  const [codeA, codeB] = [await ownCode(a.p), await ownCode(b.p)];
  expect(codeA).toMatch(CODE);
  await typeCode(b.p, codeA);
  await expect(b.p.locator('main').getByText(/^Code correct\. Waiting for/)).toBeVisible({ timeout: 60_000 });
  await typeCode(a.p, codeB);
  await expect(a.p.getByText('Contact added.')).toBeVisible({ timeout: 60_000 });
  await expect(b.p.getByText('Contact added.')).toBeVisible({ timeout: 60_000 });
  await a.p.getByRole('button', { name: 'Back to the lobby' }).click();
  await b.p.getByRole('button', { name: 'Back to the lobby' }).click(); // the join page is its own page: the app starts offline (D8), so B goes online with a click
  await b.p.getByRole('button', { name: 'Go online' }).click();
  await expect(b.p.locator('.ml-ol-conn__title')).toHaveText('You are online', { timeout: 90_000 });
  // each sees the other online: only then "Challenge" is there (state 4.1)
  const challengeButton = a.p.getByRole('button', { name: 'Challenge Anna' });
  await expect(challengeButton).toBeVisible({ timeout: 90_000 });
  await expect(a.p.locator('li', { hasText: 'Anna' }).locator('.ml-ol-presence')).toHaveText('Online');

  // ---- the first challenge: W-IP with an unticked box (7.1); A waits (7.5); B's dialog (7.9) says first that the game is new, then declines
  await challengeButton.click();
  await expect(dialog(a.p)).toBeVisible();
  await expect(dialog(a.p).locator('h2')).toHaveText('Challenge Anna');
  await expect(dialog(a.p).locator('.ml-ol-kind')).toHaveText('New game');
  await expect(dialog(a.p)).toContainText('Your IP address in games with Anna');
  await expect(dialog(a.p).getByRole('checkbox', { name: 'Hide my IP address in games with Anna' })).not.toBeChecked();
  await checkScreen(a.p, 'challenge dialog (7.1)', bad);
  expect(await animations(a.p)).toEqual([]);
  await dialog(a.p).getByRole('button', { name: 'Send challenge' }).click();
  await expect(dialog(a.p)).toContainText(/You challenged Anna to a new game\. Waiting for the answer\. The challenge ends in \d+ seconds\./, { timeout: 60_000 });
  const waitingText = dialog(a.p).locator('p', { hasText: 'You challenged Anna' });
  expect(await waitingText.evaluate((el) => el.closest('[role="status"], [role="alert"], [aria-live]') === null)).toBe(true); // criterion 29: the seconds are no live region
  await checkScreen(a.p, 'challenge waiting (7.5)', bad);
  expect(await animations(a.p)).toEqual([]); // criterion 69: the spinner stands still
  await expect(dialog(b.p).locator('h2')).toHaveText('Bea challenges you', { timeout: 60_000 });
  const body = await dialog(b.p).locator('.ml-ol-sheet__body').evaluate((el) => [...el.children].map((c) => c.className));
  expect(body.findIndex((c) => c.includes('ml-ol-kind--new'))).toBeLessThan(body.findIndex((c) => c.includes('ml-ol-facts'))); // criterion 27: the kind first
  await expect(dialog(b.p)).toContainText('Bea challenges you to a new game.');
  await expect(dialog(b.p)).toContainText('Your IP address in games with Bea');
  await expect(dialog(b.p).getByRole('button', { name: 'Accept' })).toBeVisible();
  await dialog(b.p).getByRole('button', { name: 'Decline' }).click();
  await expect(dialog(a.p).locator('.ml-ol-msg')).toHaveText('Anna declined.', { timeout: 60_000 });
  await checkScreen(a.p, 'declined (7.6)', bad);
  await dialog(a.p).getByRole('button', { name: 'Back to the lobby' }).click();
  await expect(dialog(a.p)).toBeHidden();

  // ---- the second challenge: A's first choice was stored (criterion 28: one line, no notice); B is on "Online privacy": the notice stands over the page and moves nothing (criterion 30)
  await b.p.goto(`${APP}#/online/privacy`);
  await expect(b.p.getByRole('heading', { level: 1 })).toBeVisible();
  const before = await b.p.getByRole('heading', { level: 1 }).boundingBox();
  // game spec, rule 3: a newer CHALLENGE of the same contact is taken at most once in 10,000 ms; the app drops one that comes sooner
  await b.p.waitForTimeout(10_500);
  await challengeButton.click();
  await expect(dialog(a.p).locator('.ml-ol-line')).toContainText('Direct: Anna sees your IP address');
  await expect(dialog(a.p).getByRole('checkbox')).toHaveCount(0);
  await dialog(a.p).getByRole('button', { name: 'Send challenge' }).click();
  const notice = b.p.locator('.ml-ol-toast');
  await expect(notice).toBeVisible({ timeout: 90_000 });
  await expect(notice).toContainText('Bea challenges you to a new game.');
  await expect(notice).toContainText('Your game against the engine stays as it is.');
  expect(await b.p.getByRole('heading', { level: 1 }).boundingBox()).toEqual(before); // nothing moved
  await expect(b.p.getByRole('dialog')).toHaveCount(0); // non-modal
  await checkScreen(b.p, 'notice (7.10)', bad);
  await notice.getByRole('button', { name: 'Show' }).click();
  await expect(dialog(b.p).locator('h2')).toHaveText('Bea challenges you');
  expect(b.p.url()).toMatch(/#\/online$/);
  await expect(dialog(b.p).locator('.ml-ol-ip')).toBeVisible(); // B has stored no choice for Bea yet (it declined): W-IP shows, and accepting stores it
  await dialog(b.p).getByRole('button', { name: 'Accept' }).click();

  // ---- the game starts: the steps (7.11) show on A, then the dialogs go; both devices stored the game
  await expect.poll(async () => (await gamesStored(a.p)) + (await gamesStored(b.p)), { timeout: 120_000 }).toBeGreaterThanOrEqual(2);
  await expect(dialog(a.p)).toHaveCount(0, { timeout: 120_000 });
  await expect(dialog(b.p)).toHaveCount(0, { timeout: 120_000 });
  expect(bad, bad.join('\n')).toEqual([]);
  await a.ctx.close();
  await b.ctx.close();
});
