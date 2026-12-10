/**
 * Obligations of the informal proofs, claims A and B, for the transport (docs/plans/2026-12-08-online-transport.spec.md and
 * docs/plans/2026-12-06-signal-worker.spec.md). Every test has an "Oracle:" line (the source of the expected value) and a "Contribution:" line.
 * Determinism: the fake clock and the fake service are the only time and network; nothing reads the system time or a random value.
 * What is not here: C-L4b, C-NF1 and the "turn reply" obligation of claim B have no bound in the code and none from the owner (open question);
 * the P5 obligation on Hub #seqOut cannot run before P5 exists; C-L8 needs a browser (e2e, manual). The final message of this run lists them.
 */
import { describe, expect, it } from 'vitest';
import { LIMITS } from '../../../../signal/src/protocol.ts';
import { connectionId } from '../crypto/index.ts';
import V from '../crypto/vectors/protocol-v1.json' with { type: 'json' };
import { createOnline } from './index.ts';
import { FakeBrowser } from './testing/fake-tabs.ts';
import { FakeNet } from './testing/fake-peer.ts';
import { until, settle } from './testing/fake-clock.ts';
import { DEFAULT_SETTINGS, FakeStore } from './testing/fake-store.ts';
import { b64, hex, tok, world } from './testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf, tokenFor } from './testing/node.ts';
import { rig, type Rig } from './testing/session-rig.ts';
import { SignallingClient } from './signalling-client.ts';
import type { ConnectionState, SessionState } from './states.ts';

const URL = 'wss://signal.example.test/v2/ws';
const SECRET = hex(V.presence.connectionIds.installSecret);
const idB = b64(IDENTITY_B.fp);
const idA = b64(IDENTITY_A.fp);

