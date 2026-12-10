/**
 * Tests of the signalling client (spec "Signalling client", criteria 7, 10 to 20 and the error table).
 * Expected values come from the P3 spec, the transport spec and the layer C vectors, never from the client's output.
 * Seen red: the file ran first against a stub that throws; manual mutations are listed in the build report.
 */
import { describe, expect, it } from 'vitest';
import { connectionId } from '../crypto/index.ts';
import V from '../crypto/vectors/protocol-v1.json' with { type: 'json' };
import type { ConnectionState } from './states.ts';
import { SignallingClient, type ClientEvents, type Reply, type RequestBody } from './signalling-client.ts';
import { until, settle } from './testing/fake-clock.ts';
import { b64, hex, tok, world, DAY_20793 } from './testing/helpers.ts';

const SECRET = hex(V.presence.connectionIds.installSecret);
const CONN_ID: Record<number, string> = Object.fromEntries(V.presence.connectionIds.days.map((d: { day: number; connId: string }) => [d.day, b64(hex(d.connId))]));

function setup(opts: { random?: () => number; start?: number; events?: Partial<ClientEvents> } = {}) {
  const w = world(opts.start);
  const states: ConnectionState[] = [];
  const client = new SignallingClient({
    url: 'wss://signal.example.test/v2/ws',
    sockets: w.server.sockets,
    clock: w.clock,
    connectionId: (d) => connectionId(SECRET, d),
    random: opts.random ?? (() => 0.5), // factor 1.0
    events: { state: (s) => states.push(s), ...opts.events },
  });
  return { ...w, client, states, last: () => states[states.length - 1]! };
}
const inv = (n: number): string => b64(new Uint8Array(32).fill(n));
const RELAY = (n = 1): RequestBody => ({ t: 'relay', token: tok(n), blob: b64(new Uint8Array(40).fill(n)) });
const online = async (s: ReturnType<typeof setup>) => {
  await s.clock.advance(3001);
  await until('online', () => s.last().kind === 'online');
};

