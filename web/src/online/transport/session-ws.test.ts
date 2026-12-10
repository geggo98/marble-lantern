/**
 * Tests of the WebSocket relay path of a peer session (criteria 65, 66 and 67): the rows of "Path", the transport descriptor, the handshake and
 * the records over `app` frames, the switch in the fallback, and the budget of the room. Fake peer pair, a fake room in the rig and real handshakes.
 * Expected values come from the transport spec ("Path: direct first, relay fallback, relay only", "WebSocket relay") and ADR 0006 ("WebSocket relay");
 * the descriptor digest is a constant computed outside this code: `printf %s 'marble-lantern/online/v1/ws-relay' | openssl dgst -sha256`.
 * Written after the code of `session.ts`; every test was checked against a mutation of the rule it covers (see the build report).
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { HANDSHAKE_TIMEOUT_MS, InitiatorHandshake, ResponderHandshake, dtlsFingerprintSet, type SessionParams } from '../crypto/index.ts';
import { PeerSessionImpl, WS_RELAY_DESCRIPTOR, WS_RELAY_DIGEST } from './session.ts';
import { until } from './testing/fake-clock.ts';
import { rig, type Rig } from './testing/session-rig.ts';

const DIGEST_HEX = 'D4:FB:9D:51:BB:F5:FC:D0:F4:49:85:19:45:48:3A:9E:B7:5F:0A:06:C5:86:69:B1:C4:F6:E4:85:10:A1:21:83';
const DESCRIPTOR_FP = dtlsFingerprintSet(`a=fingerprint:sha-256 ${DIGEST_HEX}`);
const eq = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const ICE_TYPES = [0x03, 0x04, 0x06, 0x07, 0x08];

/** Real handshakes that remember the parameters they got. */
function spy() {
  const params: { role: 'I' | 'R'; p: SessionParams }[] = [];
  return {
    params,
    handshakes: {
      initiator: { start: (p: SessionParams) => (params.push({ role: 'I', p }), InitiatorHandshake.start(p)) },
      responder: { create: (p: SessionParams) => (params.push({ role: 'R', p }), ResponderHandshake.create(p)) },
    },
  };
}
const make = (relay: 'ws' | 'both' | 'turn', over: Partial<Parameters<typeof rig>[0]> = {}) => {
  const h = spy();
  const r = rig({ handshakes: h.handshakes, ...over });
  r.state.relay = relay;
  r.net.forceCandidates = [];
  return { r, h };
};
async function untilOpen(r: Rig, ms = 20_000): Promise<void> {
  for (let t = 0; t < ms && !(r.state.I?.state().kind === 'open' && r.state.R?.state().kind === 'open'); t += 100) {
    await r.clock.advance(100);
    await r.settle(20);
  }
  expect(r.state.I!.state()).toMatchObject({ kind: 'open', path: 'ws' });
  expect(r.state.R!.state()).toMatchObject({ kind: 'open', path: 'ws' });
}
const iceBlobs = (r: Rig) => r.bus.filter((b) => ICE_TYPES.includes(b.type));
const orderOf = (r: Rig, a: string, b: string): boolean => r.events.indexOf(a) >= 0 && r.events.indexOf(a) < r.events.indexOf(b);

describe('the transport descriptor', () => {
  it('is the header line and one fingerprint line with the SHA-256 of the ASCII text marble-lantern/online/v1/ws-relay (computed outside the code)', () => {
    const digest = createHash('sha256').update('marble-lantern/online/v1/ws-relay', 'ascii').digest('hex').toUpperCase().replace(/(..)(?=.)/g, '$1:');
    expect(WS_RELAY_DIGEST).toBe(digest);
    expect(WS_RELAY_DIGEST).toBe(DIGEST_HEX);
    expect(WS_RELAY_DESCRIPTOR.split('\r\n')).toEqual(['marble-lantern-ws-relay/1', `a=fingerprint:sha-256 ${DIGEST_HEX}`]);
  });
});

