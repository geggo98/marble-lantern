/**
 * Tests of the peer session (spec "Peer session", criteria 30 to 37) with a fake peer connection pair and real handshakes.
 * Expected values come from the transport spec, ADR 0006 ("ICE restart", "Records, limits and close", "Errors") and the P1 spec.
 */
import { describe, expect, it } from 'vitest';
import { REPLY_DELAY_MS, dtlsFingerprintSet } from '../crypto/index.ts';
import type { SessionState } from './states.ts';
import { until } from './testing/fake-clock.ts';
import { rig, TURN_OK, type Rig } from './testing/session-rig.ts';
import { toHex } from './testing/helpers.ts';

const kinds = (r: Rig) => ({ I: r.state.I!.state().kind, R: r.state.R?.state().kind });
async function untilState(label: string, s: () => SessionState, kind: SessionState['kind']): Promise<void> {
  await until(`${label} ${kind}`, () => s().kind === kind, 10_000);
}
/** Brings a rig to the point where I accepted the `0x02`; no connectivity yet. */
async function answered(r: Rig, relayOnly = false) {
  r.startI(relayOnly);
  await until('0x02 sent', () => r.sent('R', 0x02).length === 1, 10_000);
  await r.settle(10);
  return r.state.I!;
}
/** Runs a full session: connected, handshaken, open. */
async function open(r: Rig, path: 'direct' | 'relay' = 'direct') {
  await answered(r, path === 'relay' && false);
  await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined, 10_000);
  await r.net.establish(r.pcI(), path);
  const I = r.state.I!, R = r.state.R!;
  // the handshake waits for REPLY_DELAY_MS twice
  for (let i = 0; i < 40 && !(I.state().kind === 'open' && R.state().kind === 'open'); i++) {
    await r.clock.advance(100);
    await r.settle(20);
  }
  expect(I.state().kind).toBe('open');
  expect(R.state().kind).toBe('open');
  return { I, R };
}

describe('direct first (criterion 30)', () => {
  it('the first configuration holds the stun list and no TURN URL, with iceTransportPolicy all and bundlePolicy max-bundle; R sends no turn', async () => {
    const r = rig({ stun: [{ urls: 'stun:a.example.test' }, { urls: ['stun:b.example.test'] }] });
    await answered(r);
    for (const pc of r.net.pcs) {
      expect(pc.configs[0]).toMatchObject({ iceTransportPolicy: 'all', bundlePolicy: 'max-bundle', iceServers: [{ urls: 'stun:a.example.test' }, { urls: ['stun:b.example.test'] }] });
      expect(JSON.stringify(pc.configs[0])).not.toContain('turn:');
    }
    await r.clock.advance(60_000);
    expect(r.state.turnCalls.R).toBe(0);
  });

  it('the data channel is negotiated, id 0, ordered, without retransmit limits', async () => {
    const r = rig();
    await answered(r);
    for (const pc of r.net.pcs) expect(pc.channel!.init).toEqual({ negotiated: true, id: 0, ordered: true });
  });

  it('at 7,999 ms after I accepted the 0x02 nothing happens; at 8,000 ms I sends one turn, setConfiguration with the servers, restartIce and a 0x06', async () => {
    const r = rig();
    await answered(r);
    const pc = r.pcI();
    await r.clock.advance(7_999);
    expect(r.state.turnCalls.I).toBe(0);
    expect(r.sent('I', 0x06)).toHaveLength(0);
    await r.clock.advance(1);
    await until('0x06', () => r.sent('I', 0x06).length === 1, 10_000);
    expect(r.state.turnCalls.I).toBe(1);
    expect(pc.restarts).toBe(1);
    expect(pc.configs).toHaveLength(2);
    expect(JSON.stringify(pc.configs[1])).toContain('turn:turn.cloudflare.com');
    expect(r.state.turnCalls.R).toBe(0);
  });

  it('a path that reached connected before 8,000 ms starts no fallback', async () => {
    const r = rig();
    await answered(r);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined);
    await r.net.establish(r.pcI());
    await r.clock.advance(60_000);
    expect(r.state.turnCalls.I).toBe(0);
    expect(r.sent('I', 0x06)).toHaveLength(0);
  });

  it('ICE state failed before 8,000 ms starts the fallback at once', async () => {
    const r = rig();
    await answered(r);
    r.pcI().setIceState('failed');
    await until('0x06', () => r.sent('I', 0x06).length === 1, 10_000);
    expect(r.state.turnCalls.I).toBe(1);
  });

  it('when the turn request fails with turn_unavailable the session fails at once with no-path, line A, and sends no 0x06', async () => {
    const r = rig();
    r.state.turnI = { kind: 'error', line: 'A' };
    await answered(r);
    await r.clock.advance(8_000);
    await untilState('I', () => r.state.I!.state(), 'failed');
    expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'no-path', relayLine: 'A' });
    expect(r.sent('I', 0x06)).toHaveLength(0);
    expect(r.pcI().closed).toBe(true);
  });

  // B-NF-5
  // Source: transport spec "Fallback failed" (the turn request of the fallback fails, the session fails at once with no-path) and "Logging" (errors reach callers as states).
  // Contribution: the rejection branch of the fallback's turn request in #fetchCredentials; before the fix it escaped as an unhandled rejection.
  it('when the fallback turn request rejects (contact deleted during setup) the session fails at once with no-path and nothing is left unhandled', async () => {
    const r = rig();
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => void unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      r.state.turnRejects = new RangeError('unknown contact');
      await answered(r);
      await r.clock.advance(8_000);
      await r.settle(20);
      await new Promise<void>((res) => setTimeout(res, 20)); // real tick: unhandledRejection fires after the microtask queue drains
      expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'no-path', relayLine: 'D' });
      expect(r.sent('I', 0x06)).toHaveLength(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('a relayed path that is not connected 15,000 ms after the credentials arrived fails with no-path, line D', async () => {
    const r = rig();
    await answered(r);
    await r.clock.advance(8_000);
    await until('0x06', () => r.sent('I', 0x06).length === 1, 10_000);
    await r.settle(10);
    await r.clock.advance(14_999);
    expect(r.state.I!.state().kind).not.toBe('failed');
    await r.clock.advance(1);
    await untilState('I', () => r.state.I!.state(), 'failed');
    expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'no-path', relayLine: 'D' });
  });

  // G-3; expected value: transport spec "Path", bullet "Fallback failed" (15,000 ms after the credentials arrived, line D) and "Interruptions and ICE restarts", Rationale; contribution: the restart branch that re-arms the relayed-path clock
  it('a restart during the setup after the fallback re-arms the clock: 15,000 ms after the restart (it reuses the young credentials) the session fails with no-path, line D', async () => {
    const r = rig();
    await answered(r);
    await r.clock.advance(8_000);
    await until('0x06', () => r.sent('I', 0x06).length === 1, 10_000);
    await r.settle(10);
    await r.clock.advance(2_000);
    const I = r.state.I!;
    I.onSignal({ type: 0x08, sessionId: r.sid, sentAt: r.clock.now(), seq: 500, payload: '' });
    await until('second 0x06', () => r.sent('I', 0x06).length === 2, 10_000); // R3-1: the credentials are 2 s old, the restart reuses them
    expect(r.state.turnCalls.I).toBe(1);
    await r.settle(40);
    await r.clock.advance(14_999);
    expect(I.state().kind).not.toBe('failed');
    await r.clock.advance(1);
    await untilState('I', () => I.state(), 'failed');
    expect(I.state()).toEqual({ kind: 'failed', cause: 'no-path', relayLine: 'D' });
  });
});

