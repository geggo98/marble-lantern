/**
 * Tests of the connect delay, the state `ended` and the manual reconnect of the signalling client (criteria 56, 57 and 58).
 * Expected values come from the transport spec ("Lifecycle", "Close codes and reconnect", "States and causes for P6") and the P3 spec
 * ("Connect delay", rules C5 and C6), never from the output of the client. The fake server closes a billed frame before the end of the
 * delay with 4002, as the P3 spec says, so a client that sends early fails by itself.
 * Contribution: the branches of `#onHello` (wait, relay), the new close codes of `#onServerClose`, `retryNow` and `wake`, and `request` in `ended`.
 */
import { describe, expect, it } from 'vitest';
import { connectionId } from '../crypto/index.ts';
import V from '../crypto/vectors/protocol-v1.json' with { type: 'json' };
import type { ConnectionState } from './states.ts';
import { SignallingClient, type RequestBody } from './signalling-client.ts';
import { until } from './testing/fake-clock.ts';
import { b64, hex, tok, world } from './testing/helpers.ts';

const SECRET = hex(V.presence.connectionIds.installSecret);

function setup() {
  const w = world();
  const states: ConnectionState[] = [];
  const client = new SignallingClient({
    url: 'wss://signal.example.test/v2/ws',
    sockets: w.server.sockets,
    clock: w.clock,
    connectionId: (d) => connectionId(SECRET, d),
    random: () => 0.5, // factor 1.0
    events: { state: (s) => states.push(s) },
  });
  return { ...w, client, states, last: () => states[states.length - 1]! };
}
const RELAY = (n = 1): RequestBody => ({ t: 'relay', token: tok(n), blob: b64(new Uint8Array(40).fill(n)) });
const online = async (s: ReturnType<typeof setup>) => {
  await s.clock.advance(3001);
  await until('online', () => s.last().kind === 'online');
};
const noSocketFor = async (s: ReturnType<typeof setup>, ms: number): Promise<void> => {
  const n = s.server.conns.length;
  await s.clock.advance(ms);
  expect(s.server.conns).toHaveLength(n);
};

describe('connect delay (criterion 56)', () => {
  it('no billed frame before hello + 3,000 ms, the claim leaves exactly then, and the state is delayed with readyAt in between', async () => {
    const s = setup();
    const t0 = s.clock.now();
    s.client.acquire('presence');
    await s.clock.advance(2999);
    expect(s.server.last.received).toHaveLength(0);
    expect(s.server.last.closedByServer).toBeNull();
    expect(s.last()).toEqual({ kind: 'delayed', attempt: 1, readyAt: t0 + 3000 });
    await s.clock.advance(1);
    await until('claim sent', () => s.server.last.received.length === 1);
    expect(s.server.last.received[0]!.msg?.t).toBe('claim');
    expect(s.server.last.received[0]!.at).toBe(t0 + 3000);
    await until('online', () => s.last().kind === 'online');
  });

  it('a request that arrives during the delay waits and leaves after the claim', async () => {
    const s = setup();
    s.client.acquire('presence');
    await s.clock.advance(1000);
    void s.client.request(RELAY());
    await s.clock.advance(1999);
    expect(s.server.last.received).toHaveLength(0);
    await s.clock.advance(1);
    await until('claim and relay sent', () => s.server.last.received.length === 2);
    expect(s.server.last.received.map((r) => r.msg?.t)).toEqual(['claim', 'relay']);
    expect(s.server.last.closedByServer).toBeNull();
  });

  it('the exact ping may leave during a long delay (25 s) and the service does not close', async () => {
    const s = setup();
    s.server.opts.wait = 60_000;
    s.client.acquire('presence');
    await s.clock.advance(25_000);
    expect(s.server.last.received.map((r) => r.text)).toEqual(['{"t":"ping"}']);
    expect(s.server.last.closedByServer).toBeNull();
    expect(s.last()).toMatchObject({ kind: 'delayed', attempt: 1 });
    await s.clock.advance(35_000);
    await until('online', () => s.last().kind === 'online');
  });

  const badHello: [string, Record<string, unknown>][] = [
    ['wait 2999', { wait: 2999 }],
    ['wait 60001', { wait: 60_001 }],
    ['wait 3000.5', { wait: 3000.5 }],
    ['wait as the string "3000"', { wait: '3000' }],
    ['no wait', { wait: undefined }],
    ['no relay', { relay: undefined }],
    ['relay "tcp"', { relay: 'tcp' }],
  ];
  it.each(badHello)('a hello with %s closes the socket with 1000, gives the cause protocol and sends no claim', async (_n, over) => {
    const s = setup();
    Object.assign(s.server.opts, over);
    s.client.acquire('presence');
    await s.clock.advance(1);
    await until('closed', () => s.server.last.closedByClient !== null);
    expect(s.server.last.closedByClient!.code).toBe(1000);
    expect(s.server.last.received).toHaveLength(0);
    expect(s.last()).toMatchObject({ kind: 'waiting', cause: 'protocol' });
  });

  it('accepts wait 3000 and 60000 and the three relay modes, and reports the mode of the hello', async () => {
    for (const [wait, relay] of [[3000, 'turn'], [60_000, 'ws'], [3000, 'both']] as const) {
      const s = setup();
      s.server.opts.wait = wait;
      s.server.opts.relay = relay;
      s.client.acquire('presence');
      await s.clock.advance(wait + 1);
      await until('online', () => s.last().kind === 'online');
      expect(s.client.relayMode()).toBe(relay);
    }
  });
});

