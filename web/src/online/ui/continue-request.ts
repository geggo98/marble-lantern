/**
 * A position that the player wants to continue in a challenge: the dialog "Continue this game?" hands it to the lobby, which shows the banner "Continue from ply [k] with a contact" and starts a continued challenge.
 *
 * Origin: UI spec, flow 11 (states 11.7 to 11.9: "Challenge a contact" opens the lobby with a banner; "Challenge" on a contact opens the continued challenge of 7.25 with the start position); the game spec, "Continuing a position"
 * ("in a tab that is offline, the contact list there offers Go online first").
 * Rationale: no address holds a contact or a position of a pending challenge (criterion 78), so the request waits in module memory of the local tier until the lobby takes it. One request at a time; the newest wins.
 * Limits: memory only; a reload drops it, and the lobby then shows no banner.
 */
import type { Variant } from '../../game/variant';
import type { SeatChoice } from '../game/types.ts';

export interface ContinueRequest {
  /** The first k moves of the position, k = the ply that the step control showed. */
  moves: readonly number[];
  variant: Variant;
  /** The seats that the challenge starts on (a restart of a game of three); the dialog checks that they fit. */
  seats?: readonly SeatChoice[];
}

let pending: ContinueRequest | null = null;
const listeners = new Set<() => void>();

export function requestContinue(request: ContinueRequest): void {
  pending = { moves: [...request.moves], variant: request.variant, ...(request.seats ? { seats: [...request.seats] } : {}) };
  for (const l of [...listeners]) l();
}
/** The request that waits, or `null`; it stays until `clearContinue()`. The same object between two changes (for `useSyncExternalStore`). */
export const peekContinue = (): ContinueRequest | null => pending;
export function clearContinue(): void {
  if (pending === null) return;
  pending = null;
  for (const l of [...listeners]) l();
}
export function onContinue(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
