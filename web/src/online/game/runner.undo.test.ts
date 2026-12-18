/**
 * The take-back in a game of two people and in a game with an AI seat (help spec docs/plans/2026-12-14-online-help-and-three-players.spec.md, Part G; criteria 53, 54, 55, 56).
 *
 * Oracle: Part G, "What the side that takes back does" (the order: store `undone` with `undoPly` k and `by` the own seat, send END `undone` with H[0..k), no RESIGN and no LEAVE, `close('normal')`,
 * the board shows H[0..k)), "What a receiver does" (rules 1 to 3, 5 and 6) and "Reasons, view and storage". A move at ply i belongs to seat i mod players. Moves come from the engine's own legal lists.
 * Seen red against a stub `undo()` that answers `not-allowed`, and (criterion 53) against a take-back that sends LEAVE: the co-player would end as `opponent-left`.
 * Contribution: `Runner.undo`, the `undone` case of `#onEnd`, `#replyEnd` for `undone`, `restartOffer` for both reasons.
 */
import { describe, expect, it } from 'vitest';
import { parseMessage } from './codec';
import { toVariant } from './runner';
import { settle } from './testing/fakes';
import { CLOSED4, firstLegal, inject, makeRig, sentOfType, startAiGame, startGame, startScripted } from './testing/rig';
import type { Rig, Scripted, Side } from './testing/rig';
import type { GameView, StoredLevel } from './types';

const gv = (s: Side): GameView | null => s.games.view().game;
const lastLink = (s: Side) => s.online.links.at(-1)!;
const typesOn = (s: Side): number[] => lastLink(s).initiator.sent.map((b) => b[1]!);
const stored = async (s: Side) => (await s.store.getGame([...s.store.games.keys()][0]!))!;
type End = Extract<ReturnType<typeof sentOfType>[number], { type: 'end' }>;

/** The seat on turn plays its first legal move, `n` times. */
async function playN(r: Rig, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const mover = r.a.controller.isHumanTurn() ? r.a : r.b;
    await mover.games.playLocal(firstLegal(mover));
    await r.clock.advance(5);
  }
}

describe('Undo is allowed only with an own move at or after the start ply, in playing and waiting-for-opponent (criterion 52)', () => {
  it('before the first own move, and in a game that is over, undo() answers not-allowed and sends nothing', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    expect(await r.b.games.undo()).toBe('not-allowed'); // B (seat 1) has not moved: its only chance is ply 1
    await playN(r, 1); // A moved at ply 0
    expect(await r.b.games.undo()).toBe('not-allowed'); // still no move of seat 1
    expect(sentOfType(r.b, 'end')).toHaveLength(0);
    expect(gv(r.b)).toMatchObject({ phase: 'playing' });
    await r.a.games.resign();
    await r.clock.advance(10);
    expect(await r.a.games.undo()).toBe('not-allowed');
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'resigned' });
  });

  it('with no game loaded it answers not-allowed', async () => {
    const r = await makeRig();
    expect(await r.a.games.undo()).toBe('not-allowed');
  });
});

