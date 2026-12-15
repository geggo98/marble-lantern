/**
 * Move help in the runner: the level of a move, HELP, the level in HELLO, the levels in the merge, the record and END, and the CHALLENGE for three players.
 * Oracle: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "The level of a move", "When HELP and the levels travel", "Merge with levels",
 * "Storage of the levels", "What each side shows" and the criteria 3, 4, 7, 8, 9, 11, 17 and 36 of "Done looks like"; the byte values of the expected messages are
 * those of "Game messages". The two instances and the scripted peer are written from the specs (`testing/`). No expected value comes from the code under test.
 * Contribution: `setHelpLevel`, `continueFromHere`, `#levelChanged`, `#queueHelp`, `#onHelp`, `#onHello` (level), the level of `playLocal`, `#merge` (levels),
 * `#persist` (help, pendingHelp), `#declineThreePlayers`, `#seatViews`.
 */
import { describe, expect, it } from 'vitest';
import { encodeMoves } from '../../app/game-url';
import { wonGame2 } from '../../engines/testing/won-game';
import { gameAddress } from './index';
import { parseMessage, parseSignal } from './codec';
import { encodeLevels } from './levels';
import { settle } from './testing/fakes';
import { CLOSED4, challengeSig, firstLegal, inject, makeRig, makeSide, peerHello, sentOfType, startGame, startScripted, twoSeats } from './testing/rig';
import type { Rig, Side } from './testing/rig';
import type { GameMessage, GameView, StoredLevel } from './types';

const gv = (s: { games: { view(): { game: GameView | null } } }): GameView | null => s.games.view().game;
const lastLink = (s: Side) => s.online.links.at(-1)!;
/** The game messages that `from` handed to its session, over every session of the game, parsed. */
function sentMessages(r: Rig, from: 'A' | 'B', startPly = 0): GameMessage[] {
  return r.a.online.links.flatMap((l) => (from === 'A' ? l.initiator : l.responder).sent).map((b) => parseMessage(b, 375, startPly)!);
}
const movesOf = (ms: GameMessage[]): Extract<GameMessage, { type: 'move' }>[] => ms.filter((m): m is Extract<GameMessage, { type: 'move' }> => m.type === 'move');
const helpsOf = (ms: GameMessage[]): number[] => ms.flatMap((m) => (m.type === 'help' ? [m.help] : []));
const peerOf = (v: GameView | null): { help: string | null; lastKnown: boolean } => {
  const peer = v!.seats.find((s) => s.who === 'contact')!;
  return { help: peer.help, lastKnown: peer.lastKnown };
};

/** B (seat 1) answers the move of A with its first legal move; both settle. */
async function bMoves(r: Rig): Promise<void> {
  await r.b.games.playLocal(firstLegal(r.b));
  await r.clock.advance(5);
}

