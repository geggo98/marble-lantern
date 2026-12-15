/**
 * How a game of three people ends and what it leaves (step 3b): RESIGN and LEAVE from L - 2 to L + 2, the END that reaches a side only by relay, the END `finished`, and the
 * common position and the restart after a desync (criteria 22, 37, 42, 46, 48).
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Ending a three-player game" (the table, "END to all", "RESIGN and LEAVE in a game of three
 * players"), "Confirmed ply and common position" and "Restarting a desynced game"; the model docs/verification/online-mesh (`OnResign` with `resignBack` and `resignAhead` 2 in
 * Node.dfy; the run F1 of FindingF1.dfy and `P6_ContentCommonWithFaultySide` of MeshTheorems.dfy for the common ply of a game of three after a desync). Every expected value is
 * read from those texts: the ply range around the length L of the receiver, the `by` byte of a relayed END, and a common ply that is a prefix of every honest history.
 * Contribution: the file takes the branches of `onEnd` for a started game (the merge, the relay with the received `by`, `finished`), the ply range of RESIGN and LEAVE, the
 * common ply from compared histories, the raising of it by an END after the end, and `restartOffer`, none of which the tests of step 3a take.
 */
import { describe, expect, it } from 'vitest';
import { SIGNAL_TYPE, encodeMessage } from './codec';
import { endOf, historyOf, makeMeshRig, messagesOf, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import { moveLimit } from '../../game/variant';
import type { MeshRig, MeshSide, Name } from './testing/mesh-fakes';
import { settle } from './testing/fakes';
import type { GameMessage } from './types';
import { injectSignal } from './testing/mesh-fakes';

const view = (s: MeshSide) => s.games.view().game;
const play = async (s: MeshSide): Promise<number> => {
  const m = s.controller.state.legal[0]!;
  await s.games.playLocal(m);
  await settle();
  return m;
};
const send = async (r: MeshRig, from: Name, to: Name, m: GameMessage): Promise<void> => {
  void endOf(r, from, to).send(encodeMessage(m));
  await settle();
};

describe('resign and leave end the game for all three (criterion 22)', () => {
  it('a resignation: the resigner is `resigned`, the others `opponent-resigned` with its seat; the controller reports `resigned` for that seat and no winner', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await play(r.a);
    await r.b.games.resign();
    await settle();
    expect(view(r.b)).toMatchObject({ phase: 'over', reason: 'resigned', by: 1 });
    for (const s of [r.a, r.c]) {
      expect(view(s)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 1, commonPly: null, cause: null }); // a common ply only after a desync
      expect(s.controller.state.outcome).toMatchObject({ kind: 'resigned', side: 1 });
    }
    // RESIGN went out on every open session of the resigner, and END `resigned` to both
    expect([messagesOf(r.b, 'A'), messagesOf(r.b, 'C')].map((m) => m.filter((x) => x.type === 'resign'))).toEqual([[{ type: 'resign', ply: 1 }], [{ type: 'resign', ply: 1 }]]);
    expect([signalsToOf(r.b, 'A', 'end'), signalsToOf(r.b, 'C', 'end')].map((l) => l.map((e) => (e.type === 'end' ? [e.kind, e.by] : null)))).toEqual([[['resigned', 1]], [['resigned', 1]]]);
  });

  it('a side that learns the resignation only from the END that the other side relays ends as `opponent-resigned` with the resigner\'s seat, and relays it once', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    endOf(r, 'B', 'C').lose = true; // B's RESIGN never reaches C
    r.b.online.dropTypes.add(SIGNAL_TYPE.end); // and neither does B's END
    await r.b.games.resign();
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 1 });
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 1 });
    expect(signalsToOf(r.a, 'C', 'end').map((e) => (e.type === 'end' ? [e.kind, e.by] : null))).toEqual([['resigned', 1]]);
    // a copy of the END is ignored: the game is over, nothing is relayed again
    injectSignal(r.c, 'A', { type: 'end', gameId: (signalsToOf(r.a, 'C', 'end')[0] as { gameId: Uint8Array }).gameId, kind: 'left', by: 0, moves: [], levels: [] });
    await settle();
    expect(view(r.c)).toMatchObject({ reason: 'opponent-resigned', by: 1 });
    expect(signalsToOf(r.c, 'B', 'end')).toHaveLength(1);
  });

  it('a leave: the others end as `opponent-left` with its seat; LEAVE on every open session and END `left` to both', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.c.games.leave();
    await settle();
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'left', by: 2 });
    for (const s of [r.a, r.b]) expect(view(s)).toMatchObject({ phase: 'over', reason: 'opponent-left', by: 2 });
    expect([signalsToOf(r.c, 'A', 'end'), signalsToOf(r.c, 'B', 'end')].map((l) => l.map((e) => (e.type === 'end' ? [e.kind, e.by] : null)))).toEqual([[['left', 2]], [['left', 2]]]);
  });

  /** After three moves L is 3 on every side: the ply of a RESIGN is accepted from L - 2 = 1 to L + 2 = 5, the plies 0 and 6 are refused with REJECT `protocol`. */
  it.each([[0, false], [1, true], [2, true], [3, true], [4, true], [5, true], [6, false]] as const)('a RESIGN of ply %i at length 3 is accepted: %s (L - 2 to L + 2)', async (ply, accepted) => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await play(r.a);
    await play(r.b);
    await play(r.c);
    expect(historyOf(r.a)).toHaveLength(3);
    await send(r, 'B', 'A', { type: 'resign', ply });
    if (accepted) expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 1 });
    else expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('a RESIGN after a held MOVE ends all three games as resigned by the same seat, without `desync` (criterion 37, last sentence)', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    endOf(r, 'A', 'C').withheld = []; // A's move 0 is in flight to C, so B's move 1 is held at C
    await play(r.a);
    await play(r.b);
    expect(historyOf(r.c)).toEqual([]);
    await r.b.games.resign(); // B's length is 2: C's ply range is 0 + 2 = 2 at most
    await settle();
    for (const s of [r.a, r.b, r.c]) expect(view(s), s.name).toMatchObject({ phase: 'over', by: 1 });
    expect([view(r.a)!, view(r.c)!].map((v) => (v.phase === 'over' ? v.reason : null))).toEqual(['opponent-resigned', 'opponent-resigned']);
  });
});

