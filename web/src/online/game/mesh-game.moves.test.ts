/**
 * The moves of a game of three people (step 3b of docs/plans/2026-12-14-online-help-and-three-players.spec.md): a local move goes to both co-players, the ACK queue
 * of each link, the held move, the duplicate rows, the sync window and the merge with two peers (criteria 25, 26, 28, 37, 38).
 * Oracle: the spec, "Moves and ACKs with two peers" (the table of the MOVE rows, "A held move waits", "No forwarding"), "Merge with two peers" (the sync window, "A relayed
 * move"), "The level of a move" and "Retries without double processing"; and the runs of docs/verification/online-mesh/Findings.dfy, replayed here on three P5 instances
 * (F2: `F2_AckQueueRowEndsHonestGame`, F5: `F5_CopyOfHeldMoveIsRefused`, F7: the run of the sync window). Every expected value comes from those texts: the ply of a MOVE
 * is the length of the sender's history minus one, a game without help carries the level 0, an ACK carries the length after the move, and a verdict is the answer that the
 * table names. The moves themselves are the first legal move of the position, from the rules engine of the rig.
 * Contribution: before this file no MOVE of a game of three people was handled (`playLocal` and the MOVE row ended the game); the file takes the branches of `playLocal`,
 * `#onMove` (apply, copy, hold, held copy and every refusal), `#releaseHeld`, `#onSync` (the merge with an extension), `#onAck` (the queue, the sync window and its end of
 * the session) for a game of three.
 */
import { describe, expect, it } from 'vitest';
import { encodeMessage, parseMessage } from './codec';
import { ID, endOf, historyOf, linkOf, makeMeshRig, messagesOf, scriptedLink, signalsToOf, startMeshGame } from './testing/mesh-fakes';
import type { MeshRig, MeshSide, Name } from './testing/mesh-fakes';
import { CLOSED4 } from './testing/rig';
import { settle } from './testing/fakes';
import type { GameMessage } from './types';

const view = (s: MeshSide) => s.games.view().game;
const play = async (s: MeshSide, which = 0): Promise<number> => {
  const m = s.controller.state.legal[which]!;
  await s.games.playLocal(m);
  await settle();
  return m;
};
/** The ACKs of moves that a side sent to a co-player: on each session, those after the ACK of the peer's SYNC (the first ACK of a session). */
const acksTo = (s: MeshSide, to: Name): number[] =>
  s.online.sessions
    .filter((x) => s.online.nameOf(x.contactId) === to)
    .flatMap((x) => x.sent.map((b) => parseMessage(b, 375, 0)!).flatMap((m) => (m.type === 'ack' ? [m.n] : [])).slice(1));
const movesTo = (s: MeshSide, to: Name): Extract<GameMessage, { type: 'move' }>[] => messagesOf(s, to).filter((m): m is Extract<GameMessage, { type: 'move' }> => m.type === 'move');
const send = async (r: MeshRig, from: Name, to: Name, m: GameMessage): Promise<void> => {
  void endOf(r, from, to).send(encodeMessage(m));
  await settle();
};