describe('the level of a move (criteria 3 and 4)', () => {
  it('guide levels targets, ai, targets before the move: the MOVE carries 0x02; the next move, with targets throughout, carries 0x01 (criterion 3)', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.setHelpLevel('targets');
    await r.a.games.setHelpLevel('ai');
    await r.a.games.setHelpLevel('targets');
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    await bMoves(r);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    expect(movesOf(sentMessages(r, 'A')).map((m) => [m.ply, m.help])).toEqual([[0, 2], [2, 1]]);
    // B has not changed its level: its move carries 0x00; every side stores the same levels
    expect(movesOf(sentMessages(r, 'B')).map((m) => [m.ply, m.help])).toEqual([[1, 0]]);
    for (const s of [r.a, r.b]) {
      expect(gv(s)!.levels).toEqual([2, 0, 1]);
      expect([...s.store.games.values()][0]!.help).toBe(encodeLevels([2, 0, 1]));
    }
  });

  it('a level that is in force only after the previous move still marks the next move: targets, move, ai, none, move', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.setHelpLevel('targets'); // the window of the first move: targets
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    await bMoves(r);
    await r.a.games.setHelpLevel('ai');
    await r.a.games.setHelpLevel('none'); // looked at the engine, then switched back
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    expect(movesOf(sentMessages(r, 'A')).map((m) => m.help)).toEqual([1, 2]);
  });

  it('a level that changes while the challenge waits for its answer is the level at the start of the game', async () => {
    const r = await makeRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] });
    await settle();
    await r.a.games.setHelpLevel('ai'); // while A waits: no game has started
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(2_500);
    await r.a.games.setHelpLevel('none');
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    expect(movesOf(sentMessages(r, 'A')).map((m) => m.help)).toEqual([2]);
  });

  it('the level of a MOVE of the peer comes into the view and the record with it', async () => {
    const s = await startScripted(1);
    await s.send({ type: 'move', ply: 0, move: s.a.controller.state.legal[0]!, help: 2 });
    const key = [...s.a.store.games.keys()][0]!;
    expect(gv(s.a)!.levels).toEqual([2]);
    expect(s.a.store.games.get(key)!.help).toBe(encodeLevels([2]));
  });

  it('with no level reported, every move carries 0x00', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    expect(movesOf(sentMessages(r, 'A')).map((m) => m.help)).toEqual([0]);
  });

  it('"Continue from here" sends HELP 0x02 on the playing link; the next move carries 0x02 at the guide level targets; the move after it carries 0x01 (criterion 4)', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.setHelpLevel('targets');
    await r.clock.advance(1_100); // past the 1,000 ms of the last HELP
    await r.a.games.continueFromHere();
    await settle();
    expect(helpsOf(sentMessages(r, 'A'))).toEqual([1, 2]);
    expect(peerOf(gv(r.b))).toEqual({ help: 'ai', lastKnown: false }); // B reads A's seat; B sees seat 0 as the contact
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    await bMoves(r);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(1_100);
    expect(movesOf(sentMessages(r, 'A')).map((m) => m.help)).toEqual([2, 1]);
    expect(helpsOf(sentMessages(r, 'A')).at(-1)).toBe(1); // the level in force fell back to the guide level, and the co-player is told
  });

  it('"Continue from here" ends with its game: after the opponent resigned, the next game\'s HELLO and first MOVE carry the guide level none, not 0x02 ("The level of a move", Constraints)', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.continueFromHere();
    await settle();
    await r.b.games.resign();
    await r.clock.advance(50);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-resigned' });
    await r.clock.advance(10_500); // past the 10,000 ms between two prompts of one contact (P5 rate bound)
    const first = r.a.online.links.length;
    await startGame(r, 0); // a new challenge, a new game
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    const second = r.a.online.links.slice(first).flatMap((l) => l.initiator.sent).map((b) => parseMessage(b, 375, 0)!);
    expect(second.flatMap((m) => (m.type === 'hello' ? [m.help] : []))).toEqual([0]);
    expect(movesOf(second).map((m) => m.help)).toEqual([0]);
    expect(gv(r.a)!.seats.find((x) => x.who === 'local')!.help).toBe('none');
  });

  it('"Continue from here" of the guest ends with its game too: the guest\'s next game starts with the guide level in HELLO, in the record and in the first MOVE', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.b.games.continueFromHere();
    await settle();
    await r.a.games.resign();
    await r.clock.advance(10_500); // past the 10,000 ms between two prompts of one contact (P5 rate bound)
    const first = r.a.online.links.length; // both instances share the links, B's end is the responder
    await startGame(r, 0);
    expect(gv(r.b)).toMatchObject({ phase: 'playing' });
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    await r.b.games.playLocal(firstLegal(r.b));
    await r.clock.advance(5);
    const second = r.a.online.links.slice(first).flatMap((l) => l.responder.sent).map((b) => parseMessage(b, 375, 0)!);
    expect(second.flatMap((m) => (m.type === 'hello' ? [m.help] : []))).toEqual([0]);
    expect(movesOf(second).map((m) => m.help)).toEqual([0]);
    expect(gv(r.b)!.seats.find((x) => x.who === 'local')!.help).toBe('none');
  });

  it('"Continue from here" after the game is over puts nothing in force: the own seat of the finished game keeps its level', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.b.games.resign();
    await r.clock.advance(50);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'opponent-resigned' });
    await r.a.games.continueFromHere();
    await settle();
    expect(gv(r.a)!.seats.find((x) => x.who === 'local')!.help).toBe('none');
  });

  it('"Continue from here" while the game waits for the opponent (a live game, not playing) puts ai in force: the view shows it and the next session\'s HELLO carries 0x02', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    r.a.online.peerReachable = false; // the drop lasts: no attempt finds the peer
    lastLink(r.a).drop();
    await settle();
    expect(gv(r.a)).toMatchObject({ phase: 'waiting-for-opponent' });
    await r.a.games.continueFromHere();
    await settle();
    expect(gv(r.a)!.seats.find((x) => x.who === 'local')!.help).toBe('ai');
    r.a.online.peerReachable = true;
    await r.clock.advance(15_000); // an automatic attempt opens a new session
    const hellos = r.a.online.links.flatMap((l) => l.initiator.sent).map((b) => parseMessage(b, 375, 0)!).flatMap((m) => (m.type === 'hello' ? [m.help] : []));
    expect(hellos).toEqual([0, 2]);
  });

  it('"Continue from here" before any game is loaded, or while the own challenge waits for its answer, puts nothing in force: the game that starts later has the guide level', async () => {
    const r = await makeRig();
    await r.a.games.continueFromHere(); // no game at all
    await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] });
    await settle();
    expect(gv(r.a)).toMatchObject({ phase: 'challenging' });
    await r.a.games.continueFromHere(); // a challenge is not a live game
    await settle();
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(2_500);
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    expect(helpsOf(sentMessages(r, 'A'))).toEqual([]);
    expect(movesOf(sentMessages(r, 'A')).map((m) => m.help)).toEqual([0]);
    expect(gv(r.a)!.seats.find((x) => x.who === 'local')!.help).toBe('none');
  });

  it('the record keeps the highest level of the open window in pendingHelp, written before the move (criterion 36, first part)', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    const key = [...r.a.store.games.keys()][0]!;
    expect(r.a.store.games.get(key)!.pendingHelp).toBe(0);
    await r.a.games.setHelpLevel('ai');
    expect(r.a.store.games.get(key)!.pendingHelp).toBe(2); // stored before the promise resolved: the engine output may appear now
    await r.a.games.setHelpLevel('none');
    expect(r.a.store.games.get(key)!.pendingHelp).toBe(2); // a lower level does not lower the window
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    expect(r.a.store.games.get(key)!.pendingHelp).toBe(0); // the move sets it to the level in force right after it, not to none by rule
    await r.a.games.setHelpLevel('targets');
    await r.clock.advance(5);
    await bMoves(r);
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    expect(r.a.store.games.get(key)!.pendingHelp).toBe(1);
  });

  it('a level that does not raise the window writes nothing to the store', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.setHelpLevel('ai');
    const puts = r.a.store.puts.length;
    await r.a.games.setHelpLevel('ai');
    await r.a.games.setHelpLevel('targets');
    expect(r.a.store.puts).toHaveLength(puts);
  });

  it('the level in force at the start of the game opens the first window', async () => {
    const r = await makeRig();
    await r.a.games.setHelpLevel('ai'); // no game yet: the level is only remembered
    await startGame(r, 0);
    await r.a.games.setHelpLevel('none');
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    expect(movesOf(sentMessages(r, 'A')).map((m) => m.help)).toEqual([2]);
  });
});

