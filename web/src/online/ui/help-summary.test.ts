// The help summary of a finished game (help spec, "What each side shows": "The result card and a saved game show, for each person, how many of their moves had AI help"; draft text
// "[name]: AI help in [m] of [n] moves"; criterion 43). Oracle: the level codes of the help spec (0 none, 1 targets, 2 ai, 3 "not recorded" for a move of a start position) and the rule that seat s makes
// ply i when i mod players = s. Contribution: kills a count that includes the start position, one that gives a move to the wrong seat, and a level other than 2 counted as AI help.
import { describe, expect, it } from 'vitest';
import { helpSummary } from './help-summary';

describe('helpSummary', () => {
  it('counts the moves with the level ai of each seat of two and the moves each made', () => {
    // plies 0..5: seat 0 makes 0, 2, 4; seat 1 makes 1, 3, 5
    expect(helpSummary([2, 0, 2, 1, 0, 2], 2)).toEqual([
      { seat: 0, ai: 2, moves: 3 },
      { seat: 1, ai: 1, moves: 3 },
    ]);
  });
  it('leaves out the moves of the start position (level 3) from both numbers', () => {
    // a continued game from ply 3: plies 0..2 are the start position; seat 1 makes ply 3, seat 0 ply 4
    expect(helpSummary([3, 3, 3, 2, 0], 2)).toEqual([
      { seat: 0, ai: 0, moves: 1 },
      { seat: 1, ai: 1, moves: 1 },
    ]);
  });
  it('counts only the level 2: targets and none are no AI help', () => {
    expect(helpSummary([1, 1, 0, 0], 2)).toEqual([
      { seat: 0, ai: 0, moves: 2 },
      { seat: 1, ai: 0, moves: 2 },
    ]);
  });
  it('gives every seat an entry, also one that made no move, and an empty game has zeros', () => {
    expect(helpSummary([], 2)).toEqual([
      { seat: 0, ai: 0, moves: 0 },
      { seat: 1, ai: 0, moves: 0 },
    ]);
    expect(helpSummary([2], 2)).toEqual([
      { seat: 0, ai: 1, moves: 1 },
      { seat: 1, ai: 0, moves: 0 },
    ]);
  });
  it('a game of three has three seats', () => {
    expect(helpSummary([2, 0, 0, 2], 3).map((s) => [s.seat, s.ai, s.moves])).toEqual([[0, 2, 2], [1, 0, 1], [2, 0, 1]]);
  });
});