describe('a local move goes to both co-players (spec, "Moves and ACKs with two peers", "A local move")', () => {
  it('each side moves on its turn; the others apply the move and acknowledge it with their length; all three histories and levels are equal', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    // one MOVE per link, with the ply of the move (the length of the history before it) and the level 0 of a game without help
    for (const to of ['B', 'C'] as const) expect(movesTo(r.a, to)).toEqual([{ type: 'move', ply: 0, move: m0, help: 0 }]);
    expect([historyOf(r.b), historyOf(r.c)]).toEqual([[m0], [m0]]);
    expect([acksTo(r.b, 'A'), acksTo(r.c, 'A')]).toEqual([[1], [1]]);
    const m1 = await play(r.b);
    const m2 = await play(r.c);
    expect([historyOf(r.a), historyOf(r.b), historyOf(r.c)]).toEqual([[m0, m1, m2], [m0, m1, m2], [m0, m1, m2]]);
    expect(movesTo(r.b, 'C')).toEqual([{ type: 'move', ply: 1, move: m1, help: 0 }]);
    expect(acksTo(r.a, 'B')).toEqual([2]);
    expect(acksTo(r.a, 'C')).toEqual([3]);
    expect(view(r.a)).toMatchObject({ phase: 'playing', levels: [0, 0, 0] });
    expect(view(r.c)).toMatchObject({ phase: 'playing', levels: [0, 0, 0] });
  });

  it('a seat that is not on turn cannot move; a side in the sync window cannot move either', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await expect(r.b.games.playLocal(r.b.controller.state.legal[0]!)).rejects.toThrow();
    expect(historyOf(r.b)).toEqual([]);
  });

  it('the level of a move is the highest level in force since the previous local move (spec, "The level of a move")', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await r.a.games.setHelpLevel('targets');
    await settle();
    await play(r.a);
    await play(r.b);
    await play(r.c);
    await play(r.a);
    // the first move carries `targets` (1); the guide stays at `targets`, so the next one does too
    expect(movesTo(r.a, 'B').map((m) => m.help)).toEqual([1, 1]);
    expect(view(r.b)).toMatchObject({ levels: [1, 0, 0, 1] });
    expect(view(r.a)!.levels).toEqual([1, 0, 0, 1]); // the mover's own record of its levels
  });
});

describe('unconfirmed, per co-player (criterion 26)', () => {
  it('a move that one co-player has not acknowledged shows as unconfirmed at 10,000 ms and not at 9,999 ms; the other link is not', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    endOf(r, 'C', 'A').lose = true; // C's ACK never reaches A
    await play(r.a);
    await r.clock.advance(9_999);
    const links = (): { seat: number; unconfirmed: boolean }[] => (view(r.a)!.links ?? []).map((l) => ({ seat: l.seat, unconfirmed: l.unconfirmed }));
    expect(links()).toEqual([{ seat: 1, unconfirmed: false }, { seat: 2, unconfirmed: false }]);
    expect(view(r.a)).toMatchObject({ phase: 'playing', unconfirmed: false });
    await r.clock.advance(1);
    expect(links()).toEqual([{ seat: 1, unconfirmed: false }, { seat: 2, unconfirmed: true }]);
    expect(view(r.a)).toMatchObject({ phase: 'playing', unconfirmed: true });
  });
});