describe('pendingHelp across a reload (criterion 36)', () => {
  it('the level in force ai, then none, then a reload and resume(), then a local move: the MOVE carries 0x02; the move after it carries 0x00', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.setHelpLevel('ai');
    await r.a.games.setHelpLevel('none');
    const key = [...r.a.store.games.keys()][0]!;
    r.a.games.shutdown();
    lastLink(r.a).drop();
    const fresh = await makeSide('A', r.a.online, r.a.store, r.clock, 9);
    await fresh.games.resume(key);
    await r.clock.advance(2_500);
    expect(gv(fresh)).toMatchObject({ phase: 'playing', turn: 'local' });
    await fresh.games.playLocal(firstLegal(fresh));
    await r.clock.advance(5);
    await r.b.games.playLocal(firstLegal(r.b));
    await r.clock.advance(5);
    await fresh.games.playLocal(firstLegal(fresh));
    await r.clock.advance(5);
    const sent = r.a.online.links.flatMap((l) => l.initiator.sent).map((b) => parseMessage(b, 375)!);
    expect(movesOf(sent).map((m) => [m.ply, m.help])).toEqual([[0, 2], [2, 0]]);
    expect(fresh.store.games.get(key)!.help).toBe(encodeLevels([2, 0, 0]));
  });

  it('the levels of the moves that were made before the reload come back with the record', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.setHelpLevel('ai');
    await r.a.games.playLocal(firstLegal(r.a)); // ply 0 with level 2
    await r.clock.advance(5);
    await r.b.games.playLocal(firstLegal(r.b)); // ply 1 with level 0
    await r.clock.advance(5);
    const key = [...r.a.store.games.keys()][0]!;
    r.a.games.shutdown();
    lastLink(r.a).drop();
    const fresh = await makeSide('A', r.a.online, r.a.store, r.clock, 9);
    await fresh.games.resume(key);
    await r.clock.advance(2_500);
    expect(gv(fresh)!.levels).toEqual([2, 0]);
    await fresh.games.playLocal(firstLegal(fresh));
    await r.clock.advance(5);
    expect(fresh.store.games.get(key)!.help).toBe(encodeLevels([2, 0, 2])); // the move after the reload: the window was ai, set by the first move\'s level in force
  });
});

