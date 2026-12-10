/**
 * Tests of the bounds of a peer session that the delegated decisions of 2026-12-09 and owner decision D11 add (criteria 60 to 63 and 68):
 * remote candidates per generation, implausible addresses, restart offers at R, R's 30 s clock, the reuse of TURN credentials and the
 * monitor of a relayed path. Fake peer pair and real handshakes, as session.test.ts.
 * Expected values come from the transport spec ("Peer session", "Interruptions and ICE restarts", "TURN credentials", "Monitor of the
 * relayed path") and the numbers of criteria 60 to 63 and 68, never from the output of the code.
 */
import { describe, expect, it } from 'vitest';
import { PeerSessionImpl } from './session.ts';
import { until } from './testing/fake-clock.ts';
import { rig, type Rig } from './testing/session-rig.ts';

const candidate = (addr: string, n = 1): string => JSON.stringify({ candidate: `candidate:${n} 1 udp 2122260223 ${addr} ${50_000 + n} typ host`, sdpMid: '0', sdpMLineIndex: 0 });
const addr = (i: number): string => `198.51.100.${(i % 250) + 1}`;
const sig = (r: Rig, type: number, payload: string) => ({ type, sessionId: r.sid, sentAt: r.clock.now(), seq: 1, payload });
const FP = 'a=fingerprint:sha-256 ' + Array.from({ length: 32 }, (_, i) => (i * 7 + 3).toString(16).padStart(2, '0').toUpperCase()).join(':');
const sdp = (lines: string[] = [], fp = FP): string => ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', fp, ...lines, 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', ''].join('\r\n');
const candLine = (a: string, n = 1): string => `a=candidate:${n} 1 udp 2122260223 ${a} ${50_000 + n} typ host`;

/** Brings a rig to the point where I accepted the `0x02`; no candidate comes from the fake peers. */
async function answered(r: Rig) {
  r.net.forceCandidates = [];
  r.startI();
  await until('0x02 sent', () => r.sent('R', 0x02).length === 1, 10_000);
  await r.settle(10);
  return r.state.I!;
}
async function open(r: Rig, path: 'direct' | 'relay' = 'direct') {
  await answered(r);
  await until('linked', () => r.net.partnerOf(r.pcI()) !== undefined, 10_000);
  await r.net.establish(r.pcI(), path);
  for (let i = 0; i < 40 && !(r.state.I!.state().kind === 'open' && r.state.R!.state().kind === 'open'); i++) {
    await r.clock.advance(100);
    await r.settle(20);
  }
  expect(r.state.I!.state().kind).toBe('open');
  expect(r.state.R!.state().kind).toBe('open');
}

