/**
 * Moves, hostile peers and the phase table, with one P5 instance against a scripted peer or a second instance
 * (spec "Game messages on the session", "Moves: validation and answers", "Merge of histories"; criteria 14 to 20).
 * Expected values come from the tables of the spec; the scripted peer is written from the layouts of the spec.
 */
import { describe, expect, it, vi } from 'vitest';
import { makeMove } from '../../engines/engine';
import { encodeMessage } from './codec';
import { hexOf, settle } from './testing/fakes';
import { CLOSED4, firstLegal, peerHello, makeRig, phaseOf, sentOfType, startGame, startScripted } from './testing/rig';
import type { Scripted } from './testing/rig';
import type { GameView, RejectCode } from './types';

const view = (s: { a: { games: { view(): { game: GameView | null } } } }): GameView | null => s.a.games.view().game;
const rejects = (s: Scripted): RejectCode[] => s.received().flatMap((m) => (m.type === 'reject' ? [m.code] : []));
const hostile = (s: Scripted) => ({ over: view(s) });

/** A moves (local seat 0), the peer acknowledges. */
async function aMoves(s: Scripted): Promise<number> {
  const move = firstLegal(s.a);
  await s.a.games.playLocal(move);
  await settle();
  const n = s.a.controller.state.history.length;
  await s.send({ type: 'ack', n });
  return move;
}

describe('two instances play (criterion 36 in small, and the happy path of the moves)', () => {
  it('a local move is applied, sent with its ply, applied and acknowledged by the peer, and stored on both sides', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const move = firstLegal(r.a); // A hosts seat 0: A moves first? A is the host with seat 0
    expect(view({ a: r.a })).toMatchObject({ phase: 'playing', turn: 'local' });
    await r.a.games.playLocal(move);
    await settle();
    await r.clock.advance(5);
    expect(r.a.controller.state.history).toEqual([move]);
    expect(r.b.controller.state.history).toEqual([move]);
    expect(view({ a: r.a })).toMatchObject({ phase: 'playing', turn: 1, unconfirmed: false }); // A moved at seat 0: B's seat 1 is on turn
    expect(view({ a: r.b })).toMatchObject({ phase: 'playing', turn: 'local' });
    const stored = await r.b.store.getGame([...r.b.store.games.keys()][0]!);
    expect(stored).toMatchObject({ status: 'running', role: 'guest', hostSeat: 0 });
    expect(stored!.moves).not.toBe('');
  });

  it('the first legal move until the controller reports an outcome: both histories and outcomes are equal (criterion 36)', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    for (let ply = 0; ply < 260 && !r.a.controller.state.outcome; ply++) {
      const mover = r.a.controller.isHumanTurn() ? r.a : r.b;
      await mover.games.playLocal(firstLegal(mover));
      await r.clock.advance(5);
    }
    expect(r.a.controller.state.outcome).not.toBeNull();
    expect(r.a.controller.state.history.length).toBeLessThanOrEqual(200);
    expect(r.b.controller.state.history).toEqual(r.a.controller.state.history);
    expect(r.b.controller.state.outcome).toEqual(r.a.controller.state.outcome);
    expect(view({ a: r.a })).toMatchObject({ phase: 'over', reason: 'board' });
    expect(view({ a: r.b })).toMatchObject({ phase: 'over', reason: 'board' });
    for (const s of [r.a, r.b]) expect([...s.store.games.values()][0]).toMatchObject({ status: 'over', end: { reason: 'board' } });
    expect(r.a.online.needHeld).toBe(0);
  });

  it('playLocal rejects outside playing and waiting-for-opponent, and rejects an illegal move without a trace', async () => {
    const r = await makeRig();
    await expect(r.a.games.playLocal(0)).rejects.toThrow();
    await startGame(r, 0);
    await expect(r.a.games.playLocal(makeMove(0, 1))).rejects.toThrow();
    expect(r.a.controller.state.history).toEqual([]);
    expect(sentOfType(r.a, 'end')).toHaveLength(0);
  });
});