// ---------------------------------------------------------------------------------------------------------------------------------
describe('C-L3: the URL of every socket is the configured one', () => {
  // Oracle: P3 spec / transport spec, "Consent gate" and gate.ts header: the only service the page may talk to is the one build-time URL; ADR 0005, "Switching the backend"
  // (the client hard-codes no other service). The frames and records that follow are data and never a URL.
  // Contribution: regression guard of claim A C-L3 (second half): no store record, hello field or later frame reaches the sockets factory as a URL.
  it('over 8 connections, with hostile store records and hello and reply frames that carry URLs, the factory is asked for exactly the configured URL', async () => {
    const w = world();
    const urls: string[] = [];
    const sockets = (u: string) => (urls.push(u), w.server.sockets(u));
    const store = new FakeStore(IDENTITY_A);
    store.contactList = [contactOf(IDENTITY_B, { name: 'wss://evil.invalid/steal' })];
    w.server.opts.helloDelayMs = null; // the test sends the hello itself, with extra fields
    const core = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets, peers: new FakeNet(w.clock).peers, tabs: new FakeBrowser().tab() });
    const hello = JSON.stringify({ t: 'hello', v: 2, stun: [], limits: LIMITS, url: 'wss://evil.invalid/', location: 'wss://evil.invalid/', redirect: 'wss://evil.invalid/' });
    const helloed = new Set<unknown>();
    for (let i = 0; i < 400 && urls.length < 8; i++) {
      await w.clock.advance(1_000);
      const c = w.server.last;
      if (c && c.open && !helloed.has(c)) {
        helloed.add(c);
        w.server.sendRaw(c, hello);
        await settle(10);
        w.server.sendRaw(c, JSON.stringify({ t: 'ok', url: 'wss://evil.invalid/', location: 'wss://evil.invalid/' }));
        store.emit('contacts');
        store.emit('identity');
        await settle(10);
        w.server.closeFromServer(c, 1006);
      }
    }
    expect(urls.length, 'control: the client reconnected 8 times').toBeGreaterThanOrEqual(8);
    expect(urls.every((u) => u === URL), JSON.stringify(urls)).toBe(true);
    core.shutdown();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('C-L4 and claim B: the hello stun list', () => {
  function client(stun: unknown) {
    const w = world();
    const states: ConnectionState[] = [];
    const c = new SignallingClient({ url: URL, sockets: w.server.sockets, clock: w.clock, connectionId: (d) => connectionId(SECRET, d), random: () => 0.5, events: { state: (s) => states.push(s) } });
    w.server.opts.stun = stun as never;
    c.acquire('presence');
    return { w, c, states, last: () => states[states.length - 1]! };
  }
  const refused = async (stun: unknown) => {
    const s = client(stun);
    await s.w.clock.advance(3001);
    await until('closed', () => s.w.server.last.closedByClient !== null);
    expect(s.w.server.last.closedByClient!.code).toBe(1000);
    expect(s.w.server.last.received).toHaveLength(0); // no claim
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'protocol' });
  };
  const accepted = async (stun: unknown) => {
    const s = client(stun);
    await s.w.clock.advance(3001);
    await until('online', () => s.last().kind === 'online');
    expect(s.w.server.last.closedByClient).toBeNull();
  };
  const urlsOf = (n: number) => Array.from({ length: n }, (_, i) => `stun:stun.cloudflare.com:${3000 + i}`);

  // Oracle: P3 spec, row STUN_URLS ("one RTCIceServer of stun: URLs, no credential"); the count limit of 16 URLs is a judgement of the code's comment (MAX_HELLO_STUN_URLS),
  // so this pair of tests is `characterised, not derived` at its ON and OFF points (16 / 17); the entry bound of 1 is the spec's "one RTCIceServer".
  // Contribution: ON and OFF points of both counts in isStunList.
  it('characterised, not derived: 16 URLs in one entry are accepted, 17 are refused', async () => {
    await accepted([{ urls: urlsOf(16) }]);
    await refused([{ urls: urlsOf(17) }]);
  });
  it('one entry is accepted, two entries are refused (also two single-URL entries)', async () => {
    await accepted([{ urls: urlsOf(1) }]);
    await refused([{ urls: urlsOf(1) }, { urls: urlsOf(1) }]);
  });
  it('a username or a credential alone, an empty urls list and a stuns-only entry with a turn: URL beside it are refused', async () => {
    await refused([{ urls: ['stun:203.0.113.1:3478'], username: 'u' }]);
    await refused([{ urls: ['stun:203.0.113.1:3478'], credential: 'c' }]);
    await refused([{ urls: ['stuns:203.0.113.1:5349', 'turn:203.0.113.1:3478'] }]);
  });

  // Oracle: R2-2 (the client must not send STUN traffic to loopback, private or link-local hosts): RFC 1122 s. 3.2.1.3 (127.0.0.0/8), RFC 1918 (10/8, 172.16/12,
  // 192.168/16), RFC 3927 (169.254/16), RFC 4291 (::1, fe80::/10 link-local), RFC 4193 (fc00::/7). The ON point of each range is its first and last address, the OFF point
  // the address one step outside. Contribution: the host rules of isPublicStunHost, which the badStun table of signalling-client.test.ts covers with one address per range.
  const REFUSED_HOSTS = [
    '127.0.0.0', '127.255.255.255', '10.0.0.0', '10.255.255.255', '172.16.0.0', '172.31.255.255', '192.168.0.0', '192.168.255.255',
    '169.254.0.0', '169.254.255.255', '[::1]', '[fe80::1]', '[febf::1]', '[fc00::1]', '[fdff::1]', '[::ffff:127.0.0.1]', '[::ffff:192.168.0.1]',
  ];
  it.each(REFUSED_HOSTS)('the host %s is refused with 1000 and the cause protocol', async (host) => {
    await refused([{ urls: [`stun:${host}:3478`] }]);
  });
  // Since the delegated decision of 2026-12-09 (spec "TURN credentials", "Rule for ICE servers") only the pinned hosts pass: the public neighbours of the ranges above are refused too.
  const PUBLIC_HOSTS = ['126.255.255.255', '128.0.0.1', '11.0.0.1', '9.255.255.255', '172.15.255.255', '172.32.0.1', '192.167.255.255', '192.169.0.1', '169.253.255.255', '169.255.0.1', '[fe7f::1]', '[fec0::1]', '[fbff::1]', '[fe00::1]', '[2001:db8::1]', '[::ffff:203.0.113.1]'];
  it.each(PUBLIC_HOSTS)('the public host %s is refused: it is no pinned host', async (host) => {
    await refused([{ urls: [`stun:${host}:3478`] }]);
  });
});

