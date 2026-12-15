/**
 * The merge with two peers and the answers to wrong ACKs, copies and held moves, case by case (step 3b; criteria 28, 37, 38, 41, 44 for a game of three).
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Merge with two peers" ("Each added move names its seat", "An illegal added move is a conflict", "A
 * relayed move", "A conflict on one session ends the game for all three"), "Moves and ACKs with two peers" ("ACK per link", "A held move waits": after each merge a held move
 * whose ply is below L goes through the duplicate rows), "The level of a move" and "Rate limits for retries" (more than 10 copies in 5,000 ms end the game); the model's
 * `ExtVerdict` and `Merge` (docs/verification/online-mesh/Node.dfy) and `Release`. Every expected value is read from those texts; the moves are legal moves of the rules engine.
 * Contribution: the file takes the branches of `#merge` and `#onSync` that the first tests of step 3b leave: the conflict, the seat that this side owns, the illegal added move,
 * the level of an added move, the release of a held move by a merge, a wrong ACK in a playing session, the late ACK that clears `unconfirmed`, the sync window that blocks a
 * local move, the level of a move after a switch back, and the copy flood of MOVE.
 */
import { describe, expect, it } from 'vitest';
import { encodeMessage, parseMessage } from './codec';
import { endOf, historyOf, makeMeshRig, scriptedLink, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshRig, MeshSide, Name } from './testing/mesh-fakes';
import { CLOSED4 } from './testing/rig';
import { settle } from './testing/fakes';
import type { GameMessage } from './types';

const view = (s: MeshSide) => s.games.view().game;
const VARIANT = { jump: 'adjacent', players: 3, rows: 4, camps: 'closed' } as never;
const play = async (s: MeshSide): Promise<number> => {
  const m = s.controller.state.legal[0]!;
  await s.games.playLocal(m);
  await settle();
  return m;
};
const rejectsTo = (s: MeshSide, to: Name): GameMessage[] =>
  s.online.sessions.filter((x) => s.online.nameOf(x.contactId) === to).flatMap((x) => x.sent.map((b) => parseMessage(b, 375, 0)!).filter((m) => m.type === 'reject'));
const acksTo = (s: MeshSide, to: Name): number[] =>
  s.online.sessions.filter((x) => s.online.nameOf(x.contactId) === to).flatMap((x) => x.sent.map((b) => parseMessage(b, 375, 0)!).flatMap((m) => (m.type === 'ack' ? [m.n] : [])).slice(1));

/** Stops `who` (the test plays it by hand) and opens its session to `to`, with its HELLO and a SYNC of the given history; no ACK yet. */
async function scriptedSync(r: MeshRig, who: Name, to: Name, gameId: Uint8Array, seat: 0 | 1 | 2, moves: number[], levels: (0 | 1 | 2)[]): Promise<ReturnType<typeof endOf>> {
  r[who.toLowerCase() as 'a' | 'b' | 'c'].games.shutdown();
  await settle();
  const end = await scriptedLink(r, who, to, gameId);
  void end.send(encodeMessage({ type: 'hello', gameId, players: 3, seat, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 0 })).catch(() => undefined);
  void end.send(encodeMessage({ type: 'sync', moves, levels })).catch(() => undefined);
  await settle();
  return end;
}

