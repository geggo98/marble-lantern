/**
 * The mesh of a game of three people: links, initiators, which START and RETRY a side honours, the game phase from the link phases, the turn of the automatic
 * attempts, and the seats of an offer with two contacts.
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "The mesh: links, sessions and attempts" (the table of links and its items),
 * "Phases and the view for three" (the four items, in order), "Who can play a three-player game" (the contact ID of a fingerprint) and "The CHALLENGE"
 * (the example with 32 bytes `AA` as the co-guest). Every expected value is derived from those texts; none is read from the code under test.
 * Contribution: these tests take every row of the functions of mesh.ts; mesh.runner tests (mesh-game.*.test.ts) use them through the runner.
 */
import { describe, expect, it } from 'vitest';
import { MESH_GUEST_AUTO_MS, MESH_HOST_AUTO_MS, coGuestSeat, contactIdOfFingerprint, honoursRetryFrom, honoursStartFrom, leadGuestSeat, linkPlan, meshAcceptedPly, meshPhase, pickAutoLink, planMeshSeats } from './mesh';
import type { LinkStatus } from './mesh';
import type { Seat, SeatChoice } from './types';

describe('the links of a side (spec, "The mesh", table of links)', () => {
  // [host seat, local seat] -> [[seat of the co-player, this side starts the link], ...] in seat order of the co-players
  const cases: [Seat, Seat, [Seat, boolean][]][] = [
    // the host starts both of its links, wherever it sits
    [0, 0, [[1, true], [2, true]]],
    [1, 1, [[0, true], [2, true]]],
    [2, 2, [[0, true], [1, true]]],
    // host on seat 0: guests 1 and 2; the lead guest is the lower one, seat 1: it starts the link to seat 2 and not the link to the host
    [0, 1, [[0, false], [2, true]]],
    [0, 2, [[0, false], [1, false]]],
    // host on seat 1: guests 0 and 2; the lead guest sits on seat 0
    [1, 0, [[1, false], [2, true]]],
    [1, 2, [[0, false], [1, false]]],
    // host on seat 2: guests 0 and 1; the lead guest sits on seat 0
    [2, 0, [[1, true], [2, false]]],
    [2, 1, [[0, false], [2, false]]],
  ];
  it.each(cases)('host on seat %i, this side on seat %i', (host, local, want) => {
    expect(linkPlan(local, host).map((l) => [l.seat, l.initiator])).toEqual(want);
  });

  it('the lead guest is the guest on the lower seat, whichever seat the host takes', () => {
    expect([0, 1, 2].map((h) => leadGuestSeat(h as Seat))).toEqual([1, 0, 0]);
  });

  it('the co-guest is the seat that is neither the host\'s nor the guest\'s', () => {
    expect(coGuestSeat(0, 1)).toBe(2);
    expect(coGuestSeat(0, 2)).toBe(1);
    expect(coGuestSeat(1, 0)).toBe(2);
    expect(coGuestSeat(1, 2)).toBe(0);
    expect(coGuestSeat(2, 0)).toBe(1);
    expect(coGuestSeat(2, 1)).toBe(0);
  });
});

describe('which START and which RETRY a side honours', () => {
  it('a START only from the initiator of the link: the host, or the lead guest on the guest link', () => {
    // host on seat 0: the guest on seat 2 honours STARTs of the host (0) and of the lead guest (1); the lead guest honours the host's only
    expect([honoursStartFrom(2, 0, 0), honoursStartFrom(2, 0, 1)]).toEqual([true, true]);
    expect([honoursStartFrom(1, 0, 0), honoursStartFrom(1, 0, 2)]).toEqual([true, false]);
    // the host honours no START, a guest honours none from itself
    expect([honoursStartFrom(0, 0, 1), honoursStartFrom(0, 0, 2)]).toEqual([false, false]);
    expect(honoursStartFrom(2, 0, 2)).toBe(false);
    // host on seat 2: the guest on seat 1 honours the host (2) and the lead guest (0)
    expect([honoursStartFrom(1, 2, 2), honoursStartFrom(1, 2, 0)]).toEqual([true, true]);
  });

  it('a RETRY only from the other end of a link that this side starts', () => {
    expect([honoursRetryFrom(0, 0, 1), honoursRetryFrom(0, 0, 2)]).toEqual([true, true]); // the host: from both guests
    expect([honoursRetryFrom(1, 0, 2), honoursRetryFrom(1, 0, 0)]).toEqual([true, false]); // the lead guest: from the co-guest, not from the host
    expect([honoursRetryFrom(2, 0, 0), honoursRetryFrom(2, 0, 1)]).toEqual([false, false]); // the other guest starts no link
  });
});

