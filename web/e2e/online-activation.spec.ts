// Browser tests of the activation of the online mode (docs/plans/2026-12-08-online-transport.spec.md, "Activation per page load and per tab", criteria 39, 40, 45, 52, 54
// and 55; owner decision D8 of 2026-12-08): offline is the default at every page load, only a click on "Go online" connects, a reload returns to offline, a second tab
// follows the first tab's connection, and "take over" is an explicit action.
//
// The page is `e2e/harness/app.html`, a stand-in for the app shell of phase P6 that uses the real consent gate and the real transport. What the pages do with the network
// comes from the init script `online-instrument.ts` (constructor counts, sockets, frames sent); what reaches the service is also seen from outside, by the browser context's
// request log and the `websocket` events of Playwright. Waits of 30 s are the spec's own.
//
// Expected values: the spec criteria named in each test and ADR 0007 ("What the app never does", items 1 and 13); nothing is computed from the code under test.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { ActivationHarness } from './harness/app.ts';
import { CspGuard, expectNoRegisteredViolations, guard } from './csp-guard.ts';
import { instrument } from './online-instrument.ts';
import { mailboxWindow, usedMailbox } from './online-mailbox-window.ts';
import { SIGNAL_PORT } from './online-ports.ts';
import { freshService } from './online-service.ts';

freshService('test'); // one service per test: the service caps the live offers of one IP pseudonym, and every browser of a run is 127.0.0.1 (online-service.ts)

const APP = '/e2e/harness/app.html';
const WATCH_MS = 30_000; // the spec's "for 30 s"

/** What a context sent to the service, seen from outside the pages: HTTP requests and WebSocket connections to the service's port. */
class NetLog {
  readonly requests: string[] = [];
  readonly sockets: string[] = [];
  constructor(ctx: BrowserContext) {
    const isService = (url: string): boolean => new URL(url).port === String(SIGNAL_PORT);
    ctx.on('request', (r) => {
      if (isService(r.url())) this.requests.push(r.url());
    });
    const watchPage = (p: Page): void => {
      p.on('websocket', (ws) => {
        if (isService(ws.url())) this.sockets.push(ws.url());
      });
    };
    ctx.on('page', watchPage);
    for (const p of ctx.pages()) watchPage(p);
  }
  get total(): number {
    return this.requests.length + this.sockets.length;
  }
}

type Counts = { ws: number; pc: number };
const counts = (p: Page): Promise<Counts> =>
  p.evaluate(() => ({ ws: (window as unknown as { __wsCount: number }).__wsCount, pc: (window as unknown as { __pcCount: number }).__pcCount }));
const sentFrames = (p: Page, t: string): Promise<number> => p.evaluate((type) => (window as unknown as { __sent: { t: string }[] }).__sent.filter((f) => f.t === type).length, t);
const stealRequests = (p: Page): Promise<number> => p.evaluate(() => (window as unknown as { __locks: { steal: boolean }[] }).__locks.filter((l) => l.steal).length);
const openSockets = (p: Page): Promise<number> => p.evaluate(() => (window as unknown as { __sockets: WebSocket[] }).__sockets.filter((s) => s.readyState < 2).length);
type Remote = { [K in keyof ActivationHarness]: ActivationHarness[K] extends (...a: infer P) => infer R ? (...a: P) => Promise<Awaited<R>> : never };
const remote = (page: Page): Remote =>
  new Proxy({} as Remote, {
    get: (_t, name: string) => (...args: unknown[]) => page.evaluate(([n, a]) => (window as unknown as { A: Record<string, (...x: unknown[]) => unknown> }).A[n]!(...a), [name, args] as const),
  });
/** What the browser itself fires when a user comes back to a tab: none of it may connect (rule 2 of "Activation per page load and per tab"). */
const wakeUp = (p: Page): Promise<void> =>
  p.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
  });