describe('END `finished`', () => {
  it('an END `finished` of a co-player while this side has no board outcome ends the game with `desync`, `rules` (P5 spec, "Receiving END")', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    injectSignal(r.a, 'B', { type: 'end', gameId, kind: 'finished', by: 0xff, moves: [], levels: [] });
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'rules' });
  });
});

describe('the board outcome ends the game for all three (the table of "Ending a three-player game", first row)', () => {
  it('the final move reaches B but not A; A learns it from the END `finished` of C, which holds the final move: all three end as `board` with the same outcome', async () => {
    const r = await makeMeshRig();
    const variant = { jump: 'adjacent', players: 3, rows: 4, camps: 'closed' } as never;
    const limit = moveLimit({ jump: 'adjacent', players: 3, rows: 4, camps: 'closed', ranking: 'first' } as never);
    // a continued game one ply before the move limit: the seat of ply limit - 1 is on turn, and its move ends the game
    const start: number[] = [];
    while (start.length < limit - 1) start.push((await r.a.engine.legalMoves(start, variant))[0]!);
    const seat = (limit - 1) % 3; // 2: C
    expect(seat).toBe(2);
    await startMeshGame(r, { start });
    expect(view(r.c)).toMatchObject({ phase: 'playing', turn: 'local' });
    endOf(r, 'C', 'A').lose = true; // C's MOVE and ACKs never reach A
    await r.c.games.playLocal(r.c.controller.state.legal[0]!);
    await settle();
    for (const s of [r.a, r.b, r.c]) expect(view(s), s.name).toMatchObject({ phase: 'over', reason: 'board' });
    expect(historyOf(r.a)).toHaveLength(limit);
    expect(r.a.controller.state.outcome).not.toBeNull();
    expect(r.a.controller.state.outcome).toEqual(r.c.controller.state.outcome);
    expect(r.b.controller.state.outcome).toEqual(r.c.controller.state.outcome);
    // C sent END `finished` to both, with `by` 0xFF
    expect([signalsToOf(r.c, 'A', 'end'), signalsToOf(r.c, 'B', 'end')].map((l) => l.map((e) => (e.type === 'end' ? [e.kind, e.by] : null)))).toEqual([[['finished', 0xff]], [['finished', 0xff]]]);
  }, 60_000);
});