describe('relay only (criterion 31)', () => {
  it('every configuration is relay, the turn request precedes the 0x01, and no pc uses the policy all', async () => {
    const r = rig();
    r.state.relayOnlyR = true;
    r.startI(true);
    await until('0x02', () => r.sent('R', 0x02).length === 1, 10_000);
    expect(r.events.indexOf('turn:I')).toBeGreaterThanOrEqual(0);
    expect(r.events.indexOf('turn:I')).toBeLessThan(r.events.indexOf('send:I:1'));
    expect(r.events.filter((e) => e.startsWith('peer:'))).toEqual(['peer:I:relay', 'peer:R:relay']);
    expect(JSON.stringify(r.pcI().configs[0])).toContain('turn:turn.cloudflare.com');
  });

  it('R in relay-only mode asks for credentials before its 0x02', async () => {
    const r = rig();
    r.state.relayOnlyR = true;
    r.startI(false);
    await until('0x02', () => r.sent('R', 0x02).length === 1, 10_000);
    expect(r.events.indexOf('turn:R')).toBeLessThan(r.events.indexOf('send:R:2'));
    expect(r.pcR().configs.every((c) => c.iceTransportPolicy === 'relay')).toBe(true);
    expect(r.pcI().configs[0]!.iceTransportPolicy).toBe('all');
  });

  it('a fake that reports a host candidate leads to no 0x03 with it', async () => {
    const r = rig();
    r.net.forceCandidates = ['candidate:1 1 udp 2122260223 192.0.2.1 50000 typ host', 'candidate:3 1 udp 41885439 203.0.113.1 70000 typ relay raddr 0.0.0.0 rport 0'];
    r.startI(true);
    await until('0x03', () => r.sent('I', 0x03).length >= 1, 10_000);
    await r.settle(10);
    const payloads = r.sent('I', 0x03).map((b) => b.payload);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toContain('typ relay');
    expect(payloads.join('')).not.toContain('typ host');
  });

  it.each(['A', 'B', 'C', 'D'] as const)('a failed turn request (line %s) gives relay-unavailable with that line and no 0x01', async (line) => {
    const r = rig();
    r.state.turnI = { kind: 'error', line };
    r.startI(true);
    await untilState('I', () => r.state.I!.state(), 'failed');
    expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'relay-unavailable', relayLine: line });
    expect(r.sent('I', 0x01)).toHaveLength(0);
  });

  it('a relayed path that is not connected 15,000 ms after the credentials arrived gives line D; at 14,999 ms the session goes on', async () => {
    const r = rig();
    await answered(r, true);
    await r.clock.advance(14_999);
    expect(r.state.I!.state().kind).not.toBe('failed');
    await r.clock.advance(1);
    await untilState('I', () => r.state.I!.state(), 'failed');
    expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'relay-unavailable', relayLine: 'D' });
    expect(r.events.filter((e) => e === 'peer:I:all')).toHaveLength(0);
    expect(r.sent('I', 0x06)).toHaveLength(0); // no restart in relay-only mode
  });

  it('a directOnce session (relayOnly false) uses the policy all', async () => {
    const r = rig();
    await answered(r, false);
    expect(r.pcI().configs[0]!.iceTransportPolicy).toBe('all');
  });

  // Oracle: ADR 0007, "Controls", row "Hide my IP address from other players": the game must know whether a session can have sent an address. Contribution: `relayOnly` of both roles.
  it('a session says whether it was built relay-only, for both roles', async () => {
    const r = rig();
    r.state.relayOnlyR = true;
    const I = await answered(r, false);
    expect([I.relayOnly, r.state.R!.relayOnly]).toEqual([false, true]);
  });
});

