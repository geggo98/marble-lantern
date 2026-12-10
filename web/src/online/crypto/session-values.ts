/**
 * Fresh 16-byte protocol values of the signalling layer: the session ID and the presence probe.
 *
 * Origin: spec 2026-12-06-online-crypto, "Session and probe values"; ADR 0006, "Randomness" (D14), table rows `sessionId`
 * ("each session (I)") and `probe` ("each presence ping").
 * Rationale: P4 and P5 take every protocol value from this module. Two names state the purpose at the call site, although both
 * bodies are `random(16)`. The array owns its buffer, so it survives structured clone and byte-wise comparison without a copy.
 * Limits: 16 random bytes make a repeat unlikely, not impossible (birthday bound about 2^64 values). The functions keep no
 * state and cannot check that a caller draws a new value for each session. They have no `Derand` form: tests pass fixed
 * values as `SignalMessage.sessionId` or `SessionParams.sessionId`.
 */
import type { Bytes } from './bytes.ts';
import { random } from './random.ts';

/** A new 16-byte `sessionId`; the initiator draws it once per session. */
export function newSessionId(): Bytes {
  return random(16);
}

/** A new 16-byte `probe`; drawn once per presence ping. */
export function newProbe(): Bytes {
  return random(16);
}

/** A new 16-byte game ID; the host draws one per challenge (spec 2026-12-10-online-game, Pre-1; ADR 0006, "Randomness"). */
export function newGameId(): Bytes {
  return random(16);
}

/** A new 16-byte channel ID; a P5 instance draws one per contact (spec 2026-12-10-online-game, Pre-1; ADR 0006, "Randomness"). */
export function newChannelId(): Bytes {
  return random(16);
}