describe('remote candidates per generation (criterion 60)', () => {
  it('in generation 0, 32 valid 0x03 reach addIceCandidate and the 33rd is dropped', async () => {
    const r = rig();
    const I = await answered(r);
    for (let i = 0; i < 33; i++) I.onSignal(sig(r, 0x03, candidate(addr(i), i)));
    await r.settle(30);
    expect(r.pcI().addedCandidates).toHaveLength(32);
  });

  it('after a restart (0x06 and 0x07) 32 more pass and the 33rd of that generation is dropped', async () => {
    const r = rig();
    const I = await answered(r);
    for (let i = 0; i < 40; i++) I.onSignal(sig(r, 0x03, candidate(addr(i), i)));
    await r.settle(30);
    expect(r.pcI().addedCandidates).toHaveLength(32);
    r.pcI().setIceState('failed'); // the fallback: a 0x06, which R answers with a 0x07
    await until('0x07', () => r.sent('R', 0x07).length === 1, 10_000);
    await r.settle(30);
    for (let i = 0; i < 40; i++) I.onSignal(sig(r, 0x03, candidate(addr(100 + i), 100 + i)));
    await r.settle(30);
    expect(r.pcI().addedCandidates).toHaveLength(64);
  });

  const dropped = ['127.0.0.1', '0.0.0.0', '169.254.1.1', 'fe80::1', '224.0.0.1', '255.255.255.255', 'host.example.test'];
  it.each(dropped)('a 0x03 with the address %s is dropped', async (a) => {
    const r = rig();
    const I = await answered(r);
    I.onSignal(sig(r, 0x03, candidate(a)));
    await r.settle(20);
    expect(r.pcI().addedCandidates).toHaveLength(0);
    expect(I.state().kind).not.toBe('failed');
  });

  const passed = ['192.168.1.10', '550e8400-e29b-41d4-a716-446655440000.local', '10.1.2.3', '2001:db8::1'];
  it.each(passed)('a 0x03 with the address %s passes (private addresses and mDNS names stay)', async (a) => {
    const r = rig();
    const I = await answered(r);
    I.onSignal(sig(r, 0x03, candidate(a)));
    await r.settle(20);
    expect(r.pcI().addedCandidates).toHaveLength(1);
  });

  it('a 0x02 whose SDP has 33 a=candidate lines fails I with the cause failed; 32 lines pass', async () => {
    for (const [n, fails] of [[33, true], [32, false]] as const) {
      const r = rig();
      r.net.forceCandidates = [];
      r.state.drop = (from, type) => from === 'R' && type === 0x02; // R's own answer never arrives; the test delivers one
      const I = r.startI();
      await until('0x01 sent', () => r.sent('I', 0x01).length === 1, 10_000);
      await r.settle(10);
      I.onSignal(sig(r, 0x02, sdp(Array.from({ length: n }, (_, i) => candLine(addr(i), i)))));
      await r.settle(30);
      expect(I.state().kind === 'failed', `${n} lines`).toBe(fails);
      if (fails) expect(I.state()).toEqual({ kind: 'failed', cause: 'failed' });
    }
  });

  it('a 0x02 whose SDP has one candidate line with 127.0.0.1 fails I', async () => {
    const r = rig();
    r.net.forceCandidates = [];
    r.state.drop = (from, type) => from === 'R' && type === 0x02;
    const I = r.startI();
    await until('0x01 sent', () => r.sent('I', 0x01).length === 1, 10_000);
    await r.settle(10);
    I.onSignal(sig(r, 0x02, sdp([candLine('127.0.0.1')])));
    await r.settle(30);
    expect(I.state()).toEqual({ kind: 'failed', cause: 'failed' });
  });

  it('a 0x01 whose SDP has 33 candidate lines, or one with 127.0.0.1, fails R before it creates a peer connection; 32 lines pass', async () => {
    const cases: [string, boolean][] = [
      [sdp(Array.from({ length: 33 }, (_, i) => candLine(addr(i), i))), true],
      [sdp([candLine('127.0.0.1')]), true],
      [sdp(Array.from({ length: 32 }, (_, i) => candLine(addr(i), i))), false],
    ];
    for (const [text, fails] of cases) {
      const r = rig();
      r.net.forceCandidates = [];
      const R = PeerSessionImpl.respond(r.hostR, r.sid, text, { relayOnly: false });
      await r.settle(30);
      expect(R.state().kind === 'failed').toBe(fails);
      if (fails) {
        expect(R.state()).toEqual({ kind: 'failed', cause: 'failed' });
        expect(r.net.pcs).toHaveLength(0);
      }
    }
  });
});

describe('restart offers at R (criterion 61)', () => {
  const offer = (r: Rig): string => r.pcI().localDescriptions[0]!.sdp; // the same DTLS fingerprints as dtls_I
  it('R answers 3 offers of an open session without connected between them; the fourth ends it with lost and sends no 0x07', async () => {
    const r = rig();
    await open(r);
    for (let i = 0; i < 3; i++) {
      r.state.R!.onSignal(sig(r, 0x06, offer(r)));
      await until(`0x07 ${i + 1}`, () => r.sent('R', 0x07).length === i + 1, 10_000);
      await r.settle(10);
    }
    r.state.R!.onSignal(sig(r, 0x06, offer(r)));
    await r.settle(30);
    expect(r.state.R!.state()).toEqual({ kind: 'closed', reason: 'lost' });
    expect(r.sent('R', 0x07)).toHaveLength(3);
  });

  it('after connected between two offers the count starts again at 0', async () => {
    const r = rig();
    await open(r);
    for (let i = 0; i < 2; i++) {
      r.state.R!.onSignal(sig(r, 0x06, offer(r)));
      await until(`0x07 ${i + 1}`, () => r.sent('R', 0x07).length === i + 1, 10_000);
      await r.settle(10);
    }
    r.pcR().setIceState('connected');
    for (let i = 2; i < 5; i++) {
      r.state.R!.onSignal(sig(r, 0x06, offer(r)));
      await until(`0x07 ${i + 1}`, () => r.sent('R', 0x07).length === i + 1, 10_000);
      await r.settle(10);
    }
    expect(r.state.R!.state().kind).toBe('open');
    r.state.R!.onSignal(sig(r, 0x06, offer(r)));
    await r.settle(30);
    expect(r.state.R!.state()).toEqual({ kind: 'closed', reason: 'lost' });
  });

  it('before the session opened, the fourth offer fails it with timeout', async () => {
    const r = rig();
    await answered(r);
    for (let i = 0; i < 3; i++) {
      r.state.R!.onSignal(sig(r, 0x06, offer(r)));
      await until(`0x07 ${i + 1}`, () => r.sent('R', 0x07).length === i + 1, 10_000);
      await r.settle(10);
    }
    r.state.R!.onSignal(sig(r, 0x06, offer(r)));
    await r.settle(30);
    expect(r.state.R!.state()).toEqual({ kind: 'failed', cause: 'timeout' });
    expect(r.sent('R', 0x07)).toHaveLength(3);
  });
});

