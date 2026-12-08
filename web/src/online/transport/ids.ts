/**
 * Random 16-byte values of the transport: presence probes.
 *
 * Origin: spec 2026-12-08-online-transport, "Status", precondition Pre-1, and spec 2026-12-06-online-crypto, "Session and
 * probe values": the crypto module owns `newProbe()` and `newSessionId()`.
 * Rationale: ADR 0006, "Randomness" (D14), wants every protocol value from the crypto module; this file only re-exports it.
 * Limits: no random source of its own, so the transport static check needs no exception here beyond its path.
 */
export { newProbe } from '../crypto/index.ts';