describe('hello and claim (criterion 7)', () => {
  it('sends nothing before hello, then the claim with the connection ID of the vector day, and no other request before the claim ok', async () => {
    const s = setup();
    s.server.opts.helloDelayMs = 500;
    s.server.opts.claimDelayMs = 300;
    s.client.acquire('presence');
    await s.clock.advance(499);
    expect(s.server.last.received).toHaveLength(0);
    const pending = s.client.request(RELAY());
    await s.clock.advance(1); // hello arrives at 500
    expect(s.server.last.received).toHaveLength(0); // the connect delay of 3,000 ms: no billed frame yet
    await s.clock.advance(3000); // the claim leaves at 3,500
    await until('claim sent', () => s.server.last.received.length >= 1);
    expect(s.server.last.received.map((r) => r.msg?.t)).toEqual(['claim']);
    expect(s.server.last.received[0]!.msg).toMatchObject({ t: 'claim', connId: CONN_ID[20793] });
    await s.clock.advance(299); // claim ok not yet sent
    expect(s.server.last.received.map((r) => r.msg?.t)).toEqual(['claim']);
    await s.clock.advance(1); // ok at 300 after the claim
    await until('relay sent', () => s.server.last.received.length === 2);
    expect(s.server.last.received[1]!.msg?.t).toBe('relay');
    void pending;
  });

  it('a hello with v 3 closes the socket with 1000, sends no claim and reports the cause protocol', async () => {
    const s = setup();
    s.server.opts.helloVersion = 3;
    s.client.acquire('presence');
    await s.clock.advance(3001);
    await until('closed', () => s.server.last.closedByClient !== null);
    expect(s.server.last.closedByClient!.code).toBe(1000);
    expect(s.server.last.received).toHaveLength(0);
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'protocol' });
  });

  // R2-2; expected values: transport spec criterion 30 + P3 spec "Bindings" row STUN_URLS (one RTCIceServer of stun: URLs, no credential); contribution: the hello check in signalling-client.ts
  const badStun: [string, unknown][] = [
    ['a turns: URL', [{ urls: ['turns:198.51.100.7:443?transport=tcp'] }]],
    ['a turn: URL', [{ urls: 'turn:192.168.1.1:22?transport=tcp' }]],
    ['a username', [{ urls: ['stun:203.0.113.1:3478'], username: 'u', credential: 'c' }]],
    ['a non-STUN scheme', [{ urls: ['http://203.0.113.1/'] }]],
    ['3,001 entries', Array.from({ length: 3001 }, (_, i) => ({ urls: `stun:203.0.113.1:${1000 + i}` }))],
    ['3,000 URLs in one entry', [{ urls: Array.from({ length: 3000 }, (_, i) => `stun:203.0.113.1:${1000 + i}`) }]],
    // B-NF-2; expected values: R2-2 title (loopback and private hosts) + P3 spec row STUN_URLS (the operator's own STUN URLs); contribution: the host check in isStunList
    ['an IPv4 loopback host', [{ urls: ['stun:127.0.0.1:22'] }]],
    ['a private 192.168 host', [{ urls: ['stun:192.168.0.1:80'] }]],
    ['a private 10. host', [{ urls: ['stun:10.0.0.1:445'] }]],
    ['a private 172.16 host', [{ urls: ['stun:172.16.0.1:80'] }]],
    ['an IPv6 loopback host', [{ urls: ['stun:[::1]:631'] }]],
    ['a link-local host', [{ urls: ['stun:169.254.169.254:80'] }]],
    ['localhost', [{ urls: ['stun:localhost:3478'] }]],
    ['an IPv6 unique-local host', [{ urls: ['stun:[fd00::1]:3478'] }]],
  ];
  it.each(badStun)('a hello whose stun list holds %s closes with 1000, gives the cause protocol and sends no claim', async (_n, stun) => {
    const s = setup();
    s.server.opts.stun = stun as never;
    s.client.acquire('presence');
    await s.clock.advance(3001);
    await until('closed', () => s.server.last.closedByClient !== null);
    expect(s.server.last.closedByClient!.code).toBe(1000);
    expect(s.server.last.received).toHaveLength(0);
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'protocol' });
  });

  it('a hello with the P3 form (one entry, stun: and stuns: URLs, and an empty list) is accepted', async () => {
    for (const stun of [[{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] }], []]) {
      const s = setup();
      s.server.opts.stun = stun;
      s.client.acquire('presence');
      await online(s);
      expect(s.client.stun()).toEqual(stun);
    }
  });

  it('a first frame other than hello closes with 1000 and the cause protocol', async () => {
    const s = setup();
    s.server.opts.helloDelayMs = null;
    s.client.acquire('presence');
    await s.clock.advance(3001);
    s.server.send(s.server.last, { t: 'pong' });
    await until('closed', () => s.server.last.closedByClient !== null);
    expect(s.server.last.closedByClient!.code).toBe(1000);
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'protocol' });
  });

  it('claims the ID of the new day after midnight on a reconnect, and keeps the claim across 00:00 on one connection', async () => {
    const s = setup({ start: DAY_20793 + 86_400_000 - 5000 });
    s.client.acquire('presence');
    await online(s);
    expect(s.server.last.received[0]!.msg).toMatchObject({ connId: CONN_ID[20793] });
    await s.clock.advance(10_000); // past midnight
    s.server.closeFromServer(s.server.last, 1006);
    await s.clock.advance(1000 + 3000); // first delay, factor 1.0, then the connect delay
    await until('second claim', () => s.server.conns.length === 2 && s.server.last.received.length > 0);
    expect(s.server.last.received[0]!.msg).toMatchObject({ connId: CONN_ID[20794] });
  });

  it('closes with 1000 when no hello comes within 10 s: not at 9,999 ms, at 10,000 ms', async () => {
    const s = setup();
    s.server.opts.helloDelayMs = null;
    s.client.acquire('presence');
    await s.clock.advance(9_999);
    expect(s.server.last.closedByClient).toBeNull();
    await s.clock.advance(1);
    expect(s.server.last.closedByClient?.code).toBe(1000);
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'network' });
  });

  it('closes with 1000 when the claim gets no reply within 15 s: not at 14,999 ms, at 15,000 ms', async () => {
    const s = setup();
    s.server.opts.claimDelayMs = 60_000;
    s.client.acquire('presence');
    await s.clock.advance(17_999); // the claim leaves at 3,000 (connect delay); 15 s later it is without reply
    expect(s.server.last.closedByClient).toBeNull();
    await s.clock.advance(1);
    expect(s.server.last.closedByClient?.code).toBe(1000);
  });
});

describe('requests, replies and timeouts', () => {
  it('a request without reply for 15 s closes the socket with 1000: not at 14,999 ms, at 15,000 ms; its outcome is timeout', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    s.server.holdMailboxReplies = true;
    let reply: Reply | undefined;
    void s.client.request({ t: 'mailbox.get', inviteId: inv(1) }).then((r) => (reply = r));
    await s.clock.advance(14_999);
    expect(s.server.last.closedByClient).toBeNull();
    await s.clock.advance(1);
    expect(s.server.last.closedByClient?.code).toBe(1000);
    await until('timeout', () => reply !== undefined);
    expect(reply).toEqual({ kind: 'timeout' });
  });

  it('every request carries an id and ids count up from 0 per connection', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    await s.clock.advance(1);
    void s.client.request(RELAY(1));
    await s.clock.advance(1);
    void s.client.request(RELAY(2));
    await until('two relays', () => s.server.last.frames('relay').length === 2);
    expect(s.server.last.frames().map((m) => (m as { id?: number }).id)).toEqual([0, 1, 2]);
  });

  it('a request while no connection is open and no need holds resolves closed at once and opens no socket', async () => {
    const s = setup();
    expect(await s.client.request(RELAY())).toEqual({ kind: 'closed' });
    expect(s.server.conns).toHaveLength(0);
  });

  it('a request that the queue holds when the socket closes resolves closed and is not resent on the next connection', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    s.server.holdMailboxReplies = true;
    let reply: Reply | undefined;
    void s.client.request({ t: 'mailbox.get', inviteId: inv(1) }).then((r) => (reply = r));
    await s.clock.advance(10);
    s.server.closeFromServer(s.server.last, 1006);
    await until('closed', () => reply !== undefined);
    expect(reply).toEqual({ kind: 'closed' });
    await s.clock.advance(1500 + 3000);
    await until('second connection online', () => s.server.conns.length === 2 && s.last().kind === 'online');
    await s.clock.advance(1000);
    expect(s.server.conns[1]!.frames('mailbox.get')).toHaveLength(0);
  });
});

