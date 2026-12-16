/**
 * Line F of W-RELAY-BUSY and the time at which the relay limits restart (UI spec docs/plans/2026-12-15-online-ui.spec.md, gaps G3 and G4; ADR 0007, "W-RELAY and W-RELAY-BUSY").
 * Oracle: ADR 0007, the table "Cause / First line" (row F: "a `room` reply with `bytes: 0`, or the room's time or bytes run out before the game has started (relay mode `ws` or `both`)")
 * and the paragraph under it: "The room's end is the arrival of the `room` reply plus its `ms`. After a reply with `bytes: 0`, the placeholder is the room's end. ... In every other case the
 * placeholder is the later of the room's end and the next 00:00 UTC." The expected times are computed here from the clock and the reply, not read from the code.
 * Contribution: these tests cover the branch "room reply with bytes 0" of `#openRoom` and the branch "the room runs out before the session is open" of `#spend`; both were uncovered in behaviour.
 */
import { describe, expect, it } from 'vitest';
import { rig } from './testing/session-rig.ts';

const DAY = 86_400_000;
const nextMidnightUtc = (t: number): number => (Math.floor(t / DAY) + 1) * DAY;

const make = () => {
  const r = rig({});
  r.state.relay = 'ws';
  r.net.forceCandidates = [];
  return r;
};

describe('line F: the relay room cannot be used before the game has started', () => {
  it('a room.open reply with bytes 0 fails the session with line F, restarting at the arrival of the reply plus its ms (the room is spent, so no later time applies)', async () => {
    const r = make();
    r.state.roomI = { kind: 'ok', ms: 7_200_000, bytes: 0 };
    const arrival = r.clock.now();
    const I = r.startI(true);
    await r.settle(20);
    expect(I.state()).toEqual({ kind: 'failed', cause: 'relay-unavailable', relayLine: 'F', restartAt: arrival + 7_200_000 });
  });

  it('a room whose bytes run out before the session is open fails with line F, restarting at the later of the room end and the next 00:00 UTC', async () => {
    const r = make();
    r.state.relayOnlyR = true;
    r.state.roomI = { kind: 'ok', ms: 60_000, bytes: 1 }; // smaller than the first handshake frame
    r.state.roomR = { kind: 'ok', ms: 60_000, bytes: 1 };
    const arrival = r.clock.now();
    const I = r.startI(true);
    await r.settle(40);
    const st = I.state();
    expect(st).toMatchObject({ kind: 'failed', cause: 'relay-unavailable', relayLine: 'F' });
    // a room of 60 s ends long before the next midnight, so the daily budget decides
    expect((st as { restartAt?: number }).restartAt).toBe(Math.max(arrival + 60_000, nextMidnightUtc(arrival)));
  });

  it('when the room end is later than the next midnight, the room end is the restart time', async () => {
    const r = make();
    r.state.relayOnlyR = true;
    const ms = 3 * DAY; // longer than any day: the room end is the later time
    r.state.roomI = { kind: 'ok', ms, bytes: 1 };
    r.state.roomR = { kind: 'ok', ms, bytes: 1 };
    const arrival = r.clock.now();
    const I = r.startI(true);
    await r.settle(40);
    expect(I.state()).toMatchObject({ kind: 'failed', relayLine: 'F', restartAt: arrival + ms });
  });

  it('a room that runs out after the session is open still ends it with plain relay-limit and no line (the state W-ENDED "relay limit" reads)', async () => {
    const r = make();
    r.state.relayOnlyR = true;
    r.state.roomI = { kind: 'ok', ms: 60_000, bytes: 4_000_000 };
    r.state.roomR = { kind: 'ok', ms: 60_000, bytes: 4_000_000 };
    r.startI(true);
    for (let t = 0; t < 20_000 && !(r.state.I?.state().kind === 'open' && r.state.R?.state().kind === 'open'); t += 100) {
      await r.clock.advance(100);
      await r.settle(20);
    }
    await r.clock.advance(51_000);
    await expect(r.state.I!.send(new Uint8Array(3))).rejects.toThrow();
    expect(r.state.I!.state()).toEqual({ kind: 'failed', cause: 'relay-limit' });
  });
});