async function newContext(browser: import('@playwright/test').Browser): Promise<{ ctx: BrowserContext; net: NetLog }> {
  const ctx = await browser.newContext();
  await ctx.addInitScript(instrument);
  guard(ctx); // the harness pages carry the online policy (e2e/harness/vite.config.ts): a violation fails the test in afterEach
  return { ctx, net: new NetLog(ctx) };
}
/** The consent of an earlier page load: the first page gives it, then the page is loaded again, as a user would on the next visit. */
async function consentThenFreshLoad(ctx: BrowserContext, query = ''): Promise<Page> {
  const first = await ctx.newPage();
  await first.goto(APP);
  await remote(first).giveConsent();
  await first.close();
  const p = await ctx.newPage();
  await p.goto(APP + query);
  return p;
}
async function expectOfflineFor(pages: Page[], net: NetLog, ms: number, mark: number): Promise<void> {
  const step = 5_000;
  for (let waited = 0; waited < ms; waited += step) {
    for (const p of pages) await wakeUp(p);
    await pages[0]!.waitForTimeout(step);
  }
  for (const p of pages) {
    expect(await counts(p)).toEqual({ ws: 0, pc: 0 });
    expect(await remote(p).activation()).toEqual({ kind: 'offline-default', leaderGone: false });
  }
  expect(net.total).toBe(mark);
}

test.afterEach(() => expectNoRegisteredViolations());

// Negative control of the guard in the online suite (task of 2026-12-09). Expected values: the policy of the network build lets connect-src name the configured service
// only (ADR 0005, "Switching the backend"); CSP3: a script without a matching hash is not run. The guard is made here, not by `guard`, because it is meant to fire.
test('negative control (CSP): the harness page carries the online policy; another service and an inline script are blocked', async ({ browser }) => {
  const ctx = await browser.newContext();
  const g = new CspGuard(ctx);
  const p = await ctx.newPage();
  await p.goto(APP);
  const connect = await p.evaluate(() =>
    (document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '').split(';').map((d) => d.trim()).find((d) => d.startsWith('connect-src')),
  );
  expect(connect).toContain(`ws://127.0.0.1:${SIGNAL_PORT}`);
  expect(connect).not.toContain('example.invalid');
  await p.evaluate(() => {
    try {
      new WebSocket('wss://other-service.example.invalid/v2/ws');
    } catch {
      // blocked sockets may throw or fire an error event
    }
    const s = document.createElement('script');
    s.textContent = 'window.__injected = 1';
    document.head.appendChild(s);
  });
  await expect.poll(() => g.violations.filter((v) => v.source === 'event').map((v) => `${v.directive} ${v.blocked}`).sort()).toEqual([
    'connect-src wss://other-service.example.invalid/v2/ws',
    'script-src-elem inline',
  ]);
  expect(await p.evaluate(() => (window as unknown as { __injected?: number }).__injected)).toBeUndefined();
  expect(() => g.expectNone()).toThrow(/Content Security Policy violations/);
  await ctx.close();
});

