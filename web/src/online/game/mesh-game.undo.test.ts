/**
 * The take-back in a game of three people (help spec docs/plans/2026-12-14-online-help-and-three-players.spec.md, Part G; criteria 53, 54, 55, 56, 58).
 *
 * Oracle: Part G, "What the side that takes back does" (k is the ply of the own last move; END `undone` with H[0..k) to both co-players, no RESIGN and no LEAVE, `close('normal')`, the stored
 * history stays whole), "What a receiver does" (rule 1 drop: `by` not below 3, the own seat, n below the start ply, a seat that is not on turn after n moves; rule 2 merge: a prefix changes nothing,
 * an extension is applied and stored, anything else is `desync`; rule 3 `opponent-undid`; rule 4 the relay once, unchanged including the history; rules 5 and 6 races and the reply) and
 * "Histories stay prefix-comparable". A move at ply i belongs to seat i mod 3; the seats are A 0, B 1, C 2. Moves come from the engine's legal lists.
 * Seen red against a stub `undo()` that answers `not-allowed` and a receiver that ignores kind `undone`.
 * Contribution: `MeshGame.undo`, the `undone` branch of `onEnd` and `#coPlayerEnded`, the END with a given history in `#endGame`, `restartOffer` for the two reasons.
 */
import { describe, expect, it } from 'vitest';
import { encodeMoves } from '../../app/game-url';
import { SIGNAL_TYPE } from './codec';
import { historyOf, injectSignal, makeMeshRig, messagesOf, endOf, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshRig, MeshSide } from './testing/mesh-fakes';
import { settle } from './testing/fakes';
import type { AppSignal } from './types';

const view = (s: MeshSide) => s.games.view().game;
type End = Extract<AppSignal, { type: 'end' }>;
const ends = (s: MeshSide, to: 'A' | 'B' | 'C'): End[] => signalsToOf(s, to, 'end') as End[];
const sides = (r: MeshRig): MeshSide[] => [r.a, r.b, r.c];
const stored = async (s: MeshSide) => (await s.store.getGame([...s.store.games.keys()][0]!))!;

/** The seat on turn plays its first legal move, until the history holds `n` moves. */
async function playTo(r: MeshRig, n: number): Promise<void> {
  for (let i = 0; i < 80 && historyOf(r.a).length < n; i++) {
    const mover = sides(r).find((s) => s.controller.isHumanTurn());
    if (mover) await mover.games.playLocal(mover.controller.state.legal[0]!);
    await r.clock.advance(20);
  }
  expect(historyOf(r.a)).toHaveLength(n);
}
const typesOf = (s: MeshSide, to: 'A' | 'B' | 'C'): number[] => s.online.sessions.filter((x) => s.online.nameOf(x.contactId) === to).flatMap((x) => x.sent.map((b) => b[1]!));

describe('Undo is allowed with an own move at or after the start ply (criterion 52)', () => {
  it('before the first own move undo() answers not-allowed and sends nothing; a game that is over answers it too', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await playTo(r, 2); // A moved at ply 0, B at ply 1: C has not moved
    expect(await r.c.games.undo()).toBe('not-allowed');
    expect(ends(r.c, 'A')).toHaveLength(0);
    expect(view(r.c)).toMatchObject({ phase: 'playing' });
    await r.a.games.resign();
    await settle();
    expect(await r.b.games.undo()).toBe('not-allowed');
  });
});

