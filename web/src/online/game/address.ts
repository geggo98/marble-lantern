/**
 * The address of a saved game: `#g=v1.<moves>` with the variant fields, nothing else.
 *
 * Origin: the game spec, "Retention of saved games", "The link of a saved game" (moves and variant only; owner decision R4); UI spec, gap G11: the function moved out of `index.ts`, which imports
 * `runner.ts` (the network tier), so that the finished games, which belong to the local tier, can build the link of a game without that import. `index.ts` re-exports it, so the callers stay as they are.
 * Rationale: "Copy link" and "Open" of a finished game work offline; the module's run-time imports are `web/src/app/game-url.ts` and `web/src/game/variant.ts` and nothing of the network tier (criterion 48).
 * Limits: a record with more moves than its variant allows throws a `RangeError` from `decodeMoves`; the store keeps only valid records.
 */
import { decodeMoves, formatOnlineFragment } from '../../app/game-url';
import { withCamps, withRows } from '../../game/variant';
import type { OnlineGameRecord } from './types.ts';

export function gameAddress(record: Pick<OnlineGameRecord, 'moves' | 'variant'> & { players?: 2 | 3 }): string {
  const { jump, rows, camps } = record.variant;
  const players = record.players ?? 2;
  const limit = players === 3 ? (rows === 5 ? 375 : 300) : rows === 5 ? 250 : 200;
  return formatOnlineFragment({ moves: decodeMoves(record.moves, limit), variant: withCamps(withRows({ jump, players }, rows), camps) });
}