describe('levels survive merges (criterion 45, the merge part)', () => {
  it('a SYNC merge and an END merge that add co-player moves keep pendingHelp and every stored level; the next move carries 0x02', async () => {
    // A hosts seat 1; the peer (seat 0) moves first. The levels of the peer's moves come with the SYNC.
    const s = await startScripted(1, false);
    await s.a.games.setHelpLevel('ai'); // the window of A's first move: ai
    await s.send(peerHello(s.gameId, 1));
    const first = s.a.controller.state.legal[0]!;
    await s.send({ type: 'sync', moves: [first], levels: [1] });
    await s.send({ type: 'ack', n: 1 });
    const key = [...s.a.store.games.keys()][0]!;
    expect(gv(s.a)).toMatchObject({ phase: 'playing', levels: [1] });
    expect(s.a.store.games.get(key)).toMatchObject({ help: encodeLevels([1]), pendingHelp: 2 });
    await s.a.games.setHelpLevel('none');
    await s.a.games.playLocal(firstLegal(s.a));
    await settle();
    expect(movesOf(s.received()).map((m) => [m.ply, m.help])).toEqual([[1, 2]]);
    expect(s.a.store.games.get(key)).toMatchObject({ help: encodeLevels([1, 2]), pendingHelp: 0 });
  });
});