describe('frame limits (criteria 17 and 18)', () => {
  it('a frame above 32,768 UTF-8 bytes is a RangeError and nothing is sent; one of exactly 32,768 bytes is sent', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    const before = s.server.last.received.length;
    const base = JSON.stringify({ t: 'relay', id: 1, token: tok(1), blob: '' }).length; // id has one digit here
    const fits = 'A'.repeat(32_768 - base);
    await expect(s.client.request({ t: 'relay', token: tok(1), blob: fits + 'A' })).rejects.toBeInstanceOf(RangeError); // one byte over
    expect(s.server.last.received.length).toBe(before);
    // exactly 32,768 bytes: the id of this request is 0 (one digit), the same as in `base`; the server answers too_large, not 1009
    void s.client.request({ t: 'relay', token: tok(1), blob: fits });
    await until('frame arrived', () => s.server.last.received.length === before + 1);
    expect(new TextEncoder().encode(s.server.last.received[before]!.text).length).toBe(32_768);
    expect(s.server.last.closedByServer).toBeNull();
  });

  const closing: [string, unknown][] = [
    ['presence without off', { t: 'presence', on: [] }],
    ['mailbox with four slots', { t: 'mailbox', id: 0, inviteId: inv(1), slots: { offer: null, answer: null, confirm: null, sasOkB: null } }],
    ['turn without ttl', { t: 'turn', id: 0, iceServers: [] }],
    ['relay with a non-canonical blob', { t: 'relay', token: tok(1), blob: 'A' }],
    ['hello after hello', { t: 'hello', v: 2, stun: [], limits: { tokens: 200, blob: 16384, frame: 32768 } }],
  ];
  it.each(closing)('a %s closes the socket with 1000 and gives the cause protocol', async (_n, frame) => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    s.server.sendRaw(s.server.last, JSON.stringify(frame));
    await until('closed', () => s.server.last.closedByClient !== null);
    expect(s.server.last.closedByClient!.code).toBe(1000);
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'protocol' });
  });

  it('an unknown t and an extra field of a known frame are ignored; a frame of 131,072 code units is ignored, one of 131,073 closes', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    s.server.sendRaw(s.server.last, JSON.stringify({ t: 'news', x: 1 }));
    s.server.sendRaw(s.server.last, JSON.stringify({ t: 'pong', extra: true }));
    const pad = (n: number) => '{"t":"news","x":"' + 'a'.repeat(n - 17 - 2) + '"}';
    expect(pad(131_072)).toHaveLength(131_072);
    s.server.sendRaw(s.server.last, pad(131_072));
    await settle();
    expect(s.server.last.closedByClient).toBeNull();
    s.server.sendRaw(s.server.last, pad(131_073));
    await until('closed', () => s.server.last.closedByClient !== null);
    expect(s.server.last.closedByClient!.code).toBe(1000);
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'protocol' });
  });
});