describe('the side that takes back, and what the two co-players do (criteria 53, 55, 58)', () => {
  it('B, whose last move is ply 4 of [A0 B1 C2 A3 B4 C5], takes back to k = 4', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await playTo(r, 6);
    const history = historyOf(r.a);
    const whole = (await stored(r.b)).moves;
    expect(await r.b.games.undo()).toBe('ended');
    await settle();
    // the side that took back
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'undone', by: 1, undoPly: 4, commonPly: null, cause: null });
    expect(await stored(r.b)).toMatchObject({ status: 'over', moves: whole, end: { reason: 'undone', undoPly: 4 } });
    expect((await stored(r.b)).end).not.toHaveProperty('by');
    for (const to of ['A', 'C'] as const) {
      expect(ends(r.b, to)).toHaveLength(1);
      expect(ends(r.b, to)[0]).toMatchObject({ kind: 'undone', by: 1, moves: history.slice(0, 4), levels: [0, 0, 0, 0] });
      expect(typesOf(r.b, to)).not.toContain(0x05); // no RESIGN
      expect(typesOf(r.b, to)).not.toContain(0x06); // no LEAVE
    }
    expect(r.b.online.sessions.every((x) => x.closeCalls.every((c) => c === 'normal'))).toBe(true);
    expect(r.b.online.sessions.some((x) => x.closeCalls.includes('normal'))).toBe(true);
    expect(historyOf(r.b)).toEqual(history.slice(0, 4));
    expect(r.b.controller.state.outcome).toEqual({ kind: 'stopped' });
    expect(r.b.online.needHeld).toBe(0);
    // both co-players
    for (const s of [r.a, r.c]) {
      expect(view(s)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 1, undoPly: 4, commonPly: null, cause: null });
      expect(await stored(s)).toMatchObject({ status: 'over', moves: whole, end: { reason: 'opponent-undid', undoPly: 4, by: 1 } });
      expect(historyOf(s)).toEqual(history);
      expect(s.controller.state.outcome).toEqual({ kind: 'stopped' });
    }
  });

  it('the receiver that learns of the take-back relays the END once to the other co-player, with kind, by, n, moves and levels unchanged (its own history is longer)', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await playTo(r, 6);
    const history = historyOf(r.a);
    r.b.online.dropTypes.add(SIGNAL_TYPE.end); // B's END reaches nobody; the test hands it to A only
    await r.b.games.undo();
    await settle();
    expect(view(r.c)!.phase).not.toBe('over'); // B closed its session, so C waits; C has not learned of the take-back
    injectSignal(r.a, 'B', ends(r.b, 'A')[0]!);
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 1, undoPly: 4 });
    expect(ends(r.a, 'C')).toHaveLength(1);
    expect(ends(r.a, 'C')[0]).toMatchObject({ kind: 'undone', by: 1, moves: history.slice(0, 4), levels: [0, 0, 0, 0] });
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 1, undoPly: 4 });
    // C learned it from A's relay and relays it once to B (the other co-player), unchanged; a copy of the END is ignored
    expect(ends(r.c, 'B')).toHaveLength(1);
    expect(ends(r.c, 'B')[0]).toMatchObject({ kind: 'undone', by: 1, moves: history.slice(0, 4), levels: [0, 0, 0, 0] });
    injectSignal(r.c, 'A', ends(r.a, 'C')[0]!);
    await settle();
    expect(ends(r.c, 'B')).toHaveLength(1);
    expect(ends(r.c, 'A')).toHaveLength(0);
  });

  it('an END undone that extends the receiver\'s history by a move of another seat applies and stores it first; the three stored histories end pairwise prefix-comparable', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await playTo(r, 3);
    endOf(r, 'A', 'C').lose = true; // C misses A3 and B4
    endOf(r, 'B', 'C').lose = true;
    for (let i = 0; i < 2; i++) {
      const mover = sides(r).find((s) => s.controller.isHumanTurn())!;
      await mover.games.playLocal(mover.controller.state.legal[0]!);
      await settle();
    }
    const full = historyOf(r.b);
    expect(full).toHaveLength(5);
    expect(historyOf(r.c)).toHaveLength(3);
    await r.b.games.undo(); // B's last own move is ply 4: k = 4
    await settle();
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 1, undoPly: 4 });
    expect(historyOf(r.c)).toEqual(full.slice(0, 4));
    expect((await stored(r.c)).moves).toBe(encodeMoves(full.slice(0, 4)));
    const hs = [historyOf(r.a), historyOf(r.b), historyOf(r.c)];
    for (const x of hs) for (const y of hs) {
      const n = Math.min(x.length, y.length);
      expect(x.slice(0, n)).toEqual(y.slice(0, n));
    }
  });

  it('the restart offers of both kinds of side: common is H[0..undoPly), mine the whole stored history, no AI seat preselected, the contacts on their seats (criterion 55)', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await playTo(r, 6);
    const history = historyOf(r.a);
    await r.b.games.undo();
    await settle();
    const cB = r.b.games.restartOffer('common')!;
    expect(cB).toMatchObject({ ply: 4, start: history.slice(0, 4), hostSeat: 1 });
    expect(cB.seats).toEqual([{ kind: 'contact', contactId: r.b.id('A') }, { kind: 'me' }, { kind: 'contact', contactId: r.b.id('C') }]);
    expect(r.b.games.restartOffer('mine')).toMatchObject({ ply: 6, start: history });
    const cA = r.a.games.restartOffer('common')!;
    expect(cA).toMatchObject({ ply: 4, start: history.slice(0, 4), hostSeat: 0 });
    expect(cA.seats.map((x) => x.kind)).toEqual(['me', 'contact', 'contact']);
    expect(r.a.games.restartOffer('mine')).toMatchObject({ ply: 6, start: history });
  });
});