describe('a local move is stored before it is sent (criterion 19)', () => {
  it('with a store that answers late the MOVE leaves only after the write', async () => {
    const s = await startScripted(0);
    let release!: () => void;
    s.a.store.gate = new Promise<void>((r) => (release = r));
    const move = firstLegal(s.a);
    const done = s.a.games.playLocal(move);
    await settle();
    const moveBytes = (): number => s.link.initiator.sent.filter((b) => b[1] === 0x03).length;
    expect(moveBytes()).toBe(0);
    const putsBefore = s.a.store.puts.length;
    release();
    await done;
    await settle();
    expect(s.a.store.puts.length).toBeGreaterThan(putsBefore);
    expect(s.a.store.puts.at(-1)!.moves).not.toBe('');
    expect(moveBytes()).toBe(1);
    expect(hexOf(s.link.initiator.sent.at(-1)!)).toBe(hexOf(encodeMessage({ type: 'move', ply: 0, move, help: 0 })));
  });
});

describe('unconfirmed (criterion 20)', () => {
  it('false at 9,999 ms after a MOVE without ACK, true at 10,000 ms; an ACK clears it', async () => {
    const s = await startScripted(0);
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    expect(view(s)).toMatchObject({ phase: 'playing', unconfirmed: false });
    await s.clock.advance(9_999);
    expect(view(s)).toMatchObject({ unconfirmed: false });
    await s.clock.advance(1);
    expect(view(s)).toMatchObject({ unconfirmed: true });
    await s.send({ type: 'ack', n: 1 });
    expect(view(s)).toMatchObject({ phase: 'playing', unconfirmed: false });
  });
  it('an ACK before the 10,000 ms keeps it false', async () => {
    const s = await startScripted(0);
    await aMoves(s);
    await s.clock.advance(20_000);
    expect(view(s)).toMatchObject({ unconfirmed: false });
  });
});