describe('the game phase from the link phases (spec, "Phases and the view for three")', () => {
  const rows: [string, boolean, LinkStatus[], string][] = [
    ['item 1: not started, whatever the links do', false, ['syncing', 'down'], 'starting'],
    ['item 2: started, one link syncs, the other waits: syncing comes before waiting', true, ['syncing', 'down'], 'syncing'],
    ['item 2: both link sync', true, ['syncing', 'syncing'], 'syncing'],
    ['item 3: started, one link plays, the other waits', true, ['playing', 'down'], 'waiting'],
    ['item 3: both links wait', true, ['down', 'down'], 'waiting'],
    ['item 4: both links play', true, ['playing', 'playing'], 'playing'],
  ];
  it.each(rows)('%s', (_name, started, links, want) => {
    expect(meshPhase(started, links)).toBe(want);
  });
});

describe('the automatic attempts take two broken links in turn', () => {
  it('a link that was never attempted comes before one that was, the older attempt before the newer, the lower seat on a tie', () => {
    expect(pickAutoLink([])).toBeNull();
    expect(pickAutoLink([{ seat: 1, lastAutoAt: 5 }])).toBe(1);
    expect(pickAutoLink([{ seat: 1, lastAutoAt: 5 }, { seat: 2, lastAutoAt: null }])).toBe(2);
    expect(pickAutoLink([{ seat: 1, lastAutoAt: null }, { seat: 2, lastAutoAt: 5 }])).toBe(1);
    expect(pickAutoLink([{ seat: 1, lastAutoAt: 50 }, { seat: 2, lastAutoAt: 40 }])).toBe(2);
    expect(pickAutoLink([{ seat: 1, lastAutoAt: 40 }, { seat: 2, lastAutoAt: 50 }])).toBe(1);
    expect(pickAutoLink([{ seat: 2, lastAutoAt: 40 }, { seat: 1, lastAutoAt: 40 }])).toBe(1);
    expect(pickAutoLink([{ seat: 2, lastAutoAt: null }, { seat: 1, lastAutoAt: null }])).toBe(1);
    expect(pickAutoLink([{ seat: 1, lastAutoAt: null }, { seat: 2, lastAutoAt: null }])).toBe(1);
    expect(pickAutoLink([{ seat: 1, lastAutoAt: 40 }, { seat: 2, lastAutoAt: 40 }])).toBe(1);
  });

  it('the cadences are the spec\'s: 20,000 ms for the host over both links, 30,000 ms for the lead guest', () => {
    expect([MESH_HOST_AUTO_MS, MESH_GUEST_AUTO_MS]).toEqual([20_000, 30_000]);
  });
});

describe('the contact ID of a fingerprint and the seats of an offer with two contacts', () => {
  it('32 bytes of 0xAA give the 43 characters of the spec\'s example: 42 times q and a final o', () => {
    expect(contactIdOfFingerprint(new Uint8Array(32).fill(0xaa))).toBe(`${'q'.repeat(42)}o`);
  });

  const me: SeatChoice = { kind: 'me' };
  const c = (contactId: string): SeatChoice => ({ kind: 'contact', contactId });
  it('the host on any seat, the two contacts on the others', () => {
    expect(planMeshSeats([me, c('x'), c('y')])).toEqual({ hostSeat: 0, guests: [{ seat: 1, contactId: 'x' }, { seat: 2, contactId: 'y' }] });
    expect(planMeshSeats([c('x'), me, c('y')])).toEqual({ hostSeat: 1, guests: [{ seat: 0, contactId: 'x' }, { seat: 2, contactId: 'y' }] });
    expect(planMeshSeats([c('x'), c('y'), me])).toEqual({ hostSeat: 2, guests: [{ seat: 0, contactId: 'x' }, { seat: 1, contactId: 'y' }] });
  });

  it('a shape that cannot be right throws: two seats, no `me`, two `me`, an AI beside two contacts, the same contact twice', () => {
    expect(() => planMeshSeats([me, c('x')])).toThrow(RangeError);
    expect(() => planMeshSeats([c('x'), c('y'), c('z')])).toThrow(RangeError);
    expect(() => planMeshSeats([me, me, c('x')])).toThrow(RangeError);
    expect(() => planMeshSeats([me, c('x'), { kind: 'ai', strength: 2 }])).toThrow(RangeError);
    expect(() => planMeshSeats([me, c('x'), c('x')])).toThrow(RangeError);
  });
});

describe('the ply of a RESIGN or LEAVE in a game of three people (spec, "Ending a three-player game")', () => {
  it('is accepted from L - 2 to L + 2, because the histories of two honest sides can differ by two plies in flight', () => {
    const accepted = [-3, -2, -1, 0, 1, 2, 3].map((d) => meshAcceptedPly(10 + d, 10));
    expect(accepted).toEqual([false, true, true, true, true, true, false]);
    expect([meshAcceptedPly(0, 0), meshAcceptedPly(2, 0), meshAcceptedPly(3, 0)]).toEqual([true, true, false]);
  });
});