test.describe('activation of the online mode, one browser context', () => {
  test('criterion 40, first part: a page without consent constructs no socket and no peer connection and sends no request; a click on "Go online" ends with consent-required', async ({ browser }) => {
    const { ctx, net } = await newContext(browser);
    const p = await ctx.newPage();
    await p.goto(APP);
    await wakeUp(p);
    await p.waitForTimeout(3_000);
    expect(await counts(p)).toEqual({ ws: 0, pc: 0 });
    await p.click('#go-online');
    await expect.poll(() => remote(p).lastResult()).toBe('consent-required');
    await p.waitForTimeout(3_000);
    expect(await counts(p)).toEqual({ ws: 0, pc: 0 });
    expect(await remote(p).activation()).toEqual({ kind: 'offline-default', leaderGone: false });
    expect(net.total).toBe(0);
    await ctx.close();
  });

  test('criterion 54 (D8): offline by default, an extra click goes online, a reload returns offline, a second tab opens offline, "Go offline" stays quiet for 30 s and only a new click connects', async ({ browser }) => {
    const { ctx, net } = await newContext(browser);
    const p1 = await consentThenFreshLoad(ctx); // a stored, current consent exists
    // (a) the page load alone connects nothing, also not after visibilitychange, focus and online
    await expectOfflineFor([p1], net, WATCH_MS, 0);
    // (b) one click: one WebSocket
    await p1.click('#go-online');
    await expect.poll(() => remote(p1).connection(), { timeout: 30_000 }).toBe('online');
    expect((await counts(p1)).ws).toBe(1);
    expect(net.sockets.length).toBe(1);
    // (c) and (d) in one wait: the first page is reloaded, a second page of the same context opens while the first one was online
    const before = net.total;
    const p2 = await ctx.newPage();
    await p2.goto(APP);
    await p1.reload();
    await expectOfflineFor([p1, p2], net, WATCH_MS, before);
    expect(await remote(p2).connection()).toBe('none');
    // (e) "Go offline": no request for 30 s, and only a new click connects
    await p1.click('#go-online');
    await expect.poll(() => remote(p1).connection(), { timeout: 30_000 }).toBe('online');
    await p1.click('#go-offline');
    await expect.poll(() => openSockets(p1), { timeout: 5_000 }).toBe(0);
    expect(await remote(p1).activation()).toEqual({ kind: 'offline-default', leaderGone: false });
    const afterLeave = net.total;
    const wsAfterLeave = (await counts(p1)).ws;
    for (let i = 0; i < 6; i++) {
      await wakeUp(p1);
      await p1.waitForTimeout(5_000);
    }
    expect(net.total).toBe(afterLeave);
    expect((await counts(p1)).ws).toBe(wsAfterLeave);
    await p1.click('#go-online');
    await expect.poll(() => remote(p1).connection(), { timeout: 30_000 }).toBe('online');
    expect((await counts(p1)).ws).toBe(wsAfterLeave + 1);
    await ctx.close();
  });

  test('criteria 39, 52 and 40 (tabs): a second tab opens no socket and reads the mailbox through the leader; no event takes the connection; only "take over" does; turning the mode off ends both tabs within 1 s', async ({ browser }) => {
    const { ctx, net } = await newContext(browser);
    const leader = await consentThenFreshLoad(ctx);
    await leader.click('#go-online');
    await expect.poll(() => remote(leader).connection(), { timeout: 30_000 }).toBe('online');
    const follower = await ctx.newPage();
    await follower.goto(APP);
    await follower.click('#go-online');
    await expect.poll(() => remote(follower).connection(), { timeout: 30_000 }).toBe('follower');
    expect(await remote(follower).activation()).toEqual({ kind: 'online' });
    // criterion 39: no WebSocket constructor in the follower, and its mailbox read succeeds through the leader
    expect((await counts(follower)).ws).toBe(0);
    const readsBefore = await sentFrames(leader, 'mailbox.get');
    expect(await remote(follower).readUnknownMailbox()).toBe('gone'); // the service's answer for a mailbox that does not exist
    expect(await sentFrames(leader, 'mailbox.get')).toBe(readsBefore + 1);
    expect((await counts(follower)).ws).toBe(0);
    // criterion 52: events and the leader's own messages take nothing; the follower makes no lock request with `steal`
    for (let i = 0; i < 3; i++) {
      await wakeUp(follower);
      await follower.waitForTimeout(1_000);
    }
    expect(await stealRequests(follower)).toBe(0);
    expect(await remote(follower).connection()).toBe('follower');
    expect(await openSockets(leader)).toBe(1);
    // only the call of takeOver() steals the lock
    await follower.click('#take-over');
    await expect.poll(() => remote(follower).connection(), { timeout: 10_000 }).toBe('online');
    expect(await stealRequests(follower)).toBe(1);
    expect((await counts(follower)).ws).toBe(1);
    await expect.poll(() => remote(leader).connection(), { timeout: 10_000 }).toBe('follower');
    expect(await remote(leader).activation()).toEqual({ kind: 'online' }); // still activated
    expect(await openSockets(leader)).toBe(0); // its socket is closed
    expect(await stealRequests(leader)).toBe(0);
    // criterion 40, every tab: the withdrawal ends the leader's socket and both tabs' activation within 1 s, and no request follows for 30 s
    const mark = net.total;
    const wsLeader = (await counts(leader)).ws;
    const wsFollower = (await counts(follower)).ws;
    await remote(follower).withdrawConsent();
    const t0 = Date.now();
    await expect
      .poll(async () => [await openSockets(follower), JSON.stringify(await remote(follower).activation()), JSON.stringify(await remote(leader).activation())], { timeout: 1_000, intervals: [25] })
      .toEqual([0, JSON.stringify({ kind: 'offline-default', leaderGone: false }), JSON.stringify({ kind: 'offline-default', leaderGone: false })]);
    test.info().annotations.push({ type: 'ms from the withdrawal until both tabs were offline and the socket closed', description: String(Date.now() - t0) });
    await follower.waitForTimeout(WATCH_MS);
    expect(net.total).toBe(mark);
    expect((await counts(leader)).ws).toBe(wsLeader);
    expect((await counts(follower)).ws).toBe(wsFollower);
    await ctx.close();
  });

  test('criterion 55: after the leader tab closes, the follower opens no socket for 30 s and shows that the leader is gone; a click on "Go online" connects it within 5 s', async ({ browser }) => {
    const { ctx, net } = await newContext(browser);
    const leader = await consentThenFreshLoad(ctx);
    await leader.click('#go-online');
    await expect.poll(() => remote(leader).connection(), { timeout: 30_000 }).toBe('online');
    const follower = await ctx.newPage();
    await follower.goto(APP);
    await follower.click('#go-online');
    await expect.poll(() => remote(follower).connection(), { timeout: 30_000 }).toBe('follower');
    await leader.close();
    // the instance of the follower ends with `leaderGone`, and nothing connects
    await expect.poll(async () => (await remote(follower).activation() as { kind: string }).kind, { timeout: 10_000 }).toBe('offline-default');
    expect(await remote(follower).leaderGone()).toBe(true); // the core's own mark; the gate's mark is the next test
    expect(await remote(follower).connection()).toBe('none');
    const mark = net.total;
    for (let i = 0; i < 6; i++) {
      await wakeUp(follower);
      await follower.waitForTimeout(5_000);
    }
    expect((await counts(follower)).ws).toBe(0);
    expect(net.total).toBe(mark);
    expect(await stealRequests(follower)).toBe(0);
    // a click connects it
    await follower.click('#go-online');
    const t0 = Date.now();
    await expect.poll(() => remote(follower).connection(), { timeout: 5_000 }).toBe('online');
    test.info().annotations.push({ type: 'ms from the click until online', description: String(Date.now() - t0) });
    expect((await counts(follower)).ws).toBe(1);
    await ctx.close();
  });

  test('criterion 55, gate level: the tab shows `leaderGone: true` in its activation state when the leader is gone', async ({ browser }) => {
    const { ctx } = await newContext(browser);
    const leader = await consentThenFreshLoad(ctx);
    await leader.click('#go-online');
    await expect.poll(() => remote(leader).connection(), { timeout: 30_000 }).toBe('online');
    const follower = await ctx.newPage();
    await follower.goto(APP);
    await follower.click('#go-online');
    await expect.poll(() => remote(follower).connection(), { timeout: 30_000 }).toBe('follower');
    await leader.close();
    await expect.poll(() => remote(follower).activation(), { timeout: 10_000 }).toEqual({ kind: 'offline-default', leaderGone: true });
    await ctx.close();
  });

  /** Two open invites are stored and the tab loads offline; returns the page before any click. */
  async function pageWithTwoOpenInvites(browser: import('@playwright/test').Browser, lobbyOnly: boolean): Promise<{ ctx: BrowserContext; net: NetLog; p: Page }> {
    const { ctx, net } = await newContext(browser);
    const p = await consentThenFreshLoad(ctx, '?pairing=1');
    await mailboxWindow(p); // the budget of the service is shared with every test before this one, in any file
    await p.click('#go-online');
    await expect.poll(() => remote(p).connection(), { timeout: 30_000 }).toBe('online');
    await remote(p).createInvite('Bea');
    await remote(p).createInvite('Cy');
    usedMailbox();
    expect(await remote(p).pendingPairings()).toBe(2);
    await p.click('#go-offline');
    await expect.poll(() => openSockets(p), { timeout: 5_000 }).toBe(0);
    if (lobbyOnly) await remote(p).setSettings({ lobbyOnly: true });
    await p.goto(APP + '?pairing=1'); // the next page load: two invites are stored, the tab is offline
    const mark = net.total;
    await expectOfflineFor([p], net, 10_000, mark); // before the activation nothing reaches the service
    expect(await sentFrames(p, 'mailbox.get')).toBe(0);
    return { ctx, net, p };
  }
  const frames = (p: Page): Promise<string[]> => p.evaluate(() => (window as unknown as { __sent: { t: string }[] }).__sent.map((f) => f.t));

  test('criterion 45 (activation reads): none before the click; after it every open invite is read, the reads do not repeat without a watched screen', async ({ browser }) => {
    const { ctx, p } = await pageWithTwoOpenInvites(browser, false);
    await p.click('#go-online');
    await expect.poll(() => sentFrames(p, 'mailbox.get'), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    await p.waitForTimeout(12_000); // more than two poll periods of 5 s: a poll would show now
    const t = await frames(p);
    test.info().annotations.push({ type: 'frames after the click, in order', description: t.join(' ') });
    const once = t.filter((x) => x === 'mailbox.get').length;
    await p.waitForTimeout(6_000);
    expect((await frames(p)).filter((x) => x === 'mailbox.get').length).toBe(once);
    expect((await counts(p)).ws).toBe(1);
    usedMailbox();
    await ctx.close();
  });

  test('criterion 45, exact count: one `mailbox.get` per open invite at the activation', async ({ browser }) => {
    // Known red at the time of writing: the runner writes the stored offer of each invite again at the activation (`pairing-runner.ts`, "a stored blob that was
    // not accepted in this run is written again"); the service answers `slot_taken`, and the mailbox port then sends a `mailbox.get` to compare the bytes
    // (`mailbox-port.ts`, case `slot_taken`). With two invites that makes four `mailbox.get` frames, two of them from the comparison. The spec asks for one read per invite.
    test.fail(true, 'two mailbox.get per invite: the runner read and the comparison after the rewrite of the stored offer');
    const { ctx, p } = await pageWithTwoOpenInvites(browser, false);
    await p.click('#go-online');
    await expect.poll(() => sentFrames(p, 'mailbox.get'), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    await p.waitForTimeout(8_000);
    expect(await sentFrames(p, 'mailbox.get')).toBe(2);
    usedMailbox();
    await ctx.close();
  });

  test('criterion 45, lobbyOnly: the activation alone opens no connection and reads nothing; the reads wait until a pairing screen opens the connection', async ({ browser }) => {
    const { ctx, net, p } = await pageWithTwoOpenInvites(browser, true);
    await p.click('#go-online');
    await expect.poll(() => remote(p).lastResult()).toBe('ready');
    await p.waitForTimeout(10_000);
    expect(await frames(p)).toEqual([]);
    expect((await counts(p)).ws).toBe(0);
    const mark = net.total;
    await remote(p).openPairingScreen();
    await expect.poll(() => sentFrames(p, 'mailbox.get'), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    expect((await counts(p)).ws).toBe(1);
    expect(net.total).toBeGreaterThan(mark);
    usedMailbox();
    await ctx.close();
  });
});
