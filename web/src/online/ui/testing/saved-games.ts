// Not shipped: saved games for the tests of the finished-games page. The records are valid for the store (`validGame`), so that the real store, on a fake IndexedDB, reads them back.
import { encodeMoves } from '../../../app/game-url';
import { optIn } from '../../contacts/store.ts';
import { b64url } from '../../contacts/records.ts';
import { contactOf, rawPut } from '../../contacts/testing.ts';
import { encodeLevels } from '../../game/levels.ts';
import type { OnlineGameRecord, StoredLevel } from '../../game/types.ts';
import { makeMove } from '../../../engines/engine';

export const gameId = (n: number): string => b64url(Uint8Array.from({ length: 16 }, (_, i) => (i === 15 ? n & 255 : i === 14 ? n >> 8 : 7)));
/** Four moves that the codec accepts; the page never replays them except to find a winner. */
export const MOVES4 = [makeMove(1, 2), makeMove(120, 0), makeMove(3, 4), makeMove(5, 6)];

/** A finished game with a contact named `label`, resigned by the contact, ended at `endAt`. */
export function savedRecord(n: number, endAt: number, over: Partial<OnlineGameRecord> = {}, label = 'Grandma', contactN = 1): OnlineGameRecord {
  const moves = over.moves ?? encodeMoves(MOVES4.slice(0, 2));
  const count = moves === '' ? 0 : (over.moves ? MOVES4.length : 2);
  const startPly = over.startPly ?? 0;
  const help = encodeLevels(Array.from({ length: count }, (_, i): StoredLevel => (i < startPly ? 3 : 0)));
  const id = contactOf(contactN).id;
  return {
    id: gameId(n), role: 'host', players: 2, hostSeat: 0, seats: [{ kind: 'local' }, { kind: 'contact', contactId: id, label }], contactIds: [id], variant: { jump: 'adjacent', rows: 4, camps: 'closed' },
    kind: 'new', startPly: 0, moves, help, pendingHelp: 0, status: 'over', end: { reason: 'opponent-resigned', at: endAt }, createdAt: endAt - 1000, updatedAt: endAt, ...over,
  };
}

/** Creates the database through the consent (as a player who turned the mode on) and plants the records. */
export async function seed(records: readonly OnlineGameRecord[]): Promise<void> {
  await optIn('en');
  for (const r of records) await rawPut('games', r);
}
