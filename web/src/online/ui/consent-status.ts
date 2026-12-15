/**
 * Which consent screen the stored state asks for.
 *
 * Origin: ADR 0007, rows S1 (the setting is off or absent: layer 1), S4 (the setting is on and the stored consent version is lower than the current one: W-CHANGE) and "Consent record and
 * versioning" (a setting that is on without a record, or with a version higher than the current one, is set to off by the store; the next user action shows layer 1). UI spec, criteria 2 and 6.
 * Limits: it reads a stored state; it never decides that the app may connect (`isCurrentConsent` of `consent.ts` does that, in the gate).
 */
import { CONSENT_VERSION } from '../consent.ts';
import type { ConsentRecord, OnlineSettings } from '../contract.ts';

/** `none`: nothing stored; `off`: the mode is off (layer 1 again); `current`: on with the current text; `change`: on with an older text (W-CHANGE, "paused"). */
export type ConsentStatus = 'none' | 'off' | 'current' | 'change';

export function consentStatusOf(meta: { record: ConsentRecord | null; settings: OnlineSettings | null } | null): ConsentStatus {
  if (meta === null) return 'none';
  const { record, settings } = meta;
  if (settings === null || !settings.onlineMode) return 'off';
  if (record === null || record.withdrawnAt !== null || record.consentVersion > CONSENT_VERSION) return 'off';
  return record.consentVersion < CONSENT_VERSION ? 'change' : 'current';
}