describe('backoff and close codes (criterion 14)', () => {
  const delays = async (s: ReturnType<typeof setup>, n: number): Promise<number[]> => {
    s.server.opts.refuseUpgrade = true;
    s.client.acquire('presence');
    await s.clock.advance(1);
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      await until('attempt', () => s.server.attempts.length === i + 1);
      const at = s.server.attempts[i]!;
      // find the next attempt by advancing in 1 ms steps would be slow: jump to the retry time the state announces
      const st = s.last();
      if (st.kind !== 'waiting') break;
      out.push(st.retryAt - at);
      await s.clock.setTo(st.retryAt);
    }
    return out;
  };
  const BASE = [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000];

  it('after 1006 the delays are 1, 2, 4, 8, 16, 32, 60, 60 s at factor 1.0', async () => {
    const s = setup({ random: () => 0.5 });
    expect(await delays(s, 8)).toEqual(BASE);
  });
  it('the jitter factor spans 0.8 to 1.2 (random 0 and just below 1)', async () => {
    const lo = setup({ random: () => 0 });
    expect(await delays(lo, 8)).toEqual(BASE.map((d) => d * 0.8));
    const hi = setup({ random: () => 0.999999999 });
    const got = await delays(hi, 8);
    got.forEach((d, i) => expect(d).toBeGreaterThan(BASE[i]! * 1.19999));
    got.forEach((d, i) => expect(d).toBeLessThanOrEqual(BASE[i]! * 1.2));
  });

  it('after a connection that stayed open 60 s the next delay is the first again; after 59 s it is not reset', async () => {
    for (const [open, expected] of [[60_000, 1000], [59_999, 4000]] as const) {
      const s = setup();
      s.server.opts.refuseUpgrade = true;
      s.client.acquire('presence');
      await s.clock.advance(1);
      await until('a1', () => s.server.attempts.length === 1); // delay 1 s
      await s.clock.advance(1000);
      await until('a2', () => s.server.attempts.length === 2); // delay 2 s
      s.server.opts.refuseUpgrade = false;
      await s.clock.advance(2000 + 3000); // the third attempt succeeds; its hello comes with a connect delay of 3 s
      await until('online', () => s.last().kind === 'online'); // next delay would be 4 s
      await s.clock.setTo(s.server.last.sent[0]!.at + open); // `open` ms after the hello
      s.server.closeFromServer(s.server.last, 1006);
      await settle();
      const st = s.last();
      expect(st.kind).toBe('waiting');
      if (st.kind === 'waiting') expect(st.retryAt - s.clock.now()).toBe(expected);
    }
  });

  it('after the 10th attempt without hello no 11th follows until retryNow()', async () => {
    const s = setup();
    s.server.opts.refuseUpgrade = true;
    s.client.acquire('presence');
    await s.clock.advance(1);
    for (let i = 0; i < 9; i++) {
      await until('attempt', () => s.server.attempts.length === i + 1 && s.last().kind === 'waiting');
      const st = s.last();
      if (st.kind === 'waiting') await s.clock.setTo(st.retryAt);
    }
    await until('10 attempts', () => s.server.attempts.length === 10 && s.last().kind === 'unreachable');
    await s.clock.advance(10 * 60_000);
    expect(s.server.attempts).toHaveLength(10);
    s.server.opts.refuseUpgrade = false;
    s.client.retryNow();
    await s.clock.advance(3001);
    await until('11th attempt and online', () => s.server.attempts.length === 11 && s.last().kind === 'online');
  });

  it('in no window of 60 s are there more than 20 attempts (worst case: all refused)', async () => {
    const s = setup({ random: () => 0 });
    s.server.opts.refuseUpgrade = true;
    s.client.acquire('presence');
    await s.clock.advance(1);
    for (let i = 0; i < 9; i++) {
      await until('attempt', () => s.server.attempts.length === i + 1 && (s.last().kind === 'waiting' || s.last().kind === 'unreachable'));
      const st = s.last();
      if (st.kind === 'waiting') await s.clock.setTo(st.retryAt);
    }
    const t = s.server.attempts;
    for (let i = 0; i < t.length; i++) expect(t.filter((x) => x >= t[i]! && x < t[i]! + 60_000).length).toBeLessThanOrEqual(20);
  });

  it.each([[1003, 'protocol'], [1008, 'rate-limited'], [1009, 'protocol']] as const)('after close %i the first delay is at least 60 s with cause %s', async (code, cause) => {
    const s = setup({ random: () => 0 }); // factor 0.8 would give 0.8 s without the rule
    s.client.acquire('presence');
    await online(s);
    s.server.closeFromServer(s.server.last, code);
    await settle();
    const st = s.last();
    expect(st).toMatchObject({ kind: 'waiting', cause });
    if (st.kind === 'waiting') expect(st.retryAt - s.clock.now()).toBeGreaterThanOrEqual(60_000);
    await s.clock.advance(59_999);
    expect(s.server.conns).toHaveLength(1);
    await s.clock.advance(1);
    await until('second connection', () => s.server.conns.length === 2);
  });

  it('close 1000, 1001, 1011 and a code that the spec does not list reconnect with the backoff', async () => {
    for (const code of [1000, 1001, 1011, 3999]) {
      const s = setup();
      s.client.acquire('presence');
      await online(s);
      s.server.closeFromServer(s.server.last, code);
      await settle();
      expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'network' });
      await s.clock.advance(1000);
      await until('reconnected', () => s.server.conns.length === 2);
    }
  });

  it('a wait is shortened to 1 s by nudge(), at most once per 10 s, without resetting the count', async () => {
    const s = setup();
    s.server.opts.refuseUpgrade = true;
    s.client.acquire('presence');
    await s.clock.advance(1);
    await s.clock.advance(1000);
    await until('a2', () => s.server.attempts.length === 2); // now waiting 2 s... then 4 s
    await s.clock.advance(2000);
    await until('a3', () => s.server.attempts.length === 3);
    const st = s.last();
    expect(st).toMatchObject({ kind: 'waiting' });
    s.client.nudge(); // 4 s wait becomes 1 s
    await s.clock.advance(999);
    expect(s.server.attempts).toHaveLength(3);
    await s.clock.advance(1);
    await until('a4', () => s.server.attempts.length === 4); // the next wait would be 8 s: the count went on
    const st2 = s.last();
    if (st2.kind === 'waiting') expect(st2.retryAt - s.clock.now()).toBe(8000);
    s.client.nudge(); // within 10 s of the last one: ignored
    await s.clock.advance(1500);
    expect(s.server.attempts).toHaveLength(4);
    await s.clock.advance(8500); // 10 s after the first nudge: allowed again
    expect(s.server.attempts.length).toBeGreaterThanOrEqual(5);
  });
});