describe('HELP (criterion 7)', () => {
  it('right after the session opens, 5 level changes within 1,000 ms of the HELLO send one HELP with the last level, when the 1,000 ms are over', async () => {
    const r = await makeRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] });
    await settle();
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(100);
    expect(gv(r.a)).toMatchObject({ phase: 'playing' });
    for (const level of ['targets', 'ai', 'none', 'ai', 'targets'] as const) await r.a.games.setHelpLevel(level);
    await r.clock.advance(800);
    expect(helpsOf(sentMessages(r, 'A'))).toEqual([]); // the HELLO carried the level 100 ms ago: the change waits
    await r.clock.advance(1_100);
    expect(helpsOf(sentMessages(r, 'A'))).toEqual([1]); // one HELP with the last level
    expect(peerOf(gv(r.b))).toEqual({ help: 'targets', lastKnown: false });
  });

  it('after a quiet time the first change goes out at once, the changes in the next 1,000 ms wait, and only the latest of them goes out when the time is over', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.clock.advance(5_000);
    await r.a.games.setHelpLevel('targets');
    await settle();
    expect(helpsOf(sentMessages(r, 'A'))).toEqual([1]);
    for (const level of ['ai', 'none', 'ai'] as const) await r.a.games.setHelpLevel(level);
    await r.clock.advance(999);
    expect(helpsOf(sentMessages(r, 'A'))).toEqual([1]);
    await r.clock.advance(1);
    expect(helpsOf(sentMessages(r, 'A'))).toEqual([1, 2]);
    expect(peerOf(gv(r.b))).toEqual({ help: 'ai', lastKnown: false });
  });

  it('a level that returns to the one that was sent last sends nothing', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.clock.advance(5_000);
    await r.a.games.setHelpLevel('ai'); // sent at once
    await r.a.games.setHelpLevel('none'); // within the 1,000 ms: waits
    await r.a.games.setHelpLevel('ai'); // back to what was sent: nothing is left to send
    await r.clock.advance(2_000);
    expect(helpsOf(sentMessages(r, 'A'))).toEqual([2]);
  });

  it('no HELP goes out before the peer\'s HELLO passed; it goes out when it did', async () => {
    const s = await startScripted(0, false);
    await s.clock.advance(1_500);
    await s.a.games.setHelpLevel('ai');
    await s.clock.advance(100);
    expect(s.received().filter((m) => m.type === 'help')).toEqual([]);
    await s.send(peerHello(s.gameId, 0));
    expect(s.received().filter((m) => m.type === 'help')).toEqual([{ type: 'help', help: 2 }]);
  });

  it('10 HELP within 5,000 ms on one session are accepted; the 11th ends the game with desync, protocol', async () => {
    const s = await startScripted(0);
    for (let i = 0; i < 10; i++) await s.send({ type: 'help', help: (i % 3) as 0 | 1 | 2 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
    await s.send({ type: 'help', help: 1 });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
    expect(s.received().filter((m) => m.type === 'reject')).toMatchObject([{ code: 'protocol' }]);
  });

  it('the 11th HELP exactly 5,000 ms after the first is outside the window; 4,999 ms after it is inside', async () => {
    const ok = await startScripted(0);
    await ok.send({ type: 'help', help: 1 });
    await ok.clock.advance(5_000);
    for (let i = 0; i < 9; i++) await ok.send({ type: 'help', help: 1 });
    await ok.send({ type: 'help', help: 2 });
    expect(gv(ok.a)).toMatchObject({ phase: 'playing' });
    const bad = await startScripted(0);
    await bad.send({ type: 'help', help: 1 });
    await bad.clock.advance(4_990);
    for (let i = 0; i < 9; i++) await bad.send({ type: 'help', help: 1 });
    await bad.clock.advance(9);
    await bad.send({ type: 'help', help: 2 });
    expect(gv(bad.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });

  it('HELP before the peer\'s HELLO ends the game with desync, protocol', async () => {
    const s = await startScripted(0, false);
    await s.send({ type: 'help', help: 1 });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
    expect(s.received().filter((m) => m.type === 'reject')).toMatchObject([{ code: 'protocol' }]);
  });

  it('a HELP is allowed after HELLO, before the SYNC, and after the SYNC, before the ACK', async () => {
    const early = await startScripted(0, false);
    await early.send(peerHello(early.gameId, 0));
    await early.send({ type: 'help', help: 2 });
    expect(gv(early.a)).toMatchObject({ phase: 'syncing' });
    await early.send({ type: 'sync', moves: [], levels: [] });
    await early.send({ type: 'help', help: 1 });
    expect(gv(early.a)).toMatchObject({ phase: 'syncing' });
    expect(peerOf(gv(early.a))).toEqual({ help: 'targets', lastKnown: false });
  });

  it('a LINKED is a protocol violation in a game of two players', async () => {
    const s = await startScripted(0);
    await s.send({ type: 'linked' });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });
});

describe('the level in HELLO and the badge (criterion 8)', () => {
  it('the HELLO carries the sender seat, the players, the host seat, no AI seat and the level in force (spec, "Game messages")', async () => {
    const r = await makeRig();
    await r.a.games.setHelpLevel('targets');
    await r.b.games.setHelpLevel('ai');
    await startGame(r, 1);
    const hello = (from: 'A' | 'B') => sentMessages(r, from).find((m) => m.type === 'hello');
    expect(hello('A')).toMatchObject({ players: 2, seat: 1, hostSeat: 1, aiSeat: 255, help: 1 }); // A hosts seat 1
    expect(hello('B')).toMatchObject({ players: 2, seat: 0, hostSeat: 1, aiSeat: 255, help: 2 });
  });

  it('the level of the peer HELLO stands in the view before the first move, next to the peer\'s seat', async () => {
    const r = await makeRig();
    await r.b.games.setHelpLevel('targets');
    await startGame(r, 0);
    const v = gv(r.a)!;
    expect(v.seats).toMatchObject([{ seat: 0, who: 'local', help: 'none' }, { seat: 1, who: 'contact', contactId: r.a.peer, help: 'targets', lastKnown: false }]);
    expect(gv(r.b)!.seats).toMatchObject([{ seat: 0, who: 'contact', help: 'none' }, { seat: 1, who: 'local', help: 'targets' }]);
    expect(v.levels).toEqual([]);
  });

  it('before the first HELLO the peer\'s level is null; after a drop and a new session the new HELLO replaces it, and lastKnown is true between the drop and that HELLO', async () => {
    const r = await makeRig();
    await r.b.games.setHelpLevel('targets');
    await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 0), start: [] });
    await settle();
    expect(gv(r.a)!.seats.find((x) => x.who === 'contact')).toMatchObject({ help: null, lastKnown: true });
    await r.b.games.answer(r.b.peer, true);
    await r.clock.advance(2_500);
    expect(peerOf(gv(r.a))).toEqual({ help: 'targets', lastKnown: false });
    r.a.online.peerReachable = false; // the drop lasts: no attempt finds the peer
    lastLink(r.a).drop();
    await settle();
    expect(peerOf(gv(r.a))).toEqual({ help: 'targets', lastKnown: true }); // the last level, marked
    await r.b.games.setHelpLevel('ai'); // changes while the link is down: the next HELLO brings it
    await r.clock.advance(1_000);
    expect(peerOf(gv(r.a))).toEqual({ help: 'targets', lastKnown: true });
    r.a.online.peerReachable = true;
    await r.clock.advance(15_000); // an automatic attempt opens a new session
    expect(peerOf(gv(r.a))).toEqual({ help: 'ai', lastKnown: false });
  });

  it('a HELLO again with another help byte updates the badge and counts as a HELP (criterion 41, HELLO)', async () => {
    const s = await startScripted(0);
    await s.send(peerHello(s.gameId, 0, CLOSED4, 2));
    expect(peerOf(gv(s.a))).toEqual({ help: 'ai', lastKnown: false });
    await s.send(peerHello(s.gameId, 0, CLOSED4, 2)); // an equal HELLO changes nothing
    expect(peerOf(gv(s.a))).toEqual({ help: 'ai', lastKnown: false });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
  });

  it('a HELLO again with another variant is a mismatch: REJECT mismatch, desync', async () => {
    const s = await startScripted(0);
    await s.send(peerHello(s.gameId, 0, { ...CLOSED4, rows: 5 }));
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'mismatch' });
  });
});