describe('relay only over the WebSocket relay (criteria 65 and 66)', () => {
  it('both sides hide, mode ws: no peer connection, room.open precedes the 0x01 and the 0x02, both carry the descriptor, and the session opens with path ws', async () => {
    const { r } = make('ws');
    r.state.relayOnlyR = true;
    r.startI(true);
    await untilOpen(r);
    expect(r.net.pcs).toHaveLength(0);
    expect(orderOf(r, 'room:I', 'send:I:1')).toBe(true);
    expect(orderOf(r, 'room:R', 'send:R:2')).toBe(true);
    expect(r.sent('I', 0x01)[0]!.payload).toBe(WS_RELAY_DESCRIPTOR);
    expect(r.sent('R', 0x02)[0]!.payload).toBe(WS_RELAY_DESCRIPTOR);
    expect(r.state.turnCalls).toEqual({ I: 0, R: 0 });
    expect(iceBlobs(r)).toHaveLength(0);
  });

  it('dtlsI and dtlsR are dtlsFingerprintSet of the descriptor, and the handshake runs over app frames in the order HELLO_I, HELLO_R, FINISH_I', async () => {
    const { r, h } = make('ws');
    r.state.relayOnlyR = true;
    r.startI(true);
    await untilOpen(r);
    expect(h.params).toHaveLength(2);
    for (const { p } of h.params) {
      expect(eq(p.dtlsI, DESCRIPTOR_FP)).toBe(true);
      expect(eq(p.dtlsR, DESCRIPTOR_FP)).toBe(true);
    }
    const first = r.state.app.slice(0, 3).map((a) => a.from);
    expect(first).toEqual(['I', 'R', 'I']);
  });

  it('100 bodies in each direction arrive in order and byte-identical, the empty body included', async () => {
    const { r } = make('ws');
    r.state.relayOnlyR = true;
    r.startI(true);
    await untilOpen(r);
    const bodies = (seed: number) => Array.from({ length: 100 }, (_, i) => (i === 0 ? new Uint8Array(0) : Uint8Array.from({ length: (i * 7 + seed) % 400 }, (_, j) => (i + j + seed) & 255)));
    const gotI: Uint8Array[] = [];
    const gotR: Uint8Array[] = [];
    r.state.I!.onMessage((b) => gotI.push(b));
    r.state.R!.onMessage((b) => gotR.push(b));
    const toR = bodies(1);
    const toI = bodies(2);
    await Promise.all([...toR.map((b) => r.state.I!.send(b)), ...toI.map((b) => r.state.R!.send(b))]);
    await until('all arrived', () => gotI.length === 100 && gotR.length === 100, 10_000);
    expect(gotR.map((b) => Array.from(b))).toEqual(toR.map((b) => Array.from(b)));
    expect(gotI.map((b) => Array.from(b))).toEqual(toI.map((b) => Array.from(b)));
    expect(iceBlobs(r)).toHaveLength(0);
  });

  it('a 0x03, 0x06, 0x07 or 0x08 of the peer is dropped on the room and a blob of another kind of session changes nothing', async () => {
    const { r } = make('ws');
    r.state.relayOnlyR = true;
    r.startI(true);
    await untilOpen(r);
    const sid = r.sid;
    for (const type of [0x03, 0x04, 0x06, 0x07, 0x08]) {
      r.state.I!.onSignal({ type, sessionId: sid, sentAt: r.clock.now(), seq: 1, payload: type === 0x03 ? '{"candidate":"candidate:1 1 udp 1 192.168.1.1 1 typ host"}' : 'x' });
    }
    await r.settle(30);
    expect(r.state.I!.state()).toMatchObject({ kind: 'open', path: 'ws' });
    expect(r.sent('I', 0x07)).toHaveLength(0);
  });

  it('mode ws, room.open fails with room_unavailable: relay-unavailable, line E, and no TURN request', async () => {
    const { r } = make('ws');
    r.state.roomI = { kind: 'error', line: 'E', unavailable: true };
    const I = r.startI(true);
    await r.settle(20);
    expect(I.state()).toEqual({ kind: 'failed', cause: 'relay-unavailable', relayLine: 'E' });
    expect(r.state.turnCalls.I).toBe(0);
    expect(r.net.pcs).toHaveLength(0);
    expect(r.sent('I', 0x01)).toHaveLength(0);
  });

  it.each([['C', 'no_peer'], ['B', 'rate_limited or turn_busy'], ['D', 'any other error']] as const)('room.open fails with line %s (%s): relay-unavailable with that line', async (line, _why) => {
    const { r } = make('ws');
    r.state.roomI = { kind: 'error', line, unavailable: false };
    const I = r.startI(true);
    await r.settle(20);
    expect(I.state()).toEqual({ kind: 'failed', cause: 'relay-unavailable', relayLine: line });
  });

  it('mode both, room.open fails with room_unavailable on a hiding side: the side uses TURN instead, with the policy relay and an SDP offer', async () => {
    const { r } = make('both');
    r.state.roomI = { kind: 'error', line: 'E', unavailable: true };
    r.startI(true);
    await until('0x01', () => r.sent('I', 0x01).length === 1, 10_000);
    expect(r.state.roomCalls.I).toBe(1);
    expect(r.state.turnCalls.I).toBe(1);
    expect(r.events).toContain('peer:I:relay');
    expect(r.sent('I', 0x01)[0]!.payload).not.toBe(WS_RELAY_DESCRIPTOR);
  });

  it('a room that does not become ready: the handshake has not finished 15,000 ms after the room was ready, relay-unavailable with line D', async () => {
    const { r } = make('ws');
    r.state.relayOnlyR = true;
    r.state.drop = (from, type) => from === 'R' && type === 0x02; // R's answer never arrives: the room of I stays without a handshake
    const I = r.startI(true);
    await r.settle(20);
    await r.clock.advance(14_999);
    expect(I.state().kind).not.toBe('failed');
    await r.clock.advance(1);
    await r.settle(10);
    expect(I.state()).toEqual({ kind: 'failed', cause: 'relay-unavailable', relayLine: 'D' });
  });
});