describe('DTLS and the handshake (criteria 32, 33)', () => {
  it('setRemoteDescription receives exactly the received text', async () => {
    const r = rig();
    await answered(r);
    const offer = r.bus.find((b) => b.type === 0x01)!.payload;
    const answer = r.bus.find((b) => b.type === 0x02)!.payload;
    expect(r.pcR().remoteDescriptions[0]).toEqual({ type: 'offer', sdp: offer });
    expect(r.pcI().remoteDescriptions[0]).toEqual({ type: 'answer', sdp: answer });
    expect(r.pcI().localDescriptions[0]!.sdp).toBe(offer);
  });

  it('a full handshake over the fake channel opens both sessions: dtlsI and dtlsR come from the texts', async () => {
    const r = rig();
    const { I, R } = await open(r);
    expect(I.role).toBe('initiator');
    expect(R.role).toBe('responder');
    expect(I.state()).toEqual({ kind: 'open', path: 'direct' });
  });

  it('HELLO_R is not sent at 299 ms after HELLO_I arrived and is sent at 300 ms; FINISH_I likewise after HELLO_R', async () => {
    const r = rig();
    await answered(r);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined);
    await r.net.establish(r.pcI());
    await until('HELLO_I sent', () => r.pcI().channel!.sent.length === 1, 10_000);
    const t0 = r.pcI().channel!.sentAt[0]!;
    await r.settle(30);
    expect(REPLY_DELAY_MS).toBe(300);
    await r.clock.setTo(t0 + REPLY_DELAY_MS - 1);
    await r.settle(30);
    expect(r.pcR().channel!.sent).toHaveLength(0);
    await r.clock.setTo(t0 + REPLY_DELAY_MS);
    await until('HELLO_R', () => r.pcR().channel!.sent.length === 1, 10_000);
    const t1 = r.pcR().channel!.sentAt[0]!;
    expect(t1 - t0).toBe(300);
    await r.settle(30);
    await r.clock.setTo(t1 + REPLY_DELAY_MS - 1);
    await r.settle(30);
    expect(r.pcI().channel!.sent).toHaveLength(1);
    await r.clock.setTo(t1 + REPLY_DELAY_MS);
    await until('FINISH_I', () => r.pcI().channel!.sent.length === 2, 10_000);
  });

  it('no FINISH_I within 15,000 ms after the data channel opened ends the session: at 14,999 ms it goes on, at 15,000 ms it fails with timeout', async () => {
    const r = rig();
    await answered(r);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined);
    await r.net.establish(r.pcI());
    r.pcR().channel!.deliver = false; // HELLO_R never arrives
    await r.settle(30);
    await r.clock.advance(14_999);
    expect(r.state.I!.state().kind).toBe('handshake');
    await r.clock.advance(1);
    await untilState('I', () => r.state.I!.state(), 'failed');
    expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'timeout' });
  });

  it('a 0x06 with another DTLS fingerprint set ends the session', async () => {
    const r = rig();
    const { R } = await open(r);
    const other = r.pcI().localDescriptions[0]!.sdp.replace(/a=fingerprint:sha-256 .*/, 'a=fingerprint:sha-256 ' + Array(32).fill('AB').join(':'));
    expect(toHex(dtlsFingerprintSet(other))).not.toBe(toHex(dtlsFingerprintSet(r.bus[0]!.payload)));
    R.onSignal({ type: 0x06, sessionId: r.sid, sentAt: r.clock.now(), seq: 99, payload: other });
    await untilState('R', () => R.state(), 'failed');
    expect(R.state().kind).toBe('failed');
  });
});

describe('the answer of a restart', () => {
  it('a 0x07 whose DTLS fingerprint set differs from dtls_R ends the session; one with the right set is accepted', async () => {
    for (const good of [false, true]) {
      const r = rig();
      const { I } = await open(r);
      r.state.drop = (from, type) => from === 'R' && type === 0x07; // the real answer never arrives
      r.pcI().setIceState('failed');
      await until('0x06', () => r.sent('I', 0x06).length === 1, 10_000);
      const answer = r.bus.find((b) => b.type === 0x02)!.payload;
      const payload = good ? answer : answer.replace(/a=fingerprint:sha-256 .*/, 'a=fingerprint:sha-256 ' + Array(32).fill('CD').join(':'));
      expect(I.view().restartPending).toBe(true);
      I.onSignal({ type: 0x07, sessionId: r.sid, sentAt: r.clock.now(), seq: 77, payload });
      await r.settle(30);
      if (good) {
        expect(I.view().restartPending).toBe(false);
        expect(I.state().kind).not.toBe('failed');
      } else {
        expect(I.state()).toEqual({ kind: 'failed', cause: 'failed' });
      }
    }
  });
});

