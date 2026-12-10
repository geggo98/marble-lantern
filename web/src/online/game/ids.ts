/**
 * The random values of P5: game IDs, channel IDs and session IDs.
 *
 * Origin: docs/plans/2026-12-10-online-game.spec.md, "Constraints" (every random value comes from the crypto module) and Pre-1.
 * Rationale: P5 takes a source as a parameter, so that a test fixes the values and production passes the crypto module's.
 * Limits: none beyond those of the crypto module (16 random bytes make a repeat unlikely, not impossible).
 */
import { newChannelId, newGameId, newSessionId } from '../crypto/index.ts';
import type { Bytes } from './types.ts';

export interface Ids {
  newGameId(): Bytes;
  newChannelId(): Bytes;
  newSessionId(): Bytes;
}

export const defaultIds: Ids = {
  newGameId,
  newChannelId,
  newSessionId,
};
