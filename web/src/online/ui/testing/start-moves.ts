// Not shipped: input data of the tests of the challenge screens. The moves of a start position: each ply moves the first piece of the seat on turn to the first empty cell. The preview of a start
// position only replays moves (it never judges them: the engine does that before a challenge goes out or comes in), so the tests need moves that the replay accepts, not legal ones.
import { makeMove } from '../../../engines/engine';
import { applyMove, initialOwners } from '../../../game/board-state';
import type { OnlineVariant } from '../../game/types.ts';

export function startMoves(n: number, variant: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' }, players: 2 | 3 = 2): number[] {
  const owner = initialOwners({ jump: variant.jump, players, rows: variant.rows, camps: variant.camps });
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(makeMove(owner.findIndex((o) => o === i % players), owner.findIndex((o) => o === -1)));
    applyMove(owner, out[i]!);
  }
  return out;
}