describe('the side that takes back (criterion 53)', () => {
  it('A, who moved at plies 0 and 2, takes back to k = 2: stored over/undone with the whole history, one END undone with H[0..2), no RESIGN, no LEAVE, close normal, the board shows 2 moves', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await playN(r, 3);
    const before = [...r.a.controller.state.history];
    expect(before).toHaveLength(3);
    const storedBefore = await stored(r.a);
    expect(await r.a.games.undo()).toBe('ended');
    await r.clock.advance(10);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'undone', by: 0, undoPly: 2, commonPly: null, cause: null, detail: null });
    const rec = await stored(r.a);
    expect(rec).toMatchObject({ status: 'over', moves: storedBefore.moves, help: storedBefore.help, end: { reason: 'undone', undoPly: 2 } });
    expect(rec.end).not.toHaveProperty('by');
    const ends = sentOfType(r.a, 'end') as End[];
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ kind: 'undone', by: 0, moves: before.slice(0, 2), levels: [0, 0] });
    expect(typesOn(r.a)).not.toContain(0x05); // RESIGN
    expect(typesOn(r.a)).not.toContain(0x06); // LEAVE
    expect(lastLink(r.a).initiator.closeCalls).toEqual(['normal']);
    expect(r.a.controller.state.history).toEqual(before.slice(0, 2));
    expect(r.a.controller.state.outcome).toEqual({ kind: 'stopped' });
    expect(r.a.online.needHeld).toBe(0);
  });

  it('B, who moved at ply 1 only (the history has 2 moves), takes back to k = 1', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await playN(r, 2);
    expect(await r.b.games.undo()).toBe('ended');
    await r.clock.advance(10);
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'undone', by: 1, undoPly: 1 });
    expect(sentOfType(r.b, 'end')[0]).toMatchObject({ kind: 'undone', by: 1, moves: [r.b.controller.state.history[0]] });
    expect(r.b.controller.state.history).toHaveLength(1);
  });

  it('k = 0: the first move of the game is taken back; the END carries no move and the board is the start position', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await playN(r, 1);
    expect(await r.a.games.undo()).toBe('ended');
    await r.clock.advance(10);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'undone', by: 0, undoPly: 0 });
    expect(sentOfType(r.a, 'end')[0]).toMatchObject({ kind: 'undone', by: 0, moves: [], levels: [] });
    expect(r.a.controller.state.history).toEqual([]);
    expect((await stored(r.a)).end).toMatchObject({ reason: 'undone', undoPly: 0 });
  });

  it('the restart offers of the side that took back: common is the position after the take-back, mine the whole history (criterion 55)', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await playN(r, 3);
    const history = [...r.a.controller.state.history];
    await r.a.games.undo();
    await r.clock.advance(10);
    const common = r.a.games.restartOffer('common')!;
    const mine = r.a.games.restartOffer('mine')!;
    expect(common).toMatchObject({ ply: 2, start: history.slice(0, 2), hostSeat: 0, contactId: r.a.peer });
    expect(common.seats).toEqual([{ kind: 'me' }, { kind: 'contact', contactId: r.a.peer }]);
    expect(mine).toMatchObject({ ply: 3, start: history });
    expect(common.address).not.toBe(mine.address);
  });
});

describe('the receiver of an END undone (criteria 54, 55)', () => {
  it('B ends as opponent-undid with by and undoPly; its stored history stays whole; both restart offers; the new game starts with a new game ID', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await playN(r, 3);
    const history = [...r.a.controller.state.history];
    const bRecord = await stored(r.b);
    await r.a.games.undo();
    await r.clock.advance(10);
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 0, undoPly: 2, commonPly: null, cause: null });
    const rec = await stored(r.b);
    expect(rec).toMatchObject({ status: 'over', moves: bRecord.moves, end: { reason: 'opponent-undid', undoPly: 2 } });
    expect(rec.end).not.toHaveProperty('by'); // a game of two: nobody gets a reply from this side
    expect(r.b.controller.state.history).toEqual(history);
    expect(r.b.controller.state.outcome).toEqual({ kind: 'stopped' });
    expect(r.b.games.restartOffer('common')).toMatchObject({ ply: 2, start: history.slice(0, 2), hostSeat: 1, contactId: r.b.peer });
    expect(r.b.games.restartOffer('mine')).toMatchObject({ ply: 3, start: history });
    // the old game stays stored as it ended while a challenge from the original position starts a new one
    const oldId = [...r.b.store.games.keys()][0]!;
    const offer = r.b.games.restartOffer('mine')!;
    expect(await r.b.games.challenge({ variant: offer.variant, seats: offer.seats, start: offer.start })).toBe('sent');
    expect(await r.b.store.getGame(oldId)).toMatchObject({ status: 'over', end: { reason: 'opponent-undid', undoPly: 2 } });
    const ids = (sentOfType(r.b, 'challenge') as { gameId: Uint8Array }[]).map((c) => c.gameId.join());
    expect(new Set(ids).size).toBe(ids.length);
  });
});

/** A scripted peer on seat 1 against A on seat 0; A's history holds `n` moves (A and the peer alternate). */
async function scriptedWith(n: number): Promise<Scripted> {
  const s = await startScripted(0);
  const variant = toVariant(CLOSED4);
  for (let i = 0; i < n; i++) {
    const history = s.a.controller.state.history;
    if (i % 2 === 0) {
      await s.a.games.playLocal(firstLegal(s.a));
      await s.clock.advance(5);
      await s.send({ type: 'ack', n: i + 1 });
    } else {
      const m = (await s.a.engine.legalMoves(history, variant))[0]!;
      await s.send({ type: 'move', ply: i, move: m, help: 0 });
    }
  }
  expect(s.a.controller.state.history).toHaveLength(n);
  return s;
}
const undoneFrom = (s: Scripted, by: number, moves: number[]): void =>
  inject(s.a, { type: 'end', gameId: s.gameId, kind: 'undone', by, moves, levels: moves.map(() => 0) });