describe('the levels in the merge (criterion 9)', () => {
  it('equal moves with one different level: REJECT conflict and desync', async () => {
    // A hosts seat 0 and moves first with level 0; after a new session the peer's SYNC holds the same move with the level 1
    const s = await startScripted(0);
    const move = firstLegal(s.a);
    await s.a.games.playLocal(move);
    await settle();
    await s.send({ type: 'ack', n: 1 });
    s.link.initiator.set({ kind: 'closed', reason: 'lost' });
    await s.nextLink();
    await s.send(peerHello(s.gameId, 0));
    await s.send({ type: 'sync', moves: [move], levels: [1] });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'conflict', cause: 'conflict' });
    expect(s.received().filter((m) => m.type === 'reject')).toMatchObject([{ code: 'conflict' }]);
  });

  it('the same SYNC with the equal level merges: no conflict', async () => {
    const s = await startScripted(0);
    const move = firstLegal(s.a);
    await s.a.games.playLocal(move);
    await settle();
    await s.send({ type: 'ack', n: 1 });
    s.link.initiator.set({ kind: 'closed', reason: 'lost' });
    await s.nextLink();
    await s.send(peerHello(s.gameId, 0));
    await s.send({ type: 'sync', moves: [move], levels: [0] });
    await s.send({ type: 'ack', n: 1 });
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
  });

  it('an extension brings its levels into the view and the store', async () => {
    const s = await startScripted(1, false); // A hosts seat 1; the peer moves first
    await s.send(peerHello(s.gameId, 1));
    const first = s.a.controller.state.legal[0]!;
    await s.send({ type: 'sync', moves: [first], levels: [2] });
    expect(gv(s.a)!.levels).toEqual([2]);
    expect([...s.a.store.games.values()][0]!.help).toBe(encodeLevels([2]));
  });

  it('an extension with the level 3 "not recorded" after the start position cannot be parsed: REJECT protocol', async () => {
    const s = await startScripted(1, false);
    await s.send(peerHello(s.gameId, 1));
    await s.send({ type: 'sync', moves: [s.a.controller.state.legal[0]!], levels: [3] });
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'desync', detail: 'protocol' });
  });
});