describe("R's clock in the direct-first mode (criterion 62)", () => {
  it('R is live 29,999 ms after it sent its 0x02 and fails with timeout at 30,000 ms', async () => {
    const r = rig();
    r.net.forceCandidates = [];
    r.state.drop = (from, type) => from === 'I' && type !== 0x01; // I vanishes after its offer: no candidate, no restart
    r.state.turnDelayMs = 100_000; // and its fallback never gets credentials, so no timer of I closes the fake channel pair
    r.startI();
    await until('0x02 sent', () => r.sent('R', 0x02).length === 1, 10_000);
    await r.settle(10);
    await r.clock.advance(29_999);
    expect(r.state.R!.state().kind).not.toBe('failed');
    await r.clock.advance(1);
    await r.settle(10);
    expect(r.state.R!.state()).toEqual({ kind: 'failed', cause: 'timeout' });
  });
});

describe('reuse of TURN credentials in a restart (criterion 63)', () => {
  /** A session on a relayed path whose credentials arrived at `credsAt`; the renewal at 540 s fails. */
  async function relayed(r: Rig) {
    r.net.forceCandidates = [];
    const I = await answered(r);
    await r.clock.advance(8_000);
    await until('turn', () => r.state.turnCalls.I === 1, 10_000);
    const credsAt = r.clock.now();
    await until('0x07', () => r.sent('R', 0x07).length === 1, 10_000);
    await r.settle(10);
    await r.net.establish(r.pcI(), 'relay');
    for (let i = 0; i < 40 && !(I.state().kind === 'open'); i++) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    expect(I.state().kind).toBe('open');
    return { I, credsAt };
  }
  const lose = async (r: Rig) => {
    r.pcI().setIceState('failed');
    await r.settle(20);
    r.pcI().setIceState('connected'); // the restart reached connected: the next interruption counts from 0
    await r.settle(20);
  };

  it('after a failed renewal, a restart 599,999 ms after the credentials arrived sends no turn, and one at 600,000 ms sends one', async () => {
    const r = rig();
    const { credsAt } = await relayed(r);
    r.state.turnI = { kind: 'error', line: 'D' };
    await r.clock.advance(credsAt + 540_000 - r.clock.now()); // the renewal: one turn request that fails
    await r.settle(20);
    expect(r.state.turnCalls.I).toBe(2);
    await r.clock.advance(credsAt + 599_999 - r.clock.now());
    await lose(r);
    expect(r.state.turnCalls.I, 'at 599,999 ms').toBe(2);
    await r.clock.advance(1);
    await lose(r);
    expect(r.state.turnCalls.I, 'at 600,000 ms').toBe(3);
  });

  it('after a sign of a revoke, the next restart sends one turn although the credentials are 100 s old', async () => {
    const r = rig();
    const { I, credsAt } = await relayed(r);
    await r.clock.advance(credsAt + 100_000 - r.clock.now());
    await lose(r);
    expect(r.state.turnCalls.I, 'without a sign').toBe(1);
    I.markCredentialsStale(); // a presence `off` for the session's token, or a close of the client's own connection
    await lose(r);
    expect(r.state.turnCalls.I, 'after the sign').toBe(2);
    await lose(r);
    expect(r.state.turnCalls.I, 'the new credentials are young again').toBe(2);
  });
});

describe('monitor of a TURN path (criterion 68)', () => {
  const run = async (r: Rig, path: 'direct' | 'relay', perReading: number[]) => {
    await open(r, path);
    const pc = r.pcI();
    let total = 0;
    pc.pairBytes = { sent: 0, received: 0 };
    for (const add of perReading) {
      total += add;
      pc.pairBytes = { sent: total / 2, received: total / 2 }; // both directions add up
      await r.clock.advance(10_000);
      await r.settle(10);
      if (r.state.I!.state().kind !== 'open') break;
    }
    return pc;
  };

  it('1,500,000 bytes in 60,000 ms keep the session open, window after window', async () => {
    const r = rig();
    await run(r, 'relay', Array.from({ length: 18 }, () => 250_000)); // 180 s at 25,000 bytes a second
    expect(r.state.I!.state().kind).toBe('open');
  });

  it('1,500,001 bytes in 60,000 ms end it with traffic at the next reading; nothing is sent after that and the peer connection is closed', async () => {
    const r = rig();
    const adds = [250_000, 250_000, 250_000, 250_000, 250_000, 250_001];
    const pc = await run(r, 'relay', adds);
    expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'traffic' });
    expect(pc.closed).toBe(true);
    const sentRecords = pc.channel!.sent.length;
    await expect(r.state.I!.send(new Uint8Array(3))).rejects.toThrow();
    expect(pc.channel!.sent).toHaveLength(sentRecords);
    expect(r.sent('I', 0x05)).toHaveLength(0);
  });

  it('the same bytes on a direct path end nothing', async () => {
    const r = rig();
    await run(r, 'direct', [250_000, 250_000, 250_000, 250_000, 250_000, 250_001, 500_000]);
    expect(r.state.I!.state().kind).toBe('open');
  });
});