describe('failures end the session silently (criterion 34)', () => {
  const flip = (n: number) => (data: Uint8Array, index: number): Uint8Array[] => {
    if (index !== n) return [data];
    data[data.length >> 1] = data[data.length >> 1]! ^ 1;
    return [data];
  };
  const cases: [string, (r: Rig) => void][] = [
    ['HELLO_I', (r) => void (r.pcI().channel!.tamper = flip(0))],
    ['HELLO_R', (r) => void (r.pcR().channel!.tamper = flip(0))],
    ['FINISH_I', (r) => void (r.pcI().channel!.tamper = flip(1))],
    ['a replayed record', (r) => void (r.pcI().channel!.tamper = (d, i) => (i === 3 ? [d, d] : [d]))],
    ['a skipped record', (r) => void (r.pcI().channel!.tamper = (d, i) => (i === 3 ? [] : [d]))],
  ];
  it.each(cases)('after %s the sessions fail, the peer connection closes and nothing more is sent', async (name, setup) => {
    const r = rig();
    await answered(r);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined);
    setup(r);
    await r.net.establish(r.pcI());
    for (let i = 0; i < 30; i++) {
      await r.clock.advance(100);
      await r.settle(10);
      if (r.state.I!.state().kind === 'open') break;
    }
    if (name.includes('record')) {
      expect(r.state.I!.state().kind).toBe('open');
      for (let i = 0; i < 5; i++) await r.state.I!.send(new Uint8Array([i])).catch(() => undefined);
    }
    await r.clock.advance(20_000);
    await r.settle(20);
    const failed = [r.state.I!, r.state.R!].filter((s) => s.state().kind === 'failed');
    expect(failed.length, name).toBeGreaterThanOrEqual(1);
    for (const s of failed) expect(s.state()).toEqual({ kind: 'failed', cause: name.includes('record') || name.startsWith('HELLO') || name === 'FINISH_I' ? 'failed' : 'failed' });
    const counts = [r.pcI().channel!.sent.length, r.pcR().channel!.sent.length];
    await r.clock.advance(60_000);
    await r.settle(20);
    expect([r.pcI().channel!.sent.length, r.pcR().channel!.sent.length]).toEqual(counts);
    expect([r.pcI().closed, r.pcR().closed].some(Boolean)).toBe(true);
    expect(r.bus.filter((b) => b.type === 0x05)).toHaveLength(0); // a failure sends no hang-up (ADR 0006, "Errors", item 3)
  });

  it('a DataChannel message above 16,384 bytes or a text message before the handshake has finished fails the session', async () => {
    for (const bad of [new Uint8Array(16_385), 'text'] as const) {
      const r = rig();
      await answered(r);
      await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined);
      await r.net.establish(r.pcI());
      await r.settle(30);
      const ch = r.pcR().channel!;
      ch.onmessage?.({ data: bad });
      await untilState('R', () => r.state.R!.state(), 'failed');
    }
  });
});

describe('records and the message channel (criterion 35)', () => {
  it('100 bodies in each direction arrive in order and byte-identical, the empty body included', async () => {
    const r = rig();
    const { I, R } = await open(r);
    const gotR: Uint8Array[] = [];
    const gotI: Uint8Array[] = [];
    R.onMessage((b) => gotR.push(b));
    I.onMessage((b) => gotI.push(b));
    const bodies = Array.from({ length: 100 }, (_, i) => (i === 0 ? new Uint8Array(0) : new Uint8Array(i % 40).fill(i)));
    await Promise.all(bodies.map((b) => I.send(b)));
    await Promise.all(bodies.map((b) => R.send(b)));
    await until('delivered', () => gotR.length === 100 && gotI.length === 100, 15_000);
    expect(gotR.map(toHex)).toEqual(bodies.map(toHex));
    expect(gotI.map(toHex)).toEqual(bodies.map(toHex));
  });

  it('a body of 16,365 bytes is sent and one of 16,366 bytes is a RangeError', async () => {
    const r = rig();
    const { I, R } = await open(r);
    const got: Uint8Array[] = [];
    R.onMessage((b) => got.push(b));
    await I.send(new Uint8Array(16_365).fill(7));
    await expect(I.send(new Uint8Array(16_366))).rejects.toBeInstanceOf(RangeError);
    await until('arrived', () => got.length === 1, 10_000);
    expect(got[0]!.length).toBe(16_365);
  });

  it('close(normal) sends a close record, both sides end with normal and the peer connection closes within 1,000 ms', async () => {
    const r = rig();
    const { I, R } = await open(r);
    await I.close('normal');
    await untilState('R', () => R.state(), 'closed');
    expect(R.state()).toEqual({ kind: 'closed', reason: 'normal' });
    expect(I.state()).toEqual({ kind: 'closed', reason: 'normal' });
    await r.clock.advance(1000);
    expect(r.pcI().closed && r.pcR().closed).toBe(true);
  });

  it('close(player-left) ends the peer with player-left', async () => {
    const r = rig();
    const { I, R } = await open(r);
    await R.close('player-left');
    await untilState('I', () => I.state(), 'closed');
    expect(I.state()).toEqual({ kind: 'closed', reason: 'player-left' });
  });

  it('a transport close without a close record ends with lost, never player-left', async () => {
    const r = rig();
    const { I, R } = await open(r);
    r.pcI().channel!.close();
    await untilState('R', () => R.state(), 'closed');
    expect(R.state()).toEqual({ kind: 'closed', reason: 'lost' });
    expect(I.state()).toEqual({ kind: 'closed', reason: 'lost' });
  });

  it('send waits while bufferedAmount exceeds 1,048,576 bytes and goes on at the bufferedamountlow event (threshold 262,144)', async () => {
    const r = rig();
    const { I } = await open(r);
    const ch = r.pcI().channel!;
    const before = ch.sent.length;
    (ch as { bufferedAmount: number }).bufferedAmount = 1_048_577;
    const p = I.send(new Uint8Array(10));
    await r.settle(30);
    expect(ch.sent.length).toBe(before);
    expect(ch.bufferedAmountLowThreshold).toBe(262_144);
    (ch as { bufferedAmount: number }).bufferedAmount = 0;
    ch.onbufferedamountlow?.();
    await p;
    expect(ch.sent.length).toBe(before + 1);
  });
});

