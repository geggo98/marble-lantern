/**
 * A game of three players with the AI seat, step 2 of the spec (docs/plans/2026-12-14-online-help-and-three-players.spec.md): the host's app computes the AI's
 * moves and sends each one as a MOVE with the level `ai`; the guest checks it with `GameController.play(move, { remote: aiSeat })` like any other move.
 * Oracle: "Part C: the AI seat" (where and when it runs), "Seat binding and validation" (the AI seat is a `remote` seat bound to the host's link), "Moves and ACKs with
 * two peers" (the ACK queue, the MOVE table), "Merge with two peers" (each added move names its seat; the level of the AI seat; an added move of a seat that this side
 * owns is a conflict), "Ending a three-player game" (the RESIGN range L - 2 to L with an AI seat), "Phases and the view for three", and the criteria 18, 19, 20, 22, 34
 * and 35 of "Done looks like"; the decision tables of the Dafny model Node.dfy with `FixedRules(AiSeat)`. The two instances, the scripted guest and the scripted host
 * are written from the specs (`testing/`). No expected value comes from the code under test.
 * Contribution: `#kickAi`, `#aiMove`, the seats of `Loaded`, `#merge` (the seat of each added move), the MOVE row `not your turn` and the level of the AI seat, the
 * ACK queue with the AI's moves, the RESIGN range, `challenge({ variant, seats, start })`, `#onChallenge` and `resume()` for three players.
 */
import { describe, expect, it } from 'vitest';
import { decodeMoves } from '../../app/game-url';
import { makeMove } from '../../engines/engine';
import { PLAY_ON_WIN } from '../../../e2e/fixtures';
import { parseMessage } from './codec';
import { encodeLevels } from './levels';
import { settle } from './testing/fakes';
import {
  CLOSED4, aiSeats, firstLegal, makeRig, makeSide, phaseOf, sentOfType, startAiGame, startScripted, startScriptedHost,
} from './testing/rig';
import type { Rig, Scripted, ScriptedHost, Side } from './testing/rig';
import type { GameMessage, GameView, Seat } from './types';

const gv = (s: Pick<Side, 'games'>): GameView | null => s.games.view().game;
const over = (s: Pick<Side, 'games'>): Extract<GameView, { phase: 'over' }> => gv(s) as Extract<GameView, { phase: 'over' }>;
type Msg<T extends GameMessage['type']> = Extract<GameMessage, { type: T }>;
/** The game messages that `from` handed to its sessions, over every session of the game, parsed. */
function sentMessages(r: Rig, from: 'A' | 'B'): GameMessage[] {
  return r.a.online.links.flatMap((l) => (from === 'A' ? l.initiator : l.responder).sent).map((b) => parseMessage(b, 375, 0)!);
}
const movesOf = (ms: GameMessage[]): Msg<'move'>[] => ms.filter((m): m is Msg<'move'> => m.type === 'move');
/** A cell move that is not legal in the position. */
const illegalIn = (s: Side): number => [...Array(121).keys()].map((c) => makeMove(c, (c + 1) % 121)).find((m) => !s.controller.state.legal.includes(m))!;

describe('the host computes the AI move, both sides apply it (criteria 18 and 20)', () => {
  it('host seat 0, guest seat 1, AI seat 2: three seats on both sides, the AI is a remote seat everywhere, and the view names it with its strength', async () => {
    const r = await makeRig();
    await startAiGame(r, 0, 1, 3);
    expect(phaseOf(r.a)).toBe('playing');
    expect(phaseOf(r.b)).toBe('playing');
    expect(r.a.controller.state.seats).toEqual(['human', 'remote', 'remote']);
    expect(r.b.controller.state.seats).toEqual(['remote', 'human', 'remote']);
    expect(r.a.controller.state.variant.players).toBe(3);
    for (const [s, local] of [[r.a, 0], [r.b, 1]] as const) {
      expect(gv(s)).toMatchObject({ players: 3, localSeat: local, hostSeat: 0 });
      expect(gv(s)!.seats).toMatchObject([
        { seat: 0, who: local === 0 ? 'local' : 'contact', strength: null },
        { seat: 1, who: local === 1 ? 'local' : 'contact', strength: null },
        { seat: 2, who: 'ai', strength: 3, help: null },
      ]);
    }
  });

  it('chooseMove is asked only when the AI seat is on turn, after the ACK of the move before; the AI MOVE has its own ply and the level ai; both histories and levels are equal', async () => {
    const r = await makeRig();
    await startAiGame(r, 0, 1, 3);
    expect(r.a.chooseMove).not.toHaveBeenCalled();
    const m0 = firstLegal(r.a);
    await r.a.games.playLocal(m0);
    await r.clock.advance(5);
    expect(r.a.chooseMove).not.toHaveBeenCalled(); // the guest's seat is on turn, not the AI's
    const m1 = firstLegal(r.b);
    await r.b.games.playLocal(m1);
    await r.clock.advance(5);
    expect(r.a.chooseMove).toHaveBeenCalledTimes(1);
    const [variant, history, strength] = r.a.chooseMove.mock.calls[0]!;
    expect(variant).toMatchObject({ players: 3, jump: 'adjacent' });
    expect(history).toEqual([m0, m1]);
    expect(strength).toBe(3);
    const fromA = sentMessages(r, 'A');
    const iAck = fromA.findIndex((m) => m.type === 'ack' && m.n === 2); // the ACK of the guest's move (history of 2)
    const iMove = fromA.findIndex((m) => m.type === 'move' && m.ply === 2);
    expect(iAck).toBeGreaterThan(-1);
    expect(iMove).toBeGreaterThan(iAck);
    expect(movesOf(fromA).map((m) => [m.ply, m.help])).toEqual([[0, 0], [2, 2]]);
    expect(r.a.controller.state.history).toHaveLength(3);
    expect(r.b.controller.state.history).toEqual(r.a.controller.state.history);
    expect(gv(r.a)!.levels).toEqual([0, 0, 2]);
    expect(gv(r.b)!.levels).toEqual([0, 0, 2]);
    // the guest acknowledged the AI move with the length of its history
    expect(sentMessages(r, 'B').filter((m): m is Msg<'ack'> => m.type === 'ack').map((m) => m.n)).toEqual([0, 1, 3]); // SYNC, host move, AI move
    expect(gv(r.a)).toMatchObject({ phase: 'playing', turn: 'local', unconfirmed: false });
    expect(gv(r.b)).toMatchObject({ phase: 'playing', turn: 0 });
  });

  it('the AI on seat 0 moves first, as soon as the link is playing; the host seat then follows', async () => {
    const r = await makeRig();
    await startAiGame(r, 1, 2, 1); // host seat 1, guest seat 2, AI seat 0
    expect(r.a.chooseMove).toHaveBeenCalledTimes(1);
    expect(r.a.chooseMove.mock.calls[0]![1]).toEqual([]);
    expect(r.a.chooseMove.mock.calls[0]![2]).toBe(1);
    expect(movesOf(sentMessages(r, 'A'))).toMatchObject([{ ply: 0, help: 2 }]);
    expect(r.b.controller.state.history).toEqual(r.a.controller.state.history);
    expect(r.b.controller.state.history).toHaveLength(1);
    expect(gv(r.a)).toMatchObject({ phase: 'playing', turn: 'local' });
    expect(gv(r.b)).toMatchObject({ phase: 'playing', turn: 1 });
  });

  it('plays 30 plies in turn: guest, AI, host; both sides hold equal histories and levels, the AI plies carry the level ai and nothing else does', async () => {
    const r = await makeRig();
    await startAiGame(r, 2, 0, 0); // guest seat 0, AI seat 1, host seat 2
    for (let i = 0; i < 80 && r.a.controller.state.history.length < 30; i++) {
      const seat = r.a.controller.state.sideToMove;
      if (seat === 0) await r.b.games.playLocal(firstLegal(r.b));
      else if (seat === 2) await r.a.games.playLocal(firstLegal(r.a));
      await r.clock.advance(5); // seat 1 is the AI: the host moves for it by itself
    }
    const n = r.a.controller.state.history.length;
    expect(n).toBeGreaterThanOrEqual(30);
    expect(r.b.controller.state.history).toEqual(r.a.controller.state.history);
    const levels = gv(r.a)!.levels;
    expect(gv(r.b)!.levels).toEqual(levels);
    expect(levels.map((l, i) => (i % 3 === 1 ? l === 2 : l === 0))).not.toContain(false);
    expect(r.a.chooseMove).toHaveBeenCalledTimes(Math.floor((n + 1) / 3)); // one call per AI ply: the plies 1, 4, 7, ...
  });
});