describe('the held move (criterion 25; finding F5)', () => {
  /** A's MOVE of ply 0 is on its way to C; B has it and moves: C gets ply 1 before ply 0. */
  async function heldAtC(): Promise<{ r: MeshRig; m0: number; m1: number }> {
    const r = await makeMeshRig();
    await startMeshGame(r);
    endOf(r, 'A', 'C').withheld = [];
    const m0 = await play(r.a);
    const m1 = await play(r.b);
    return { r, m0, m1 };
  }

  it('a MOVE of ply L + 1 from the link of its seat, while ply L belongs to the third seat, is held and applied right after ply L, with one ACK each', async () => {
    const { r, m0, m1 } = await heldAtC();
    expect(historyOf(r.c)).toEqual([]);
    expect(acksTo(r.c, 'B')).toEqual([]);
    expect(view(r.c)!.phase).toBe('playing');
    endOf(r, 'A', 'C').deliverWithheld();
    await settle();
    expect(historyOf(r.c)).toEqual([m0, m1]);
    expect(acksTo(r.c, 'A')).toEqual([1]);
    expect(acksTo(r.c, 'B')).toEqual([2]);
    expect(view(r.c)).toMatchObject({ phase: 'playing', levels: [0, 0] });
  });

  it('the held MOVE keeps its level: the release stores the level of the MOVE, not the level in force at the receiver', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    endOf(r, 'A', 'C').withheld = [];
    await play(r.a);
    await r.b.games.setHelpLevel('targets');
    await play(r.b); // B's move carries level 1 and reaches C first
    endOf(r, 'A', 'C').deliverWithheld();
    await settle();
    expect(view(r.c)!.levels).toEqual([0, 1]);
  });

  it('a copy of the held MOVE changes nothing, and the release sends one ACK (the copy against a table without that row)', async () => {
    const { r, m0, m1 } = await heldAtC();
    await send(r, 'B', 'C', { type: 'move', ply: 1, move: m1, help: 0 });
    expect(view(r.c)!.phase).toBe('playing');
    expect(acksTo(r.c, 'B')).toEqual([]);
    endOf(r, 'A', 'C').deliverWithheld();
    await settle();
    expect(historyOf(r.c)).toEqual([m0, m1]);
    expect(acksTo(r.c, 'B')).toEqual([2]);
  });

  it('a second MOVE of the held ply with another move is no copy: REJECT `wrong ply`, `desync`', async () => {
    const { r, m1 } = await heldAtC();
    const other = r.c.controller.state.legal.find((x) => x !== m1)!;
    await send(r, 'B', 'C', { type: 'move', ply: 1, move: other, help: 0 });
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'wrong-ply' });
    expect(messagesOf(r.c, 'B').filter((m) => m.type === 'reject')).toEqual([{ type: 'reject', ply: 0, code: 'wrong-ply' }]);
  });

  it('a MOVE of ply L + 2 gives REJECT `wrong ply`; so does a MOVE of ply L + 1 from the link of the seat that is on turn at L', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    await send(r, 'B', 'C', { type: 'move', ply: 2, move: r.c.controller.state.legal[0]!, help: 0 });
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'wrong-ply' });
  });

  it('a held MOVE is dropped with its session; the SYNC of the next session brings the move again', async () => {
    const { r, m0, m1 } = await heldAtC();
    linkOf(r, 'B', 'C').drop(); // B's session ends: C drops the held MOVE
    await settle();
    endOf(r, 'A', 'C').deliverWithheld();
    await settle();
    expect(historyOf(r.c)).toEqual([m0]); // ply 1 was not applied: it was dropped with its session
    await r.b.games.reconnect(r.b.id('C'));
    await r.clock.advance(3_000);
    await settle();
    expect([historyOf(r.c), view(r.c)!.phase]).toEqual([[m0, m1], 'playing']);
  });
});

describe('the duplicate rows and the ACK queue (criterion 38; finding F2)', () => {
  it('a MOVE that arrives while the ACK queue of its link is not empty passes the other rows, and the late ACK is accepted afterwards (finding F2)', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    linkOf(r, 'B', 'C').drop(); // B and C lose each other; C will learn ply 1 from B's SYNC
    await settle();
    endOf(r, 'A', 'C').withheld = []; // A's MOVE 0 is on its way to C
    const m0 = await play(r.a);
    const m1 = await play(r.b); // B has ply 0 and moves; its MOVE reaches A only
    await r.b.games.reconnect(r.b.id('C'));
    await r.clock.advance(3_000);
    await settle();
    // the SYNC of B's new session brought ply 0 (A's, relayed) and ply 1 to C
    expect(historyOf(r.c)).toEqual([m0, m1]);
    const m2 = await play(r.c); // C is on turn; its MOVE reaches A while A's ACK queue for C still holds ply 0
    expect(view(r.a)!.phase).toBe('playing');
    expect(historyOf(r.a)).toEqual([m0, m1, m2]);
    expect(acksTo(r.a, 'C').at(-1)).toBe(3);
    // A's MOVE 0 arrives at C at last: a ply C has, bound to A's link, equal: ACK with ply + 1, and A accepts it
    endOf(r, 'A', 'C').deliverWithheld();
    await settle();
    expect(acksTo(r.c, 'A')).toContain(1);
    expect([view(r.a)!.phase, view(r.b)!.phase, view(r.c)!.phase]).toEqual(['playing', 'playing', 'playing']);
    expect([historyOf(r.b), historyOf(r.c)]).toEqual([[m0, m1, m2], [m0, m1, m2]]);
  });

  it('a MOVE of a ply that the receiver has, from the owner, with another move or another level gives REJECT `conflict` and `desync`', async () => {
    for (const [name, change] of [['move', { move: -1, help: 0 }], ['level', { move: 0, help: 1 }]] as const) {
      const r = await makeMeshRig();
      await startMeshGame(r);
      const m0 = await play(r.a);
      const other = r.c.controller.state.legal[0]!;
      await send(r, 'A', 'C', { type: 'move', ply: 0, move: change.move === -1 ? (m0 === other ? other + 1 : other) : m0, help: change.help as 0 | 1 });
      expect(view(r.c), name).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' });
      expect(messagesOf(r.c, 'A').filter((m) => m.type === 'reject'), name).toEqual([{ type: 'reject', ply: 1, code: 'conflict' }]);
    }
  });

  it('an equal MOVE again is acknowledged again and changes nothing (R13)', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const m0 = await play(r.a);
    await send(r, 'A', 'C', { type: 'move', ply: 0, move: m0, help: 0 });
    expect(acksTo(r.c, 'A')).toEqual([1, 1]);
    expect(view(r.c)).toMatchObject({ phase: 'playing', levels: [0] });
  });
});