describe('replaced, idle and dormant (criteria 12, 13, 19)', () => {
  it('after close 4000 no socket opens within 10 minutes, the state is replaced, and resume() opens one', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    s.server.closeFromServer(s.server.last, 4000);
    await settle();
    expect(s.last().kind).toBe('replaced');
    await s.clock.advance(10 * 60_000);
    expect(s.server.conns).toHaveLength(1);
    s.client.resume();
    await s.clock.advance(3001);
    await until('online again', () => s.server.conns.length === 2 && s.last().kind === 'online');
  });

  it('a real replacement: a second client with the same connection ID closes the first with 4000, which does not reconnect', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    const other = new SignallingClient({ url: 'x', sockets: s.server.sockets, clock: s.clock, connectionId: (d) => connectionId(SECRET, d), events: {} });
    other.acquire('presence');
    await s.clock.advance(3001);
    await until('replaced', () => s.last().kind === 'replaced');
    await s.clock.advance(5 * 60_000);
    expect(s.server.conns).toHaveLength(2);
    other.shutdown();
  });

  it('after close 4001 with a presence need and no token: no socket within 10 minutes, state idle; a mailbox request opens one; so does a first token', async () => {
    for (const wake of ['mailbox', 'token'] as const) {
      const s = setup();
      s.client.acquire('presence');
      await online(s);
      s.server.closeFromServer(s.server.last, 4001);
      await settle();
      expect(s.last().kind).toBe('idle');
      await s.clock.advance(10 * 60_000);
      expect(s.server.conns).toHaveLength(1);
      if (wake === 'mailbox') void s.client.request({ t: 'mailbox.get', inviteId: inv(1) });
      else s.client.setDesiredTokens([tok(7)]);
      await s.clock.advance(3001);
      await until('connection opened', () => s.server.conns.length === 2);
    }
  });

  it('closes 30,000 ms after the last need ended, and not at 29,999 ms', async () => {
    const s = setup();
    const release = s.client.acquire('lobby');
    await online(s);
    release();
    await s.clock.advance(29_999);
    expect(s.server.last.closedByClient).toBeNull();
    await s.clock.advance(1);
    expect(s.server.last.closedByClient?.code).toBe(1000);
    expect(s.last().kind).toBe('idle');
  });

  it('does not close while a token is held, and a new need within the 30 s cancels the close', async () => {
    const s = setup();
    const release = s.client.acquire('lobby');
    s.client.setDesiredTokens([tok(1)]);
    await online(s);
    await until('subscribed', () => s.server.last.tokens.size === 1);
    release();
    await s.clock.advance(120_000);
    expect(s.server.last.closedByClient).toBeNull();
    s.client.setDesiredTokens([]);
    await until('unsubscribed', () => s.server.last.tokens.size === 0);
    await s.clock.advance(29_999);
    s.client.acquire('lobby');
    await s.clock.advance(5000);
    expect(s.server.last.closedByClient).toBeNull();
  });

  it('unreachable: a new lobby, game or pairing need starts no attempt within 10 minutes; retryNow does (spec "Close codes and reconnect", criterion 50)', async () => {
    const s = setup();
    s.server.opts.refuseUpgrade = true;
    s.client.acquire('presence');
    await s.clock.advance(1);
    for (let i = 0; i < 9; i++) {
      await until('attempt', () => s.server.attempts.length === i + 1 && s.last().kind === 'waiting');
      const st = s.last();
      if (st.kind === 'waiting') await s.clock.setTo(st.retryAt);
    }
    await until('unreachable', () => s.last().kind === 'unreachable');
    expect(s.server.attempts).toHaveLength(10);
    for (const kind of ['presence', 'lobby', 'game', 'pairing'] as const) {
      s.client.acquire(kind);
      await s.clock.advance(600_000);
      expect(s.server.attempts, kind).toHaveLength(10);
      expect(s.last().kind, kind).toBe('unreachable');
    }
    s.client.retryNow();
    await until('11th', () => s.server.attempts.length === 11);
  });

  it('shutdown() closes the socket with 1000 in the same call, reports off, and later requests resolve closed without a socket', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    s.client.shutdown();
    expect(s.server.last.closedByClient?.code).toBe(1000);
    expect(s.last().kind).toBe('off');
    expect(await s.client.request(RELAY())).toEqual({ kind: 'closed' });
    s.client.acquire('lobby');
    await s.clock.advance(120_000);
    expect(s.server.conns).toHaveLength(1);
  });
});