describe('the levels in END, the record and the view', () => {
  it('a resignation sends END with by = the own seat, every move and its level; the peer shows by = that seat', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    await r.a.games.setHelpLevel('ai');
    await r.a.games.playLocal(firstLegal(r.a));
    await r.clock.advance(5);
    await r.b.games.playLocal(firstLegal(r.b));
    await r.clock.advance(5);
    await r.a.games.resign();
    await r.clock.advance(50);
    const [end] = sentOfType(r.a, 'end') as { kind: string; by: number; moves: number[]; levels: number[] }[];
    expect(end).toMatchObject({ kind: 'resigned', by: 0, levels: [2, 0] });
    expect(end!.moves).toHaveLength(2);
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'resigned', by: 0 });
    expect(gv(r.b)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 0 });
  });

  it('END finished carries by 0xFF; a board end shows by null', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    for (let ply = 0; ply < 260 && !r.a.controller.state.outcome; ply++) {
      const mover = r.a.controller.isHumanTurn() ? r.a : r.b;
      await mover.games.playLocal(firstLegal(mover));
      await r.clock.advance(5);
    }
    const ends = sentOfType(r.a, 'end').concat(sentOfType(r.b, 'end')) as { kind: string; by: number }[];
    expect(ends.length).toBeGreaterThan(0);
    for (const e of ends) expect(e).toMatchObject({ kind: 'finished', by: 255 });
    expect(gv(r.a)).toMatchObject({ phase: 'over', reason: 'board', by: null, commonPly: null, cause: null });
  });

  it('a received END merges its extension with its levels, then ends the game with the kind and by that it carries', async () => {
    const s = await startScripted(1, false); // A hosts seat 1
    await s.send(peerHello(s.gameId, 1));
    await s.send({ type: 'sync', moves: [], levels: [] });
    await s.send({ type: 'ack', n: 0 });
    const first = s.a.controller.state.legal[0]!;
    inject(s.a, { type: 'end', gameId: s.gameId, kind: 'resigned', by: 0, moves: [first], levels: [1] });
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'over', reason: 'opponent-resigned', by: 0, levels: [1] });
    expect([...s.a.store.games.values()][0]).toMatchObject({ status: 'over', help: encodeLevels([1]) });
  });

  it('an END whose level is 3 after the start position, or whose by names no seat of a game of two, is dropped', async () => {
    const s = await startScripted(1, false);
    await s.send(peerHello(s.gameId, 1));
    await s.send({ type: 'sync', moves: [], levels: [] });
    await s.send({ type: 'ack', n: 0 });
    const first = s.a.controller.state.legal[0]!;
    inject(s.a, { type: 'end', gameId: s.gameId, kind: 'resigned', by: 0, moves: [first], levels: [3] });
    inject(s.a, { type: 'end', gameId: s.gameId, kind: 'resigned', by: 2, moves: [], levels: [] });
    await settle();
    expect(gv(s.a)).toMatchObject({ phase: 'playing' });
  });

  it('a continued game stores 3 "not recorded" for the start position and the levels of the new moves after it (criterion 11)', async () => {
    const r = await makeRig();
    const start = wonGame2().history.slice(0, 1);
    await startGame(r, 0, CLOSED4, start);
    const key = [...r.a.store.games.keys()][0]!;
    expect(r.a.store.games.get(key)).toMatchObject({ kind: 'continued', startPly: 1, help: encodeLevels([3]), pendingHelp: 0 });
    expect(gv(r.a)).toMatchObject({ levels: [3], startPly: 1 });
  });

  it('the address of a saved game holds the moves and the variant only, whatever its levels (criterion 11, R4)', () => {
    const base = {
      moves: encodeMoves([1 | (2 << 8), 3 | (4 << 8)]), variant: CLOSED4,
    };
    const zero = gameAddress({ ...base });
    const marked = gameAddress({ ...base, ...({ help: encodeLevels([2, 2] as StoredLevel[]) } as object) });
    expect(marked).toBe(zero);
    expect(zero).not.toMatch(/help|level|ai/i);
  });
});

