/**
 * The time at which the relay limits restart reaches the view (UI spec docs/plans/2026-12-15-online-ui.spec.md, gaps G3 and G4; ADR 0007, "W-RELAY and W-RELAY-BUSY": "Line F ... use[s] the placeholder
 * `[local time when your limits restart]`").
 * Oracle: ADR 0007, the table "Cause / First line" (a failed relay of the hiding side shows W-RELAY-BUSY with a line; row F) and the paragraph under it (the placeholder is the room's end, or the later of
 * the room's end and the next 00:00 UTC); the transport reports it as `restartAt` of the failed session (`session-ws.linef.test.ts`). The expected value is the one the fake session carries.
 * Contribution: the branch of `#sessionEnded` that copies the time of a failed session to the view; without it line F cannot name a time.
 */
import { describe, expect, it } from 'vitest';
import { makeRig, phaseOf, twoSeats, CLOSED4 } from './testing/rig';
import { settle } from './testing/fakes';

describe('relay line F in the view of a starting game', () => {
  it('a first session that fails with relay-unavailable, line F and a restart time puts line F and that time into the view; a failure with line D has no time', async () => {
    const r = await makeRig();
    r.a.online.autoOpen = false;
    r.b.online.autoOpen = false;
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] })).toBe('sent');
    await settle();
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(100);
    const link = r.a.online.links.at(-1)!;
    const at = r.clock.now() + 4_000_000;
    link.fail('relay-unavailable', 'F', at);
    await settle();
    expect(phaseOf(r.a)).toBe('starting');
    expect(r.a.games.view().game).toMatchObject({ phase: 'starting', relayBusy: 'F', relayRestartAt: at });
    r.a.games.relayChoice('try-later');
    await settle();
  });

  it('line D leaves the restart time null', async () => {
    const r = await makeRig();
    r.a.online.autoOpen = false;
    r.b.online.autoOpen = false;
    await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] });
    await settle();
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(100);
    r.a.online.links.at(-1)!.fail('relay-unavailable', 'D');
    await settle();
    expect(r.a.games.view().game).toMatchObject({ phase: 'starting', relayBusy: 'D', relayRestartAt: null });
  });
});
