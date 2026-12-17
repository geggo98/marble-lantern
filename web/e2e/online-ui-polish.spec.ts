// Browser tests of slice 6, "Polish" (UI spec docs/plans/2026-12-15-online-ui.spec.md: criteria 54 and 55, with 16, 17, 58, 59 and 69 for the strip states that only a connection can show).
// The page is the real app (the build of online-global-setup.ts under the base path `/app/`) against the real local signalling service. What the real service cannot be made to do from a browser,
// the test does at the socket of the page: `page.routeWebSocket` hands the page's WebSocket to the test, which connects it to the real service and passes every frame through.
//   - "The connect delay rises under load" (D10): the real service picks its delay from its load (3,000 ms to 60,000 ms, `connectDelayMs` in signal/src/limits.ts, tested in signal/test/pure/limits-d9-d12.test.ts).
//     One browser cannot raise that load, so the test rewrites the field `wait` of the real `hello` and the client then waits as long as the service would have told it to.
//   - Close codes 4000 and 4002 to 4005: the real service sends them after a day of traffic, 30 minutes of silence, 1 MB of frames, a second connection of the installation or an early billed frame; the test closes
//     the page's socket with that code, so that the client reads a real close frame. The service's own choice of a code is tested in signal/test.
// Expected values: the criteria, the gallery states 3.1 to 3.4, 10.1, 10.2 and 10.5, ADR 0007 W-WAIT and W-ENDED, owner decisions D10 and D11; nothing is computed from the code under test.
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page, WebSocketRoute } from '@playwright/test';
import { expectNoRegisteredViolations, guard } from './csp-guard.ts';
import { line, scan } from './a11y-scan.ts';
import { instrument } from './online-instrument.ts';
import { freshService } from './online-service.ts';

freshService('test'); // one service per test: the service caps the live offers of one IP pseudonym, and every browser of a run is 127.0.0.1 (online-service.ts)

const APP = '/app/';
type Theme = 'light' | 'dark';

/** What the page's socket meets on its n-th attempt: the real service (with a changed delay, if asked), or a refusal with a close code before any `hello`. */
type Plan = { kind: 'service'; wait?: number } | { kind: 'refuse'; code: number };
class Wire {
  attempts = 0;
  readonly conns: WebSocketRoute[] = [];
  plan: Plan = { kind: 'service' };
}
/** Routes the sockets of the page to the real service through the test. */
async function wire(p: Page, first: Plan = { kind: 'service' }): Promise<Wire> {
  const w = new Wire();
  w.plan = first;
  await p.routeWebSocket(/\/v2\/ws$/, (ws) => {
    w.attempts++;
    const plan = w.plan;
    if (plan.kind === 'refuse') {
      void ws.close({ code: plan.code });
      return;
    }
    w.conns.push(ws);
    const server = ws.connectToServer();
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => {
      if (plan.wait !== undefined && typeof m === 'string') {
        const msg = JSON.parse(m) as { t?: string; wait?: number };
        if (msg.t === 'hello') return ws.send(JSON.stringify({ ...msg, wait: plan.wait }));
      }
      ws.send(m);
    });
  });
  return w;
}

async function newContext(browser: Browser, locale = 'en-US'): Promise<BrowserContext> {
  const ctx = await browser.newContext({ locale });
  await ctx.addInitScript(instrument);
  guard(ctx);
  return ctx;
}
const wsCount = (p: Page): Promise<number> => p.evaluate(() => (window as unknown as { __wsCount: number }).__wsCount);
const chip = (p: Page) => p.locator('.ml-ol-chip');
const dialog = (p: Page) => p.getByRole('dialog');
const strip = (p: Page) => p.locator('.ml-ol-conn');
const title = (p: Page) => p.locator('.ml-ol-conn__title');
const detail = (p: Page) => p.locator('.ml-ol-conn__detail');
const stripButtons = (p: Page) => p.locator('.ml-ol-conn__act button');
const announcer = (p: Page) => p.locator('[role="status"]');

