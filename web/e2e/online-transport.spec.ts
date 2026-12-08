// Browser tests of the online transport, direct path (docs/plans/2026-12-08-online-transport.spec.md, criterion 38; "Testing strategy", "Browser suite"):
// two Playwright browser contexts, each one installation with its own storage, against the real local signalling service.
// Run with `npx playwright test -c playwright.online.config.ts` from web/ (the configuration starts the service and the harness server).
//
// Expected values: ADR 0006 ("Pairing over the mailbox", "Presence confirmation", "Reconnect"), the P4 spec (criteria 38 and 44, states of a session:
// `open` on the `direct` path, `closed` with reason `normal` or `lost`, billed-frame budget of 10) and the P3 spec; the typed SAS codes are read from
// the other page, never computed here. The page counts what it sends through `WebSocket.prototype.send` (init script); the test reads that count.
// The local service sends an empty STUN list, so no test contacts a server outside the machine.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { Harness } from './harness/online.ts';
import { SIGNAL_URL } from './online-ports.ts';

const HARNESS = '/e2e/harness/online.html';

/** Runs in every page before its own scripts: counts constructors, remembers peer connections, logs the frames that the page sends. */
function instrument(): void {
  const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  w.__sent = [];
  w.__pcs = [];
  w.__wsCount = 0;
  w.__pcCount = 0;
  w.__pcConfigs = [];
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (this: WebSocket, d: string | ArrayBuffer | Blob | ArrayBufferView<ArrayBuffer>) {
    let t = 'binary';
    if (typeof d === 'string') {
      try {
        t = d === '{"t":"ping"}' ? 'ping' : String(JSON.parse(d).t);
      } catch {
        t = 'other';
      }
    }
    w.__sent.push({ at: performance.now(), t });
    return send.call(this, d);
  };
  const WS = WebSocket;
  w.WebSocket = new Proxy(WS, { construct(target, args, nt) { w.__wsCount++; return Reflect.construct(target, args, nt); } });
  const PC = RTCPeerConnection;
  w.RTCPeerConnection = new Proxy(PC, {
    construct(target, args, nt) {
      w.__pcCount++;
      w.__pcConfigs.push(JSON.stringify(args[0] ?? {}));
      const pc = Reflect.construct(target, args, nt);
      w.__pcs.push(pc);
      return pc;
    },
  });
}

type Fn<K extends keyof Harness> = Harness[K] extends (...a: infer P) => infer R ? (...a: P) => Promise<Awaited<R>> : never;
type Remote = { [K in keyof Harness]: Fn<K> };
/** `remote(page).connect(...)` runs `window.H.connect(...)` in that page. */
const remote = (page: Page): Remote =>
  new Proxy({} as Remote, {
    get: (_t, name: string) => (...args: unknown[]) => page.evaluate(([n, a]) => (window as unknown as { H: Record<string, (...x: unknown[]) => unknown> }).H[n]!(...a), [name, args] as const),
  });

const hex16 = (): string => randomBytes(16).toString('hex');

test.describe.configure({ mode: 'serial' });