describe('the AI does not move between the host SYNC and the guest ACK; the ACK queue holds the AI moves (criterion 34)', () => {
  it('no chooseMove and no MOVE while the guest has not acknowledged the host SYNC; both once the ACK arrives', async () => {
    const s = await startScripted(1, false, { guestSeat: 2 }); // AI seat 0 is on turn at once
    await s.send({ type: 'hello', gameId: s.gameId, players: 3, seat: 2, hostSeat: 1, aiSeat: 0, variant: CLOSED4, help: 0 });
    await s.send({ type: 'sync', moves: [], levels: [] });
    expect(gv(s.a)).toMatchObject({ phase: 'syncing' });
    expect(s.a.chooseMove).not.toHaveBeenCalled();
    expect(s.received().some((m) => m.type === 'move')).toBe(false);
    await s.send({ type: 'ack', n: 0 });
    await s.clock.advance(5);
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    expect(s.a.chooseMove).toHaveBeenCalledTimes(1);
    expect(s.received().filter((m): m is Msg<'move'> => m.type === 'move')).toMatchObject([{ ply: 0, help: 2 }]);
  });

  async function hostThenAi(): Promise<Scripted> {
    const s = await startScripted(0, true, { guestSeat: 2 }); // host seat 0, AI seat 1, guest seat 2
    await s.a.games.playLocal(firstLegal(s.a)); // ply 0, then the AI answers at ply 1 at once
    await s.clock.advance(5);
    return s;
  }

  it('the host sends its move of ply 0 and the AI move of ply 1 back to back; the ACKs 1 and 2 are both valid', async () => {
    const s = await hostThenAi();
    const sent = s.received().filter((m): m is Msg<'move'> => m.type === 'move');
    expect(sent.map((m) => [m.ply, m.help])).toEqual([[0, 0], [1, 2]]);
    expect(s.a.controller.state.history).toHaveLength(2); // the host history is already 2 when the first ACK arrives
    await s.send({ type: 'ack', n: 1 });
    await s.send({ type: 'ack', n: 2 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing', unconfirmed: false });
    // the guest's seat is on turn: its move is accepted now that the ACK queue is empty
    await s.send({ type: 'move', ply: 2, move: s.a.controller.state.legal[0]!, help: 0 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    expect(s.a.controller.state.history).toHaveLength(3);
  });

  it('an ACK that skips the oldest entry (n = 2 first) ends the game with desync and protocol', async () => {
    const s = await hostThenAi();
    await s.send({ type: 'ack', n: 2 });
    expect(over(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol', cause: 'protocol' });
  });

  it('an ACK with an n above anything sent, and an ACK with an empty queue and n above the highest accepted, end the game with desync and protocol', async () => {
    const s = await hostThenAi();
    await s.send({ type: 'ack', n: 3 }); // above the history
    expect(over(s.a)).toMatchObject({ reason: 'desync', detail: 'protocol' });
    const t = await hostThenAi();
    await t.send({ type: 'ack', n: 1 });
    await t.send({ type: 'ack', n: 2 });
    await t.send({ type: 'ack', n: 3 }); // the queue is empty and 3 is above the highest accepted n
    expect(over(t.a)).toMatchObject({ reason: 'desync', detail: 'protocol' });
  });

  it('a copy of an ACK that was accepted changes nothing', async () => {
    const s = await hostThenAi();
    await s.send({ type: 'ack', n: 1 });
    await s.send({ type: 'ack', n: 2 });
    await s.send({ type: 'ack', n: 2 });
    await s.send({ type: 'ack', n: 1 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
  });
});

describe('the AI seat when the host is away from the table or its engine fails (Part C)', () => {
  it('an answer of the engine that arrives between the host SYNC and the guest ACK is not played; the host asks again once the link plays', async () => {
    const s = await startScripted(1, true, { guestSeat: 2 }); // host seat 1, guest seat 2, the AI seat 0 moves at once
    expect(s.a.chooseMove).toHaveBeenCalledTimes(1);
    await s.send({ type: 'ack', n: 1 });
    await s.a.games.playLocal(firstLegal(s.a)); // ply 1
    await s.clock.advance(5);
    await s.send({ type: 'ack', n: 2 });
    let answer: (m: number) => void = () => undefined;
    s.a.chooseMove.mockImplementationOnce(() => new Promise<number>((resolve) => (answer = resolve)));
    await s.send({ type: 'move', ply: 2, move: s.a.controller.state.legal[0]!, help: 0 }); // the guest's ply 2: the AI is on turn at ply 3
    await s.clock.advance(5);
    expect(s.a.chooseMove).toHaveBeenCalledTimes(2); // asked for ply 3, still thinking
    expect(s.a.controller.state.history).toHaveLength(3);
    const answerMove = s.a.controller.state.legal[0]!;
    // the link drops and a new session syncs: the host is `syncing`, between its SYNC and the guest's ACK
    s.link.drop();
    await s.clock.advance(100);
    const next = await s.nextLink();
    await s.sendOn(next, { type: 'hello', gameId: s.gameId, players: 3, seat: 2, hostSeat: 1, aiSeat: 0, variant: CLOSED4, help: 0 });
    await s.sendOn(next, { type: 'sync', moves: [...s.a.controller.state.history], levels: [2, 0, 0] });
    expect(gv(s.a)).toMatchObject({ phase: 'syncing' });
    answer(answerMove);
    await settle();
    expect(s.a.controller.state.history).toHaveLength(3); // the answer was not played
    await s.sendOn(next, { type: 'ack', n: 3 });
    await s.clock.advance(5);
    expect(s.a.chooseMove).toHaveBeenCalledTimes(3); // asked again once the link plays
    expect(s.a.controller.state.history).toHaveLength(4);
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
  });

  it('a failure of the host engine ends the game as local-error with LEAVE and END; so does a move that its own engine gets wrong', async () => {
    for (const how of ['rejects', 'illegal'] as const) {
      const r = await makeRig();
      r.a.chooseMove.mockImplementation(async () => {
        if (how === 'rejects') throw new Error('engine failed');
        return illegalIn(r.a);
      });
      await startAiGame(r, 1, 2, 2); // the AI seat 0 moves at once
      expect(over(r.a)).toMatchObject({ reason: 'local-error', by: 1 });
      expect(r.a.controller.state.history).toHaveLength(0);
      expect(sentMessages(r, 'A').some((m) => m.type === 'leave')).toBe(true);
      expect(sentOfType(r.a, 'end')).toMatchObject([{ kind: 'left', by: 1 }]);
      expect(over(r.b)).toMatchObject({ reason: 'opponent-left', by: 1 });
    }
  });
});

describe('the host rejects what a guest cannot send (criteria 19 and 35)', () => {
  /** Host seat 0, guest seat 1, AI seat 2; the host has moved at ply 0 and the AI's answer is not there yet: `chooseMove` hangs. */
  async function aiThinking(): Promise<Scripted> {
    const s = await startScripted(0, true, { guestSeat: 1 });
    s.a.chooseMove.mockImplementation(() => new Promise<number>(() => undefined)); // the AI never answers: its ply 2 stays open
    await s.a.games.playLocal(firstLegal(s.a));
    await s.send({ type: 'ack', n: 1 });
    await s.send({ type: 'move', ply: 1, move: s.a.controller.state.legal[0]!, help: 0 }); // the guest's own move, accepted
    return s;
  }

  it('a MOVE of the guest at the ply of the AI seat is answered with REJECT not your turn', async () => {
    const s = await startScripted(0, true, { guestSeat: 1 });
    s.a.chooseMove.mockImplementation(() => new Promise<number>(() => undefined)); // the AI never answers: its ply 2 stays open
    await s.a.games.playLocal(firstLegal(s.a));
    await s.send({ type: 'ack', n: 1 });
    await s.send({ type: 'move', ply: 1, move: s.a.controller.state.legal[0]!, help: 0 });
    expect(s.a.controller.state.history).toHaveLength(2);
    expect(s.a.chooseMove).toHaveBeenCalledTimes(1); // the AI is on turn and thinking
    await s.send({ type: 'move', ply: 2, move: s.a.controller.state.legal[0]!, help: 2 });
    expect(over(s.a)).toMatchObject({ reason: 'desync', detail: 'not-your-turn', cause: 'not-your-turn' });
    expect(s.received().filter((m): m is Msg<'reject'> => m.type === 'reject')).toMatchObject([{ code: 'not-your-turn' }]);
    expect(s.a.controller.state.history).toHaveLength(2);
  });

  it("a MOVE of the guest at the host's own ply is answered with REJECT not your turn", async () => {
    const s = await startScripted(0, true, { guestSeat: 1 });
    // ply 0 is the host's seat, and the host has not moved: the guest sends its move for ply 0
    await s.send({ type: 'move', ply: 0, move: s.a.controller.state.legal[0]!, help: 0 });
    expect(over(s.a)).toMatchObject({ reason: 'desync', detail: 'not-your-turn' });
    expect(s.a.controller.state.history).toHaveLength(0);
  });

  it('a guest SYNC that adds the move of the AI seat, which the host lacks, gives REJECT conflict and desync', async () => {
    const s = await aiThinking();
    const [m0, m1] = s.a.controller.state.history as [number, number];
    // the AI move for ply 2: any legal move of the position
    const ai = s.a.controller.state.legal[0]!;
    s.link.drop();
    await s.clock.advance(100);
    const next = await s.nextLink();
    await s.sendOn(next, { type: 'hello', gameId: s.gameId, players: 3, seat: 1, hostSeat: 0, aiSeat: 2, variant: CLOSED4, help: 0 });
    await s.sendOn(next, { type: 'sync', moves: [m0, m1, ai], levels: [0, 0, 2] });
    expect(over(s.a)).toMatchObject({ reason: 'desync', detail: 'conflict', cause: 'conflict' });
    expect(s.a.controller.state.history).toHaveLength(2);
  });

  it('a guest END with such a move ends the game with desync; the host history does not take the move', async () => {
    const s = await aiThinking();
    const [m0, m1] = s.a.controller.state.history as [number, number];
    const ai = s.a.controller.state.legal[0]!;
    const { encodeSignal } = await import('./codec');
    const { type, payload } = encodeSignal({ type: 'end', gameId: s.gameId, kind: 'left', by: 1, moves: [m0, m1, ai], levels: [0, 0, 2] });
    s.a.online.deliver(s.a.peer, { type, sessionId: new Uint8Array(16), sentAt: s.clock.now(), payload });
    await settle();
    expect(over(s.a)).toMatchObject({ reason: 'desync', detail: 'conflict' });
    expect(s.a.controller.state.history).toHaveLength(2);
  });
});

describe('the guest rejects what a host cannot send (criteria 18, 19 and 35)', () => {
  // Host seat 1, guest seat 2, AI seat 0: ply 0 is the AI's, ply 1 the host's, ply 2 the guest's.
  it('an AI move with the level ai is applied; the host seat move after it takes every level (none, targets, ai)', async () => {
    for (const level of [0, 1, 2] as const) {
      const s = await startScriptedHost(1, 2);
      await s.send({ type: 'move', ply: 0, move: s.b.controller.state.legal[0]!, help: 2 });
      expect(s.b.controller.state.history).toHaveLength(1);
      await s.send({ type: 'move', ply: 1, move: s.b.controller.state.legal[0]!, help: level });
      expect(gv(s.b)).toMatchObject({ phase: 'playing', turn: 'local' });
      expect(gv(s.b)!.levels).toEqual([2, level]);
      expect(s.received().filter((m): m is Msg<'ack'> => m.type === 'ack').map((m) => m.n)).toEqual([0, 1, 2]);
    }
  });

  it.each([[0], [1]] as const)('an AI move with the level %i: REJECT protocol, desync, and the move is not applied', async (level) => {
    const s = await startScriptedHost(1, 2);
    await s.send({ type: 'move', ply: 0, move: s.b.controller.state.legal[0]!, help: level });
    expect(over(s.b)).toMatchObject({ reason: 'desync', detail: 'protocol', cause: 'protocol' });
    expect(s.received().filter((m): m is Msg<'reject'> => m.type === 'reject')).toMatchObject([{ code: 'protocol' }]);
    expect(s.b.controller.state.history).toHaveLength(0);
  });

  it('an illegal AI move: REJECT illegal move, desync', async () => {
    const s = await startScriptedHost(1, 2);
    await s.send({ type: 'move', ply: 0, move: illegalIn(s.b), help: 2 });
    expect(over(s.b)).toMatchObject({ reason: 'desync', detail: 'illegal-move', cause: 'illegal-move' });
    expect(s.received().filter((m): m is Msg<'reject'> => m.type === 'reject')).toMatchObject([{ code: 'illegal-move' }]);
    expect(s.b.controller.state.history).toHaveLength(0);
  });

  it("a MOVE of the host at the guest's own ply, with the level ai as an AI move has: REJECT not your turn", async () => {
    const s = await startScriptedHost(1, 2);
    await s.send({ type: 'move', ply: 0, move: s.b.controller.state.legal[0]!, help: 2 });
    await s.send({ type: 'move', ply: 1, move: s.b.controller.state.legal[0]!, help: 0 });
    await s.send({ type: 'move', ply: 2, move: s.b.controller.state.legal[0]!, help: 2 }); // ply 2 is the guest's seat
    expect(over(s.b)).toMatchObject({ reason: 'desync', detail: 'not-your-turn' });
    expect(s.b.controller.state.history).toHaveLength(2);
  });

  it('a MOVE of the host one ply ahead of its history: REJECT wrong ply', async () => {
    const s = await startScriptedHost(1, 2);
    await s.send({ type: 'move', ply: 1, move: s.b.controller.state.legal[0]!, help: 0 });
    expect(over(s.b)).toMatchObject({ reason: 'desync', detail: 'wrong-ply' });
  });

  // A returning guest: the SYNC of the new session brings an AI move and a host move.
  async function returning(): Promise<ScriptedHost> {
    const s = await startScriptedHost(1, 2);
    s.link.drop();
    await s.clock.advance(100);
    await s.nextSession();
    await s.send({ type: 'hello', gameId: s.gameId, players: 3, seat: 1, hostSeat: 1, aiSeat: 0, variant: CLOSED4, help: 0 });
    return s;
  }

  it('a SYNC with an AI move and the host move that follows it passes; the levels come with the moves; the guest answers ACK 2', async () => {
    const s = await returning();
    const probe = await startScriptedHost(1, 2); // the same opening on a second board, to find two legal moves in a row
    const a0 = probe.b.controller.state.legal[0]!;
    await probe.send({ type: 'move', ply: 0, move: a0, help: 2 });
    const h1 = probe.b.controller.state.legal[0]!;
    await s.send({ type: 'sync', moves: [a0, h1], levels: [2, 1] });
    expect(s.b.controller.state.history).toEqual([a0, h1]);
    expect(gv(s.b)!.levels).toEqual([2, 1]);
    expect(s.received().filter((m): m is Msg<'ack'> => m.type === 'ack').at(-1)).toMatchObject({ n: 2 });
    expect(gv(s.b)).toMatchObject({ phase: 'syncing' }); // until the host ACKs the guest's SYNC
  });

  it('the same SYNC with an AI move at the level targets: REJECT protocol; with an illegal AI move: REJECT conflict (the merge table of the P5 spec and Node.dfy)', async () => {
    const s = await returning();
    const probe = await startScriptedHost(1, 2);
    const a0 = probe.b.controller.state.legal[0]!;
    await s.send({ type: 'sync', moves: [a0], levels: [1] });
    expect(over(s.b)).toMatchObject({ reason: 'desync', detail: 'protocol' });
    const t = await returning();
    await t.send({ type: 'sync', moves: [illegalIn(t.b)], levels: [2] });
    expect(over(t.b)).toMatchObject({ reason: 'desync', detail: 'conflict' });
    expect(t.b.controller.state.history).toHaveLength(0);
  });

  it("a SYNC that adds a move at the guest's own seat is a conflict, whatever its level", async () => {
    const s = await returning();
    const probe = await startScriptedHost(1, 2);
    const a0 = probe.b.controller.state.legal[0]!;
    await probe.send({ type: 'move', ply: 0, move: a0, help: 2 });
    const h1 = probe.b.controller.state.legal[0]!;
    await probe.send({ type: 'move', ply: 1, move: h1, help: 0 });
    const g2 = probe.b.controller.state.legal[0]!; // ply 2 is the guest's seat
    await s.send({ type: 'sync', moves: [a0, h1, g2], levels: [2, 0, 2] });
    expect(over(s.b)).toMatchObject({ reason: 'desync', detail: 'conflict' });
  });
});

describe('a game with an AI seat after a drop: the host keeps playing, the SYNC brings the moves (criterion 35)', () => {
  it('guest dropped while the host seat and the AI seat are on turn: both move while the link waits, and the returning guest takes both with the SYNC', async () => {
    const r = await makeRig();
    await startAiGame(r, 0, 2, 2); // host seat 0, AI seat 1, guest seat 2
    await r.a.games.playLocal(firstLegal(r.a)); // ply 0; the AI answers at ply 1
    await r.clock.advance(5);
    await r.b.games.playLocal(firstLegal(r.b)); // ply 2
    await r.clock.advance(5);
    expect(r.a.controller.state.history).toHaveLength(3);
    r.a.online.peerReachable = false;
    r.a.online.links.at(-1)!.drop();
    await settle();
    expect(phaseOf(r.a)).toBe('waiting-for-opponent');
    await r.a.games.playLocal(firstLegal(r.a)); // ply 3: the host's seat is on turn, nothing is sent
    await r.clock.advance(5);
    expect(r.a.chooseMove).toHaveBeenCalledTimes(2); // the AI moved at ply 4 although the link waits
    expect(r.a.controller.state.history).toHaveLength(5);
    expect(r.b.controller.state.history).toHaveLength(3);
    expect(phaseOf(r.a)).toBe('waiting-for-opponent');
    r.a.online.peerReachable = true;
    await r.clock.advance(16_000);
    expect(phaseOf(r.a)).toBe('playing');
    expect(phaseOf(r.b)).toBe('playing');
    expect(r.b.controller.state.history).toEqual(r.a.controller.state.history);
    expect(gv(r.b)!.levels).toEqual(gv(r.a)!.levels);
    expect(gv(r.b)!.levels).toEqual([0, 2, 0, 0, 2]);
    // the guest's seat is on turn at ply 5, and the AI was not asked again
    expect(r.a.chooseMove).toHaveBeenCalledTimes(2);
  });

  it('the record of a game with an AI seat holds the player count, the host seat, the role and the AI seat with its strength; both sides store the AI move with the level ai', async () => {
    const r = await makeRig();
    await startAiGame(r, 0, 2, 4);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    const recA = [...r.a.store.games.values()][0]!;
    const recB = [...r.b.store.games.values()][0]!;
    // spec, "Storage for three players": one entry per seat, the AI seat with its strength; `contactIds` lists the one contact
    expect(recA).toMatchObject({ players: 3, hostSeat: 0, role: 'host', seats: [{ kind: 'local' }, { kind: 'ai', strength: 4 }, { kind: 'contact', contactId: r.a.peer }], contactIds: [r.a.peer], status: 'running' });
    expect(recB).toMatchObject({ players: 3, hostSeat: 0, role: 'guest', seats: [{ kind: 'contact', contactId: r.b.peer }, { kind: 'ai', strength: 4 }, { kind: 'local' }], contactIds: [r.b.peer], status: 'running' });
    expect(recA.moves).toBe(recB.moves);
    expect(recA.help).toBe(recB.help);
    expect(recA.help).toBe(encodeLevels([0, 2]));
  });

  it('a host that resumes from the store while the AI is on turn lets the AI move at resume, although the link waits; the guest takes the move with the SYNC', async () => {
    const r = await makeRig();
    r.a.chooseMove.mockImplementation(() => new Promise<number>(() => undefined)); // the first page load never gets the AI move: the engine is gone with the page
    await startAiGame(r, 0, 2, 2);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    expect(r.a.chooseMove).toHaveBeenCalledTimes(1);
    expect(r.a.controller.state.history).toHaveLength(1);
    const key = [...r.a.store.games.keys()][0]!;
    r.a.games.shutdown();
    r.a.online.links.at(-1)!.drop();
    r.a.online.peerReachable = false; // the link of the reloaded page cannot open yet
    await settle();
    const fresh = await makeSide(r.a.label, r.a.online, r.a.store, r.clock, 9);
    await fresh.games.resume(key);
    await r.clock.advance(5);
    expect(fresh.chooseMove).toHaveBeenCalledTimes(1);
    expect(fresh.chooseMove.mock.calls[0]![1]).toHaveLength(1);
    expect(fresh.controller.state.history).toHaveLength(2);
    expect(fresh.controller.state.seats).toEqual(['human', 'remote', 'remote']);
    expect(gv(fresh)).toMatchObject({ phase: 'waiting-for-opponent', players: 3, localSeat: 0 });
    expect(gv(fresh)!.seats[1]).toMatchObject({ who: 'ai', strength: 2 });
    r.a.online.peerReachable = true;
    await r.clock.advance(16_000);
    expect(gv(fresh)).toMatchObject({ phase: 'playing' });
    expect(r.b.controller.state.history).toEqual(fresh.controller.state.history);
    expect(gv(r.b)!.levels).toEqual([0, 2]);
  });
});

describe('the AI plays the last move of the game', () => {
  it('a continued game one ply before the win of seat 2, which the AI plays: both sides end as `board` with the same history, the host sent END finished and no move waits for an ACK', async () => {
    const all = decodeMoves(PLAY_ON_WIN.moves, 375);
    const start = all.slice(0, PLAY_ON_WIN.plies - 1);
    const r = await makeRig();
    r.a.chooseMove.mockImplementation(async () => all[PLAY_ON_WIN.plies - 1]!);
    await startAiGame(r, 0, 1, 2, start); // host seat 0, guest seat 1, AI seat 2: ply 131 is the AI's
    await r.clock.advance(50);
    expect(r.a.chooseMove).toHaveBeenCalledTimes(1);
    expect(r.a.chooseMove.mock.calls[0]![1]).toEqual(start);
    for (const s of [r.a, r.b]) {
      expect(over(s)).toMatchObject({ reason: 'board', saved: true });
      expect(s.controller.state.history).toEqual(all);
      expect(s.controller.state.outcome).toEqual({ kind: 'win', winner: PLAY_ON_WIN.winner });
      expect(gv(s)!.levels.slice(-2)).toEqual([3, 2]); // the start position is "not recorded", the AI's winning move has the level ai
    }
    expect(sentOfType(r.a, 'end')).toMatchObject([{ kind: 'finished', by: 0xff }]);
    expect([...r.a.store.games.values()][0]).toMatchObject({ status: 'over', end: { reason: 'board' } });
  });
});

describe('a desync in a game with an AI seat: the common position and the offer of a new game (R14, spec "Restarting a desynced game")', () => {
  async function desynced(acks: number[]): Promise<Scripted> {
    const s = await startScripted(0, true, { guestSeat: 2 }); // host seat 0, AI seat 1, guest seat 2
    await s.a.games.playLocal(firstLegal(s.a)); // ply 0, the AI answers at ply 1
    await s.clock.advance(5);
    for (const n of acks) await s.send({ type: 'ack', n });
    await s.send({ type: 'reject', ply: 2, code: 'illegal-move' });
    expect(over(s.a)).toMatchObject({ reason: 'desync', by: 2, cause: 'illegal-move' });
    return s;
  }

  it('the common ply is the largest ACK of the guest: both moves acknowledged give 2, only the host move gives 1; the offer keeps the seats and starts from that ply', async () => {
    const both = await desynced([1, 2]);
    expect(over(both.a).commonPly).toBe(2);
    const offer = both.a.games.restartOffer('common')!;
    expect(offer).toMatchObject({ ply: 2, hostSeat: 0, contactId: both.a.peer });
    expect(offer.start).toEqual([...both.a.controller.state.history]);
    expect(offer.seats).toEqual([{ kind: 'me' }, { kind: 'ai', strength: 2 }, { kind: 'contact', contactId: both.a.peer }]);
    expect(offer.address).toMatch(/&p=3$/);
    expect(offer.address).not.toMatch(/&[hlsr]=/);
    const one = await desynced([1]);
    expect(over(one.a).commonPly).toBe(1);
    expect(one.a.games.restartOffer('common')).toMatchObject({ ply: 1 });
    expect(one.a.games.restartOffer('common')!.start).toEqual([one.a.controller.state.history[0]]);
    expect(one.a.games.restartOffer('mine')).toMatchObject({ ply: 2 });
  });

  it('the offer of a guest that found the desync: it is the host of the new game on its own seat 2, the contact on seat 1, the AI where it was on seat 0; a leave gives no offer', async () => {
    const s = await startScriptedHost(1, 2); // host seat 1, guest seat 2, AI seat 0
    await s.send({ type: 'move', ply: 0, move: s.b.controller.state.legal[0]!, help: 2 });
    await s.send({ type: 'move', ply: 1, move: s.b.controller.state.legal[0]!, help: 1 });
    await s.send({ type: 'move', ply: 2, move: s.b.controller.state.legal[0]!, help: 0 }); // the guest's own seat: not your turn
    expect(over(s.b)).toMatchObject({ reason: 'desync', by: 2, cause: 'not-your-turn' });
    const offer = s.b.games.restartOffer('mine')!;
    expect(offer).toMatchObject({ ply: 2, hostSeat: 2, contactId: s.b.peer });
    expect(offer.seats).toEqual([{ kind: 'ai', strength: 2 }, { kind: 'contact', contactId: s.b.peer }, { kind: 'me' }]);
    // the common position counts the host's own moves, and the AI's, as the host's: both are the host's side of the link, so ply 2 is confirmed
    expect(over(s.b).commonPly).toBe(2);
    const r = await makeRig();
    await startAiGame(r, 0, 2, 3);
    await r.b.games.leave();
    await r.clock.advance(5);
    expect(r.b.games.restartOffer('common')).toBeNull();
  });
});

describe('a guest that reloads in a game with an AI seat', () => {
  it('resume() takes its seat from the record (neither the host seat nor the AI seat); the host starts the session again and both go on', async () => {
    const r = await makeRig();
    await startAiGame(r, 0, 2, 2); // host seat 0, AI seat 1, guest seat 2
    await r.a.games.playLocal(firstLegal(r.a)); // ply 0; the AI moves at ply 1
    await r.clock.advance(5);
    expect(r.b.controller.state.history).toHaveLength(2);
    const key = [...r.b.store.games.keys()][0]!;
    r.b.games.shutdown();
    r.a.online.links.at(-1)!.drop();
    await settle();
    const fresh = await makeSide(r.b.label, r.b.online, r.b.store, r.clock, 9);
    await fresh.games.resume(key);
    expect(fresh.controller.state.seats).toEqual(['remote', 'remote', 'human']);
    expect(gv(fresh)).toMatchObject({ role: 'guest', players: 3, localSeat: 2, hostSeat: 0, phase: 'waiting-for-opponent' });
    expect(gv(fresh)!.seats.map((x) => x.who)).toEqual(['contact', 'ai', 'local']);
    await r.clock.advance(16_000);
    expect(gv(fresh)).toMatchObject({ phase: 'playing', turn: 'local' });
    await fresh.games.playLocal(firstLegal(fresh)); // ply 2 is the guest's seat
    await r.clock.advance(5);
    expect(r.a.controller.state.history).toEqual(fresh.controller.state.history);
    expect(r.a.controller.state.history).toHaveLength(3);
    expect(gv(r.a)).toMatchObject({ phase: 'playing', turn: 'local' }); // ply 3 is the host's
  });
});

describe('RESIGN and LEAVE in a game with an AI seat (criterion 22)', () => {
  /** Host seat 0, AI seat 1, guest seat 2 (scripted): the host moved at ply 0, the AI at ply 1, the guest at ply 2, the host at ply 3, the AI at ply 4: L = 5. */
  async function fiveUp(): Promise<Scripted> {
    const s = await startScripted(0, true, { guestSeat: 2 });
    await s.a.games.playLocal(firstLegal(s.a));
    await s.clock.advance(5);
    await s.send({ type: 'ack', n: 1 });
    await s.send({ type: 'ack', n: 2 });
    await s.send({ type: 'move', ply: 2, move: s.a.controller.state.legal[0]!, help: 0 });
    await s.a.games.playLocal(firstLegal(s.a));
    await s.clock.advance(5);
    await s.send({ type: 'ack', n: 4 });
    await s.send({ type: 'ack', n: 5 });
    expect(s.a.controller.state.history).toHaveLength(5);
    return s;
  }

  it('a RESIGN of the guest at the ply L - 2 (both host moves in flight) ends the game as resigned by the guest seat, without desync', async () => {
    const s = await fiveUp();
    await s.send({ type: 'resign', ply: 3 });
    expect(over(s.a)).toMatchObject({ reason: 'opponent-resigned', by: 2, detail: null });
    expect(s.a.controller.state.outcome).toEqual({ kind: 'resigned', side: 2 });
  });

  it('a LEAVE at the ply L - 2 ends the game as left by the guest seat', async () => {
    const s = await fiveUp();
    await s.send({ type: 'leave', ply: 3 });
    expect(over(s.a)).toMatchObject({ reason: 'opponent-left', by: 2 });
  });

  it('with two players the range stays L - 1 to L: a RESIGN at L - 2 is REJECT protocol, one at L - 1 is accepted', async () => {
    const play = async (): Promise<Scripted> => {
      const s = await startScripted(0);
      await s.a.games.playLocal(firstLegal(s.a)); // ply 0
      await s.send({ type: 'ack', n: 1 });
      await s.send({ type: 'move', ply: 1, move: s.a.controller.state.legal[0]!, help: 0 });
      await s.a.games.playLocal(firstLegal(s.a)); // ply 2: L = 3
      await s.clock.advance(5);
      return s;
    };
    const s = await play();
    await s.send({ type: 'resign', ply: 1 });
    expect(over(s.a)).toMatchObject({ reason: 'desync', detail: 'protocol' });
    const t = await play();
    await t.send({ type: 'resign', ply: 2 });
    expect(over(t.a)).toMatchObject({ reason: 'opponent-resigned', by: 1 });
  });

  it('a RESIGN at L - 3 is REJECT protocol; at L + 1 too', async () => {
    const s = await fiveUp();
    await s.send({ type: 'resign', ply: 2 });
    expect(over(s.a)).toMatchObject({ reason: 'desync', detail: 'protocol' });
    const t = await fiveUp();
    await t.send({ type: 'resign', ply: 6 });
    expect(over(t.a)).toMatchObject({ reason: 'desync', detail: 'protocol' });
  });

  it('the guest resigns: both sides end, the guest as resigned and the host as opponent-resigned with the guest seat; no winner on either board', async () => {
    const r = await makeRig();
    await startAiGame(r, 0, 1, 2);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    await r.b.games.resign();
    await r.clock.advance(50);
    expect(over(r.b)).toMatchObject({ reason: 'resigned', by: 1 });
    expect(over(r.a)).toMatchObject({ reason: 'opponent-resigned', by: 1 });
    expect(r.a.controller.state.outcome).toEqual({ kind: 'resigned', side: 1 });
    expect(r.b.controller.state.outcome).toEqual({ kind: 'resigned', side: 1 });
  });

  it('the host resigns: the guest ends as opponent-resigned with the host seat, not the AI seat', async () => {
    const r = await makeRig();
    await startAiGame(r, 1, 2, 2); // host seat 1, guest seat 2, AI seat 0
    await r.a.games.resign();
    await r.clock.advance(50);
    expect(over(r.a)).toMatchObject({ reason: 'resigned', by: 1 });
    expect(over(r.b)).toMatchObject({ reason: 'opponent-resigned', by: 1 });
    expect(r.b.controller.state.outcome).toEqual({ kind: 'resigned', side: 1 });
  });

  it('an END with the seat 2 in a game of two players is dropped', async () => {
    const s = await startScripted(0);
    const { encodeSignal } = await import('./codec');
    const { type, payload } = encodeSignal({ type: 'end', gameId: s.gameId, kind: 'left', by: 2, moves: [], levels: [] });
    s.a.online.deliver(s.a.peer, { type, sessionId: new Uint8Array(16), sentAt: s.clock.now(), payload });
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
  });

  it('an END with a seat that the game does not have (3 in a game of three) is dropped, and one of the guest seat ends the game', async () => {
    const s = await startScripted(0, true, { guestSeat: 2 });
    const { encodeSignal } = await import('./codec');
    const send = (by: number): void => {
      const { type, payload } = encodeSignal({ type: 'end', gameId: s.gameId, kind: 'left', by, moves: [], levels: [] });
      s.a.online.deliver(s.a.peer, { type, sessionId: new Uint8Array(16), sentAt: s.clock.now(), payload });
    };
    send(3);
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    send(2); // the guest's own seat: valid
    await settle();
    expect(over(s.a)).toMatchObject({ reason: 'opponent-left', by: 2 });
  });
});

describe('HELLO in a game of three: every field must be the game\'s (spec, "When HELP and the levels travel")', () => {
  it.each<[string, Partial<Extract<GameMessage, { type: 'hello' }>>]>([
    ['another player count', { players: 2, aiSeat: 0xff }],
    ['a sender seat that is not the host\'s (the guest\'s own seat)', { seat: 2 }],
    ['another host seat', { hostSeat: 2, aiSeat: 0 }],
    ['another AI seat', { aiSeat: 0xff }],
    ['another variant', { variant: { jump: 'long', rows: 4, camps: 'closed' } }],
  ])('a HELLO with %s is REJECT mismatch', async (_name, change) => {
    const s = await startScriptedHost(1, 2, false); // host seat 1, guest seat 2, AI seat 0
    await s.send({ type: 'hello', gameId: s.gameId, players: 3, seat: 1, hostSeat: 1, aiSeat: 0, variant: CLOSED4, help: 0, ...change } as GameMessage);
    expect(over(s.b)).toMatchObject({ reason: 'desync', detail: 'mismatch' });
  });
  it('the right HELLO passes: the sender is the host seat, never the AI seat', async () => {
    const s = await startScriptedHost(1, 2, false);
    await s.send({ type: 'hello', gameId: s.gameId, players: 3, seat: 1, hostSeat: 1, aiSeat: 0, variant: CLOSED4, help: 0 });
    expect(gv(s.b)).toMatchObject({ phase: 'syncing' });
  });
});

describe('a challenge with the AI seat (criterion 16, accept side, and the API for P6)', () => {
  it('challenge({ variant, seats, start }) sends a CHALLENGE of three players with the AI strength and the guest seat; the guest lists it with players, seat and the AI', async () => {
    const r = await makeRig();
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: aiSeats(r.a.peer, 1, 2, 3), start: [] })).toBe('sent');
    await settle();
    expect(sentOfType(r.a, 'challenge')).toMatchObject([{ players: 3, hostSeat: 1, yourSeat: 2, third: { kind: 'ai', strength: 3 }, start: [] }]);
    expect(r.b.games.view().incoming).toMatchObject([{ players: 3, hostSeat: 1, seat: 2, third: { kind: 'ai', strength: 3 }, kind: 'new' }]);
    expect(r.b.ensureVariant.mock.calls[0]![0]).toMatchObject({ players: 3 });
  });

  it('a seat list that cannot be right throws; a second guest that is no contact is not-contacts and nothing is sent', async () => {
    const r = await makeRig();
    const me = { kind: 'me' } as const;
    const contact = { kind: 'contact', contactId: r.a.peer } as const;
    const ai = { kind: 'ai', strength: 2 } as const;
    await expect(r.a.games.challenge({ variant: CLOSED4, seats: [me, ai], start: [] })).rejects.toThrow(RangeError); // two players with the AI
    await expect(r.a.games.challenge({ variant: CLOSED4, seats: [me, contact, contact, ai], start: [] })).rejects.toThrow(RangeError);
    await expect(r.a.games.challenge({ variant: CLOSED4, seats: [contact, ai, ai], start: [] })).rejects.toThrow(RangeError); // no seat for me
    await expect(r.a.games.challenge({ variant: CLOSED4, seats: [me, contact, { kind: 'ai', strength: 5 }], start: [] })).rejects.toThrow(RangeError);
    await expect(r.a.games.challenge({ variant: CLOSED4, seats: [me, contact, { kind: 'ai', strength: -1 }], start: [] })).rejects.toThrow(RangeError);
    await expect(r.a.games.challenge({ variant: CLOSED4, seats: [me, contact, { kind: 'ai', strength: 2.5 }], start: [] })).rejects.toThrow(RangeError);
    // two contacts make a game of three people (step 3a); a guest that is no contact of this side is `not-contacts`, and nothing is sent
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: [me, contact, { kind: 'contact', contactId: 'other' }], start: [] })).toBe('not-contacts');
    expect(r.a.online.sent).toHaveLength(0);
  });

  it('a continued start position of three players: 299 moves on 4 rows go out, 300 are unsupported', async () => {
    const r = await makeRig();
    const walk = (n: number): number[] => Array.from({ length: n }, () => makeMove(1, 2));
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: aiSeats(r.a.peer, 0, 1), start: walk(300) })).toBe('unsupported');
    expect(r.a.checkPosition).not.toHaveBeenCalled();
    expect(await r.a.games.challenge({ variant: CLOSED4, seats: aiSeats(r.a.peer, 0, 1), start: walk(299) })).toBe('sent');
    expect(r.a.checkPosition.mock.calls[0]![1]).toHaveLength(299);
  });
});