describe('the hello host rules beyond the list of R2-2 (characterised, not derived)', () => {
  // Oracle: characterised, not derived. R2-2 names loopback, private (RFC 1918), link-local and unique-local hosts. The code also refuses the unspecified address, the 100.64.0.0/10
  // shared range, multicast and above (224.0.0.0 and up), the names *.local, *.internal and *.localhost, and every host name without a dot or made of digits and dots only. No text of the
  // owner fixes these; the tests pin what the code does today (open question to the owner: keep these extras?). They never count as a closed gap.
  // Contribution: ON and OFF points of the extra branches of isPublicStunHost.
  const client = (stun: unknown) => {
    const w = world();
    const states: ConnectionState[] = [];
    const c = new SignallingClient({ url: URL, sockets: w.server.sockets, clock: w.clock, connectionId: (d) => connectionId(SECRET, d), random: () => 0.5, events: { state: (s) => states.push(s) } });
    w.server.opts.stun = stun as never;
    c.acquire('presence');
    return { w, states };
  };
  const outcome = async (host: string): Promise<'refused' | 'accepted'> => {
    const { w, states } = client([{ urls: [`stun:${host}:3478`] }]);
    await w.clock.advance(3001);
    await until('hello decided', () => states.some((s) => s.kind === 'online' || s.kind === 'waiting'));
    return states.some((s) => s.kind === 'online') ? 'accepted' : 'refused';
  };
  const REFUSED = ['1.2.3', '1.2.3.4.5', '0.0.0.0', '0.255.255.255', '100.64.0.0', '100.127.255.255', '224.0.0.0', '255.255.255.255', 'host.local', 'host.internal', 'host.localhost', 'stun', '12345', '[::]', 'host.local.'];
  it.each(REFUSED)('characterised: the host %s is refused', async (host) => {
    expect(await outcome(host)).toBe('refused');
  });
  // Since 2026-12-09 only the pinned hosts pass (spec "Rule for ICE servers"): the other public hosts are refused, the pinned one is accepted.
  const NOT_PINNED = ['1.0.0.1', '99.255.255.255', '100.63.255.255', '100.128.0.0', '223.255.255.255', '[2606:4700::1]'];
  it.each(NOT_PINNED)('the public host %s is refused: it is no pinned host', async (host) => {
    expect(await outcome(host)).toBe('refused');
  });
  it('the pinned host stun.cloudflare.com is accepted', async () => {
    expect(await outcome('stun.cloudflare.com')).toBe('accepted');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('C-L7: the pace of billed frames on one connection', () => {
  const setup = () => {
    const w = world();
    const states: ConnectionState[] = [];
    const client = new SignallingClient({ url: URL, sockets: w.server.sockets, clock: w.clock, connectionId: (d) => connectionId(SECRET, d), random: () => 0.5, events: { state: (s) => states.push(s) } });
    return { ...w, client, last: () => states[states.length - 1]! };
  };
  // Oracle: transport spec criterion 11 and signal spec "Rate limits" (per connection a bucket of 20 refilling 5 a second, the client's own pace of 10 + t seconds);
  // the contact that pings every 100 ms makes the client queue a pong each time (spec "queued, a newer replaces an older").
  // Contribution: the replacement of a queued pong and the pacing together, over 60 s with one hostile contact and 95 quiet ones.
  it('a contact that sends a ping every 100 ms for 60 s, among 95 others that come online at once, never gets the frames above 10 + t in any interval', async () => {
    const s = setup();
    s.client.acquire('presence');
    await s.clock.advance(3001);
    await until('online', () => s.last().kind === 'online');
    for (let i = 1; i < 96; i++) void s.client.sendPresence(`ping:${i}`, tok(i + 1), new Uint8Array(30));
    for (let tick = 0; tick < 600; tick++) {
      void s.client.sendPresence('pong:hostile', tok(1), new Uint8Array(30)); // a newer pong replaces the queued older one
      await s.clock.advance(100);
    }
    await s.clock.advance(120_000);
    const billed = s.server.last.received.filter((r) => r.text !== '{"t":"ping"}').map((r) => r.at);
    expect(billed.length, 'claim, 95 pings and some pongs went out').toBeGreaterThan(96);
    for (let i = 0; i < billed.length; i++) {
      for (let k = 1; i + k <= billed.length; k++) {
        const span = billed[i + k - 1]! - billed[i]!;
        if (k > 10 + span / 1000) throw new Error(`${k} billed frames within ${span} ms from frame ${i}`);
      }
    }
    expect(s.server.last.rateLimited).toBe(0);
    expect(s.server.last.closedByServer).toBeNull();
  });
});

describe('rate_limited: the pause is the retryAfter of the reply', () => {
  // Oracle: P3 spec "Server to client", row error: `retryAfter` is a whole number of seconds from 1 to 60 (RATE_LIMIT_PERIOD_SECONDS = 60); the client sends no billed frame within that
  // time (transport spec criterion 11). ON points 1 and 60, and the values 2 and 59 beside them. Contribution: the bounds of the retryAfter check and the pause it arms.
  const setup = () => {
    const w = world();
    const states: ConnectionState[] = [];
    const client = new SignallingClient({ url: URL, sockets: w.server.sockets, clock: w.clock, connectionId: (d) => connectionId(SECRET, d), random: () => 0.5, events: { state: (s) => states.push(s) } });
    return { ...w, client, last: () => states[states.length - 1]! };
  };
  const RELAY = (n: number) => ({ t: 'relay', token: tok(n), blob: b64(new Uint8Array(40).fill(n)) }) as const;
  const arm = async (retryAfter: number | undefined) => {
    const s = setup();
    s.client.acquire('presence');
    await s.clock.advance(3001);
    await until('online', () => s.last().kind === 'online');
    await s.clock.advance(1_000_000);
    void s.client.request(RELAY(1));
    await until('relay received', () => s.server.last.frames('relay').length === 1);
    const id = (s.server.last.frames('relay')[0] as { id: number }).id;
    s.server.sendRaw(s.server.last, JSON.stringify({ t: 'error', id, code: 'rate_limited', ...(retryAfter === undefined ? {} : { retryAfter }) }));
    await settle();
    expect(s.last().kind, 'the connection stays online').toBe('online');
    void s.client.request(RELAY(2));
    return s;
  };
  it.each([1, 2, 59, 60])('retryAfter %i is accepted: the connection stays online, no billed frame leaves for that many seconds minus 1 ms, and one leaves at that time', async (r) => {
    const s = await arm(r);
    await s.clock.advance(r * 1000 - 1);
    expect(s.server.last.frames('relay')).toHaveLength(1);
    await s.clock.advance(1);
    await until('second relay', () => s.server.last.frames('relay').length === 2);
  });
  it('characterised, not derived: a rate_limited reply without retryAfter pauses 1 s', async () => {
    const s = await arm(undefined);
    await s.clock.advance(999);
    expect(s.server.last.frames('relay')).toHaveLength(1);
    await s.clock.advance(1);
    await until('second relay', () => s.server.last.frames('relay').length === 2);
  });
});

describe('renewClaim at the level of the client', () => {
  // Oracle: ADR 0007 "Controls", row "Reset online identity", and the doc comment of renewClaim: the connection that claimed the old connection ID is closed, the held and desired tokens
  // are dropped, and the new connection claims first; a token set that nobody set again after the reset is empty. Contribution: `this.#desired = []` of renewClaim, which the
  // reload() of index.ts masks (it sets the new token set at once), so it needs a test at this level.
  it('after renewClaim the new connection claims and subscribes no token that was desired before', async () => {
    const w = world();
    const states: ConnectionState[] = [];
    const c = new SignallingClient({ url: URL, sockets: w.server.sockets, clock: w.clock, connectionId: (d) => connectionId(SECRET, d), random: () => 0.5, events: { state: (s) => states.push(s) } });
    c.acquire('presence');
    c.setDesiredTokens([tok(1), tok(2)]);
    await w.clock.advance(3001);
    await until('subscribed', () => w.server.last.tokens.size === 2);
    const old = w.server.last;
    c.renewClaim();
    for (let i = 0; i < 30; i++) await w.clock.advance(100);
    expect(old.open, 'the old connection is closed').toBe(false);
    const next = w.server.conns.filter((x) => x !== old);
    expect(next.length, 'control: a new connection was made').toBeGreaterThan(0);
    for (const n of next) {
      expect(n.frames('claim')).toHaveLength(1);
      expect(n.frames('subscribe'), 'no subscribe before the owner sets a new token set').toEqual([]);
    }
    c.setDesiredTokens([tok(3)]);
    await w.clock.advance(3001);
    await until('new set', () => w.server.last.tokens.size === 1 && w.server.last.tokens.has(tok(3)));
    c.shutdown();
  });
});

describe('C-L7b: browser events during a backoff', () => {
  const setup = () => {
    const w = world();
    const states: ConnectionState[] = [];
    const client = new SignallingClient({ url: URL, sockets: w.server.sockets, clock: w.clock, connectionId: (d) => connectionId(SECRET, d), random: () => 0.5, events: { state: (s) => states.push(s) } });
    return { ...w, client, last: () => states[states.length - 1]! };
  };
  const BASE_MS = [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000];

  // Oracle: transport spec "Close codes and reconnect": a browser `online` or `visibilitychange` event shortens a running wait to 1 s, at most once per 10 s; a wait does not
  // grow shorter than the plain backoff otherwise; after 10 attempts without `hello` there is no further attempt until retryNow. The shortened gaps are those below the plain delay
  // BASE_MS[i]; the nudges that caused two shortened gaps i < j are at least 10 s apart, so a[j+1] - a[i] >= 10,000 (a nudge falls inside its own gap).
  // Contribution: the spacing rule and the stop at 10 attempts under a nudge every 100 ms (client-waits.test.ts and signalling-client.test.ts use single nudges).
  it('a nudge every 100 ms for 10 minutes: at most one shortened wait per 10 s, no wait below 1 s, and no attempt after the 10th', async () => {
    const s = setup();
    s.server.opts.refuseUpgrade = true;
    s.client.acquire('presence');
    for (let t = 0; t < 6000; t++) {
      s.client.nudge();
      await s.clock.advance(100);
    }
    const a = s.server.attempts;
    expect(a.length, 'control: attempts happened').toBeGreaterThan(3);
    expect(a.length).toBeLessThanOrEqual(10);
    const shortened: number[] = [];
    for (let i = 0; i + 1 < a.length; i++) {
      const gap = a[i + 1]! - a[i]!;
      expect(gap, `gap ${i}`).toBeGreaterThanOrEqual(1000);
      if (gap < BASE_MS[i]!) shortened.push(i);
    }
    for (let x = 0; x < shortened.length; x++) for (let y = x + 1; y < shortened.length; y++) expect(a[shortened[y]! + 1]! - a[shortened[x]!]!, `shortened gaps ${shortened[x]} and ${shortened[y]}`).toBeGreaterThanOrEqual(10_000);
    expect(s.last().kind).toBe('unreachable');
  });

  for (const code of [1003, 1008, 1009]) {
    it(`after close ${code} a nudge every 100 ms starts no attempt before 60 s have passed, and one at 60 s`, async () => {
      const s = setup();
      s.client.acquire('presence');
      await s.clock.advance(3001);
      await until('online', () => s.last().kind === 'online');
      const closedAt = s.clock.now();
      s.server.closeFromServer(s.server.last, code);
      await settle();
      while (s.clock.now() - closedAt < 59_900) {
        s.client.nudge();
        await s.clock.advance(100);
        expect(s.server.conns, `at ${s.clock.now() - closedAt} ms`).toHaveLength(1);
      }
      await s.clock.advance(100);
      await until('reconnect at 60 s', () => s.server.conns.length === 2);
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('claim B: a send reply that arrives after the data channel opened', () => {
  async function opened(r: Rig, role: 'I' | 'R') {
    const I = r.startI();
    await until(role === 'I' ? '0x01' : '0x02', () => r.sent(role, role === 'I' ? 0x01 : 0x02).length === 1, 10_000);
    await r.settle(10);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined, 10_000);
    await r.net.establish(r.pcI(), 'direct');
    for (let i = 0; i < 40 && !(I.state().kind === 'open' && r.state.R!.state().kind === 'open'); i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    return { I, R: r.state.R! };
  }
  // Oracle: transport spec :532 ("a session is live until a hang-up, a close, a failure, or 30 s without an answer to its 0x01") and the Peer-session rule that a reply
  // to a setup frame that is over concerns nothing. The reply is withheld for 10 s; the session is checked 30,001 ms after the reply (the 30 s clock would have ended it by then).
  // Contribution: both roles and the outcomes 'sent', 'not-connected', 'offline' and 'hidden' of the `late` branches in #startInitiator and #startResponder.
  for (const role of ['I', 'R'] as const) {
    for (const late of ['sent', 'not-connected', 'offline', 'hidden'] as const) {
      it(`${role}: the reply '${late}' to its own setup frame arrives 10 s late; the session is still open 30,001 ms after it`, async () => {
        const r = rig();
        r.state.sendReplyDelayMs[role] = 10_000;
        r.state.sendOutcomeLate = late;
        const { I, R } = await opened(r, role);
        expect(I.state().kind, 'control: open before the reply').toBe('open');
        expect(R.state().kind).toBe('open');
        await r.clock.advance(10_000); // the reply arrives
        await r.settle(20);
        await r.clock.advance(30_001);
        await r.settle(20);
        expect(I.state().kind).toBe('open');
        expect(R.state().kind).toBe('open');
      });
    }
  }
});

describe('claim B: the send reply of the 0x01 after the answer, before the channel opened', () => {
  // Oracle: transport spec :532 ("a session is live ... until a hang-up, a close, a failure, or 30 s without an answer to its 0x01") and the arrival of the 0x02: the answer shows that the
  // 0x01 was delivered, so a reply that reports `not-connected` ten seconds later concerns a setup step that is over and must not fail the session.
  // Contribution: the `this.#answered` operand of `late` in the initiator's start (the other operand, the phase, cannot differ from it once the channel is open).
  it("I: a 'not-connected' reply that arrives 10 s late, after the 0x02 but before any connectivity, does not fail the session", async () => {
    const r = rig();
    r.state.sendReplyDelayMs.I = 10_000;
    r.state.sendOutcomeLate = 'not-connected';
    const I = r.startI();
    await until('0x02', () => r.sent('R', 0x02).length === 1, 10_000);
    await r.settle(10);
    expect(I.view().awaitingAnswer, 'control: the answer has arrived').toBe(false);
    await r.clock.advance(10_001);
    await r.settle(20);
    expect(I.state().kind, JSON.stringify(I.state())).not.toBe('failed');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('C-NF2: turn requests of a relayed session over 2 hours', () => {
  async function relayed(r: Rig) {
    r.startI(true);
    await until('0x02 sent', () => r.sent('R', 0x02).length === 1, 10_000);
    await r.settle(10);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined, 10_000);
    await r.net.establish(r.pcI(), 'relay');
    const I = r.state.I!;
    for (let i = 0; i < 40 && I.state().kind !== 'open'; i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    return I;
  }
  // Oracle: transport spec :592 (new credentials 540 s after the current ones arrived, and nowhere else: "The client never caches credentials across sessions") and the
  // credential budget of the signal spec ("about 4 credentials per 30-minute relayed game"): turn calls <= 1 + floor(elapsed / 540 s). One event per window: a 0x08 from R
  // 100 ms into the renewal's turn request (which takes 200 ms), or an ICE 'failed' at that moment.
  // Contribution: the `#renewing` and `#credsAt` guards of #restart and the 0x08 bound in onSignal over a long run, not for one window.
  it('a 0x08 or an ICE failure that arrives while the renewal request is in flight draws no second request; calls stay at or below 1 + floor(elapsed / 540 s) for 2 h', async () => {
    const r = rig();
    const I = await relayed(r);
    r.state.turnDelayMs = 200;
    const t0 = r.bus.find((b) => b.type === 0x01)!.at; // the credentials arrive in the millisecond of the 0x01
    let windows = 0;
    while (540_000 * (windows + 1) <= 7_200_000 && I.state().kind !== 'closed' && I.state().kind !== 'failed') {
      const before = r.state.turnCalls.I;
      await r.clock.setTo(t0 + 540_000 * (windows + 1) + 200 * windows - 100); // just before the renewal falls due
      await r.settle(20);
      await r.clock.advance(100); // the renewal request starts
      await until('renewal request', () => r.state.turnCalls.I === before + 1, 10_000);
      await r.clock.advance(100); // 100 ms in, the reply is still 100 ms away
      if (windows % 2 === 0) I.onSignal({ type: 0x08, sessionId: r.sid, sentAt: r.clock.now(), seq: 1000 + windows, payload: '' });
      else r.pcI().setIceState('failed');
      await r.settle(40);
      await r.clock.advance(500);
      await r.settle(40);
      r.pcI().setIceState('connected');
      r.pcR().setIceState('connected'); // R accepts 3 restart offers without `connected` between them (delegated decision of 2026-12-09)
      await r.settle(40);
      expect(r.state.turnCalls.I - before, `window ${windows}`).toBe(1);
      expect(r.state.turnCalls.I, `after window ${windows}`).toBeLessThanOrEqual(1 + Math.floor((r.clock.now() - t0) / 540_000));
      windows++;
    }
    expect(windows, 'control: 13 windows in 2 h').toBe(13);
    expect(I.state().kind).not.toBe('failed');
  }, 60_000);

  // Oracle: transport spec "TURN credentials", bullet "Reuse" (decision of 2026-12-09): a restart reuses the credentials while they are younger than their lifetime of 600,000 ms
  // and no sign of a revoke came. After a failed renewal at 540 s the credentials are 540.1 s old: a restart 100 ms later still reuses them (the criterion-63 test of
  // session-bounds.test.ts covers the edge at 599,999 and 600,000 ms).
  // Contribution: the bookkeeping of the credential time in #renew (a good renewal makes the credentials young again) and the `#renewing` flag.
  it('a restart 60 s after a good renewal asks for no credentials; a restart 100 ms after a failed renewal reuses the credentials, which are 540.1 s old', async () => {
    for (const renewalWorks of [true, false]) {
      const r = rig();
      const I = await relayed(r);
      const t0 = r.bus.find((b) => b.type === 0x01)!.at;
      if (!renewalWorks) r.state.turnI = { kind: 'error', line: 'D' };
      await r.clock.setTo(t0 + 540_000);
      await until('renewal request', () => r.state.turnCalls.I === 2, 10_000);
      await r.settle(40);
      r.pcI().setIceState('connected');
      await r.settle(20);
      await r.clock.advance(renewalWorks ? 60_000 : 100);
      await r.settle(20);
      r.pcI().setIceState('failed'); // the restart that follows asks for credentials only if the current ones are not younger than 600 s
      await r.settle(40);
      await r.clock.advance(500);
      await r.settle(40);
      expect(r.state.turnCalls.I, renewalWorks ? 'good renewal: credentials are 60 s old' : 'failed renewal: credentials are 540.1 s old, below 600 s').toBe(2);
      expect(I.state().kind).not.toBe('closed');
    }
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('claim B: the DataChannel size bound on an open session', () => {
  const untilState = async (s: () => SessionState, kind: SessionState['kind']) => until(`state ${kind}`, () => s().kind === kind, 10_000);
  async function open(r: Rig) {
    r.startI();
    await until('0x02 sent', () => r.sent('R', 0x02).length === 1, 10_000);
    await r.settle(10);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined, 10_000);
    await r.net.establish(r.pcI(), 'direct');
    const I = r.state.I!, R = r.state.R!;
    for (let i = 0; i < 40 && !(I.state().kind === 'open' && R.state().kind === 'open'); i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    return { I, R };
  }
  // Oracle: ADR 0006 "Records, limits and close" and the Peer-session spec: a DataChannel message of at most 16,384 bytes is a record (a body of 16,365 bytes plus 19 bytes of
  // header and tag); a message of 16,385 bytes ends the session. ON point 16,384, OFF point 16,385. Contribution: the size check on an OPEN session (the existing test fails
  // a session in its setup, and the record layer has no session).
  it('a message of 16,384 bytes (a body of 16,365) is processed and the session stays open; one of 16,385 bytes fails it', async () => {
    const r = rig();
    const { I, R } = await open(r);
    const got: Uint8Array[] = [];
    R.onMessage((b) => got.push(b));
    const body = new Uint8Array(16_365).fill(0x61);
    await I.send(body);
    await until('delivered', () => got.length === 1, 10_000);
    expect(got[0]!.length).toBe(16_365);
    expect(R.state().kind).toBe('open');
    r.pcR().channel!.onmessage?.({ data: new Uint8Array(16_385) });
    await untilState(() => R.state(), 'failed');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('claim B: connect() and an incoming offer share the 3 sessions', () => {
  // Oracle: transport spec "Sessions at a time" and the row "Sessions" of "Timeouts and bounds": at most 3 sessions in total, whichever way they start. The offer is held in
  // the store (IndexedDB completes in a later task); meanwhile a connect() of this installation takes the third place.
  // Contribution: the interleaving of Acceptance#offer (reservation `#pendingAccepts`, local to Acceptance) with createOnline.connect (counts only registered sessions).
  it('with 2 live sessions, an offer that waits for the store and a connect() in the meantime never leave 4 live sessions', async () => {
    const w = world();
    const net = new FakeNet(w.clock);
    const fakes = [1, 2, 3].map((n) => ({ ...IDENTITY_B, fp: new Uint8Array(32).fill(0x90 + n), bundle: new Uint8Array(2651).fill(n) }));
    const storeA = new FakeStore(IDENTITY_A);
    storeA.contactList = [contactOf(IDENTITY_B), ...fakes.map((p) => contactOf(p))];
    storeA.settingsValue = { ...DEFAULT_SETTINGS };
    const storeB = new FakeStore(IDENTITY_B);
    storeB.contactList = [contactOf(IDENTITY_A)];
    const make = (st: FakeStore) => createOnline({ store: st, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
    const a = await make(storeA);
    const b = await make(storeB);
    await w.clock.advance(3001);
    await until('both online', () => a.state().contacts[idB] === 'online' && b.state().contacts[idA] === 'online', 15_000);
    // two live sessions of A with contacts that never answer: the service reports `sent` and the answers do not come
    const ids = fakes.map((p) => b64(p.fp));
    // the service gives no reply to a relay on a token that nobody else holds: the sessions to the three contacts that are not online wait for their send reply and stay live
    const receive = w.server.receive.bind(w.server);
    w.server.receive = (c, text) => {
      const m = JSON.parse(text) as { t: string; token?: string };
      if (m.t === "relay" && !w.server.conns.some((x) => x !== c && x.open && x.tokens.has(m.token!))) return;
      receive(c, text);
    };
    await a.connect(ids[0]!, new Uint8Array(16).fill(1));
    await a.connect(ids[1]!, new Uint8Array(16).fill(2));
    for (let i = 0; i < 5; i++) await w.clock.advance(100);
    expect(a.state().sessions, "control: two live sessions").toHaveLength(2);
    // the store of A holds the offer of B back
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const inner = storeA.acceptOffer.bind(storeA);
    let held = false;
    storeA.acceptOffer = async (...args: Parameters<typeof inner>) => {
      held = true;
      await gate;
      return inner(...args);
    };
    const sid = new Uint8Array(16).fill(0x31);
    a.expectOffer(idB, sid, w.clock.now());
    await b.connect(idA, sid);
    for (let i = 0; i < 30; i++) await w.clock.advance(100); // the offer is checked and waits at the store
    expect(held, "control: the offer waits at the store of A").toBe(true);
    let third: "created" | "rejected";
    try {
      await a.connect(ids[2]!, new Uint8Array(16).fill(3));
      third = 'created';
    } catch (e) {
      expect(e).toBeInstanceOf(RangeError);
      third = 'rejected';
    }
    release();
    for (let i = 0; i < 30; i++) await w.clock.advance(100);
    const live = a.state().sessions.length;
    expect(live, `connect() ${third}; sessions: ${JSON.stringify(a.state().sessions.map((s) => [s.contactId.slice(0, 4), s.role]))}`).toBeLessThanOrEqual(3);
    a.shutdown();
    b.shutdown();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('claim B: reset of the online identity in an online leader, on the wire', () => {
  const DAY = Math.floor((20793 * 86_400_000 + 12 * 3_600_000) / 86_400_000);
  // Oracle: ADR 0007 "Controls", row "Reset online identity" (nothing the service sees may link the new identity to the old ID) and R2-1. The first non-ping frame of a new socket is
  // its claim (P3 spec "Connection ID"); the subscribe of the new token set must not travel on the socket that claimed the old ID.
  // Contribution: the order renewClaim() before the new token set in reload() (frame-level; index.test.ts checks the state of the sockets, not the frames).
  it('the first frame of the new socket is a claim with a connection ID of the new secret, and no subscribe of the new tokens travels on the old socket', async () => {
    const w = world();
    const store = new FakeStore(IDENTITY_A);
    store.contactList = [];
    const core = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: new FakeNet(w.clock).peers, tabs: new FakeBrowser().tab() });
    await w.clock.advance(3001);
    await until('claimed', () => w.server.live.length === 1 && w.server.last.claimed !== null, 15_000);
    const oldConn = w.server.last;
    const framesBefore = oldConn.received.length;
    store.id = IDENTITY_B;
    store.contactList = [contactOf(IDENTITY_A)];
    store.emit('identity');
    store.emit('contacts');
    store.emit('pairings');
    for (let i = 0; i < 60 && !w.server.live.some((c) => c.tokens.size > 0); i++) {
      await w.clock.advance(100);
      await settle(10);
    }
    const newTokens = await Promise.all([DAY - 1, DAY, DAY + 1].map((d) => tokenFor(IDENTITY_B, IDENTITY_A, d)));
    const subscribesOnOld = oldConn.received.slice(framesBefore).flatMap((r) => (r.msg?.t === 'subscribe' ? r.msg.tokens : []));
    expect(subscribesOnOld.filter((t) => newTokens.includes(t)), 'no new token on the old socket').toEqual([]);
    const fresh = new Set(await Promise.all([DAY - 1, DAY, DAY + 1].map(async (d) => b64(await connectionId(IDENTITY_B.installSecret, d)))));
    const next = w.server.conns.find((c) => c !== oldConn && c.tokens.size > 0)!;
    expect(next, 'control: a new socket subscribed').toBeDefined();
    const firstBilled = next.received.find((r) => r.text !== '{"t":"ping"}')!;
    expect(firstBilled.msg?.t).toBe('claim');
    expect(fresh.has((firstBilled.msg as { connId: string }).connId)).toBe(true);
    expect(oldConn.open, 'the old connection is closed').toBe(false);
    core.shutdown();
  });

  // Oracle: ADR 0007 "Controls", row "Reset online identity": after the reset nothing the service sees may link the new identity to the old one, so no token of the old identity is
  // subscribed again on any socket. Here the new identity has no contact at all, so any token on a socket after the reset is an old one.
  // Contribution: `this.#desired = []` of renewClaim (the held and desired tokens go with the old connection).
  it('after the reset no socket subscribes a token of the old identity', async () => {
    const w = world();
    const store = new FakeStore(IDENTITY_A);
    store.contactList = [contactOf(IDENTITY_B)];
    const core = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: new FakeNet(w.clock).peers, tabs: new FakeBrowser().tab() });
    await w.clock.advance(3001);
    await until('subscribed', () => w.server.live.length === 1 && w.server.last.tokens.size > 0, 15_000);
    const oldConn = w.server.last;
    const oldTokens = new Set(oldConn.tokens);
    store.id = IDENTITY_B;
    store.contactList = [];
    store.emit('identity');
    store.emit('contacts');
    for (let i = 0; i < 60; i++) {
      await w.clock.advance(100);
      await settle(10);
    }
    for (const c of w.server.conns.filter((x) => x !== oldConn)) {
      expect(c.frames('subscribe').flatMap((f) => f.tokens).filter((t) => oldTokens.has(t))).toEqual([]);
      expect([...c.tokens].filter((t) => oldTokens.has(t))).toEqual([]);
    }
    expect(oldConn.open).toBe(false);
    core.shutdown();
  });

  // Oracle: the same row: only a changed installation secret renews the claim; a reload of contacts or settings keeps the connection (transport spec "Close codes and reconnect": the
  // client does not drop a healthy connection). Contribution: the `secretChanged` guard of reload() (renewClaim on every reload would close the socket on each contact change).
  it('a change of the contacts without a change of the installation secret keeps the connection and its claim', async () => {
    const w = world();
    const store = new FakeStore(IDENTITY_A);
    store.contactList = [contactOf(IDENTITY_B)];
    const core = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: new FakeNet(w.clock).peers, tabs: new FakeBrowser().tab() });
    await w.clock.advance(3001);
    await until('subscribed', () => w.server.live.length === 1 && w.server.last.tokens.size > 0, 15_000);
    const conn = w.server.last;
    for (const what of ['contacts', 'settings', 'pairings', 'identity'] as const) {
      store.emit(what);
      for (let i = 0; i < 10; i++) {
        await w.clock.advance(100);
        await settle(10);
      }
    }
    expect(w.server.conns, 'no second connection').toHaveLength(1);
    expect(conn.open).toBe(true);
    core.shutdown();
  });
});
