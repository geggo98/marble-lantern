// Browser tests of the online transport, direct path (docs/plans/2026-12-08-online-transport.spec.md, criterion 38; "Testing strategy", "Browser suite"):
// two Playwright browser contexts, each one installation with its own storage, against the real local signalling service.
// Run with `npx playwright test -c playwright.online.config.ts` from web/ (the configuration starts the service and the harness server).
//
// Expected values: ADR 0006 ("Pairing over the mailbox", "Presence confirmation", "Reconnect"), the P4 spec (criteria 38 and 44, states of a session:
// `open` on the `direct` path, `closed` with reason `normal` or `lost`, billed-frame budget of 10) and the P3 spec; the typed SAS codes are read from
// the other page, never computed here. The page counts what it sends through `WebSocket.prototype.send` (init script); the test reads that count.
// The local service sends an empty STUN list, so no test contacts a server outside the machine.
// B's page reaches the service through the forwarder of online-ip-proxy.ts (another IP pseudonym, as in production), because a `turn` request needs a peer of another pseudonym;
// in relay mode `turn` a hiding side would otherwise see `no_peer` (relay line C) instead of `turn_unavailable` (line A). The committed mode is `ws` (ADR 0008), under which criterion 41 expects the path `ws`.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { Harness } from './harness/online.ts';
import { PROXY_URL, SIGNAL_URL } from './online-ports.ts';
import { expectNoRegisteredViolations, guard } from './csp-guard.ts';
import { instrument } from './online-instrument.ts';
import { mailboxWindow, usedMailbox } from './online-mailbox-window.ts';
import { freshService } from './online-service.ts';

freshService('file'); // serial tests that share their browsers: one service for the file

