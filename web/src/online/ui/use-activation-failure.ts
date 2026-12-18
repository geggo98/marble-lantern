/**
 * The failure of the last activation click as React state: the strips and the notice of "Continue this game?" show it in place of the offline line.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "States the gallery does not draw", rows "a failed Go online" and "a shared origin"; open questions 22 and 23 (owner's answers of 2026-12-18).
 * Rationale: the reason lives in `load-network.ts`, beside `goOnline()` that sets and clears it; this hook only subscribes, so every call site shows the same line without passing it around.
 * Limits: the failure is in memory; a page load starts without one (owner decision D8).
 */
import { useSyncExternalStore } from 'react';
import type { ActivationFailure } from '../gate.ts';
import { activationFailure, onActivationFailure } from './load-network';

export function useActivationFailure(): ActivationFailure | null {
  return useSyncExternalStore(onActivationFailure, activationFailure, () => null);
}