test.describe('online transport, direct path, two contexts', () => {
  let a!: Remote;
  let b!: Remote;
  let pa!: Page;
  let pb!: Page;
  let contactOfB = ''; // the id under which A stores B
  let contactOfA = '';

  test.beforeAll(async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    await ctxA.addInitScript(instrument);
    await ctxB.addInitScript(instrument);
    pa = await ctxA.newPage();
    pb = await ctxB.newPage();
    await Promise.all([pa.goto(HARNESS), pb.goto(HARNESS)]);
    a = remote(pa);
    b = remote(pb);
  });
  test.afterAll(async () => {
    await Promise.all([pa?.context().close(), pb?.context().close()]);
  });

  test('pairing through the mailbox: A invites, B joins, both type the other\'s code, both show the contact', async () => {
    const [fpA, fpB] = await Promise.all([a.boot(SIGNAL_URL), b.boot(SIGNAL_URL)]);
    expect(fpA.fp).not.toBe(fpB.fp);
    const { id, link } = await a.createInvite('Bea');
    expect(link).toContain('#'); // the invite travels in the fragment (ADR 0006, "The invite page")
    expect(await b.answerInvite(link, 'Anna')).toBe(id);
    await expect.poll(async () => (await a.view(id))?.phase, { timeout: 90_000 }).toBe('comparing');
    await expect.poll(async () => (await b.view(id))?.phase, { timeout: 90_000 }).toBe('comparing');
    await expect.poll(async () => (await a.view(id))?.acceptsEntries, { timeout: 90_000 }).toBe(true);
    const codeA = (await a.view(id))!.code!;
    const codeB = (await b.view(id))!.code!;
    expect(codeA).toMatch(/^[0-9]{6}$/);
    expect(codeB).toMatch(/^[0-9]{6}$/);
    // the people compare: B reads A's code and types it, then A reads B's code and types it
    expect(await b.enterCode(id, codeA)).toBe('match');
    await expect.poll(async () => (await b.view(id))?.phase, { timeout: 60_000 }).toBe('waiting');
    expect(await a.enterCode(id, codeB)).toBe('match');
    await expect.poll(async () => [(await a.view(id))?.phase, (await b.view(id))?.phase], { timeout: 90_000 }).toEqual(['added', 'added']);
    const [ca, cb] = [await a.contacts(), await b.contacts()];
    expect(ca.map((c) => c.name)).toEqual(['Bea']);
    expect(cb.map((c) => c.name)).toEqual(['Anna']);
    expect(ca[0]!.id).toBe(fpB.fp); // a contact is identified by the other's fingerprint
    expect(cb[0]!.id).toBe(fpA.fp);
    contactOfB = ca[0]!.id;
    contactOfA = cb[0]!.id;
    await Promise.all([a.stopPairing(), b.stopPairing()]);
  });

  test('both show each other online (encrypted ping and pong over the service)', async () => {
    await Promise.all([a.startOnline(), b.startOnline()]);
    await expect.poll(async () => ((await a.onlineState()) as { contacts: Record<string, string> }).contacts[contactOfB], { timeout: 60_000 }).toBe('online');
    await expect.poll(async () => ((await b.onlineState()) as { contacts: Record<string, string> }).contacts[contactOfA], { timeout: 60_000 }).toBe('online');
    expect(((await a.onlineState()) as { connection: unknown }).connection).toEqual({ kind: 'online' });
  });

  test('A connects: the session opens on the direct path, 20 app messages travel each way in order, close(normal) ends both sides with normal; billed frames within the budget of 10', async () => {
    const sid = hex16();
    const markA = await a.now();
    const markB = await b.now();
    await b.expectOffer(contactOfA, sid);
    const ia = await a.connect(contactOfB, sid);
    await expect.poll(async () => (await a.sessions())[ia]!.state, { timeout: 60_000 }).toEqual({ kind: 'open', path: 'direct' });
    await expect.poll(async () => (await b.incoming()).length, { timeout: 30_000 }).toBe(1);
    const ib = (await b.incoming())[0]!;
    await expect.poll(async () => (await b.sessions())[ib]!.state, { timeout: 30_000 }).toEqual({ kind: 'open', path: 'direct' });
    expect((await b.sessions())[ib]!.sid).toBe(sid);
    expect((await b.sessions())[ib]!.role).toBe('responder');

    const fromA = Array.from({ length: 20 }, (_, k) => `A to B #${k} ünï "q"`);
    const fromB = Array.from({ length: 20 }, (_, k) => `B to A #${k}`);
    for (let k = 0; k < 20; k++) {
      await a.send(ia, fromA[k]!);
      await b.send(ib, fromB[k]!);
    }
    await expect.poll(async () => (await b.sessions())[ib]!.received, { timeout: 30_000 }).toEqual(fromA);
    await expect.poll(async () => (await a.sessions())[ia]!.received, { timeout: 30_000 }).toEqual(fromB);

    // criterion 38: the billed frames from connect() until the DataChannel opened; the budget of rule C2 is 10
    const billed = { A: await a.billedUntilOpen(ia, markA), B: await b.billedUntilOpen(ib, markB) };
    test.info().annotations.push({ type: 'billed frames until open', description: JSON.stringify(billed) });
    expect(billed.A).toBeGreaterThanOrEqual(0);
    expect(billed.B).toBeGreaterThanOrEqual(0);
    expect(billed.A).toBeLessThanOrEqual(10);
    expect(billed.B).toBeLessThanOrEqual(10);

    // one WebSocket per page and one peer connection per session (the pairing client was a second WebSocket on each page, closed before)
    expect(await pa.evaluate(() => (window as unknown as { __pcCount: number }).__pcCount)).toBe(1);
    expect(await pb.evaluate(() => (window as unknown as { __pcCount: number }).__pcCount)).toBe(1);

    await a.close(ia, 'normal');
    await expect.poll(async () => (await a.sessions())[ia]!.state, { timeout: 30_000 }).toEqual({ kind: 'closed', reason: 'normal' });
    await expect.poll(async () => (await b.sessions())[ib]!.state, { timeout: 30_000 }).toEqual({ kind: 'closed', reason: 'normal' });
  });

  test('one side drops without a word, the other notices; a new session with a new session ID and a new peer connection opens and carries messages', async () => {
    // B drops an offer that follows the previous offer of the same contact within 2,000 ms (ADR 0006, "Session handshake"; P4 spec, "Signalling acceptance")
    await pa.waitForTimeout(2100);
    const sid1 = hex16();
    await b.expectOffer(contactOfA, sid1);
    const ia = await a.connect(contactOfB, sid1);
    await expect.poll(async () => (await a.sessions())[ia]!.state, { timeout: 60_000 }).toEqual({ kind: 'open', path: 'direct' });
    const ib = (await b.incoming())[1]!;
    await expect.poll(async () => (await b.sessions())[ib]!.state, { timeout: 30_000 }).toEqual({ kind: 'open', path: 'direct' });
    await a.send(ia, 'before the drop');
    await expect.poll(async () => (await b.sessions())[ib]!.received, { timeout: 30_000 }).toEqual(['before the drop']);

    const pcsBefore = await pa.evaluate(() => (window as unknown as { __pcCount: number }).__pcCount);
    const droppedAt = Date.now();
    expect(await a.dropTransport()).toBeGreaterThanOrEqual(1); // A's peer connections close at once, no close message of the app goes out
    // B must end the session with `lost` (ADR 0006, "Reconnect"); the time it takes is reported, not asserted tightly
    await expect.poll(async () => (await b.sessions())[ib]!.state, { timeout: 150_000, intervals: [1000] }).toEqual({ kind: 'closed', reason: 'lost' });
    test.info().annotations.push({ type: 'seconds until B reported lost', description: String(Math.round((Date.now() - droppedAt) / 1000)) });
    await expect.poll(async () => ['closed', 'failed'].includes((await a.sessions())[ia]!.state.kind), { timeout: 60_000 }).toBe(true);

    // the reconnect: a NEW session ID, a new peer connection, B accepts it as the offer of its game partner
    await pa.waitForTimeout(2100); // the same spacing rule as above
    const sid2 = hex16();
    expect(sid2).not.toBe(sid1);
    await b.expectOffer(contactOfA, sid2);
    const ia2 = await a.connect(contactOfB, sid2);
    await expect.poll(async () => (await a.sessions())[ia2]!.state, { timeout: 60_000 }).toEqual({ kind: 'open', path: 'direct' });
    const ib2 = (await b.incoming())[2]!;
    await expect.poll(async () => (await b.sessions())[ib2]!.state, { timeout: 30_000 }).toEqual({ kind: 'open', path: 'direct' });
    expect((await b.sessions())[ib2]!.sid).toBe(sid2);
    expect(await pa.evaluate(() => (window as unknown as { __pcCount: number }).__pcCount)).toBe(pcsBefore + 1);
    await a.send(ia2, 'after the reconnect, A to B');
    await b.send(ib2, 'after the reconnect, B to A');
    await expect.poll(async () => (await b.sessions())[ib2]!.received, { timeout: 30_000 }).toEqual(['after the reconnect, A to B']);
    await expect.poll(async () => (await a.sessions())[ia2]!.received, { timeout: 30_000 }).toEqual(['after the reconnect, B to A']);
    // the old session of B did not receive the new messages
    expect((await b.sessions())[ib]!.received).toEqual(['before the drop']);
    await b.close(ib2, 'normal');
    await expect.poll(async () => (await a.sessions())[ia2]!.state, { timeout: 30_000 }).toEqual({ kind: 'closed', reason: 'normal' });
  });

  test('criterion 44 (partial): no emitted state contains a candidate line, a DTLS fingerprint line or the loopback address', async () => {
    for (const r of [a, b]) {
      const states = await r.emitted();
      expect(states.length).toBeGreaterThan(3);
      for (const s of states) {
        expect(s).not.toContain('a=fingerprint');
        expect(s).not.toContain('candidate:');
        expect(s).not.toContain('127.0.0.1');
      }
    }
  });
});