describe('the first SYNC of a session of the mesh (spec, "Merge with two peers")', () => {
  it('a history that differs from this side\'s own is a conflict: REJECT `conflict` on that session and END `desync` to both co-players', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    const m0 = await play(r.a); // C holds [m0]
    const other = r.c.controller.state.legal.length; // (the position of C is past ply 0)
    expect(other).toBeGreaterThan(0);
    const legal0 = await r.a.engine.legalMoves([], VARIANT);
    const different = legal0.find((x) => x !== m0)!;
    await scriptedSync(r, 'B', 'C', gameId, 1, [different], [0]);
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict', by: 2 });
    expect(rejectsTo(r.c, 'B')).toEqual([{ type: 'reject', ply: 1, code: 'conflict' }]);
  });

  it('an added move of a seat that this side owns is a conflict; one that the rules refuse is a conflict too; a legal one of another seat is applied with its level', async () => {
    const legal0 = await (await makeMeshRig()).a.engine.legalMoves([], VARIANT);
    // ply 0 is A's, ply 1 is B's, ply 2 is C's own seat. Legal ply 0 and ply 1 moves: the first legal move each
    const l1 = await (await makeMeshRig()).a.engine.legalMoves([legal0[0]!], VARIANT);
    const l2 = await (await makeMeshRig()).a.engine.legalMoves([legal0[0]!, l1[0]!], VARIANT);
    // (1) a SYNC of B with three moves: ply 2 belongs to C itself
    {
      const r = await makeMeshRig();
      const { gameId } = await startMeshGame(r);
      await scriptedSync(r, 'B', 'C', gameId, 1, [legal0[0]!, l1[0]!, l2[0]!], [0, 0, 0]);
      expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' });
      expect(rejectsTo(r.c, 'B')).toEqual([{ type: 'reject', ply: 2, code: 'conflict' }]);
      expect(historyOf(r.c)).toEqual([legal0[0]!, l1[0]!]); // the moves before the seat that C owns were played
    }
    // (2) an illegal added move: the move 0 again at ply 1 is not legal after the move 0 at ply 0
    {
      const r = await makeMeshRig();
      const { gameId } = await startMeshGame(r);
      await scriptedSync(r, 'B', 'C', gameId, 1, [legal0[0]!, legal0[0]!], [0, 0]);
      expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' });
      expect(rejectsTo(r.c, 'B')).toEqual([{ type: 'reject', ply: 1, code: 'conflict' }]);
    }
    // (3) legal moves of the seats of A and B, with the level `targets` on the first: both are applied, and the level is kept
    {
      const r = await makeMeshRig();
      const { gameId } = await startMeshGame(r);
      await scriptedSync(r, 'B', 'C', gameId, 1, [legal0[0]!, l1[0]!], [1, 0]);
      expect(historyOf(r.c)).toEqual([legal0[0]!, l1[0]!]);
      expect(view(r.c)!.levels).toEqual([1, 0]);
    }
  });
});

describe('a held MOVE and a merge (criterion 38, last sentence)', () => {
  /** C holds B's MOVE of ply 1 (A's MOVE 0 is on its way); then A's session to C is replaced by one that A plays by hand. */
  async function heldThenMerge(second: 'equal' | 'different'): Promise<{ r: MeshRig; m0: number; m1: number }> {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    endOf(r, 'A', 'C').withheld = [];
    const m0 = await play(r.a);
    const m1 = await play(r.b);
    expect(historyOf(r.c)).toEqual([]);
    const other = (await r.a.engine.legalMoves([m0], VARIANT)).find((x) => x !== m1)!;
    r.a.games.shutdown();
    await settle();
    const end = await scriptedLink(r, 'A', 'C', gameId);
    void end.send(encodeMessage({ type: 'hello', gameId, players: 3, seat: 0, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 0 })).catch(() => undefined);
    void end.send(encodeMessage({ type: 'sync', moves: [m0, second === 'equal' ? m1 : other], levels: [0, 0] })).catch(() => undefined);
    await settle();
    return { r, m0, m1 };
  }

  it('a SYNC that brings the held ply makes the held MOVE a duplicate: equal, it gets its ACK and the game goes on', async () => {
    const { r, m0, m1 } = await heldThenMerge('equal');
    expect(historyOf(r.c)).toEqual([m0, m1]);
    expect(view(r.c)!.phase).not.toBe('over');
    expect(acksTo(r.c, 'B')).toEqual([2]);
  });

  it('a SYNC that brings another move at the held ply: REJECT `conflict` and `desync`', async () => {
    const { r } = await heldThenMerge('different');
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' });
    expect(rejectsTo(r.c, 'B')).toEqual([{ type: 'reject', ply: 2, code: 'conflict' }]);
  });
});

describe('ACKs and the sync window', () => {
  it('an ACK in a playing session with an empty ACK queue and an n above every accepted one ends the game: `desync`, `protocol`', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    void endOf(r, 'B', 'A').send(encodeMessage({ type: 'ack', n: 5 })).catch(() => undefined);
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('a late ACK clears `unconfirmed`', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    endOf(r, 'C', 'A').withheld = [];
    await play(r.a);
    await r.clock.advance(10_000);
    expect(view(r.a)).toMatchObject({ phase: 'playing', unconfirmed: true });
    endOf(r, 'C', 'A').deliverWithheld();
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'playing', unconfirmed: false });
    expect(view(r.a)!.links!.map((l) => l.unconfirmed)).toEqual([false, false]);
  });

  it('between this side\'s SYNC and the peer\'s ACK no local move is made, even on this side\'s turn', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    r.net.onLink = (l) => {
      if (l.to === 'C') l.responder.lose = true; // C's HELLO, SYNC and ACK on A's new session never arrive, so A stays in the sync window
    };
    r.a.games.rebuild(r.a.id('C'));
    await r.clock.advance(3_000);
    expect(view(r.a)!.phase).toBe('syncing');
    expect(r.a.controller.state.legal.length).toBeGreaterThan(0);
    await expect(r.a.games.playLocal(r.a.controller.state.legal[0]!)).rejects.toThrow();
    expect(historyOf(r.a)).toEqual([]);
  });
});

