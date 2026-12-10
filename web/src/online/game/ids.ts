/**
 * The random values of P5: game IDs, channel IDs and session IDs.
 *
 * Origin: docs/plans/2026-12-10-online-game.spec.md, "Constraints" (every random value comes from the crypto module) and Pre-1.
 * Rationale: P5 takes a source as a parameter, so that a test fixes the values and production passes the crypto module's.
 * Limits: Pre-1 is open: `newGameId()` and `newChannelId()` do not exist in `web/src/online/crypto/` yet. Until they do, the default
 * draws both values with `random(16)`, the function behind `newSessionId()`; replace the two lines when Pre-1 lands.
 */
import { newSessionId } from '../crypto/index.ts';
import { random } from '../crypto/random.ts';
import type { Bytes } from './types.ts';

export interface Ids {
  newGameId(): Bytes;
  newChannelId(): Bytes;
  newSessionId(): Bytes;
}

export const defaultIds: Ids = {
  newGameId: () => random(16), // TODO(Pre-1): newGameId() of the crypto module
  newChannelId: () => random(16), // TODO(Pre-1): newChannelId() of the crypto module
  newSessionId,
};