/** Layer 1 and its answer: the consent and the activation click of this page load. The address opens the tab, so the start dialog of a first visit does not cover it. */
async function consent(p: Page, turnOn = 'Turn on online mode'): Promise<void> {
  await p.goto(`${APP}#/online`);
  await expect(dialog(p)).toBeVisible();
  await dialog(p).getByRole('button', { name: turnOn, exact: true }).click();
  await expect(title(p)).toBeVisible();
}
const ONLINE = 'You are online';

test.afterEach(() => expectNoRegisteredViolations());

// ---- criterion 54 (D10): the waiting step is a fixed element of every connect; it rises with the delay that the service names
test.describe('criterion 54 (D10): the waiting step of the strip', () => {
  const cases = [
    { name: 'the real service at its minimum load: 3 s, drawn without dashes (state 3.1), then online (state 3.3)', wait: undefined, busy: false, max: 3 },
    { name: 'a delay of 4 s, one second above the usual wait, is drawn in dashes (state 3.2): the OFF point of the dashed ring', wait: 4000, busy: true, max: 4 },
    { name: 'the longest delay of 60 s is drawn in dashes with 60 seconds on the ring (state 10.2)', wait: 60_000, busy: true, max: 60 },
  ] as const;
  for (const c of cases) {
    test(c.name, async ({ browser }) => {
      const ctx = await newContext(browser);
      const p = await ctx.newPage();
      await wire(p, { kind: 'service', ...(c.wait === undefined ? {} : { wait: c.wait }) });
      await consent(p);
      await expect(strip(p)).toHaveAttribute('data-state', 'wait', { timeout: 30_000 });
      // one snapshot of the strip: a polling assertion on a missing attribute would pass as soon as the wait is over
      const snap = await strip(p).evaluate((el) => ({ state: el.getAttribute('data-state'), busy: el.hasAttribute('data-busy'), title: el.querySelector('.ml-ol-conn__title')!.textContent, ring: Number(el.querySelector('.ml-ol-ring__num')!.textContent) }));
      expect(snap.state).toBe('wait');
      expect(snap.busy, `a wait of ${c.max} s is ${c.busy ? '' : 'not '}drawn in dashes`).toBe(c.busy);
      expect(snap.title).toBe('Connecting');
      expect(snap.ring).toBeGreaterThan(c.max - 3); // the ring starts at the delay (a second or two may have passed)
      expect(snap.ring).toBeLessThanOrEqual(c.max);
      await expect(p.locator('.ml-ol-progress')).toHaveAttribute('max', String(c.max));
      await expect(detail(p)).toContainText(/Please wait \d+ seconds?\./);
      // plain text, never in a live region (design rule 3), and the announcer says the starting value once
      expect(await p.locator('.ml-ol-ring__num, .ml-ol-conn__detail').evaluateAll((els) => els.map((e) => e.closest('[role="status"], [role="alert"], [aria-live]') !== null))).toEqual([false, false]);
      await expect(announcer(p)).toHaveCount(1);
      await expect(announcer(p)).toHaveText(`Connecting. Please wait ${c.max} seconds.`);
      // D11: "Go offline" stands in every activated state, also while the app waits
      await expect(stripButtons(p)).toHaveText(['Go offline']);
      if (c.wait === undefined) {
        await expect(title(p)).toHaveText(ONLINE, { timeout: 30_000 });
        await expect(announcer(p)).toHaveText('You are online. Your contacts can see that you are online.');
      } else {
        await expect.poll(async () => Number(await p.locator('.ml-ol-ring__num').innerText()), { timeout: 10_000 }).toBeLessThan(c.max - 1); // the seconds run down
        await expect(announcer(p)).toHaveText(`Connecting. Please wait ${c.max} seconds.`); // and the announcer did not say them
        await expect(chip(p)).toHaveText('Connecting');
        await stripButtons(p).first().click();
        await expect(title(p)).toHaveText('You are offline');
        expect(await p.evaluate(() => (window as unknown as { __sockets: WebSocket[] }).__sockets.filter((s) => s.readyState < 2).length)).toBe(0);
      }
      await ctx.close();
    });
  }
});