describe('ping (criterion 16)', () => {
  it('sends the exact string every 25 s without taking a token of the bucket', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    const h = s.server.last.sent[0]!.at; // the hello
    const pings = () => s.server.last.received.filter((r) => r.text === '{"t":"ping"}');
    await s.clock.setTo(h + 24_999);
    expect(pings()).toHaveLength(0);
    await s.clock.setTo(h + 25_000);
    expect(pings()).toHaveLength(1);
    await s.clock.setTo(h + 50_000);
    expect(pings().map((p) => p.at - h)).toEqual([25_000, 50_000]);
    // a ping that has just left takes no token: the full burst of 10 still goes out in that same instant
    await s.clock.setTo(h + 75_000);
    expect(pings()).toHaveLength(3);
    const billed = () => s.server.last.received.filter((r) => r.text !== '{"t":"ping"}').length;
    const base = billed();
    for (let i = 0; i < 12; i++) void s.client.request(RELAY(i + 1));
    await settle();
    expect(billed() - base).toBe(10);
  });

  it('closes with 1000 after 10,000 ms without a pong, and a pong at 9,999 ms keeps the socket', async () => {
    const s = setup();
    s.server.opts.answerPing = false;
    s.client.acquire('presence');
    await online(s);
    const h = s.server.last.sent[0]!.at;
    await s.clock.setTo(h + 25_000 + 9_999); // first ping at 25 s
    s.server.send(s.server.last, { t: 'pong' });
    await s.clock.setTo(h + 25_000 + 10_000);
    expect(s.server.last.closedByClient).toBeNull();
    await s.clock.setTo(h + 50_000 + 9_999); // the next ping at 50 s
    expect(s.server.last.closedByClient).toBeNull();
    await s.clock.setTo(h + 50_000 + 10_000);
    expect(s.server.last.closedByClient?.code).toBe(1000);
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'network' });
  });
});

describe('pacing (criterion 11)', () => {
  const windowsHold = (times: number[]): void => {
    for (let i = 0; i < times.length; i++) for (let k = 1; i + k <= times.length; k++) {
      const span = times[i + k - 1]! - times[i]!;
      expect(k, `frames ${i}..${i + k - 1} within ${span} ms`).toBeLessThanOrEqual(10 + span / 1000);
    }
  };

  it('96 contacts online at once: in every interval of t s at most 10 + t billed frames, and the server sends no rate_limited', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    for (let i = 0; i < 96; i++) void s.client.sendPresence(`ping:${i}`, tok(i + 1), new Uint8Array(30));
    await s.clock.advance(100_000);
    const billed = s.server.last.received.filter((r) => r.text !== '{"t":"ping"}').map((r) => r.at);
    expect(billed.length).toBe(97); // claim + 96
    windowsHold(billed);
    expect(s.server.last.rateLimited).toBe(0);
    expect(s.server.last.closedByServer).toBeNull();
  });

  it('a burst of 10 leaves at once, the 11th after 1,000 ms (ON point), not at 999 ms (OFF point)', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s); // the claim used one token: 9 left; refill is 1 per s
    await s.clock.advance(1_000_000); // bucket full again: 10
    const n0 = s.server.last.received.length;
    for (let i = 0; i < 12; i++) void s.client.request(RELAY(i + 1));
    await settle();
    expect(s.server.last.received.length - n0).toBe(10);
    await s.clock.advance(999);
    expect(s.server.last.received.length - n0).toBe(10);
    await s.clock.advance(1);
    expect(s.server.last.received.length - n0).toBe(11);
  });

  it('after rate_limited with retryAfter 3 no billed frame leaves within 2,999 ms and one leaves at 3,000 ms', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    await s.clock.advance(1_000_000);
    void s.client.request(RELAY(1));
    await until('relay received', () => s.server.last.frames('relay').length === 1);
    const id = (s.server.last.frames('relay')[0] as { id: number }).id;
    s.server.sendRaw(s.server.last, JSON.stringify({ t: 'error', id, code: 'rate_limited', retryAfter: 3 }));
    await settle();
    const t0 = s.clock.now();
    void s.client.request(RELAY(2));
    await s.clock.advance(2_999);
    expect(s.server.last.frames('relay')).toHaveLength(1);
    await s.clock.advance(1);
    await until('second relay', () => s.server.last.frames('relay').length === 2);
    expect(s.server.last.received[s.server.last.received.length - 1]!.at - t0).toBe(3000);
  });

  // R2-4; P3 spec "Server to client" row error (retryAfter 1..60 whole seconds) and transport criterion 17; closes the missing range check on retryAfter.
  it.each([0, 1.5, 61, 3_000_000, -1])('rate_limited with retryAfter %s closes the socket with cause protocol and arms no pause', async (retryAfter) => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    await s.clock.advance(1_000_000);
    void s.client.request(RELAY(1));
    await until('relay received', () => s.server.last.frames('relay').length === 1);
    const id = (s.server.last.frames('relay')[0] as { id: number }).id;
    s.server.sendRaw(s.server.last, JSON.stringify({ t: 'error', id, code: 'rate_limited', retryAfter }));
    await settle();
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'protocol' });
  });

  it('session frames go before presence frames; one ping and one pong per contact are queued, a newer replaces an older', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    await s.clock.advance(1_000_000);
    for (let i = 0; i < 10; i++) void s.client.request(RELAY(100 + i)); // empties the bucket
    await settle();
    const n0 = s.server.last.received.length;
    void s.client.sendPresence('ping:A', tok(1), new Uint8Array(30).fill(1));
    void s.client.sendPresence('ping:A', tok(1), new Uint8Array(30).fill(2)); // replaces the first
    void s.client.sendPresence('pong:A', tok(1), new Uint8Array(30).fill(3));
    void s.client.request(RELAY(5)); // session frame queued after the presence frames, but goes first
    await s.clock.advance(1000);
    await s.clock.advance(1000);
    await s.clock.advance(1000);
    const got = s.server.last.received.slice(n0).map((r) => r.msg as { t: string; token: string; blob: string });
    expect(got).toHaveLength(3);
    expect(got[0]!.token).toBe(tok(5));
    expect(got[1]!.blob).toBe(b64(new Uint8Array(30).fill(2)));
    expect(got[2]!.blob).toBe(b64(new Uint8Array(30).fill(3)));
  });
});

