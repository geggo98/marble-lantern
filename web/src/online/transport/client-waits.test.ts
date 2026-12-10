/**
 * The waits of the signalling client after a close (transport spec, "Close codes and reconnect", "Mailbox requests", contract rule K4).
 * Expected values come from the spec: rows 1003, 1008 and 1009 of "Close codes" ("reconnect, first delay at least 60 s"); Public API ("retryNow():
 * user action after 'unreachable'"); criterion 14 ("in no window of 60 s are there more than 20 attempts"); "Mailbox requests" ("A request that the
 * queue holds when the socket closes resolves ... The client does not resend it on the next connection"); K4 (no need: resolve at once; with a need at
 * most 20 s). Origin of the cases: review of 2026-12-08.
 * Coverage contribution: the 'waiting' branch of retryNow, the floor of nudge, the queue flush of the backoff timer, the 20 s bound of a queued request.
 */
import { describe, expect, it } from 'vitest';
import { connectionId } from '../crypto/index.ts';
import V from '../crypto/vectors/protocol-v1.json' with { type: 'json' };
import type { ConnectionState } from './states.ts';
import { SignallingClient, type Reply } from './signalling-client.ts';
import { until, settle } from './testing/fake-clock.ts';
import { b64, hex, world } from './testing/helpers.ts';

const SECRET = hex(V.presence.connectionIds.installSecret);
function setup() {
  const w = world();
  const states: ConnectionState[] = [];
  const client = new SignallingClient({
    url: 'wss://signal.example.test/v2/ws', sockets: w.server.sockets, clock: w.clock,
    connectionId: (d) => connectionId(SECRET, d), random: () => 0.5, events: { state: (s) => states.push(s) },
  });
  return { ...w, client, states, last: () => states[states.length - 1]! };
}
const online = async (s: ReturnType<typeof setup>) => {
  await s.clock.advance(3001);
  await until('online', () => s.last().kind === 'online');
};
const delFrame = { t: 'mailbox.delete', inviteId: b64(new Uint8Array(32).fill(3)), cap: b64(new Uint8Array(32).fill(4)) } as const;

describe('the 60 s floor after close 1003, 1008 and 1009', () => {
  for (const code of [1003, 1008, 1009]) {
    it(`nudge() after ${code} does not shorten the wait below 60 s`, async () => {
      const s = setup();
      s.client.acquire('presence');
      await online(s);
      s.server.closeFromServer(s.server.last, code);
      await settle();
      s.client.nudge();
      await s.clock.advance(59_000);
      await settle();
      expect(s.server.conns).toHaveLength(1);
      await s.clock.advance(1_001);
      await until('reconnected', () => s.server.conns.length === 2);
    });
  }
  it('retryNow() in "waiting" does nothing: 25 calls in 25 s after 1008 start no attempt', async () => {
    const s = setup();
    s.client.acquire('presence');
    await online(s);
    s.server.closeFromServer(s.server.last, 1008);
    await settle();
    const attemptsBefore = s.server.attempts.length;
    for (let i = 0; i < 25; i++) {
      s.client.retryNow();
      await s.clock.advance(1_000);
      await settle();
    }
    expect(s.server.attempts.length).toBe(attemptsBefore);
    expect(s.last().kind).toBe('waiting');
  });
});

describe('a request that waits for a backoff', () => {
  it('resolves with closed when the last need ends during the wait, and is not sent on a later connection', async () => {
    const s = setup();
    const release = s.client.acquire('pairing');
    await online(s);
    s.server.closeFromServer(s.server.last, 1006);
    await settle();
    let outcome: Reply | null = null;
    void s.client.request(delFrame).then((r) => (outcome = r));
    release();
    await s.clock.advance(1_001); // the wait of 1 s ends: no need, so the queue is flushed at once, long before the 20 s bound
    await settle();
    expect(outcome).toEqual({ kind: 'closed' });
    expect(s.last().kind).toBe('idle');
    s.client.acquire('lobby');
    await s.clock.advance(3001);
    await until('online again', () => s.last().kind === 'online');
    await settle(20);
    expect(s.server.conns.flatMap((c) => c.frames('mailbox.delete'))).toHaveLength(0);
  });
  it('resolves with closed after 20 s when the need stays but the wait is long (rule K4)', async () => {
    const s = setup();
    s.client.acquire('pairing');
    await online(s);
    s.server.closeFromServer(s.server.last, 1008); // a wait of 60 s
    await settle();
    let outcome: Reply | null = null;
    void s.client.request(delFrame).then((r) => (outcome = r));
    await s.clock.advance(19_999);
    await settle();
    expect(outcome).toBeNull();
    await s.clock.advance(1);
    await settle();
    expect(outcome).toEqual({ kind: 'closed' });
    await s.clock.advance(60_000);
    await until('online again', () => s.last().kind === 'online');
    await settle(20);
    expect(s.server.conns.flatMap((c) => c.frames('mailbox.delete'))).toHaveLength(0);
  });
});
