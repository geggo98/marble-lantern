/**
 * A player drops and returns, and a link is rebuilt, in a game of three people (step 3b; criteria 29, 43 and 44 per link).
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "A player drops" (the table: the others play until the dropped player's seat is on turn, then wait; the
 * game does not end by itself; after the resume all histories are equal), "Rebuild connection" (the SYNC of the new session settles the state; nothing stored changes, a move
 * made before the click stays and is applied once), "Phases and the view for three" (a side may move in `waiting-for-opponent` when its seat is on turn) and the model's
 * `P1_Settled` (two ends that both play with nothing in flight hold the same history). Every expected value is read from those texts.
 * Contribution: the file takes the branches of `playLocal` in the phase `waiting`, of the ACK queue reset at the end of a session, and of the merge with an extension of two
 * moves of two different seats that no MOVE of the dropped link brought.
 */
import { describe, expect, it } from 'vitest';
import { endOf, historyOf, linkOf, makeMeshRig, startMeshGame } from './testing/mesh-fakes';
import type { MeshRig, MeshSide } from './testing/mesh-fakes';
import { settle } from './testing/fakes';

const view = (s: MeshSide) => s.games.view().game;
const play = async (s: MeshSide): Promise<number> => {
  const m = s.controller.state.legal[0]!;
  await s.games.playLocal(m);
  await settle();
  return m;
};
const phases = (r: MeshRig): (string | null)[] => [r.a, r.b, r.c].map((s) => view(s)?.phase ?? null);

describe('a guest drops (criterion 29)', () => {
  it('the host and the other guest play until the dropped guest\'s seat is on turn, then wait for that link only; after the resume all three histories are equal', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    const m1 = await play(r.b);
    // B drops: both of its links end and B cannot be reached for a while
    r.b.online.reachable = false;
    linkOf(r, 'A', 'B').drop();
    linkOf(r, 'B', 'C').drop();
    await settle();
    // C is on turn (seat 2) and plays; A follows (seat 0); B's seat is next, so both wait
    expect(view(r.c)).toMatchObject({ phase: 'waiting-for-opponent', cause: 'lost' }); // a link is down, but C's seat is on turn: it may still move
    const m2 = await play(r.c);
    const m3 = await play(r.a);
    expect(historyOf(r.a)).toEqual([m0, m1, m2, m3]);
    expect(historyOf(r.c)).toEqual([m0, m1, m2, m3]);
    expect(historyOf(r.b)).toEqual([m0, m1]);
    expect([view(r.a)!.phase, view(r.c)!.phase]).toEqual(['waiting-for-opponent', 'waiting-for-opponent']);
    expect(view(r.a)!.links!.map((l) => [l.seat, l.phase])).toEqual([[1, 'down'], [2, 'playing']]);
    expect(view(r.c)!.links!.map((l) => [l.seat, l.phase])).toEqual([[0, 'playing'], [1, 'down']]);
    // the game does not end by itself, and B's seat on turn blocks both
    await r.clock.advance(30_000);
    expect(view(r.a)!.phase).toBe('waiting-for-opponent');
    await expect(r.a.games.playLocal(r.a.controller.state.legal[0]!)).rejects.toThrow();
    // B returns: the links come back by the automatic attempts, and the SYNCs bring the two moves that B missed
    r.b.online.reachable = true;
    await r.clock.advance(60_000);
    await settle();
    expect(phases(r)).toEqual(['playing', 'playing', 'playing']);
    expect([historyOf(r.a), historyOf(r.b), historyOf(r.c)]).toEqual([[m0, m1, m2, m3], [m0, m1, m2, m3], [m0, m1, m2, m3]]);
    // and the game goes on from B's seat
    const m4 = await play(r.b);
    expect([historyOf(r.a), historyOf(r.c)]).toEqual([[m0, m1, m2, m3, m4], [m0, m1, m2, m3, m4]]);
    expect(view(r.c)).toMatchObject({ levels: [0, 0, 0, 0, 0] });
  });

  it('the dropped link of one pair does not stop the third: A and C keep playing through the host while B and C lose each other', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.net.blocked.add('BC');
    linkOf(r, 'B', 'C').drop();
    await settle();
    expect(view(r.b)!.links!.map((l) => [l.seat, l.phase])).toEqual([[0, 'playing'], [2, 'down']]);
    const m0 = await play(r.a);
    expect([historyOf(r.b), historyOf(r.c)]).toEqual([[m0], [m0]]); // the host's MOVE reaches both guests, each on its own session
    const m1 = await play(r.b); // B's MOVE reaches A only; C has the gap
    expect(historyOf(r.a)).toEqual([m0, m1]);
    expect(historyOf(r.c)).toEqual([m0]);
  });
});

describe('the host drops (criterion 29, second sentence)', () => {
  it('the guests play until the host\'s seat is on turn; after the host\'s return the game goes on and all three histories are equal', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    r.a.online.reachable = false;
    linkOf(r, 'A', 'B').drop();
    linkOf(r, 'A', 'C').drop();
    await settle();
    const m1 = await play(r.b);
    const m2 = await play(r.c);
    expect(historyOf(r.b)).toEqual([m0, m1, m2]);
    expect(historyOf(r.c)).toEqual([m0, m1, m2]);
    expect(historyOf(r.a)).toEqual([m0]);
    // the host's seat is on turn: the guests wait, and only the host can start those sessions again
    expect([view(r.b)!.phase, view(r.c)!.phase]).toEqual(['waiting-for-opponent', 'waiting-for-opponent']);
    expect(view(r.b)!.links!.map((l) => [l.seat, l.phase])).toEqual([[0, 'down'], [2, 'playing']]);
    r.a.online.reachable = true;
    await r.clock.advance(60_000);
    await settle();
    expect(phases(r)).toEqual(['playing', 'playing', 'playing']);
    expect([historyOf(r.a), historyOf(r.b)]).toEqual([[m0, m1, m2], [m0, m1, m2]]);
    const m3 = await play(r.a);
    expect(historyOf(r.c)).toEqual([m0, m1, m2, m3]);
  });
});

describe('"Rebuild connection" of one link with a move that is not confirmed (criteria 43 and 44, per link)', () => {
  it('the new session\'s SYNC brings the move that the co-player never received; it is on each board once, with its level, and the queue is empty', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    endOf(r, 'A', 'C').lose = true; // A's MOVE never reaches C
    const m0 = await play(r.a);
    await r.clock.advance(10_000);
    expect(view(r.a)!.links!.map((l) => [l.seat, l.unconfirmed])).toEqual([[1, false], [2, true]]);
    expect(historyOf(r.c)).toEqual([]);
    r.a.games.rebuild(r.a.id('C'));
    await r.clock.advance(3_000);
    await settle();
    expect(historyOf(r.c)).toEqual([m0]);
    expect(historyOf(r.b)).toEqual([m0]);
    expect(view(r.a)).toMatchObject({ phase: 'playing', unconfirmed: false, levels: [0] });
    expect(view(r.c)).toMatchObject({ phase: 'playing', levels: [0] });
    // the link plays: C's next move is accepted at A
    const m1 = await play(r.b);
    const m2 = await play(r.c);
    expect(historyOf(r.a)).toEqual([m0, m1, m2]);
  });
});