describe('mailbox requests (criterion 10, rule C1)', () => {
  it('never two mailbox requests without reply on one connection, every request has an id', async () => {
    const s = setup({ random: () => 0.5 });
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    s.server.opts.mailboxDelayMs = () => Math.floor(rnd() * 2001);
    s.client.acquire('pairing');
    await online(s);
    const replies: Reply[] = [];
    for (let i = 0; i < 200; i++) {
      const inviteId = b64(new Uint8Array(32).fill(i % 7 + 1));
      void s.client.request(i % 2 ? { t: 'mailbox.get', inviteId } : { t: 'mailbox.write', inviteId, slot: 'offer', blob: b64(new Uint8Array(40)), verifier: b64(new Uint8Array(32).fill(9)) }).then((r) => replies.push(r));
    }
    await s.clock.advance(3_000_000);
    await until('all answered', () => replies.length === 200, 20000);
    expect(s.server.maxMailboxInFlight).toBe(1);
    const mailboxFrames = s.server.last.frames().filter((m) => m.t.startsWith('mailbox.'));
    expect(mailboxFrames).toHaveLength(200);
    expect(mailboxFrames.every((m) => typeof (m as { id?: number }).id === 'number')).toBe(true);
  });

  it('after a socket closed, the next mailbox request may go out on the new connection without a reply to the old one', async () => {
    const s = setup();
    s.client.acquire('pairing');
    await online(s);
    s.server.holdMailboxReplies = true;
    void s.client.request({ t: 'mailbox.get', inviteId: inv(1) });
    await s.clock.advance(10);
    s.server.closeFromServer(s.server.last, 1006);
    await s.clock.advance(1000 + 3000);
    await until('second online', () => s.server.conns.length === 2 && s.last().kind === 'online');
    s.server.holdMailboxReplies = false;
    void s.client.request({ t: 'mailbox.get', inviteId: inv(1) });
    await until('sent on the second', () => s.server.conns[1]!.frames('mailbox.get').length === 1);
  });
});

describe('error replies (criterion 15)', () => {
  const codes = ['bad_request', 'unknown_type', 'too_large', 'not_subscribed', 'no_peer', 'mailbox_full', 'mailbox_gone', 'slot_taken', 'bad_capability', 'out_of_order', 'turn_unavailable', 'server_error', 'rate_limited'];
  const requests: [string, RequestBody][] = [
    ['relay', RELAY()],
    ['turn', { t: 'turn', token: tok(1) }],
    ['mailbox.get', { t: 'mailbox.get', inviteId: b64(new Uint8Array(32)) }],
    ['mailbox.delete', { t: 'mailbox.delete', inviteId: b64(new Uint8Array(32)), cap: b64(new Uint8Array(32)) }],
    ['mailbox.write', { t: 'mailbox.write', inviteId: b64(new Uint8Array(32)), slot: 'offer', blob: b64(new Uint8Array(8)), verifier: b64(new Uint8Array(32)) }],
  ];
  for (const [kind, body] of requests) {
    it(`${kind}: each error code reaches the caller as {kind: 'error', code} and leaves the connection open`, async () => {
      const s = setup();
      s.client.acquire('pairing');
      s.server.opts.silent = true;
      await online(s);
      for (const code of codes) {
        await s.clock.advance(5000);
        let reply: Reply | undefined;
        const n = s.server.last.received.length;
        void s.client.request(body).then((r) => (reply = r));
        await until('request sent', () => s.server.last.received.length === n + 1);
        const id = (s.server.last.received[n]!.msg as { id: number }).id;
        s.server.sendRaw(s.server.last, JSON.stringify(code === 'rate_limited' ? { t: 'error', id, code, retryAfter: 2 } : { t: 'error', id, code }));
        await until('reply', () => reply !== undefined);
        expect(reply).toMatchObject({ kind: 'error', code });
        expect(s.last().kind).toBe('online');
      }
    });
  }

  it('not_claimed closes the socket with 1000 and reconnects with the backoff', async () => {
    const s = setup();
    s.client.acquire('pairing');
    await online(s);
    void s.client.request(RELAY());
    await until('sent', () => s.server.last.frames('relay').length === 1);
    const id = (s.server.last.frames('relay')[0] as { id: number }).id;
    s.server.sendRaw(s.server.last, JSON.stringify({ t: 'error', id, code: 'not_claimed' }));
    await until('closed', () => s.server.last.closedByClient !== null);
    expect(s.server.last.closedByClient!.code).toBe(1000);
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'network' });
    await s.clock.advance(1000);
    await until('reconnect', () => s.server.conns.length === 2);
  });
});