// ---- criterion 55 (D11): every close code shows its line, and "Reconnect" connects at once
test.describe('criterion 55 (D11): the close codes of the service, and "Reconnect"', () => {
  const ended = [
    { code: 4002, state: 'delay', detail: 'The server ended the connection because the app did not wait. This is a fault of the app.' },
    { code: 4003, state: 'traffic', detail: 'The server ended the connection because the app sent more data than a game needs.' },
    { code: 4004, state: 'idle', detail: 'You were disconnected after 30 minutes without activity.' },
    { code: 4005, state: 'relay-limit', detail: /^The game reached the time or data limit of the Cloudflare server\. These limits start again at \d\d:\d\d at the latest; before then, a new game through this server can fail\.$/ },
  ] as const;
  for (const c of ended) {
    test(`close ${c.code} shows "Not connected" with its line and "Reconnect"; a tap connects within a second`, async ({ browser }) => {
      const ctx = await newContext(browser);
      const p = await ctx.newPage();
      const w = await wire(p);
      await consent(p);
      await expect(title(p)).toHaveText(ONLINE, { timeout: 30_000 });
      await w.conns.at(-1)!.close({ code: c.code });
      await expect(strip(p)).toHaveAttribute('data-state', c.state);
      await expect(title(p)).toHaveText('Not connected');
      if (typeof c.detail === 'string') await expect(detail(p)).toHaveText(c.detail);
      else await expect(detail(p)).toHaveText(c.detail);
      await expect(stripButtons(p)).toHaveText(['Reconnect', 'Go offline']);
      await expect(chip(p)).toHaveText('Not connected');
      await expect(announcer(p)).toContainText('Not connected.');
      // no automatic retry for a code that ends the connection: the service said so (4002, 4003, 4005), or the tab has nothing to say (4004)
      const before = await wsCount(p);
      await p.waitForTimeout(2_500);
      expect(await wsCount(p)).toBe(before);
      const ms = await p.evaluate(async (n) => {
        const w = window as unknown as { __wsCount: number };
        const t0 = performance.now();
        document.querySelector<HTMLButtonElement>('.ml-ol-conn__act .ml-btn--primary')!.click();
        while (w.__wsCount === n && performance.now() - t0 < 3_000) await new Promise((r) => setTimeout(r, 10)); // a tap that connects nothing ends here, as 3000 ms
        return performance.now() - t0;
      }, before);
      test.info().annotations.push({ type: `ms from the tap on "Reconnect" until the new socket (close ${c.code})`, description: String(Math.round(ms)) });
      expect(ms).toBeLessThanOrEqual(1_000);
      await expect(title(p)).toHaveText(ONLINE, { timeout: 30_000 });
      await expect(chip(p)).toHaveText('Online');
      await ctx.close();
    });
  }

  test('close 4000 shows "Online somewhere else" with "Connect this tab"; a tap takes the connection back', async ({ browser }) => {
    const ctx = await newContext(browser);
    const p = await ctx.newPage();
    const w = await wire(p);
    await consent(p);
    await expect(title(p)).toHaveText(ONLINE, { timeout: 30_000 });
    await w.conns.at(-1)!.close({ code: 4000 });
    await expect(strip(p)).toHaveAttribute('data-state', 'replaced');
    await expect(title(p)).toHaveText('Online somewhere else');
    await expect(detail(p)).toHaveText('Another device or browser uses the same online identity and took over the connection. This tab is not connected.');
    await expect(stripButtons(p)).toHaveText(['Connect this tab', 'Go offline']);
    await expect(chip(p)).toHaveText('Not connected');
    const before = await wsCount(p);
    await p.waitForTimeout(2_500);
    expect(await wsCount(p)).toBe(before); // the tab does not take the connection back by itself
    await stripButtons(p).first().click();
    await expect(title(p)).toHaveText(ONLINE, { timeout: 30_000 });
    expect(await wsCount(p)).toBeGreaterThan(before);
    await ctx.close();
  });

  test('close 4001 (nothing held the connection open) is no ending: the strip says "Connecting" as the spec asks for a tab without a socket, never "Not connected", and a need wakes the tab', async ({ browser }) => {
    // Oracle: UI spec, flow 3, the note under table 3.1 to 3.5 (`connection.kind === \'idle\'`: "the strip shows the title Connecting without seconds"); transport spec, "Close codes and reconnect" (4001: the client
    // goes dormant, and connects again only when a need arises); D11 ("Reconnect" is for a tab that is online but not connected, which a dormant tab has no reason to be).
    const ctx = await newContext(browser);
    const p = await ctx.newPage();
    const w = await wire(p);
    await consent(p);
    await expect(title(p)).toHaveText(ONLINE, { timeout: 30_000 });
    const before = await wsCount(p);
    await w.conns.at(-1)!.close({ code: 4001 });
    await expect(strip(p)).toHaveAttribute('data-state', 'connecting');
    await expect(title(p)).toHaveText('Connecting');
    await expect(detail(p)).toHaveCount(0); // no seconds, no line
    await expect(stripButtons(p)).toHaveText(['Go offline']);
    await expect(chip(p)).toHaveText('Connecting');
    await p.waitForTimeout(3_000);
    expect(await wsCount(p)).toBe(before); // dormant: nothing connects by itself
    // a need that arises wakes it: an invite needs the mailbox of the service
    await p.getByRole('button', { name: 'Invite a contact' }).click();
    await p.getByRole('textbox', { name: 'Name for this contact' }).fill('Anna');
    await p.getByRole('button', { name: 'Create invite' }).click();
    await expect.poll(() => wsCount(p), { timeout: 30_000 }).toBeGreaterThan(before);
    await ctx.close();
  });

  test('a lost connection counts to the next try (state 3.4); a tap on "Reconnect" during a wait of at least 4 s connects after about 1 s', async ({ browser }) => {
    const ctx = await newContext(browser);
    const p = await ctx.newPage();
    const w = await wire(p);
    await consent(p);
    await expect(title(p)).toHaveText(ONLINE, { timeout: 30_000 });
    w.plan = { kind: 'refuse', code: 1011 }; // every further attempt fails at once: the waits grow 1, 2, 4, 8 s
    await w.conns.at(-1)!.close({ code: 1011 });
    await expect.poll(() => w.attempts, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
    await expect(strip(p)).toHaveAttribute('data-state', 'lost');
    await expect(title(p)).toHaveText('Connection lost');
    const left = Number(/in (\d+) seconds?\./.exec(await detail(p).innerText())![1]);
    expect(left).toBeGreaterThanOrEqual(4); // the fourth wait is 8 s (6.4 to 9.6 with the jitter), a second or two of it may have passed
    await expect(stripButtons(p)).toHaveText(['Reconnect', 'Go offline']);
    await expect(chip(p)).toHaveText('Not connected');
    w.plan = { kind: 'service' };
    const attempts = w.attempts;
    const ms = await p.evaluate(async () => {
      const w = window as unknown as { __wsCount: number };
      const n = w.__wsCount;
      const t0 = performance.now();
      document.querySelector<HTMLButtonElement>('.ml-ol-conn__act .ml-btn--primary')!.click();
      while (w.__wsCount === n && performance.now() - t0 < 3_000) await new Promise((r) => setTimeout(r, 10)); // a tap that connects nothing ends here, as 3000 ms
      return performance.now() - t0;
    });
    test.info().annotations.push({ type: `ms from the tap on "Reconnect" in a wait of ${left} s until the new socket`, description: String(Math.round(ms)) });
    expect(ms).toBeLessThanOrEqual(1_250); // the wait shortens to 1 s (transport spec, "Close codes and reconnect"); 250 ms for the poll and the timer
    expect(ms).toBeLessThan((left - 1) * 1000);
    await expect(title(p)).toHaveText(ONLINE, { timeout: 30_000 });
    expect(w.attempts).toBe(attempts + 1);
    await ctx.close();
  });
});

// ---- state 10.1: ten attempts without a hello end in "unreachable"; only "Reconnect" starts a new series (transport spec, "Close codes and reconnect"; criterion 50 of P3)
test('state 10.1: after ten attempts without a hello the strip says "The app could not reach the server." and waits for "Reconnect", which starts a new series', async ({ browser }) => {
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  const w = await wire(p);
  await consent(p);
  await expect(title(p)).toHaveText(ONLINE, { timeout: 30_000 });
  await p.clock.install(); // the backoff of the client (1, 2, 4 ... 60 s) runs on the page's clock: the test lets it pass by hand
  w.plan = { kind: 'refuse', code: 1011 };
  await w.conns.at(-1)!.close({ code: 1011 });
  const attempts0 = w.attempts;
  for (let round = 0; round < 12 && (await strip(p).getAttribute('data-state')) !== 'unreachable'; round++) {
    await p.clock.runFor(65_000); // longer than the longest wait: the next attempt starts
    await expect.poll(() => w.attempts, { timeout: 5_000 }).toBeGreaterThan(attempts0 + round);
    await p.waitForTimeout(100);
  }
  await expect(strip(p)).toHaveAttribute('data-state', 'unreachable');
  expect(w.attempts - attempts0).toBe(10); // ten attempts without a hello, no more
  await expect(title(p)).toHaveText('Not connected');
  await expect(detail(p)).toHaveText('The app could not reach the server.');
  await expect(stripButtons(p)).toHaveText(['Reconnect', 'Go offline']);
  await expect(chip(p)).toHaveText('Not connected');
  await p.clock.runFor(300_000);
  await p.waitForTimeout(300);
  expect(w.attempts - attempts0).toBe(10); // it never leaves "unreachable" by itself
  w.plan = { kind: 'service' };
  await p.clock.resume();
  await p.locator('.ml-ol-conn__act .ml-btn--primary').click();
  await expect(title(p)).toHaveText(ONLINE, { timeout: 40_000 });
  await ctx.close();
});

// ---- criteria 16, 58, 59 and 69 for the strip states that a connection shows: wait, online, ended (four causes), replaced, lost; in both languages and themes
type Lang = { locale: string; turnOn: string };
const LANGUAGES: Lang[] = [
  { locale: 'en-US', turnOn: 'Turn on online mode' },
  { locale: 'de-DE', turnOn: 'Online-Modus einschalten' },
];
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
const overflowing = (p: Page): Promise<string[]> =>
  p.evaluate((scope) => {
    const out: string[] = [];
    const de = document.documentElement;
    if (de.scrollWidth > de.clientWidth) out.push(`the page scrolls sideways: ${de.scrollWidth} > ${de.clientWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>(scope)) if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.tagName.toLowerCase()}.${el.className}: ${el.scrollWidth} > ${el.clientWidth}`);
    return out;
  }, SCOPE);
const smallControls = (p: Page): Promise<string[]> =>
  p.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('.ml-ol-conn button, .ml-ol-chip')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      if (el.tagName === 'BUTTON' && (r.width < 43.5 || r.height < 43.5)) out.push(`button "${(el.textContent ?? '').trim()}" is ${Math.round(r.width)} by ${Math.round(r.height)} px`);
    }
    return out;
  });