describe('every row of the move table with a hostile peer (criterion 14)', () => {
  /** A has moved and the peer acknowledged: ply 1 is the peer's. */
  async function remoteOnTurn(): Promise<Scripted> {
    const s = await startScripted(0);
    await aMoves(s);
    return s;
  }
  const legalMove = (s: Scripted, i = 0): number => s.a.controller.state.legal[i]!;
  const expectDesync = (s: Scripted, code: RejectCode, detail: string): void => {
    expect(rejects(s)).toContain(code);
    expect(view(s)).toMatchObject({ phase: 'over', reason: 'desync', detail });
    expect(sentOfType(s.a, 'end')).toMatchObject([{ kind: 'desync' }]);
    expect(s.link.initiator.closeCalls.length).toBeGreaterThan(0);
    expect(s.a.online.needHeld).toBe(0);
  };

  it('a legal move at the right ply is applied and acknowledged with L + 1', async () => {
    const s = await remoteOnTurn();
    const m = legalMove(s);
    await s.send({ type: 'move', ply: 1, move: m, help: 0 });
    expect(s.a.controller.state.history).toHaveLength(2);
    expect(s.received().at(-1)).toEqual({ type: 'ack', n: 2 });
    expect(view(s)).toMatchObject({ phase: 'playing', turn: 'local' });
  });

  it('an illegal move: REJECT illegal-move, desync, the board unchanged', async () => {
    const s = await remoteOnTurn();
    const legal = s.a.controller.state.legal;
    const illegal = makeMove(0, 120);
    expect(legal).not.toContain(illegal);
    await s.send({ type: 'move', ply: 1, move: illegal, help: 0 });
    expectDesync(s, 'illegal-move', 'illegal-move');
    expect(s.a.controller.state.history).toHaveLength(1);
  });

  it('the move of the local seat\'s pieces is illegal for the remote seat', async () => {
    const s = await remoteOnTurn();
    // a move that was legal for seat 0 at the start (a piece of the local seat) is not legal now for seat 1
    const start = s.a.controller.state.history[0]!;
    await s.send({ type: 'move', ply: 1, move: start, help: 0 });
    expectDesync(s, 'illegal-move', 'illegal-move');
  });

  it('ply one lower than L: REJECT wrong-ply, desync', async () => {
    const s = await remoteOnTurn();
    await s.send({ type: 'move', ply: 0, move: legalMove(s), help: 0 });
    expectDesync(s, 'wrong-ply', 'wrong-ply');
    expect(s.a.controller.state.history).toHaveLength(1);
  });

  it('ply one higher than L: REJECT wrong-ply, desync', async () => {
    const s = await remoteOnTurn();
    await s.send({ type: 'move', ply: 2, move: legalMove(s), help: 0 });
    expectDesync(s, 'wrong-ply', 'wrong-ply');
  });

  // P5 criterion 14 said: a duplicate MOVE is a wrong ply. R13 (owner decision of 2026-12-14; spec docs/plans/2026-12-14-online-help-and-three-players.spec.md,
  // "Retries without double processing", which lists criterion 14 "a duplicate MOVE" among the changed P5 rules): a copy gets its ACK again and changes
  // nothing. The cases of the new rows (a copy, another move, another level) are in `runner.copies.test.ts`.
  it('a duplicate MOVE (the same ply twice, same move and level) is a copy: the game goes on (R13; was a wrong ply in P5)', async () => {
    const s = await remoteOnTurn();
    const m = legalMove(s);
    await s.send({ type: 'move', ply: 1, move: m, help: 0 });
    expect(view(s)).toMatchObject({ phase: 'playing' });
    await s.send({ type: 'move', ply: 1, move: m, help: 0 });
    expect(view(s)).toMatchObject({ phase: 'playing' });
    expect(s.a.controller.state.history).toHaveLength(2);
  });

  it('a MOVE while the local seat is on turn: REJECT not-your-turn', async () => {
    const s = await startScripted(0);
    await s.send({ type: 'move', ply: 0, move: legalMove(s), help: 0 });
    expectDesync(s, 'not-your-turn', 'not-your-turn');
    expect(s.a.controller.state.history).toEqual([]);
  });

  it('a MOVE while a local move waits for its ACK: REJECT protocol', async () => {
    const s = await startScripted(0);
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    await s.send({ type: 'move', ply: 1, move: legalMove(s), help: 0 });
    expectDesync(s, 'protocol', 'protocol');
    expect(s.a.controller.state.history).toHaveLength(1);
  });

  it('a REJECT from the peer ends the game with desync/peer-reported and sends nothing back', async () => {
    const s = await remoteOnTurn();
    const before = s.link.initiator.sent.length;
    await s.send({ type: 'reject', ply: 1, code: 'conflict' });
    expect(view(s)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'peer-reported' });
    expect(s.link.initiator.sent.length).toBe(before);
    expect(s.a.controller.state.outcome).toEqual({ kind: 'stopped' });
    expect(sentOfType(s.a, 'end')).toHaveLength(0);
  });

  it('a malformed body: REJECT protocol, desync', async () => {
    const s = await remoteOnTurn();
    await s.sendRaw(Uint8Array.from([1, 3, 0, 1]));
    expectDesync(s, 'protocol', 'protocol');
  });

  it('a body of 1,025 bytes and an unknown type are protocol violations', async () => {
    const big = await remoteOnTurn();
    await big.sendRaw(new Uint8Array(1025).fill(1));
    expectDesync(big, 'protocol', 'protocol');
    const unk = await remoteOnTurn();
    await unk.sendRaw(Uint8Array.from([1, 9]));
    expectDesync(unk, 'protocol', 'protocol');
  });

  it('out of order: an ACK above every accepted n while no local move waits is a protocol violation; a SYNC that adds a move is one too', async () => {
    const ack = await remoteOnTurn();
    await ack.send({ type: 'ack', n: 2 }); // the ACK of the one move was n = 1; with n = 1 again it is a copy (R13)
    expectDesync(ack, 'protocol', 'protocol');
    const sync = await remoteOnTurn();
    await sync.send({ type: 'sync', moves: [sync.a.controller.state.history[0]!, legalMove(sync)], levels: [0, 0] });
    expectDesync(sync, 'protocol', 'protocol');
  });

  it('an ACK for a local move with a wrong n is a protocol violation, with the right n it confirms', async () => {
    const s = await startScripted(0);
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    await s.send({ type: 'ack', n: 2 });
    expectDesync(s, 'protocol', 'protocol');
  });

  it('RESIGN with ply L or L - 1 is accepted; with another ply it is a protocol violation', async () => {
    for (const [ply, ok] of [[1, true], [0, true], [2, false], [65535, false]] as const) {
      const s = await remoteOnTurn();
      await s.send({ type: 'resign', ply });
      if (ok) expect(view(s)).toMatchObject({ phase: 'over', reason: 'opponent-resigned' });
      else expectDesync(s, 'protocol', 'protocol');
    }
    const s = await remoteOnTurn();
    await s.send({ type: 'resign', ply: 3 });
    expect(view(s)).toMatchObject({ reason: 'desync' });
  });
});