describe('END undone that a receiver drops, and one that conflicts (criterion 54)', () => {
  /** B has taken back at [A0 B1 C2 A3 B4 C5]; the END is built by hand with the given `by` and moves, and handed to A. */
  async function setup(): Promise<{ r: MeshRig; gameId: Uint8Array; history: number[] }> {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await playTo(r, 6);
    return { r, gameId, history: historyOf(r.a) };
  }
  /** `startPly`: the moves of the start position carry the level 3 "not recorded" in every history. */
  const send = (s: MeshSide, from: 'B' | 'C', gameId: Uint8Array, by: number, moves: number[], startPly = 0): void =>
    injectSignal(s, from, { type: 'end', gameId, kind: 'undone', by, moves, levels: moves.map((_, i) => (i < startPly ? 3 : 0)) });

  it.each([
    ['by is the receiver\'s own seat (A, seat 0; n = 3 is on turn for seat 0)', 0, 3],
    ['by is 3, no seat of this game', 3, 4],
    ['the seat on turn after n = 4 moves is 1, not 2', 2, 4],
    ['the seat on turn after n = 3 moves is 0, not 1', 1, 3],
  ])('dropped, and the game goes on: %s', async (_name, by, n) => {
    const { r, gameId, history } = await setup();
    send(r.a, 'B', gameId, by, history.slice(0, n));
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'playing' });
    expect(ends(r.a, 'C')).toHaveLength(0);
  });

  it('a history that is neither a prefix nor an extension ends with desync', async () => {
    const { r, gameId, history } = await setup();
    const other = (await r.a.engine.legalMoves([], (await import('./runner')).toVariant({ jump: 'adjacent', rows: 4, camps: 'closed' }, 3))).find((m) => m !== history[0])!;
    send(r.a, 'B', gameId, 1, [other, ...history.slice(1, 4)]);
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync' });
  });

  it('a continued game: n equal to the start ply is accepted, n one seat-round below it is dropped (n = 1 has the right seat for by 1 but lies below the start position)', async () => {
    const first = await makeMeshRig();
    await startMeshGame(first);
    await playTo(first, 6);
    const start = historyOf(first.a).slice(0, 4); // start ply 4
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r, { start });
    await r.clock.advance(100);
    send(r.a, 'B', gameId, 1, start.slice(0, 1), 4); // n = 1 < 4, 1 mod 3 = 1 = by
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'playing' });
    send(r.a, 'B', gameId, 1, start, 4); // n = 4 = the start ply, 4 mod 3 = 1 = by
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 1, undoPly: 4 });
  });
});

describe('END as a reply and races (criterion 56)', () => {
  it('a stored undone answers a RETRY with END undone, its own seat as by and the moves cut to undoPly; a stored opponent-undid answers with the stored by', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await playTo(r, 6);
    const history = historyOf(r.a);
    await r.b.games.undo();
    await settle();
    const nB = ends(r.b, 'C').length;
    await r.clock.advance(11_000);
    injectSignal(r.b, 'C', { type: 'retry', gameId });
    await settle();
    expect(ends(r.b, 'C').length - nB).toBe(1);
    expect(ends(r.b, 'C').at(-1)).toMatchObject({ kind: 'undone', by: 1, moves: history.slice(0, 4), levels: [0, 0, 0, 0] });
    const nA = ends(r.a, 'C').length;
    injectSignal(r.a, 'C', { type: 'retry', gameId });
    await settle();
    expect(ends(r.a, 'C').length - nA).toBe(1);
    expect(ends(r.a, 'C').at(-1)).toMatchObject({ kind: 'undone', by: 1, moves: history.slice(0, 4) });
  });

  it('a co-player\'s END resigned that arrives after the take-back leaves the record undone', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    await playTo(r, 6);
    const history = historyOf(r.a);
    await r.b.games.undo();
    await settle();
    injectSignal(r.b, 'C', { type: 'end', gameId, kind: 'resigned', by: 2, moves: history, levels: history.map(() => 0) });
    await settle();
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'undone', undoPly: 4 });
    expect((await stored(r.b)).end).toMatchObject({ reason: 'undone', undoPly: 4 });
  });
});