describe('what a receiver does with END undone (criterion 54)', () => {
  it('a history that is a prefix of the own: opponent-undid with by 1 and undoPly 1; the stored moves are unchanged', async () => {
    const s = await scriptedWith(2); // A: m0, peer: m1
    const own = [...s.a.controller.state.history];
    undoneFrom(s, 1, own.slice(0, 1));
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 1, undoPly: 1 });
    expect(s.a.controller.state.history).toEqual(own);
    expect(await stored(s.a)).toMatchObject({ end: { reason: 'opponent-undid', undoPly: 1 } });
  });

  it('a history equal to the own is a prefix too: n = 1 with one move held', async () => {
    const s = await scriptedWith(1);
    undoneFrom(s, 1, [...s.a.controller.state.history]);
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 1, undoPly: 1 });
  });

  // In a game of two the last move of H[0..k) is the receiver's own, so an honest END never extends its history; the extension that the merge applies (a move of another seat still in
  // flight) is a case of three seats (mesh-game.undo.test.ts). A move of the receiver's own seat in the END that it does not hold is a conflict, as in every END.
  it('a history that extends the own by moves of the receiver\'s own seat is a conflict: desync, and nothing is stored beyond the own history', async () => {
    const s = await scriptedWith(1);
    const variant = toVariant(CLOSED4);
    const m0 = s.a.controller.state.history[0]!;
    const m1 = (await s.a.engine.legalMoves([m0], variant))[0]!;
    const m2 = (await s.a.engine.legalMoves([m0, m1], variant))[0]!; // ply 2 is seat 0's move: A's own seat, which A does not hold
    undoneFrom(s, 1, [m0, m1, m2]);
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync' });
    expect(s.a.controller.state.history).not.toContain(m2);
  });

  it('a history that is neither a prefix nor an extension ends with desync', async () => {
    const s = await scriptedWith(1);
    const m0 = s.a.controller.state.history[0]!;
    const other = (await s.a.engine.legalMoves([], toVariant(CLOSED4))).find((m) => m !== m0)!;
    undoneFrom(s, 1, [other]);
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict' });
  });

  it.each([
    ['by is the receiver\'s own seat (n = 2 is even, so only the own seat is wrong)', 0, 2],
    ['the seat on turn after n = 2 moves is 0, not 1', 1, 2],
    ['by is 2, a seat that a game of two does not have', 2, 1],
  ])('dropped, and the game goes on: %s', async (_n, by, n) => {
    const s = await scriptedWith(2);
    const own = [...s.a.controller.state.history];
    undoneFrom(s, by, own.slice(0, n));
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    expect(s.a.controller.state.history).toEqual(own);
  });

  it('a continued game of 3 start plies: n = 3 (the start ply, ON point) is accepted; n = 1 (two plies below it, the same seat on turn) is dropped', async () => {
    const first = await makeRig();
    await startGame(first, 0);
    await playN(first, 3);
    const start = [...first.a.controller.state.history]; // three legal plies
    const r = await makeRig();
    await startGame(r, 0, CLOSED4, start);
    await r.clock.advance(100);
    expect(r.a.controller.state.history).toEqual(start);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    const end = (n: number): void => inject(r.a, { type: 'end', gameId, kind: 'undone', by: 1, moves: start.slice(0, n), levels: [3, 3, 3].slice(0, n) as StoredLevel[] });
    end(1);
    await settle();
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    end(3);
    await settle();
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 1, undoPly: 3 });
  });

  it('by 0xFF cannot even be parsed with undone: nothing arrives, the game goes on', async () => {
    const s = await scriptedWith(1);
    undoneFrom(s, 0xff, []);
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
  });
});

