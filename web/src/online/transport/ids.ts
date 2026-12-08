/**
 * Random 16-byte values of the transport: presence probes.
 *
 * Origin: spec "Status", precondition Pre-1: the crypto module is to export `newSessionId()` and `newProbe()`. On 2026-12-08 it
 * does not (`grep -rn newProbe web/src/online/crypto` finds nothing), and this task may not change the crypto module.
 * Rationale: until Pre-1 is built, this file draws the probe from `crypto.getRandomValues`, the same source that the crypto
 * module's `random` uses. Replace the body by `export { newProbe } from '../crypto/index.ts'` when Pre-1 lands.
 * Limits: this is a deviation from ADR 0006, "Randomness" (D14), which wants every protocol value from the crypto module.
 */
export function newProbe(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(16));
}