describe('records with a fake record channel (criterion 35, limits)', () => {
  const tag = (...b: number[]) => Uint8Array.from(b);
  function fakeHandshakes(recordsLeft: number) {
    const log = { closeReasons: [] as number[], destroyed: 0 };
    const mkChannel = (role: 'initiator' | 'responder') => {
      let left = recordsLeft;
      return {
        role,
        get dataRecordsLeft() { return left; },
        seal: async (body: Uint8Array) => (left--, Uint8Array.from([0x10, ...body])),
        sealClose: async (reason: number) => (log.closeReasons.push(reason), tag(0x20, reason)),
        open: async (rec: Uint8Array) => (rec[0] === 0x10 ? { kind: 'app' as const, body: rec.slice(1) } : { kind: 'close' as const, reason: rec[1]! }),
        destroy: () => void log.destroyed++,
      };
    };
    return {
      log,
      handshakes: {
        initiator: { start: async () => ({ helloI: tag(1), hs: { onHelloR: async (_m: Uint8Array, now: number) => ({ finishI: tag(3), sendNotBefore: now, channel: mkChannel('initiator') }), expired: () => false, destroy: () => void log.destroyed++ } }) },
        responder: { create: () => ({ onHelloI: async (_m: Uint8Array, now: number) => ({ helloR: tag(2), sendNotBefore: now }), onFinishI: async () => mkChannel('responder'), expired: () => false, destroy: () => void log.destroyed++ }) },
      },
    };
  }
  it('with dataRecordsLeft 1 the side sends one app record and then a close record with reason 1; both end with record-limit', async () => {
    const f = fakeHandshakes(1);
    const r = rig({ handshakes: f.handshakes });
    const { I, R } = await open(r);
    await I.send(tag(9));
    await untilState('I', () => I.state(), 'closed');
    expect(I.state()).toEqual({ kind: 'closed', reason: 'record-limit' });
    expect(f.log.closeReasons).toEqual([1]);
    await untilState('R', () => R.state(), 'closed');
    expect(R.state()).toEqual({ kind: 'closed', reason: 'record-limit' });
    expect(r.pcI().channel!.sent.map((m) => [...m])).toEqual([[1], [3], [0x10, 9], [0x20, 1]]);
  });
  it('86,400,000 ms after the data channel opened the side sends a close record with reason 2 and ends with lifetime: not at 86,399,999 ms', async () => {
    const f = fakeHandshakes(100);
    const r = rig({ handshakes: f.handshakes });
    const { I } = await open(r);
    const t = r.clock.now();
    const opened = r.pcI().channel!.sentAt[0]!; // the HELLO_I leaves at the opening of the channel
    await r.clock.setTo(opened + 86_399_999);
    expect(I.state().kind).toBe('open');
    await r.clock.setTo(opened + 86_400_000);
    await untilState('I', () => I.state(), 'closed');
    expect(I.state()).toEqual({ kind: 'closed', reason: 'lifetime' });
    expect(f.log.closeReasons).toContain(2);
    void t;
  });
  it('the record limit goes before the lifetime when both apply', async () => {
    const f = fakeHandshakes(0); // no data record left
    const r = rig({ handshakes: f.handshakes });
    const { I } = await open(r);
    await r.clock.advance(86_400_000);
    await untilState('I', () => I.state(), 'closed');
    expect(I.state()).toEqual({ kind: 'closed', reason: 'record-limit' });
    expect(f.log.closeReasons).toEqual([1]);
  });
});