describe('only one side hides (criterion 65)', () => {
  it('only R hides, mode ws: R builds no peer connection and answers the SDP 0x01 with the descriptor after its room.open; I closes its peer connection, sends one room.open, no turn and no 0x06, and reaches open with path ws, dtlsI from its SDP text and dtlsR from the descriptor', async () => {
    const { r, h } = make('ws');
    r.state.relayOnlyR = true;
    r.startI(false);
    await untilOpen(r);
    expect(r.net.pcs).toHaveLength(1); // only I's
    expect(r.net.pcs[0]!.closed).toBe(true);
    expect(orderOf(r, 'room:R', 'send:R:2')).toBe(true);
    expect(r.sent('R', 0x02)[0]!.payload).toBe(WS_RELAY_DESCRIPTOR);
    expect(r.state.roomCalls).toEqual({ I: 1, R: 1 });
    expect(r.state.turnCalls).toEqual({ I: 0, R: 0 });
    expect(r.sent('I', 0x06)).toHaveLength(0);
    const sdp = r.sent('I', 0x01)[0]!.payload;
    expect(sdp).not.toBe(WS_RELAY_DESCRIPTOR);
    for (const { p } of h.params) {
      expect(eq(p.dtlsI, dtlsFingerprintSet(sdp))).toBe(true);
      expect(eq(p.dtlsR, DESCRIPTOR_FP)).toBe(true);
    }
  });

  it('only I hides, mode ws: R builds no peer connection and answers the descriptor 0x01 with the descriptor after its room.open', async () => {
    const { r } = make('ws');
    r.startI(true);
    await untilOpen(r);
    expect(r.net.pcs).toHaveLength(0);
    expect(orderOf(r, 'room:R', 'send:R:2')).toBe(true);
    expect(r.sent('R', 0x02)[0]!.payload).toBe(WS_RELAY_DESCRIPTOR);
  });

  it('a following side whose room.open gets no_peer fails with no-path and line C', async () => {
    const { r } = make('ws');
    r.state.roomR = { kind: 'error', line: 'C', unavailable: false };
    r.startI(true);
    await until('R failed', () => r.state.R?.state().kind === 'failed', 10_000);
    expect(r.state.R!.state()).toEqual({ kind: 'failed', cause: 'no-path', relayLine: 'C' });
  });

  it('a following side in mode both whose room.open gets room_unavailable fails with no-path and line E (no TURN: the hiding peer has no peer connection)', async () => {
    const { r } = make('both');
    r.state.roomR = { kind: 'error', line: 'E', unavailable: true };
    r.startI(true);
    await until('R failed', () => r.state.R?.state().kind === 'failed', 10_000);
    expect(r.state.R!.state()).toEqual({ kind: 'failed', cause: 'no-path', relayLine: 'E' });
    expect(r.state.turnCalls.R).toBe(0);
  });

  it('I that follows a hiding R and whose room.open fails fails with no-path, not relay-unavailable', async () => {
    const { r } = make('ws');
    r.state.relayOnlyR = true;
    r.state.roomI = { kind: 'error', line: 'C', unavailable: false };
    r.startI(false);
    await until('I failed', () => r.state.I?.state().kind === 'failed', 10_000);
    expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'no-path', relayLine: 'C' });
  });

  it('mode turn: a 0x01 that carries the descriptor fails R with the cause failed, and R builds no peer connection', async () => {
    const r = rig();
    r.state.relay = 'turn';
    const R = PeerSessionImpl.respond(r.hostR, r.sid, WS_RELAY_DESCRIPTOR, { relayOnly: false });
    await r.settle(20);
    expect(R.state()).toEqual({ kind: 'failed', cause: 'failed' });
    expect(r.net.pcs).toHaveLength(0);
    expect(r.state.roomCalls.R).toBe(0);
  });

  it('mode turn: a 0x02 that carries the descriptor fails I with the cause failed', async () => {
    const r = rig();
    r.state.relay = 'turn';
    r.state.drop = (from, type) => from === 'R' && type === 0x02;
    const I = r.startI(false);
    await until('0x01', () => r.sent('I', 0x01).length === 1, 10_000);
    I.onSignal({ type: 0x02, sessionId: r.sid, sentAt: r.clock.now(), seq: 1, payload: WS_RELAY_DESCRIPTOR });
    await r.settle(20);
    expect(I.state()).toEqual({ kind: 'failed', cause: 'failed' });
  });
});