for (const lang of LANGUAGES) {
  for (const theme of ['light', 'dark'] as const) {
    test(`criteria 16, 58, 59 and 69 (${lang.locale}, ${theme}): every strip state of a connection fits 320 px at 200 % text, has 44 px buttons, runs no animation under reduced motion, passes the accessibility scan, and offers "Go offline"`, async ({ browser }) => {
      const ctx = await newContext(browser, lang.locale);
      await ctx.addInitScript((t: Theme) => localStorage.setItem('ml.theme', t), theme);
      const p = await ctx.newPage();
      await p.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await p.setViewportSize({ width: 320, height: 640 });
      const w = await wire(p, { kind: 'service', wait: 60_000 });
      const bad: string[] = [];
      const seen: string[] = [];
      const visit = async (screen: string, state: string, expectButtons: number): Promise<void> => {
        seen.push(screen);
        await expect(strip(p)).toHaveAttribute('data-state', state);
        await applyZoomAndSpacing(p);
        for (const o of await overflowing(p)) bad.push(`${screen}: ${o}`);
        for (const c of await smallControls(p)) bad.push(`${screen}: ${c}`);
        const running = await p.evaluate(() => document.getAnimations().map((a) => `${a.constructor.name} ${(a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? ''}`));
        if (running.length > 0) bad.push(`${screen}: animations run under reduced motion: ${running.join(', ')}`);
        if ((await stripButtons(p).count()) !== expectButtons) bad.push(`${screen}: ${await stripButtons(p).count()} buttons, expected ${expectButtons}`);
        const r = await scan(p, screen);
        for (const f of r.failing) bad.push(line(f));
        expect(r.rulesRun, `${screen}: axe ran no rule`).toBeGreaterThan(10);
        if (!(await detail(p).first().innerText().catch(() => '')).trim() && state !== 'connecting') bad.push(`${screen}: the strip says nothing`);
      };
      await p.goto(`${APP}#/online`);
      await expect(dialog(p)).toBeVisible();
      // control: the probe for running animations sees one (else "none runs" below would prove nothing)
      expect(await p.evaluate(() => { const a = document.body.animate([{ opacity: 1 }, { opacity: 0.9 }], { duration: 60_000 }); const n = document.getAnimations().length; a.cancel(); return n; })).toBeGreaterThan(0);
      await dialog(p).getByRole('button', { name: lang.turnOn, exact: true }).click();
      await visit('wait, 60 s (10.2)', 'wait', 1);
      w.plan = { kind: 'service' };
      await stripButtons(p).first().click(); // "Go offline"
      await expect(strip(p)).toHaveAttribute('data-state', 'offline');
      await visit('offline (1.2)', 'offline', 1);
      await stripButtons(p).first().click(); // "Go online"
      await expect(strip(p)).toHaveAttribute('data-state', 'online', { timeout: 40_000 });
      await visit('online (3.3)', 'online', 1);
      for (const [code, state, screen] of [[4003, 'traffic', 'ended: traffic'], [4004, 'idle', 'ended: idle'], [4002, 'delay', 'ended: delay'], [4005, 'relay-limit', 'ended: relay limit']] as const) {
        await w.conns.at(-1)!.close({ code });
        await visit(screen, state, 2);
        await p.locator('.ml-ol-conn__act .ml-btn--primary').click(); // "Reconnect"
        await expect(strip(p)).toHaveAttribute('data-state', 'online', { timeout: 40_000 });
      }
      await w.conns.at(-1)!.close({ code: 4000 });
      await visit('replaced (10.5)', 'replaced', 2);
      await p.locator('.ml-ol-conn__act .ml-btn--primary').click(); // "Connect this tab"
      await expect(strip(p)).toHaveAttribute('data-state', 'online', { timeout: 40_000 });
      w.plan = { kind: 'refuse', code: 1008 }; // the service asks for a pause: a wait of 60 s that stays long enough to be read
      await w.conns.at(-1)!.close({ code: 1008 });
      await visit('lost (3.4)', 'lost', 2);
      expect(seen).toHaveLength(9);
      expect(bad, bad.join('\n')).toEqual([]);
      await ctx.close();
    });
  }
}
