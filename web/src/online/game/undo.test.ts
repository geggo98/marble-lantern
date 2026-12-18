/**
 * The take-back point of an online game (help spec docs/plans/2026-12-14-online-help-and-three-players.spec.md, Part G, "What the side that takes back does").
 *
 * Oracle: "It takes back the last move of the local seat and every move after it", k is "the ply of that side's last own move"; the move at ply i belongs to seat i mod players
 * (P5 spec, "Terms": seat 0 moves first); Undo is enabled "while this side's history holds a move of the local seat at or after the start ply" (criterion 52).
 * Contribution: `undoPoint` of undo.ts.
 */
import { describe, expect, it } from 'vitest';
import { undoPoint } from './undo.ts';

describe('undoPoint: the ply of the last own move at or after the start ply, or null', () => {
  it.each([
    // [players, localSeat, startPly, length, expected k]
    [2, 0, 0, 3, 2], // A moved at ply 0 and ply 2: the last own move is ply 2, the position after the take-back has 2 moves
    [2, 1, 0, 3, 1], // B moved at ply 1
    [2, 0, 0, 1, 0], // the only own move is the first one: k = 0
    [2, 1, 0, 2, 1],
    [3, 2, 0, 5, 2], // seat 2 moves at plies 2, 5, 8 ...: with 5 moves played, ply 2 is the last
    [3, 2, 0, 6, 5],
    [3, 1, 0, 5, 4],
    [3, 0, 0, 6, 3],
  ])('%i players, seat %i, start %i, %i moves: k = %i', (players, localSeat, startPly, length, k) => {
    expect(undoPoint({ players: players as 2 | 3, localSeat: localSeat as 0 | 1 | 2, startPly, length })).toBe(k);
  });

  it('no own move yet: null', () => {
    expect(undoPoint({ players: 2, localSeat: 1, startPly: 0, length: 1 })).toBeNull(); // only ply 0, which seat 0 played
    expect(undoPoint({ players: 2, localSeat: 0, startPly: 0, length: 0 })).toBeNull();
    expect(undoPoint({ players: 3, localSeat: 2, startPly: 0, length: 2 })).toBeNull();
  });

  it('a continued game: the moves of the start position are nobody\'s to take back (ON point: ply = startPly counts; one below does not)', () => {
    expect(undoPoint({ players: 2, localSeat: 1, startPly: 1, length: 2 })).toBe(1); // ply 1 = startPly is an own move
    expect(undoPoint({ players: 2, localSeat: 0, startPly: 1, length: 2 })).toBeNull(); // ply 0 is below startPly; ply 2 does not exist yet
    expect(undoPoint({ players: 2, localSeat: 0, startPly: 3, length: 3 })).toBeNull(); // the start position is the whole history
    expect(undoPoint({ players: 2, localSeat: 1, startPly: 2, length: 3 })).toBeNull(); // ply 1 is below startPly, ply 3 does not exist
    expect(undoPoint({ players: 2, localSeat: 1, startPly: 2, length: 4 })).toBe(3);
  });
});
