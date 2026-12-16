/**
 * The capability `threePeople` of the runner (review finding, game protocol security, medium): a build whose screens cannot show a game of three people
 * (the co-guest, the IP choice for the co-guest, `blocked`) declines such a CHALLENGE at the protocol level, and it never reaches `view.incoming`.
 *
 * Oracle: docs/plans/2026-12-10-online-game.spec.md, rule 4 and criterion 13 ("A CHALLENGE whose variant `ensureVariant` refuses gets DECLINE `unsupported` and shows no prompt"; the
 * same reason, 0x02, "[name]'s app cannot play this game"), line 204 (the DECLINE reasons) and line 797 (rates of the unsupported reply); ADR 0007, "The IP address in a game of three
 * people", step 2 ("Before the guest can accept, the challenge screen names the co-guest"): a guest that cannot show that screen must not be able to accept. Every expected value is
 * derived from these sentences, none is read from the code under test.
 * Contribution: the true arm of the gate in `Runner.#onChallenge` and the rate stamp of its reply; the false arm (the capability on) is taken by mesh-game.invitation.test.ts and by the
 * control cases here.
 */
import { describe, expect, it } from 'vitest';
import { CLOSED4 } from './testing/rig';
import { FP, ID, injectSignal, makeMeshRig, signalsToOf, threeSeats } from './testing/mesh-fakes';
import type { MeshRig } from './testing/mesh-fakes';
import { settle } from './testing/fakes';
import type { AppSignal } from './types';

const GAME = Uint8Array.from({ length: 16 }, (_, i) => 0x40 + i);
const GAME2 = Uint8Array.from({ length: 16 }, (_, i) => 0x60 + i);
const STRANGER = new Uint8Array(32).fill(9);

/** The CHALLENGE that the host A sends to B on seat 1 for a game of three people with C (fingerprint `third`) on seat 2. */
const threeChallenge = (gameId: Uint8Array, third: Uint8Array = FP.C): AppSignal => ({
  type: 'challenge', gameId, variant: CLOSED4, players: 3, hostSeat: 0, yourSeat: 1, third: { kind: 'person', fingerprint: third }, start: [],
});
const twoChallenge = (gameId: Uint8Array): AppSignal => ({ type: 'challenge', gameId, variant: CLOSED4, players: 2, hostSeat: 0, yourSeat: 1, third: { kind: 'none' }, start: [] });
const declinesOf = (r: MeshRig) => signalsToOf(r.b, 'A', 'decline');

describe('threePeople off: a CHALLENGE of three people is declined as unsupported and shows no prompt', () => {
  it('a real host challenges both guests: neither lists a prompt, each answers DECLINE unsupported, and the host ends as not-started/unsupported', async () => {
    const r = await makeMeshRig({ threePeople: false });
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: threeSeats(ID.B, ID.C, 0), start: [] })).toBe('sent');
    await settle();
    expect(r.b.games.view().incoming).toEqual([]);
    expect(r.c.games.view().incoming).toEqual([]);
    const gameId = (signalsToOf(r.a, 'B', 'challenge')[0] as { gameId: Uint8Array }).gameId;
    expect(declinesOf(r)).toEqual([{ type: 'decline', gameId, reason: 'unsupported' }]);
    expect(signalsToOf(r.c, 'A', 'decline')).toEqual([{ type: 'decline', gameId, reason: 'unsupported' }]);
    expect(r.a.games.view().game).toMatchObject({ phase: 'over', reason: 'not-started', detail: 'unsupported' });
  });

  it('"Accept" has nothing to accept: answer() after the CHALLENGE sends no ACCEPT and loads no game', async () => {
    const r = await makeMeshRig({ threePeople: false });
    injectSignal(r.b, 'A', threeChallenge(GAME));
    await settle();
    await r.b.games.answer(r.b.id('A'), true);
    await settle();
    expect(signalsToOf(r.b, 'A', 'accept')).toEqual([]);
    expect(r.b.games.view().game).toBeNull();
    expect(r.b.online.needHeld).toBe(0);
  });

  it('the reply does not depend on whether the co-guest is a contact: a stranger as the co-guest gets the same DECLINE unsupported (no `blocked`, no contact graph, ADR 0006 "Who learns what")', async () => {
    const known = await makeMeshRig({ threePeople: false });
    injectSignal(known.b, 'A', threeChallenge(GAME, FP.C));
    await settle();
    const stranger = await makeMeshRig({ threePeople: false });
    injectSignal(stranger.b, 'A', threeChallenge(GAME, STRANGER));
    await settle();
    const expected = [{ type: 'decline', gameId: GAME, reason: 'unsupported' }];
    expect(declinesOf(known)).toEqual(expected);
    expect(declinesOf(stranger)).toEqual(expected);
    expect(known.b.games.view().incoming).toEqual([]);
    expect(stranger.b.games.view().incoming).toEqual([]);
  });

  it('the reply is rate-limited like the other unsupported replies: a second CHALLENGE of that contact within 10,000 ms gets none, one after it gets one', async () => {
    const r = await makeMeshRig({ threePeople: false });
    injectSignal(r.b, 'A', threeChallenge(GAME));
    await settle();
    injectSignal(r.b, 'A', threeChallenge(GAME2));
    await settle();
    expect(declinesOf(r)).toEqual([{ type: 'decline', gameId: GAME, reason: 'unsupported' }]);
    await r.clock.advance(10_000);
    injectSignal(r.b, 'A', threeChallenge(GAME2));
    await settle();
    expect(declinesOf(r)).toEqual([{ type: 'decline', gameId: GAME, reason: 'unsupported' }, { type: 'decline', gameId: GAME2, reason: 'unsupported' }]);
    expect(r.b.games.view().incoming).toEqual([]);
  });

  it('control: a CHALLENGE of two players still gets its prompt and no DECLINE', async () => {
    const r = await makeMeshRig({ threePeople: false });
    injectSignal(r.b, 'A', twoChallenge(GAME));
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1);
    expect(declinesOf(r)).toEqual([]);
  });
});

describe('threePeople on: today\'s behaviour (the mesh)', () => {
  it('a CHALLENGE of three people is listed with its co-guest, and nothing is declined', async () => {
    const r = await makeMeshRig({ threePeople: true });
    injectSignal(r.b, 'A', threeChallenge(GAME));
    await settle();
    expect(r.b.games.view().incoming).toHaveLength(1);
    expect(declinesOf(r)).toEqual([]);
  });
});