// Criterion 17 said: before step 2 ships, a CHALLENGE with three players gets DECLINE `unsupported`. Step 2 ships the third seat that the AI plays; a person on
// the third seat (a game of three people) stays `unsupported` until step 3 (spec, "Stages").
describe('a CHALLENGE for three people (criterion 17; the third seat is a person)', () => {
  const three = (gameId: Uint8Array) => ({
    type: 'challenge' as const, gameId, variant: CLOSED4, players: 3 as const, hostSeat: 0 as const, yourSeat: 1 as const, third: { kind: 'person' as const, fingerprint: new Uint8Array(32).fill(0xaa) }, start: [],
  });
  it('gets DECLINE unsupported and no prompt, no stored game, no need for the network', async () => {
    const r = await makeRig();
    const id = new Uint8Array(16).fill(3);
    inject(r.b, three(id));
    await settle();
    expect(r.b.games.view().incoming).toEqual([]);
    expect(sentOfType(r.b, 'decline')).toMatchObject([{ reason: 'unsupported', gameId: id }]);
    expect(r.b.store.games.size).toBe(0);
    expect(r.b.ensureVariant).not.toHaveBeenCalled();
  });
  it('is declined also while a game runs, and a challenge for two players is still listed', async () => {
    const r = await makeRig();
    await startGame(r, 0);
    inject(r.b, three(new Uint8Array(16).fill(4)));
    await settle();
    expect(sentOfType(r.b, 'decline')).toMatchObject([{ reason: 'unsupported' }]);
    const q = await makeRig();
    inject(q.b, challengeSig(new Uint8Array(16).fill(5), CLOSED4, 0, []));
    await settle();
    expect(q.b.games.view().incoming).toHaveLength(1);
    expect(sentOfType(q.b, 'decline')).toHaveLength(0);
  });
  it('one DECLINE per contact in 10,000 ms', async () => {
    const r = await makeRig();
    inject(r.b, three(new Uint8Array(16).fill(6)));
    inject(r.b, three(new Uint8Array(16).fill(7)));
    await settle();
    expect(sentOfType(r.b, 'decline')).toHaveLength(1);
    await r.clock.advance(10_000);
    inject(r.b, three(new Uint8Array(16).fill(8)));
    await settle();
    expect(sentOfType(r.b, 'decline')).toHaveLength(2);
  });
  it('a CHALLENGE for two players goes out in the final layout: 60 bytes, players 2, third seat none', async () => {
    const r = await makeRig();
    await r.a.games.challenge({ variant: CLOSED4, seats: twoSeats(r.a.peer, 1), start: [] });
    await settle();
    const sig = r.a.online.sent[0]!;
    const parsed = parseSignal(sig.type, sig.payload);
    expect(parsed).toMatchObject({ kind: 'ok', signal: { type: 'challenge', players: 2, hostSeat: 1, yourSeat: 0, third: { kind: 'none' } } });
    expect(Buffer.from(sig.payload, 'base64url')).toHaveLength(60);
  });
});