describe('the level of a move after a switch back (spec, "The level of a move"; criterion 3 for a game of three)', () => {
  it('a player who switches to `ai`, looks, and switches back before moving sends `ai`; the next move carries the level in force again', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.games.setHelpLevel('ai');
    await r.a.games.setHelpLevel('none');
    await settle();
    await play(r.a);
    await play(r.b);
    await play(r.c);
    await play(r.a);
    const helps = r.b.online.sessions.filter((x) => r.b.online.nameOf(x.contactId) === 'A').flatMap((x) => x.sent).length; // A's MOVEs reach B on this session
    expect(helps).toBeGreaterThan(0);
    expect(view(r.b)!.levels).toEqual([2, 0, 0, 0]);
  });

  it('"Continue from here" counts as `ai` for the next move only', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.games.continueFromHere();
    await settle();
    await play(r.a);
    await play(r.b);
    await play(r.c);
    await play(r.a);
    expect(view(r.c)!.levels).toEqual([2, 0, 0, 0]);
  });
});

describe('copies of a MOVE are bounded (criterion 44, per link)', () => {
  it('10 copies of a MOVE within 5,000 ms are answered with an ACK each; the 11th ends the game with `desync`, `protocol`', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    const copy = encodeMessage({ type: 'move', ply: 0, move: m0, help: 0 });
    for (let i = 0; i < 10; i++) {
      void endOf(r, 'A', 'C').send(copy).catch(() => undefined);
      await settle(); // one at a time: eight messages in one tick are the queue bound of the session
    }
    expect(view(r.c)!.phase).toBe('playing');
    expect(acksTo(r.c, 'A')).toHaveLength(11); // the first ACK and ten copies
    void endOf(r, 'A', 'C').send(copy).catch(() => undefined);
    await settle();
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });
});

describe('ACK copies and the window of the next move', () => {
  it('an ACK with an n that was accepted changes nothing; one above it, with an empty ACK queue, ends the game', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await play(r.a); // C's ACK(1) confirmed the move
    void endOf(r, 'C', 'A').send(encodeMessage({ type: 'ack', n: 1 })).catch(() => undefined);
    await settle();
    expect(view(r.a)!.phase).toBe('playing');
    void endOf(r, 'C', 'A').send(encodeMessage({ type: 'ack', n: 2 })).catch(() => undefined);
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('the level in force right after a move opens the window of the next one: `targets` in force at the move and switched off after it still counts for the next move', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.games.setHelpLevel('targets');
    await play(r.a);
    await r.a.games.setHelpLevel('none');
    await settle();
    await play(r.b);
    await play(r.c);
    await play(r.a);
    await play(r.b);
    await play(r.c);
    await play(r.a);
    expect(view(r.c)!.levels).toEqual([1, 0, 0, 1, 0, 0, 0]);
  });

  it('11 copies of a held MOVE within 5,000 ms end the game too; 10 are no more than a count', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    endOf(r, 'A', 'C').withheld = [];
    await play(r.a);
    const m1 = await play(r.b); // C holds B's MOVE of ply 1
    const copy = encodeMessage({ type: 'move', ply: 1, move: m1, help: 0 });
    for (let i = 0; i < 10; i++) {
      void endOf(r, 'B', 'C').send(copy).catch(() => undefined);
      await settle();
    }
    expect(view(r.c)!.phase).toBe('playing');
    void endOf(r, 'B', 'C').send(copy).catch(() => undefined);
    await settle();
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });
});

