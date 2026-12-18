/**
 * The help levels of a game that the player opened from the list of finished games: held in module memory, keyed by the game address, for the dialog "Continue this game?" (state 12.8, criterion 49).
 *
 * Origin: UI spec, "The help levels of an opened game", rules 1 to 5: the address holds moves and variant only (owner decision R4), so the levels and the name of the co-player travel in memory; `ContinueOnline` reads them
 * with the address of the page.
 * Rationale: the levels are data of the device, and the address must not carry them. One module in the local tier joins "Open" (which writes) and the slot of the dialog (which reads), and it writes nothing to any storage.
 * Limits: at most one entry; a reload, a new tab or a link pasted from elsewhere finds none, and the dialog then shows no AI marks, as for any game link. Two saved games with the same moves have the same address; the entry of the
 * last "Open" wins.
 */
import type { SeatChoice, StoredLevel } from '../game/types.ts';

export interface OpenedGame {
  /** The game address that `gameAddress(record)` returned: `#g=v1.<moves>` with the variant fields. */
  address: string;
  /** One level per move of the game (0 none, 1 targets, 2 ai, 3 "not recorded"). */
  levels: readonly StoredLevel[];
  /** The label of the co-player, for the line "From your game with …". */
  sourceName: string;
  /** The seats of the game that the position comes from, after a desync or a take-back of a game of three (the AI where the link failed): they start the seat lists of the next challenge. */
  seats?: readonly SeatChoice[];
}

let current: OpenedGame | null = null;

/** Replaces the entry; "Open" of the list calls it before it goes to the address. The list is copied. */
export function rememberOpenedGame(entry: OpenedGame): void {
  current = { address: entry.address, levels: [...entry.levels], sourceName: entry.sourceName, ...(entry.seats ? { seats: [...entry.seats] } : {}) };
}

/** The entry when `address` is its address, else `null`. */
export function openedGame(address: string): OpenedGame | null {
  return current !== null && current.address === address ? current : null;
}

/** Drops the entry (the desync card replaces it; tests clear it). */
export function forgetOpenedGame(): void {
  current = null;
}