describe('a new session after lost (criterion 36)', () => {
  it('uses a new session ID, a new peer connection and a new handshake, and a record of the old session fails on the new channel', async () => {
    const r = rig();
    const first = await open(r);
    const oldRecord = (() => r.pcI().channel!.sent[2] ?? new Uint8Array(40))();
    r.pcI().channel!.close();
    await untilState('I', () => first.I.state(), 'closed');
    expect(first.I.state()).toEqual({ kind: 'closed', reason: 'lost' });
    const n = r.net.pcs.length;
    r.state.R = undefined;
    r.sid.fill(0x78);
    const I2 = r.startI();
    await until('0x02', () => r.sent('R', 0x02).length === 2, 10_000);
    await until('linked', () => r.net.partnerOf(r.net.pcs[n]!) !== undefined, 10_000);
    expect(r.net.pcs.length).toBe(n + 2);
    await r.net.establish(r.net.pcs[n]!);
    for (let i = 0; i < 40 && I2.state().kind !== 'open'; i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    expect(I2.state().kind).toBe('open');
    expect(toHex(I2.sessionId)).not.toBe(toHex(first.I.sessionId));
    // replay of a record of the old session on the new channel
    r.net.pcs[n + 1]!.channel!.onmessage?.({ data: oldRecord.buffer.slice(oldRecord.byteOffset, oldRecord.byteOffset + oldRecord.byteLength) });
    await untilState('R2', () => r.state.R!.state(), 'failed');
  });
});

describe('interruptions and ICE restarts (criterion 37)', () => {
  // R3-2; expected value: transport spec goal 9 and rationale "a bound ends a session that cannot recover", 30 s as for an unanswered 0x06 and 0x08, MDN RTCIceTransport.state (stays new until remote candidates); contribution: the bound of R after its 0x02 in direct-first setup (#runResponder)
  it('R in direct-first setup whose I sends nothing more ends the session at 30,000 ms after its 0x02, not at 29,999 ms', async () => {
    const r = rig();
    await answered(r);
    const R = r.state.R!;
    r.state.drop = () => true; // I vanishes: no candidate and no 0x06 reach R, its ICE state stays new
    r.pcI().channel!.partner = null; // and the fake link does not tell R that I closed
    r.pcR().channel!.partner = null;
    r.state.I!.destroy();
    await r.clock.advance(29_999);
    expect(R.state().kind).toBe('connecting');
    await r.clock.advance(1);
    await untilState('R', () => R.state(), 'failed');
    expect(R.state()).toEqual({ kind: 'failed', cause: 'timeout' });
  });

  // R2-3; expected value: transport spec "Interruptions and ICE restarts" rationale (a bound ends a session that cannot recover) and goal 9, 30 s as for an unanswered 0x06; contribution: the bound of an unanswered 0x08 in setup (#interruption, responder branch)
  it('R in setup whose ICE fails and whose 0x08 stays unanswered ends the session at 30,000 ms, not at 29,999 ms', async () => {
    const r = rig();
    await answered(r);
    const R = r.state.R!;
    r.state.drop = () => true; // I vanishes before the DataChannel opens: no signal reaches R any more
    r.pcI().channel!.partner = null; // and the fake link does not tell R that I closed
    r.pcR().channel!.partner = null;
    r.state.I!.destroy();
    r.pcR().setIceState('failed');
    await until('0x08', () => r.sent('R', 0x08).length === 1, 10_000);
    await r.clock.advance(29_999);
    expect(R.state().kind).toBe('connecting');
    await r.clock.advance(1);
    await untilState('R', () => R.state(), 'failed');
    expect(R.state()).toEqual({ kind: 'failed', cause: 'timeout' });
  });

  it('disconnected for 4,999 ms starts nothing; at 5,000 ms I sends a 0x06 and R a 0x08; the state is interrupted', async () => {
    for (const side of ['I', 'R'] as const) {
      const r = rig();
      const { I, R } = await open(r);
      const pc = side === 'I' ? r.pcI() : r.pcR();
      pc.setIceState('disconnected');
      await r.clock.advance(4_999);
      expect(r.sent(side, side === 'I' ? 0x06 : 0x08)).toHaveLength(0);
      await r.clock.advance(1);
      await until('signal', () => r.sent(side, side === 'I' ? 0x06 : 0x08).length === 1, 10_000);
      expect((side === 'I' ? I : R).state().kind).toBe('interrupted');
      void R;
    }
  });

  it('a restart that connects again brings the session back to open without a new handshake', async () => {
    const r = rig();
    const { I, R } = await open(r);
    const handshakeFrames = r.pcI().channel!.sent.length;
    r.pcI().setIceState('disconnected');
    r.pcR().setIceState('disconnected');
    await r.clock.advance(5_000);
    await until('0x06', () => r.sent('I', 0x06).length >= 1, 10_000);
    await until('0x07', () => r.sent('R', 0x07).length >= 1, 10_000);
    r.pcI().setIceState('connected');
    r.pcR().setIceState('connected');
    await until('open', () => I.state().kind === 'open' && R.state().kind === 'open', 10_000);
    expect(r.pcI().channel!.sent.length).toBe(handshakeFrames);
  });

  it('an unanswered 0x06 ends the session at 30,000 ms, not at 29,999 ms', async () => {
    const r = rig();
    const { I } = await open(r);
    r.state.drop = (from, type) => from === 'I' && type === 0x06;
    r.pcI().setIceState('failed');
    await until('0x06 sent', () => r.sent('I', 0x06).length === 1, 10_000);
    await r.settle(10);
    const t = r.sent('I', 0x06)[0]!.at;
    await r.clock.setTo(t + 29_999);
    expect(I.state().kind).toBe('interrupted');
    await r.clock.setTo(t + 30_000);
    await untilState('I', () => I.state(), 'closed');
    expect(I.state()).toEqual({ kind: 'closed', reason: 'lost' });
  });

  it('3 restarts in a row without connected end the session with lost', async () => {
    const r = rig();
    const { I } = await open(r);
    for (let i = 0; i < 3; i++) {
      r.pcI().setIceState('failed');
      await until(`0x06 #${i + 1}`, () => r.sent('I', 0x06).length === i + 1, 10_000);
      await until(`0x07 #${i + 1}`, () => r.sent('R', 0x07).length === i + 1, 10_000);
      await r.settle(10);
    }
    expect(I.state().kind).toBe('interrupted');
    r.pcI().setIceState('failed');
    await untilState('I', () => I.state(), 'closed');
    expect(I.state()).toEqual({ kind: 'closed', reason: 'lost' });
    expect(r.sent('I', 0x06)).toHaveLength(3);
  });

  // G-2; expected value: transport spec "Interruptions and ICE restarts" (3 restarts in a row, then lost) and "Path" (one relay pass per fallback); contribution: the 0x08 branch of the restart bound
  it('a peer that sends a 0x08 again and again gets 3 restarts and no further turn request, then the session ends with lost', async () => {
    const r = rig();
    await answered(r, true);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined);
    await r.net.establish(r.pcI(), 'relay');
    for (let i = 0; i < 40 && r.state.I!.state().kind !== 'open'; i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    const I = r.state.I!;
    expect(r.state.turnCalls.I).toBe(1); // the first relay pass
    for (let i = 0; i < 4 && I.state().kind !== 'closed'; i++) {
      I.onSignal({ type: 0x08, sessionId: r.sid, sentAt: r.clock.now(), seq: 500 + i, payload: '' });
      await r.settle(40);
      await r.clock.advance(1_000);
      await r.settle(40);
    }
    expect(r.sent('I', 0x06)).toHaveLength(3);
    expect(r.state.turnCalls.I).toBe(1); // R3-1: the credentials are 3 s old, the restarts reuse them
    expect(I.state()).toEqual({ kind: 'closed', reason: 'lost' });
  });

  // R3-1; expected value: transport spec :592 (new credentials 540 s after the current ones arrived) and :620 (a restart goes "with TURN credentials", not fresh ones), signal spec :300 (about 4 credentials per 30-minute relayed game); contribution: the restart branch of #restart that reuses young credentials
  it('restarts that connect again between them draw no new credentials within their lifetime of 600 s; the renewal 540 s after the credentials arrived draws one', async () => {
    const r = rig();
    await answered(r, true);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined);
    await r.net.establish(r.pcI(), 'relay');
    for (let i = 0; i < 40 && r.state.I!.state().kind !== 'open'; i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    const I = r.state.I!;
    const credsAt = r.bus.find((b) => b.type === 0x01)!.at;
    expect(r.state.turnCalls.I).toBe(1);
    for (let i = 0; i < 10; i++) {
      I.onSignal({ type: 0x08, sessionId: r.sid, sentAt: r.clock.now(), seq: 600 + i, payload: '' });
      await until(`0x06 #${i + 1}`, () => r.sent('I', 0x06).length === i + 1, 10_000);
      await until(`0x07 #${i + 1}`, () => r.sent('R', 0x07).length === i + 1, 10_000);
      r.pcI().setIceState('connected'); // the restart succeeded: the bound of 3 starts again, at I and at R (delegated decision of 2026-12-09)
      r.pcR().setIceState('connected');
      await r.settle(20);
      await r.clock.advance(1_000);
    }
    expect(I.state().kind).toBe('open');
    expect(r.sent('I', 0x06)).toHaveLength(10);
    expect(r.state.turnCalls.I).toBe(1);
    await r.clock.setTo(credsAt + 540_000);
    await until('renewal', () => r.state.turnCalls.I === 2, 10_000);
    expect(r.state.turnCalls.I).toBe(2);
  });

  // A-NF-2; expected value: transport spec :592 (new credentials 540 s after the current ones arrived) and :620 (a restart goes "with TURN credentials"), signal spec "TURN credentials" (4 credentials per 30-minute relayed game), R3-1; contribution: the in-flight case of the renewal branch of #restart (credentials requested but not yet arrived)
  it('a 0x08 that arrives while the turn request of a renewal is in flight draws no second turn request', async () => {
    const r = rig();
    await answered(r, true);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined);
    await r.net.establish(r.pcI(), 'relay');
    for (let i = 0; i < 40 && r.state.I!.state().kind !== 'open'; i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    const I = r.state.I!;
    const credsAt = r.bus.find((b) => b.type === 0x01)!.at;
    expect(r.state.turnCalls.I).toBe(1);
    r.state.turnDelayMs = 200;
    await r.clock.setTo(credsAt + 540_000);
    await until('renewal request', () => r.state.turnCalls.I === 2, 10_000);
    await r.clock.advance(100); // the reply is still 100 ms away
    I.onSignal({ type: 0x08, sessionId: r.sid, sentAt: r.clock.now(), seq: 900, payload: '' });
    await r.settle(40);
    await r.clock.advance(1_000);
    await r.settle(40);
    expect(r.state.turnCalls.I).toBe(2);
  });

  it('on a relayed path, at 540 s after the credentials arrived, one turn request and one restart follow; not at 539.999 s', async () => {
    const r = rig();
    await answered(r, true);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined);
    await r.net.establish(r.pcI(), 'relay');
    for (let i = 0; i < 40 && r.state.I!.state().kind !== 'open'; i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    const credsAt = r.bus.find((b) => b.type === 0x01)!.at; // the 0x01 leaves in the same fake millisecond as the credentials arrive
    expect(r.state.turnCalls.I).toBe(1);
    await r.clock.setTo(credsAt + 539_999);
    expect(r.state.turnCalls.I).toBe(1);
    expect(r.sent('I', 0x06)).toHaveLength(0);
    await r.clock.setTo(credsAt + 540_000);
    await until('renewal', () => r.state.turnCalls.I === 2 && r.sent('I', 0x06).length === 1, 10_000);
    expect(r.pcI().restarts).toBe(1);
    expect(r.pcI().configs).toHaveLength(2);
  });

  it('R in relay-only mode asks for new credentials at 540 s and sends a 0x08; I, which uses no relay credentials, asks for none', async () => {
    const r = rig();
    r.state.relayOnlyR = true;
    await answered(r, false);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined);
    await r.net.establish(r.pcI(), 'relay');
    for (let i = 0; i < 40 && r.state.R!.state().kind !== 'open'; i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    const credsAt = r.bus.find((b) => b.type === 0x02)!.at;
    await r.clock.setTo(credsAt + 539_999);
    expect(r.state.turnCalls.R).toBe(1);
    await r.clock.setTo(credsAt + 540_000);
    await until('renewal', () => r.state.turnCalls.R === 2 && r.sent('R', 0x08).length >= 1, 10_000);
    expect(r.state.turnCalls.I).toBe(0);
  });

  it('on a direct path the renewal asks for nothing', async () => {
    const r = rig();
    await open(r);
    await r.clock.advance(700_000);
    expect(r.state.turnCalls).toEqual({ I: 0, R: 0 });
  });
});

describe('signalling of a session', () => {
  it('cancelling before the handshake has finished sends one 0x05 and closes the peer connection', async () => {
    const r = rig();
    const I = await answered(r);
    await I.close('normal');
    expect(r.sent('I', 0x05)).toHaveLength(1);
    expect(r.pcI().closed).toBe(true);
    await untilState('R', () => r.state.R!.state(), 'closed');
  });

  it('a failure sends no 0x05', async () => {
    const r = rig();
    r.state.turnI = { kind: 'error', line: 'A' };
    await answered(r);
    await r.clock.advance(8_000);
    await untilState('I', () => r.state.I!.state(), 'failed');
    expect(r.bus.filter((b) => b.type === 0x05)).toHaveLength(0);
  });

  it('candidates: a 0x03 payload that is a JSON object with a candidate string of at most 1,024 characters reaches addIceCandidate, others are dropped', async () => {
    const r = rig();
    await answered(r);
    const R = r.state.R!;
    const mk = (payload: string, seq: number) => R.onSignal({ type: 0x03, sessionId: r.sid, sentAt: r.clock.now(), seq: 100 + seq, payload });
    mk(JSON.stringify({ candidate: 'candidate:9 1 udp 1 192.0.2.9 9 typ host', sdpMid: '0', sdpMLineIndex: 0 }), 1);
    const base = 'candidate:9 1 udp 1 192.0.2.9 9 typ host ';
    mk(JSON.stringify({ candidate: base + 'x'.repeat(1024 - base.length) }), 2);
    mk(JSON.stringify({ candidate: base + 'x'.repeat(1025 - base.length) }), 3);
    mk('not json', 4);
    mk('[1]', 5);
    mk(JSON.stringify({ candidate: 5 }), 6);
    await r.settle(30);
    const added = r.pcR().addedCandidates.map((c) => c.candidate.length);
    expect(added.slice(-2)).toEqual([40, 1024]);
    expect(added.filter((n) => n === 1025)).toHaveLength(0);
  });

  it('a send outcome of offline fails the session with peer-offline, hidden with hidden', async () => {
    for (const [outcome, cause] of [['offline', 'peer-offline'], ['hidden', 'hidden'], ['not-connected', 'peer-offline']] as const) {
      const r = rig();
      r.state.sendOutcome = outcome;
      const I = r.startI();
      await untilState('I', () => I.state(), 'failed');
      expect(I.state()).toEqual({ kind: 'failed', cause });
    }
  });

  it('an unanswered 0x01 fails with timeout at 30,000 ms, not at 29,999 ms', async () => {
    const r = rig();
    r.state.drop = (from, type) => from === 'I' && type === 0x01;
    const I = r.startI();
    await until('0x01', () => r.sent('I', 0x01).length === 1, 10_000);
    await r.settle(10);
    const t = r.sent('I', 0x01)[0]!.at;
    await r.clock.setTo(t + 29_999);
    expect(I.state().kind).toBe('signalling');
    await r.clock.setTo(t + 30_000);
    await untilState('I', () => I.state(), 'failed');
    expect(I.state()).toEqual({ kind: 'failed', cause: 'timeout' });
  });

  it('endGlare closes the peer connection without a 0x05 and ends with glare', async () => {
    const r = rig();
    const I = await answered(r);
    I.endGlare();
    expect(I.state()).toEqual({ kind: 'closed', reason: 'glare' });
    expect(r.pcI().closed).toBe(true);
    expect(r.bus.filter((b) => b.type === 0x05)).toHaveLength(0);
  });

  it('destroy() closes the peer connection in the same task', async () => {
    const r = rig();
    const I = await answered(r);
    I.destroy();
    expect(r.pcI().closed).toBe(true);
  });

  it('the view for the acceptance rules: awaitingAnswer until the 0x02 is accepted', async () => {
    const r = rig();
    r.state.drop = (from, type) => from === 'R' && type === 0x02;
    const I = r.startI();
    await until('0x01', () => r.sent('I', 0x01).length === 1, 10_000);
    await r.settle(10);
    expect(I.view()).toEqual({ role: 'initiator', awaitingAnswer: true, restartPending: false });
    expect(TURN_OK.kind).toBe('ok');
  });
  // B-NF-3; expected value: transport spec :532 (a session is live until a hang-up, a close, a failure, or 30 s without an answer to its 0x01) and "Records and the message channel for P5" (:606-616); contribution: the initiator branch of the 30 s answer clock that a late send reply must not arm once the data channel has opened
  it('a send reply that arrives late, after the session opened, does not start the 30 s answer clock of the initiator', async () => {
    const r = rig();
    r.state.sendReplyDelayMs.I = 10_000;
    const I = r.startI();
    await until('0x01', () => r.sent('I', 0x01).length === 1, 10_000);
    await until('0x02', () => r.sent('R', 0x02).length === 1, 10_000);
    await r.settle(10);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined, 10_000);
    await r.net.establish(r.pcI(), 'direct');
    for (let i = 0; i < 40 && !(I.state().kind === 'open' && r.state.R!.state().kind === 'open'); i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    expect(I.state().kind).toBe('open');
    await r.clock.advance(10_000); // the late reply of the 0x01 arrives
    await r.settle(20);
    await r.clock.advance(31_000);
    await r.settle(20);
    expect(I.state().kind).toBe('open');
  });

  // B-NF-3; expected value as above; contribution: the responder branch of the same clock, and the late failure outcome
  it('a send reply to the 0x02 that arrives late, after the session opened, neither starts the 30 s clock nor fails the session', async () => {
    for (const late of ['sent', 'not-connected'] as const) {
      const r = rig();
      r.state.sendReplyDelayMs.R = 10_000;
      r.state.sendOutcomeLate = late;
      const I = r.startI();
      await until('0x02', () => r.sent('R', 0x02).length === 1, 10_000);
      await r.settle(10);
      await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined, 10_000);
      await r.net.establish(r.pcI(), 'direct');
      for (let i = 0; i < 40 && !(I.state().kind === 'open' && r.state.R!.state().kind === 'open'); i++) {
        await r.clock.advance(100);
        await r.settle(20);
      }
      expect(r.state.R!.state().kind).toBe('open');
      await r.clock.advance(10_000);
      await r.settle(20);
      await r.clock.advance(31_000);
      await r.settle(20);
      expect(r.state.R!.state().kind).toBe('open');
      expect(I.state().kind).toBe('open');
    }
  });
});