describe('ended (criterion 57)', () => {
  const closes: [number, 'delay' | 'traffic' | 'relay-limit' | 'idle'][] = [
    [4002, 'delay'],
    [4003, 'traffic'],
    [4005, 'relay-limit'],
    [4004, 'idle'],
  ];
  it.each(closes)('after close %i the state is ended (%s), nothing reconnects in 10 minutes, and retryNow opens a socket with attempt 1', async (code, cause) => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    s.server.closeFromServer(s.server.last, code);
    await until('ended', () => s.last().kind === 'ended');
    expect(s.last()).toEqual({ kind: 'ended', cause });
    s.client.nudge(); // an `online` event or a page that becomes visible
    s.client.acquire('lobby');
    await noSocketFor(s, 10 * 60_000);
    expect(s.last()).toEqual({ kind: 'ended', cause });
    s.client.retryNow();
    expect(s.last()).toEqual({ kind: 'connecting', attempt: 1 });
    await s.clock.advance(3001);
    await until('online again', () => s.last().kind === 'online');
  });

  it('a request in ended resolves closed at once and opens no socket; a session request after 4004 reconnects on its own and leaves after the claim', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    s.server.closeFromServer(s.server.last, 4004);
    await until('ended', () => s.last().kind === 'ended');
    expect(await s.client.request(RELAY())).toEqual({ kind: 'closed' });
    expect(await s.client.sendPresence('k', tok(1), new Uint8Array(40).fill(1))).toEqual({ kind: 'closed' });
    expect(s.server.conns).toHaveLength(1);
    const reply = s.client.request(RELAY(2), { session: true });
    await until('second socket', () => s.server.conns.length === 2);
    expect(s.last()).toEqual({ kind: 'connecting', attempt: 1 });
    await s.clock.advance(2999);
    expect(s.server.last.received).toHaveLength(0);
    await s.clock.advance(1);
    await until('relay sent', () => s.server.last.frames('relay').length === 1);
    expect(s.server.last.received.map((r) => r.msg?.t)).toEqual(['claim', 'relay']);
    void reply;
  });

  it('a session request after 4002, 4003 or 4005 does not reconnect (only 4004 allows it)', async () => {
    for (const code of [4002, 4003, 4005]) {
      const s = setup();
      s.client.acquire('presence');
      await online(s);
      s.server.closeFromServer(s.server.last, code);
      await until('ended', () => s.last().kind === 'ended');
      expect(await s.client.request(RELAY(), { session: true })).toEqual({ kind: 'closed' });
      expect(s.server.conns).toHaveLength(1);
    }
  });
});

describe('Reconnect in waiting (criterion 58)', () => {
  it('during a wait of 32 s after refused upgrades, retryNow starts the next attempt within 1 s, and a second call 5 s later shortens nothing', async () => {
    const s = setup();
    s.server.opts.refuseUpgrade = true;
    s.client.acquire('presence');
    for (let i = 0; i < 200; i++) {
      const l = s.last();
      if (l.kind === 'waiting' && l.retryAt - s.clock.now() === 32_000) break;
      await s.clock.advance(500);
    }
    const w = s.last();
    expect(w.kind).toBe('waiting');
    const before = s.server.attempts.length;
    s.client.retryNow();
    await s.clock.advance(999);
    expect(s.server.attempts).toHaveLength(before);
    await s.clock.advance(1);
    expect(s.server.attempts).toHaveLength(before + 1);
    // the attempt fails again; its wait is long (60 s base after 6 failures); a second call 5 s after the first shortens nothing
    await s.clock.advance(4000);
    const w2 = s.last();
    expect(w2.kind).toBe('waiting');
    const retryAt = (w2 as { retryAt: number }).retryAt;
    s.client.retryNow();
    expect((s.last() as { retryAt: number }).retryAt).toBe(retryAt);
  });

  it('1 s after a close 1008, retryNow starts no attempt before 60 s after the close', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    const closedAt = s.clock.now();
    s.server.closeFromServer(s.server.last, 1008);
    await s.clock.advance(1000);
    s.client.retryNow();
    await s.clock.advance(58_998);
    expect(s.server.conns).toHaveLength(1);
    await s.clock.advance(2);
    expect(s.server.conns).toHaveLength(2);
    expect(s.server.attempts[1]! - closedAt).toBeGreaterThanOrEqual(60_000);
  });

  it('retryNow after the 10th attempt without hello starts attempt 1 again (unreachable)', async () => {
    const s = setup();
    s.server.opts.refuseUpgrade = true;
    s.client.acquire('presence');
    await s.clock.advance(10 * 60_000);
    expect(s.last().kind).toBe('unreachable');
    const n = s.server.attempts.length;
    s.client.retryNow();
    expect(s.server.attempts.length).toBe(n + 1);
    expect(s.last()).toEqual({ kind: 'connecting', attempt: 1 });
  });
});