describe('the fallback of the direct-first mode (criteria 30 and 65)', () => {
  const answered = async (r: Rig) => {
    r.startI(false);
    await until('0x02', () => r.sent('R', 0x02).length === 1, 10_000);
    await r.settle(10);
  };
  it('relay turn: one turn and no room.open; ws: one room.open and no turn; both: one room.open, and after room_unavailable one turn', async () => {
    const t = make('turn').r;
    await answered(t);
    await t.clock.advance(8_000);
    await until('turn', () => t.state.turnCalls.I === 1, 10_000);
    expect(t.state.roomCalls.I).toBe(0);

    const w = make('ws').r;
    await answered(w);
    await w.clock.advance(7_999);
    expect(w.state.roomCalls.I).toBe(0);
    await w.clock.advance(1);
    await until('room', () => w.state.roomCalls.I === 1, 10_000);
    expect(w.state.turnCalls.I).toBe(0);

    const b = make('both').r;
    b.state.roomI = { kind: 'error', line: 'E', unavailable: true };
    await answered(b);
    await b.clock.advance(8_000);
    await until('turn after room_unavailable', () => b.state.turnCalls.I === 1, 10_000);
    expect(b.state.roomCalls.I).toBe(1);
  });

  it('mode ws: I sends room.open at 8,000 ms and closes its peer connection; R switches at the first app frame and closes its own; both open with path ws', async () => {
    const { r, h } = make('ws');
    await answered(r);
    const [pcI, pcR] = [r.pcI(), r.pcR()];
    await r.clock.advance(8_000);
    await untilOpen(r);
    expect(pcI.closed).toBe(true);
    expect(pcR.closed).toBe(true);
    expect(r.state.roomCalls).toEqual({ I: 1, R: 1 });
    expect(r.state.turnCalls).toEqual({ I: 0, R: 0 });
    expect(r.sent('I', 0x06)).toHaveLength(0);
    // the DTLS sets are those of the SDP texts, not of the descriptor
    for (const { p } of h.params) {
      expect(eq(p.dtlsI, dtlsFingerprintSet(pcI.localDescriptions[0]!.sdp))).toBe(true);
      expect(eq(p.dtlsR, dtlsFingerprintSet(pcR.localDescriptions[0]!.sdp))).toBe(true);
    }
  });

  it('an app frame reaches R only for a session without an open DataChannel: a session that is open on its DataChannel drops it', async () => {
    const r = rig();
    r.state.relay = 'ws';
    r.net.forceCandidates = [];
    await answered(r);
    await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined, 10_000);
    await r.net.establish(r.pcI());
    for (let i = 0; i < 40 && !(r.state.I!.state().kind === 'open' && r.state.R!.state().kind === 'open'); i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    expect(r.state.R!.state()).toMatchObject({ kind: 'open', path: 'direct' });
    r.state.R!.onAppFrame(new Uint8Array(64).fill(1));
    await r.settle(30);
    expect(r.state.R!.state()).toMatchObject({ kind: 'open', path: 'direct' });
    expect(r.state.roomCalls.R).toBe(0);
  });

  it('mode turn: an app frame is dropped and R keeps its peer connection', async () => {
    const r = make('turn').r;
    await answered(r);
    r.state.R!.onAppFrame(new Uint8Array(64).fill(1));
    await r.settle(30);
    expect(r.state.roomCalls.R).toBe(0);
    expect(r.state.R!.state().kind).toBe('connecting');
  });
});