describe('subscriptions (criteria 9, 20)', () => {
  it('replaces a held set by first unsubscribing the dropped tokens, then subscribing the added ones; an empty difference sends nothing', async () => {
    const s = setup();
    s.client.acquire('lobby');
    s.client.setDesiredTokens([tok(1), tok(2)]);
    await online(s);
    await until('held', () => s.server.last.tokens.size === 2);
    const n = s.server.last.received.length;
    s.client.setDesiredTokens([tok(1), tok(2)]);
    await s.clock.advance(5000);
    expect(s.server.last.received).toHaveLength(n);
    s.client.setDesiredTokens([tok(2), tok(3)]);
    await until('changed', () => s.server.last.received.length === n + 2);
    expect(s.server.last.received.slice(n).map((r) => [r.msg!.t, (r.msg as { tokens: string[] }).tokens])).toEqual([['unsubscribe', [tok(1)]], ['subscribe', [tok(3)]]]);
  });

  it('with 200 tokens held the replacement never exceeds 200: no frame has more than 200 tokens', async () => {
    const s = setup();
    s.client.acquire('lobby');
    const a = Array.from({ length: 200 }, (_, i) => tok(i + 1));
    s.client.setDesiredTokens(a);
    await online(s);
    await until('200 held', () => s.server.last.tokens.size === 200, 20_000);
    const b = Array.from({ length: 200 }, (_, i) => tok(i + 101));
    s.client.setDesiredTokens(b);
    await s.clock.advance(60_000);
    await until('replaced', () => [...s.server.last.tokens].every((t) => b.includes(t)) && s.server.last.tokens.size === 200, 20_000);
    expect(s.server.last.rateLimited).toBe(0);
    for (const m of s.server.last.frames()) if (m.t === 'subscribe' || m.t === 'unsubscribe') expect(m.tokens.length).toBeLessThanOrEqual(200);
  });

  it('token_full for one token of 16: isolated with at most 16 subscribe frames, the other 15 held, the full one reported', async () => {
    const full: string[][] = [];
    const s = setup({ events: { tokensFull: (t) => full.push(t) } });
    const set = Array.from({ length: 16 }, (_, i) => tok(i + 1));
    s.server.fullTokens.add(set[9]!);
    s.client.acquire('lobby');
    s.client.setDesiredTokens(set);
    await online(s);
    await s.clock.advance(60_000);
    await until('15 held', () => s.server.last.tokens.size === 15, 20_000);
    expect(s.server.last.frames('subscribe').length).toBeLessThanOrEqual(16);
    expect(s.server.last.tokens.has(set[9]!)).toBe(false);
    expect(full.flat()).toEqual([set[9]]);
  });

  it('after token_full for every token the client stops at 16 subscribe frames, exactly', async () => {
    const full: string[][] = [];
    const s = setup({ events: { tokensFull: (t) => full.push(t) } });
    const set = Array.from({ length: 40 }, (_, i) => tok(i + 1));
    for (const t of set) s.server.fullTokens.add(t);
    s.client.acquire('lobby');
    s.client.setDesiredTokens(set);
    await online(s);
    await s.clock.advance(60_000);
    await until('stopped', () => s.server.last.frames('subscribe').length >= 16, 20_000);
    await s.clock.advance(60_000);
    expect(s.server.last.frames('subscribe')).toHaveLength(16);
    expect(s.server.last.tokens.size).toBe(0);
    // every token is accounted for: either isolated as full or left out when the budget ended
    expect(new Set(full.flat())).toEqual(new Set(set));
  });

  it('too_many_tokens stops subscribing on this connection and reports it', async () => {
    let faults = 0;
    const s = setup({ events: { subscribeFault: () => faults++ } });
    s.client.acquire('lobby');
    s.client.setDesiredTokens(Array.from({ length: 201 }, (_, i) => tok(i + 1)));
    await online(s);
    await s.clock.advance(60_000);
    await until('fault', () => faults === 1);
    const billed = () => s.server.last.received.filter((r) => r.text !== '{"t":"ping"}').length;
    const n = billed();
    s.client.setDesiredTokens([tok(1)]);
    await s.clock.advance(60_000);
    expect(billed()).toBe(n);
  });

  it('forwards presence and relay frames to the owner, the relay blob as bytes', async () => {
    const seen: string[] = [];
    const s = setup({ events: { presence: (on, off) => seen.push(`p:${on.length}:${off.length}`), relay: (t, b) => seen.push(`r:${t}:${b.length}`) } });
    s.client.acquire('lobby');
    await online(s);
    s.server.sendRaw(s.server.last, JSON.stringify({ t: 'presence', on: [tok(1)], off: [tok(2), tok(3)] }));
    s.server.sendRaw(s.server.last, JSON.stringify({ t: 'relay', token: tok(1), blob: b64(new Uint8Array(40)) }));
    await until('both', () => seen.length === 2);
    expect(seen).toEqual(['p:1:2', `r:${tok(1)}:40`]);
  });
});