describe('what a co-player was compared to hold never falls (criterion 46)', () => {
  it('a later session of B whose SYNC is shorter than an earlier one does not lower the common ply', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    const m0 = await play(r.a);
    const m1 = await play(r.b);
    r.b.games.shutdown();
    await settle();
    const hello = (seat: 0 | 1 | 2): GameMessage => ({ type: 'hello', gameId, players: 3, seat, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 0 });
    const first = await scriptedLink(r, 'B', 'C', gameId);
    void first.send(encodeMessage(hello(1))).catch(() => undefined);
    void first.send(encodeMessage({ type: 'sync', moves: [m0, m1], levels: [0, 0] })); // equal to C's history: 2 compared
    await settle();
    void first.send(encodeMessage({ type: 'ack', n: 2 })).catch(() => undefined);
    await settle();
    await first.close('normal');
    await settle();
    await r.clock.advance(2_500); // C honours one START in 2,000 ms
    const second = await scriptedLink(r, 'B', 'C', gameId);
    void second.send(encodeMessage(hello(1))).catch(() => undefined);
    void second.send(encodeMessage({ type: 'sync', moves: [], levels: [] })).catch(() => undefined); // shorter: a prefix of C's history, 0 in common
    await settle();
    // C breaks off with a violation of A (a stray MOVE) and then hears the END of A with the full history
    void endOf(r, 'A', 'C').send(encodeMessage({ type: 'move', ply: 9, move: 0, help: 0 })).catch(() => undefined);
    await settle();
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync' });
    const { injectSignal } = await import('./testing/mesh-fakes');
    injectSignal(r.c, 'A', { type: 'end', gameId, kind: 'desync', by: 0, moves: [m0, m1], levels: [0, 0] });
    await settle();
    const v = view(r.c)!;
    expect(v.phase === 'over' ? v.commonPly : null).toBe(2); // min(2 from A's END, 2 from B's first SYNC): the shorter second SYNC compared 0 and lowers nothing
  });

  it('a SYNC after the first one on the session that is a prefix of this side\'s history raises what B was compared to hold, by the common prefix', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    const m0 = await play(r.a);
    const m1 = await play(r.b);
    r.b.games.shutdown();
    await settle();
    const end = await scriptedLink(r, 'B', 'C', gameId);
    void end.send(encodeMessage({ type: 'hello', gameId, players: 3, seat: 1, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 0 })).catch(() => undefined);
    void end.send(encodeMessage({ type: 'sync', moves: [], levels: [] })).catch(() => undefined); // the first SYNC: a prefix of C's history, 0 in common
    await settle();
    void end.send(encodeMessage({ type: 'ack', n: 2 })).catch(() => undefined);
    await settle();
    void end.send(encodeMessage({ type: 'sync', moves: [m0], levels: [0] })).catch(() => undefined); // a later SYNC: a prefix of C's [m0, m1], 1 in common
    await settle();
    expect(view(r.c)!.phase).not.toBe('over');
    void endOf(r, 'A', 'C').send(encodeMessage({ type: 'move', ply: 9, move: 0, help: 0 })).catch(() => undefined);
    await settle();
    const { injectSignal } = await import('./testing/mesh-fakes');
    injectSignal(r.c, 'A', { type: 'end', gameId, kind: 'desync', by: 0, moves: [m0, m1], levels: [0, 0] });
    await settle();
    const v = view(r.c)!;
    expect(v.phase === 'over' ? v.commonPly : null).toBe(1); // min(2 from A's END, 1 from B's second SYNC)
  });
});

describe('levels survive a merge, and a REJECT of a co-player is the cause (criteria 45 and 47, for a game of three)', () => {
  it('a SYNC merge of a rebuilt link changes no stored level and not the window of the next move: the move still carries `ai`', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.games.setHelpLevel('ai');
    await r.a.games.setHelpLevel('none');
    await settle();
    r.a.games.rebuild(r.a.id('C'));
    await r.clock.advance(3_000);
    await settle();
    expect(view(r.a)!.phase).toBe('playing');
    await play(r.a);
    expect(view(r.c)!.levels).toEqual([2]);
    expect(view(r.a)!.levels).toEqual([2]);
  });

  it('a REJECT of a co-player ends the game as `desync`, `peer-reported`, with its code as the cause', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    void endOf(r, 'B', 'A').send(encodeMessage({ type: 'reject', ply: 0, code: 'illegal-move' })).catch(() => undefined);
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'peer-reported', cause: 'illegal-move', by: 1 });
  });

  it('a second END after the game is over changes nothing and is not relayed (criterion 42)', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.b.games.resign();
    await settle();
    const ends = signalsToOf(r.a, 'C', 'end').length;
    const { injectSignal } = await import('./testing/mesh-fakes');
    injectSignal(r.a, 'B', { type: 'end', gameId: (signalsToOf(r.b, 'A', 'end')[0] as { gameId: Uint8Array }).gameId, kind: 'left', by: 1, moves: [], levels: [] }); // another kind, later
    await settle();
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 1 });
    expect(signalsToOf(r.a, 'C', 'end')).toHaveLength(ends);
  });
});