const HARNESS = '/e2e/harness/online.html';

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
    guard(ctxA); // the harness pages carry the online policy (e2e/harness/vite.config.ts)
    guard(ctxB);
    pa = await ctxA.newPage();
    pb = await ctxB.newPage();
    await Promise.all([pa.goto(HARNESS), pb.goto(HARNESS)]);
    a = remote(pa);
    b = remote(pb);
  });
  test.afterAll(async () => {
    expectNoRegisteredViolations();
    await Promise.all([pa?.context().close(), pb?.context().close()]);
  });

  test('pairing through the mailbox: A invites, B joins, both type the other\'s code, both show the contact', async () => {
    await mailboxWindow(pa); // the budget of the service is shared with every test before this one, in any file
    const [fpA, fpB] = await Promise.all([a.boot(SIGNAL_URL), b.boot(PROXY_URL)]);
    expect(fpA.fp).not.toBe(fpB.fp);
    const { id, link } = await a.createInvite('Bea');
    expect(link).toContain('#'); // the invite travels in the fragment (ADR 0006, "The invite page")
    expect(await b.answerInvite(link, 'Anna')).toBe(id);
    await expect.poll(async () => (await a.view(id))?.phase, { timeout: 90_000 }).toBe('comparing');
    await expect.poll(async () => (await b.view(id))?.phase, { timeout: 90_000 }).toBe('comparing');
    await expect.poll(async () => (await a.view(id))?.acceptsEntries, { timeout: 90_000 }).toBe(true);
    // criterion 45 (browser part): while the SAS screen is watched, the runner's reads reach the server every 5 s (ADR 0006, "Pairing states")
    const readsFrom = await a.now();
    await pa.waitForTimeout(17_000);
    const reads = await a.sentSince(readsFrom, 'mailbox.get');
    const gaps = reads.slice(1).map((t, k) => t - reads[k]!);
    test.info().annotations.push({ type: 'SAS watch: mailbox reads of A in 17 s, gaps in ms', description: JSON.stringify({ n: reads.length, gaps: gaps.map(Math.round) }) });
    expect(reads.length).toBeGreaterThanOrEqual(3);
    expect(reads.length).toBeLessThanOrEqual(4);
    for (const g of gaps) {
      expect(g).toBeGreaterThanOrEqual(4_900);
      expect(g).toBeLessThanOrEqual(7_000);
    }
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
    usedMailbox();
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

  test('criterion 44: no state, no channel message and no error text holds a token, an ID, a capability, a pair secret, a fingerprint line, a candidate line or the loopback address', async () => {
    // the forbidden values are what the pages put on the wire (tokens, connection IDs, mailbox IDs, capabilities, verifiers) plus the stored pair secrets
    for (const [page, r] of [[pa, a], [pb, b]] as const) {
      const wire = await page.evaluate(() => (window as unknown as { __wire: string[] }).__wire);
      expect(new Set(wire).size).toBeGreaterThan(5); // the run did send tokens, connection IDs and mailbox IDs: the scan has something to find
      const secrets = await r.secrets();
      expect(secrets.length).toBe(2); // one contact: hex and base64url of its pair secret
      const forbidden = [...new Set([...wire, ...secrets, 'a=fingerprint', 'candidate:', '127.0.0.1'])];
      const sessions = (await r.sessions()).flatMap((s) => s.log);
      const channel = (await page.evaluate(() => (window as unknown as { __bc: { name: string; json: string }[] }).__bc))
        .filter((m) => m.name === 'marble-lantern-online')
        .filter((m) => !['req', 'res'].includes((JSON.parse(m.json) as { t: string }).t))
        .map((m) => m.json);
      const errors = await page.evaluate(() => (window as unknown as { __errors: string[] }).__errors);
      const states = await r.emitted();
      expect(states.length).toBeGreaterThan(3);
      expect(channel.length).toBeGreaterThan(0);
      const texts = [...states, ...sessions, ...channel, ...errors];
      expect(leaks(texts, forbidden)).toEqual([]);
      // the scan is not blind: a text that holds one wire value, one pair secret, or each fixed string is caught
      expect(leaks([`x ${wire[0]} y`], forbidden)).toEqual([wire[0]]);
      expect(leaks([`x ${secrets[1]} y`], forbidden)).toEqual([secrets[1]]);
      expect(leaks(['a=fingerprint:sha-256 AA', 'candidate:1 1 udp', 'host 127.0.0.1'], forbidden).sort()).toEqual(['127.0.0.1', 'a=fingerprint', 'candidate:']);
    }
  });

  test('criterion 41 (relay mode ws, the committed default, ADR 0008): "Hide my IP address" on A\'s side: no peer connection on either side, no candidate reaches B, the session opens on the path ws and carries messages', async () => {
    // Expected values: P4 spec, "Path: direct first, relay fallback, relay only" (in mode ws a hiding side creates no peer connection, and a peer that
    // does not hide follows it into the room), criteria 65 and 66; ADR 0008, rule 2 (no TURN key in mode ws, so the line A of mode turn cannot occur).
    await pa.waitForTimeout(2100); // the spacing rule of two offers
    await a.setHideIp(true);
    await pa.waitForTimeout(500); // the instance reads the changed setting
    const pcsA = await pa.evaluate(() => (window as unknown as { __pcCount: number }).__pcCount);
    const pcsB = await pb.evaluate(() => (window as unknown as { __pcCount: number }).__pcCount);
    const candidatesB = await pb.evaluate(() => (window as unknown as { __candidates: string[] }).__candidates.length);
    const incomingB = (await b.incoming()).length;
    const sid = hex16();
    await b.expectOffer(contactOfA, sid);
    const ia = await a.connect(contactOfB, sid);
    await expect.poll(async () => (await a.sessions())[ia]!.state, { timeout: 60_000, message: 'A, which hides its IP address, opens its session on the WebSocket relay' }).toEqual({ kind: 'open', path: 'ws' });
    await expect.poll(async () => (await b.incoming()).length, { timeout: 30_000 }).toBe(incomingB + 1);
    const ib = (await b.incoming())[incomingB]!;
    await expect.poll(async () => (await b.sessions())[ib]!.state, { timeout: 30_000, message: 'B, which does not hide, follows A into the room' }).toEqual({ kind: 'open', path: 'ws' });
    const ping = 'A to B over the relay';
    const pong = 'B to A over the relay';
    await a.send(ia, ping);
    await b.send(ib, pong);
    await expect.poll(async () => (await b.sessions())[ib]!.received, { timeout: 30_000 }).toEqual([ping]);
    await expect.poll(async () => (await a.sessions())[ia]!.received, { timeout: 30_000 }).toEqual([pong]);
    expect(await pa.evaluate(() => (window as unknown as { __pcCount: number }).__pcCount), 'A constructed a peer connection although it hides its IP address').toBe(pcsA);
    expect(await pb.evaluate(() => (window as unknown as { __pcCount: number }).__pcCount), 'B constructed a peer connection for a session whose peer hides its IP address').toBe(pcsB);
    expect(await pb.evaluate(() => (window as unknown as { __candidates: string[] }).__candidates.length), 'B received a candidate of A').toBe(candidatesB);
    await a.close(ia, 'normal');
    await expect.poll(async () => (await b.sessions())[ib]!.state, { timeout: 30_000 }).toEqual({ kind: 'closed', reason: 'normal' });
    await a.setHideIp(false);
    await pa.waitForTimeout(500);
  });

  test('criterion 40: turning the online mode off closes the sockets and peer connections of the page within 1 s, and no request to the service follows for 30 s', async () => {
    await pa.waitForTimeout(2100);
    const sid = hex16();
    await b.expectOffer(contactOfA, sid);
    const ia = await a.connect(contactOfB, sid);
    await expect.poll(async () => (await a.sessions())[ia]!.state, { timeout: 60_000 }).toEqual({ kind: 'open', path: 'direct' });
    const open = await pa.evaluate(() => ({
      ws: (window as unknown as { __sockets: WebSocket[] }).__sockets.filter((s) => s.readyState === 1).length,
      pc: (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs.filter((p) => p.connectionState !== 'closed').length,
    }));
    expect(open.ws).toBeGreaterThanOrEqual(1);
    expect(open.pc).toBeGreaterThanOrEqual(1);
    const wsBefore = await pa.evaluate(() => (window as unknown as { __wsCount: number }).__wsCount);
    await a.withdraw();
    const t0 = Date.now();
    let closedAfter = -1;
    while (Date.now() - t0 < 3_000) {
      const left = await pa.evaluate(() => ({
        ws: (window as unknown as { __sockets: WebSocket[] }).__sockets.filter((s) => s.readyState !== 3).length,
        pc: (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs.filter((p) => p.connectionState !== 'closed').length,
      }));
      if (left.ws === 0 && left.pc === 0) {
        closedAfter = Date.now() - t0;
        break;
      }
      await pa.waitForTimeout(25);
    }
    test.info().annotations.push({ type: 'ms from the end of the withdrawal until every socket and peer connection of the page was closed', description: String(closedAfter) });
    expect(closedAfter).toBeGreaterThanOrEqual(0);
    expect(closedAfter).toBeLessThanOrEqual(1_000);
    const sentAfterClose = await pa.evaluate(() => (window as unknown as { __sent: unknown[] }).__sent.length); // frames of the shutdown itself are before this point
    await pa.waitForTimeout(30_000);
    expect(await pa.evaluate(() => (window as unknown as { __wsCount: number }).__wsCount)).toBe(wsBefore);
    const late = await pa.evaluate((n) => (window as unknown as { __sent: { t: string; rs: number }[] }).__sent.slice(n), sentAfterClose);
    test.info().annotations.push({ type: 'frames handed to send() after the shutdown (type, readyState)', description: JSON.stringify(late) });
    expect(late.filter((f) => f.rs === 1)).toEqual([]); // nothing can reach the service: no frame on an open socket
    expect(late).toEqual([]); // and the closed instance hands nothing to a closed socket either
  });
});

/** The forbidden values that occur in any of the texts. */
function leaks(texts: string[], forbidden: string[]): string[] {
  return forbidden.filter((f) => texts.some((t) => t.includes(f)));
}