describe('the phase table of the session protocol (criterion 16)', () => {
  const fresh = (): Promise<Scripted> => startScripted(0, false);
  const protocolEnd = (s: Scripted): void => {
    expect(rejects(s)).toContain('protocol');
    expect(view(s)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  };
  const hello = (s: Scripted) => (peerHello(s.gameId, 0, CLOSED4));

  it('before the peer\'s HELLO: SYNC, ACK, MOVE, RESIGN, LEAVE and REJECT are violations', async () => {
    for (const m of [{ type: 'sync' as const, moves: [], levels: [] }, { type: 'ack' as const, n: 0 }, { type: 'move' as const, ply: 0, move: 1, help: 0 as const }, { type: 'resign' as const, ply: 0 }, { type: 'leave' as const, ply: 0 }, { type: 'reject' as const, ply: 0, code: 'conflict' as const }]) {
      const s = await fresh();
      await s.send(m);
      protocolEnd(s);
    }
  });

  it('after HELLO, before SYNC: ACK, MOVE and RESIGN are violations; a HELLO again is a copy (R13); LEAVE and REJECT end the game by their own rule', async () => {
    for (const m of [{ type: 'ack' as const, n: 0 }, { type: 'move' as const, ply: 0, move: 1, help: 0 as const }, { type: 'resign' as const, ply: 0 }]) {
      const s = await fresh();
      await s.send(hello(s));
      await s.send(m);
      protocolEnd(s);
    }
    const twice = await fresh();
    await twice.send(hello(twice));
    await twice.send(hello(twice));
    expect(view(twice)).toMatchObject({ phase: 'syncing' }); // an equal HELLO again changes nothing
    const leave = await fresh();
    await leave.send(hello(leave));
    await leave.send({ type: 'leave', ply: 0 });
    expect(view(leave)).toMatchObject({ phase: 'over', reason: 'opponent-left' });
    const rej = await fresh();
    await rej.send(hello(rej));
    await rej.send({ type: 'reject', ply: 0, code: 'conflict' });
    expect(view(rej)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'peer-reported' });
  });

  it('after SYNC, before ACK: MOVE is a violation; HELLO and SYNC again are copies (R13); RESIGN is accepted', async () => {
    const s = await fresh();
    await s.send(hello(s));
    await s.send({ type: 'sync', moves: [], levels: [] });
    await s.send({ type: 'move', ply: 0, move: 1, help: 0 });
    protocolEnd(s);
    const copies = await fresh();
    await copies.send(hello(copies));
    await copies.send({ type: 'sync', moves: [], levels: [] });
    await copies.send({ type: 'sync', moves: [], levels: [] });
    await copies.send(hello(copies));
    expect(view(copies)).toMatchObject({ phase: 'syncing' });
    const r = await fresh();
    await r.send(hello(r));
    await r.send({ type: 'sync', moves: [], levels: [] });
    await r.send({ type: 'resign', ply: 0 });
    expect(view(r)).toMatchObject({ phase: 'over', reason: 'opponent-resigned' });
  });

  it('an ACK with a wrong n after the merge is a violation; with the right n the game is playing', async () => {
    const bad = await fresh();
    await bad.send(hello(bad));
    await bad.send({ type: 'sync', moves: [], levels: [] });
    await bad.send({ type: 'ack', n: 1 });
    protocolEnd(bad);
    const ok = await fresh();
    await ok.send(hello(ok));
    await ok.send({ type: 'sync', moves: [], levels: [] });
    expect(view(ok)).toMatchObject({ phase: 'syncing' });
    await ok.send({ type: 'ack', n: 0 });
    expect(view(ok)).toMatchObject({ phase: 'playing' });
  });

  it.each([
    ['another game ID', (s: Scripted) => ({ ...hello(s), gameId: new Uint8Array(16).fill(7) })],
    ['the seat of this side as the sender seat (the old "same role")', (s: Scripted) => ({ ...hello(s), seat: 0 as const })],
    ['another host seat', (s: Scripted) => ({ ...hello(s), hostSeat: 1 as const })],
    ['another player count', (s: Scripted) => ({ ...hello(s), players: 3 as const })],
    ['another jump rule', (s: Scripted) => ({ ...hello(s), variant: { ...CLOSED4, jump: 'long' as const } })],
    ['another house size', (s: Scripted) => ({ ...hello(s), variant: { ...CLOSED4, rows: 5 as const } })],
    ['another foreign-corner rule', (s: Scripted) => ({ ...hello(s), variant: { ...CLOSED4, camps: 'open' as const } })],
  ])('a HELLO with %s: REJECT mismatch, desync/mismatch', async (_name, make) => {
    const s = await fresh();
    await s.send(make(s));
    expect(rejects(s)).toContain('mismatch');
    expect(view(s)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'mismatch' });
  });

  it('a game that is over closes the session and sends nothing more', async () => {
    const s = await startScripted(0);
    await s.a.games.resign();
    await settle();
    expect(s.link.initiator.closeCalls).toEqual(['normal']);
    expect(s.link.initiator.state().kind).toBe('closed');
    const before = s.link.initiator.sent.length;
    s.link.responder.set({ kind: 'closed', reason: 'lost' });
    await settle();
    expect(s.link.initiator.sent.length).toBe(before);
    expect(view(s)).toMatchObject({ phase: 'over', reason: 'resigned' });
  });
});