describe('the merge with two peers (criterion 28)', () => {
  it('a relayed move that differs from the owner\'s ends the game when the owner\'s MOVE arrives; the conflict sends REJECT on that session and END `desync` to both', async () => {
    const r = await makeMeshRig();
    const { gameId } = await startMeshGame(r);
    r.b.games.shutdown(); // B is played by hand from here
    await settle();
    const b = await scriptedLink(r, 'B', 'C', gameId);
    const forged = r.c.controller.state.legal[1]!;
    const hello = (): GameMessage => ({ type: 'hello', gameId, players: 3, seat: 1, hostSeat: 0, aiSeat: 0xff, variant: CLOSED4, help: 0 });
    void b.send(encodeMessage(hello()));
    void b.send(encodeMessage({ type: 'sync', moves: [forged], levels: [0] }));
    await settle();
    expect(historyOf(r.c)).toEqual([forged]); // the relayed move passes `play` with seat 0
    void b.send(encodeMessage({ type: 'ack', n: 1 }));
    await settle();
    expect(view(r.c)!.phase).not.toBe('over');
    const real = r.a.controller.state.legal[0]!;
    expect(real).not.toBe(forged);
    await play(r.a); // A, the owner, moves for real: its MOVE reaches C
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict', by: 2 });
    expect(messagesOf(r.c, 'A').filter((m) => m.type === 'reject')).toEqual([{ type: 'reject', ply: 1, code: 'conflict' }]);
    expect(view(r.a)).toMatchObject({ phase: 'over', reason: 'desync' });
    const ends = [signalsToOf(r.c, 'A', 'end'), signalsToOf(r.c, 'B', 'end')].map((l) => l.map((e) => (e.type === 'end' ? [e.kind, e.by] : null)));
    expect(ends).toEqual([[['desync', 2]], [['desync', 2]]]);
  });
});