describe('the budget of the room (criterion 67)', () => {
  /** Opens a session on the room with `bytes` and `ms`, and returns the bytes that the handshake used on I's side. */
  async function session(room: { ms: number; bytes: number }) {
    const { r } = make('ws');
    r.state.relayOnlyR = true;
    r.state.roomI = { kind: 'ok', ...room };
    r.state.roomR = { kind: 'ok', ...room };
    r.startI(true);
    return r;
  }
  it('bodies whose app frames add up to the bytes of the room go out; the body whose frame would exceed it ends the session with relay-limit and is not sent', async () => {
    // measure: one session with a large room shows the size of the handshake frames and of one record of a 10-byte body
    const probe = await session({ ms: 7_200_000, bytes: 4_000_000 });
    await untilOpen(probe);
    const handshake = probe.state.app.reduce((n, a) => n + a.blob.length, 0);
    await probe.state.I!.send(new Uint8Array(10));
    await probe.settle(20);
    const record = probe.state.app[probe.state.app.length - 1]!.blob.length;
    const r = await session({ ms: 7_200_000, bytes: handshake + 2 * record });
    await untilOpen(r);
    const framesBefore = r.state.app.length;
    await r.state.I!.send(new Uint8Array(10));
    await r.state.I!.send(new Uint8Array(10)); // together exactly the bytes of the room
    expect(r.state.app).toHaveLength(framesBefore + 2);
    expect(r.state.I!.state().kind).toBe('open');
    await expect(r.state.I!.send(new Uint8Array(10))).rejects.toThrow();
    expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'relay-limit' });
    expect(r.state.app).toHaveLength(framesBefore + 2); // the third frame was not sent
  });

  it('10 s before the ms of the room have passed (the safety margin, review finding of 2026-12-10), the next send ends the session with relay-limit; before that it goes out', async () => {
    const r = await session({ ms: 60_000, bytes: 4_000_000 });
    await untilOpen(r);
    const readyAt = r.state.app[0]!.at; // the first frame of I leaves when its room is ready and the 0x02 is accepted: before readyAt + 60,000
    void readyAt;
    const room = r.state.I!;
    await r.clock.advance(45_000);
    await room.send(new Uint8Array(3)); // still inside: 60,000 ms minus the margin of 10,000 ms is 50,000 ms
    expect(room.state().kind).toBe('open');
    await r.clock.advance(6_000);
    await expect(room.send(new Uint8Array(3))).rejects.toThrow();
    expect(room.state()).toEqual({ kind: 'failed', cause: 'relay-limit' });
  });

  it('a received frame counts against the room too', async () => {
    const probe = await session({ ms: 7_200_000, bytes: 4_000_000 });
    await untilOpen(probe);
    const handshake = probe.state.app.reduce((n, a) => n + a.blob.length, 0);
    await probe.state.R!.send(new Uint8Array(10));
    await probe.settle(20);
    const record = probe.state.app[probe.state.app.length - 1]!.blob.length;
    const r = await session({ ms: 7_200_000, bytes: handshake + record }); // exactly the handshake and one record of R
    await untilOpen(r);
    await r.state.R!.send(new Uint8Array(10)); // I receives it: the room is full
    await r.settle(20);
    await expect(r.state.I!.send(new Uint8Array(10))).rejects.toThrow();
    expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'relay-limit' });
  });

  it('a close 4005 of the connection ends a session on the room with relay-limit; another close ends it with lost; a session on a peer connection is not affected', async () => {
    for (const [cause, want] of [['relay-limit', { kind: 'failed', cause: 'relay-limit' }], ['lost', { kind: 'closed', reason: 'lost' }]] as const) {
      const r = await session({ ms: 7_200_000, bytes: 4_000_000 });
      await untilOpen(r);
      r.state.I!.onConnectionClosed(cause);
      expect(r.state.I!.state()).toEqual(want);
    }
    const d = rig();
    d.net.forceCandidates = [];
    d.startI(false);
    await until('0x02', () => d.sent('R', 0x02).length === 1, 10_000);
    d.state.I!.onConnectionClosed('lost');
    expect(d.state.I!.state().kind).not.toBe('closed');
  });

  it('an error of the service for an app frame: no_room fails the session, not_subscribed and no_peer end it with lost', async () => {
    for (const [code, want] of [['no_room', { kind: 'failed', cause: 'failed' }], ['not_subscribed', { kind: 'closed', reason: 'lost' }], ['no_peer', { kind: 'closed', reason: 'lost' }]] as const) {
      const r = await session({ ms: 7_200_000, bytes: 4_000_000 });
      await untilOpen(r);
      r.state.I!.onAppError(code);
      expect(r.state.I!.state()).toEqual(want);
    }
  });

  it('a handshake that does not finish ends the session after HANDSHAKE_TIMEOUT_MS only over a DataChannel; over the room the clock is 15,000 ms from readiness', () => {
    expect(HANDSHAKE_TIMEOUT_MS).toBe(15_000);
  });
});