describe('END as a reply and races (criterion 56)', () => {
  it('a stored undone answers START and RETRY with END undone: its own seat as by, the stored moves cut to undoPly', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    await playN(r, 3);
    const history = [...r.a.controller.state.history];
    r.a.online.peerReachable = false; // the END never reaches B
    await r.a.games.undo();
    await r.clock.advance(10);
    r.a.online.peerReachable = true;
    const before = sentOfType(r.a, 'end').length;
    inject(r.a, { type: 'retry', gameId });
    await settle();
    const ends = sentOfType(r.a, 'end') as End[];
    expect(ends.length - before).toBe(1);
    expect(ends.at(-1)).toMatchObject({ kind: 'undone', by: 0, moves: history.slice(0, 2), levels: [0, 0] });
    await r.clock.advance(10_000);
    inject(r.a, { type: 'start', gameId, sessionId: new Uint8Array(16).fill(1) });
    await settle();
    expect(sentOfType(r.a, 'end').length - before).toBe(2);
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-undid', undoPly: 2 });
  });

  it('a stored opponent-undid in a game of two sends no reply: the co-player itself ended that game', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    await playN(r, 3);
    await r.a.games.undo();
    await r.clock.advance(10);
    const before = sentOfType(r.b, 'end').length;
    inject(r.b, { type: 'retry', gameId });
    await settle();
    inject(r.b, { type: 'start', gameId, sessionId: new Uint8Array(16).fill(2) });
    await settle();
    expect(sentOfType(r.b, 'end').length).toBe(before);
  });

  it('an END resigned of the co-player that arrives after the take-back leaves the record undone', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const gameId = (sentOfType(r.a, 'challenge')[0] as { gameId: Uint8Array }).gameId;
    await playN(r, 3);
    await r.a.games.undo();
    await r.clock.advance(10);
    inject(r.a, { type: 'end', gameId, kind: 'resigned', by: 1, moves: [...r.a.controller.state.history], levels: [0, 0] });
    await settle();
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'undone', undoPly: 2 });
    expect((await stored(r.a)).end).toMatchObject({ reason: 'undone', undoPly: 2 });
  });
});

describe('a game with an AI seat: seat i mod 3 moves at ply i; the host moves for the AI seat (Part G, "What it takes back")', () => {
  /** A hosts seat 0, the AI plays seat 1 and B seat 2; plays until the history holds `n` moves. */
  async function aiGame(n: number): Promise<Rig> {
    const r = await makeRig();
    await startAiGame(r, 0, 2);
    for (let i = 0; i < 60 && r.a.controller.state.history.length < n; i++) {
      if (r.a.controller.isHumanTurn()) await r.a.games.playLocal(firstLegal(r.a));
      else if (r.b.controller.isHumanTurn()) await r.b.games.playLocal(firstLegal(r.b));
      await r.clock.advance(100);
    }
    expect(r.a.controller.state.history).toHaveLength(n);
    await r.clock.advance(100);
    return r;
  }

  it('the host takes back its own last move and the AI\'s moves after it: [A0, AI1, B2, A3, AI4] goes back to k = 3', async () => {
    const r = await aiGame(5);
    const history = [...r.a.controller.state.history];
    expect(await r.a.games.undo()).toBe('ended');
    await r.clock.advance(10);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'undone', by: 0, undoPly: 3 });
    expect(sentOfType(r.a, 'end')[0]).toMatchObject({ kind: 'undone', by: 0, moves: history.slice(0, 3) });
    expect(r.a.games.restartOffer('common')).toMatchObject({ ply: 3, start: history.slice(0, 3) });
    expect(r.a.games.restartOffer('common')!.seats.map((x) => x.kind)).toEqual(['me', 'ai', 'contact']); // the AI stays on its seat
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 0, undoPly: 3 });
    expect(r.b.games.restartOffer('mine')).toMatchObject({ ply: 5, start: history });
    expect(r.b.games.restartOffer('common')).toMatchObject({ ply: 3, start: history.slice(0, 3) });
  });

  it('the guest on seat 2 takes back to k = 2; the host receives END undone with by 2 and n = 2 and ends as opponent-undid', async () => {
    const r = await aiGame(5);
    const history = [...r.a.controller.state.history];
    expect(await r.b.games.undo()).toBe('ended');
    await r.clock.advance(10);
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'undone', by: 2, undoPly: 2 });
    expect(sentOfType(r.b, 'end')[0]).toMatchObject({ kind: 'undone', by: 2, moves: history.slice(0, 2) });
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 2, undoPly: 2 });
    expect(r.a.games.restartOffer('common')).toMatchObject({ ply: 2, start: history.slice(0, 2) });
    expect(r.a.games.restartOffer('mine')).toMatchObject({ ply: 5 });
  });

  it('the AI seat takes nothing back: before the host\'s first own move there is nothing to take back', async () => {
    const r = await makeRig();
    await startAiGame(r, 1, 2); // the AI plays seat 0 and moves first; the host sits on seat 1
    await r.clock.advance(300);
    expect(await r.a.games.undo()).toBe('not-allowed');
  });
});