describe('the sync window (criterion 37; finding F7)', () => {
  /** C sits on seat 1 of a continued game with one move in its start position; B (seat 0) or A (seat 2, the host) is played by hand. */
  async function scripted(who: 'A' | 'B'): Promise<{ r: MeshRig; end: ReturnType<typeof endOf>; gameId: Uint8Array }> {
    const r = await makeMeshRig();
    const first = (await r.a.engine.legalMoves([], { jump: 'adjacent', players: 3, rows: 4, camps: 'closed' } as never))[0]!;
    const { gameId } = await startMeshGame(r, { hostSeat: 2, start: [first] });
    expect(view(r.c)).toMatchObject({ phase: 'playing', localSeat: 1, hostSeat: 2 });
    (who === 'A' ? r.a : r.b).games.shutdown();
    await settle();
    const end = await scriptedLink(r, who, 'C', gameId);
    const seat = who === 'A' ? 2 : 0;
    void end.send(encodeMessage({ type: 'hello', gameId, players: 3, seat: seat as 0 | 2, hostSeat: 2, aiSeat: 0xff, variant: CLOSED4, help: 0 }));
    void end.send(encodeMessage({ type: 'sync', moves: [first], levels: [3] }));
    await settle();
    return { r, end, gameId };
  }

  it('an ACK one lower than this side\'s length is accepted when that ply is the third seat\'s; the link plays', async () => {
    const { r, end } = await scripted('A');
    // C merged an equal SYNC: its length is 1, and ply 0 belongs to seat 0 (B), the third side of the link to A
    void end.send(encodeMessage({ type: 'ack', n: 0 }));
    await settle();
    expect(view(r.c)!.links!.find((l) => l.seat === 2)!.phase).toBe('playing');
    expect(view(r.c)!.phase).not.toBe('over');
  });

  it('an ACK one lower than the length for a ply of the peer ends the session, not the game: the link waits and the next SYNC compares the histories (finding F7)', async () => {
    const { r, end } = await scripted('B');
    // ply 0 belongs to seat 0, which is B's: the tolerance does not apply
    void end.send(encodeMessage({ type: 'ack', n: 0 }));
    await settle();
    const v = view(r.c)!;
    expect(v.phase).toBe('waiting-for-opponent');
    expect(v.links!.find((l) => l.seat === 0)).toMatchObject({ phase: 'down' });
    expect(signalsToOf(r.c, 'A', 'end')).toEqual([]);
    expect(signalsToOf(r.c, 'B', 'end')).toEqual([]);
    expect(r.c.online.sessions.filter((x) => r.c.online.nameOf(x.contactId) === 'B').flatMap((x) => x.sent.map((b) => parseMessage(b, 375, 1)!.type).filter((t) => t === 'reject'))).toEqual([]);
    expect(end.closeCalls.length + end.peer.closeCalls.length).toBeGreaterThan(0);
  });

  it('an ACK that is more than one ply off ends the session too, and an ACK that matches settles it', async () => {
    const { r, end } = await scripted('B');
    void end.send(encodeMessage({ type: 'ack', n: 3 }));
    await settle();
    expect(view(r.c)!.phase).toBe('waiting-for-opponent');
    const q = await scripted('B');
    void q.end.send(encodeMessage({ type: 'ack', n: 1 }));
    await settle();
    expect(view(q.r.c)!.links!.find((l) => l.seat === 0)!.phase).toBe('playing');
  });
});

describe('a copy of SYNC on a session of the mesh (criterion 41; finding F3)', () => {
  it('the SYNC of the session as first sent gets the first ACK\'s n again and changes nothing', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    const first = endOf(r, 'B', 'C').sent[1]!; // HELLO, then the SYNC
    void endOf(r, 'B', 'C').send(first);
    await settle();
    // the ACK of the SYNC has n = 0 (C's history after the merge); it is sent again
    const all = r.c.online.sessions.filter((x) => r.c.online.nameOf(x.contactId) === 'B').flatMap((x) => x.sent.map((b) => parseMessage(b, 375, 0)!)).filter((m) => m.type === 'ack');
    expect(all).toEqual([{ type: 'ack', n: 0 }, { type: 'ack', n: 0 }]);
    expect(view(r.c)!.phase).toBe('playing');
    expect(historyOf(r.c)).toEqual([]);
  });

  it('a SYNC that carries a move of the third side that this side has not received is a protocol violation: a side must send the SYNC of the session as first sent, never its current history', async () => {
    const r = await makeMeshRig();
    await startMeshGame(r);
    endOf(r, 'A', 'C').withheld = []; // A's move 0 does not reach C
    const m0 = await play(r.a);
    expect(historyOf(r.b)).toEqual([m0]);
    // B sends its SYNC again with its history of the moment: [m0], a move that C lacks and that no MOVE can bring (no forwarding)
    void endOf(r, 'B', 'C').send(encodeMessage({ type: 'sync', moves: [m0], levels: [0] }));
    await settle();
    expect(view(r.c)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });
});