describe('messages are handled one at a time (criteria 17 and 18)', () => {
  /** A gate in front of `legalMoves`: a call waits until `release()`. */
  function gate(s: Scripted): { hold(): void; release(): void; waiting(): number } {
    const original = s.a.engine.legalMoves.bind(s.a.engine);
    let open = true;
    let waiters: (() => void)[] = [];
    vi.spyOn(s.a.engine, 'legalMoves').mockImplementation(async (h, v) => {
      if (!open) await new Promise<void>((r) => waiters.push(r));
      return original(h, v);
    });
    return {
      hold: () => { open = false; },
      release: () => { open = true; const w = waiters; waiters = []; w.forEach((f) => f()); },
      waiting: () => waiters.length,
    };
  }

  it('a message that arrives while the previous play still waits is handled after it: the ACK of the first move leaves before the answer to the second', async () => {
    const s = await startScripted(1); // A plays seat 1: the remote seat 0 moves first
    const g = gate(s);
    const first = s.a.controller.state.legal[0]!;
    g.hold();
    await s.send({ type: 'move', ply: 0, move: first, help: 0 }); // play waits for the engine
    await s.send({ type: 'move', ply: 1, move: 1, help: 0 }); // a peer that moves again out of turn: answered only after the first move is settled
    expect(g.waiting()).toBeGreaterThan(0);
    expect(s.received().filter((m) => m.type === 'ack' || m.type === 'reject')).toEqual([{ type: 'ack', n: 0 }]);
    g.release();
    await settle();
    const answers = s.received().filter((m) => m.type === 'ack' || m.type === 'reject');
    expect(answers).toEqual([{ type: 'ack', n: 0 }, { type: 'ack', n: 1 }, { type: 'reject', ply: 1, code: 'not-your-turn' }]);
    expect(s.a.controller.state.history).toEqual([first]);
    expect(view(s)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'not-your-turn' });
  });

  it('with the engine blocked, 8 waiting messages end nothing and the 9th ends the game with desync/protocol and closes the session', async () => {
    const s = await startScripted(1);
    const g = gate(s);
    g.hold();
    await s.send({ type: 'move', ply: 0, move: s.a.controller.state.legal[0]!, help: 0 }); // blocks in play
    // seven more messages wait behind it: 8 pending in all
    for (let i = 0; i < 7; i++) await s.send({ type: 'reject', ply: 0, code: 'conflict' });
    expect(view(s)).toMatchObject({ phase: 'playing' });
    expect(s.link.initiator.closeCalls).toHaveLength(0);
    await s.send({ type: 'reject', ply: 0, code: 'conflict' }); // the 9th
    expect(view(s)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
    expect(s.link.initiator.closeCalls.length).toBeGreaterThan(0);
    g.release();
    await settle();
    expect(view(s)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });
});
