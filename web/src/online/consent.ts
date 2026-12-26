/**
 * The consent rule of the online mode (spec "Interface contract between P2 and P4", "Consent rule").
 *
 * Origin: ADR 0007, "Consent record and versioning". P6 adds the hash of the consent texts and the dates.
 * Rationale: one pure function decides whether the app may open any network connection.
 * Limits: the function checks the stored record, not the user's intent at this moment.
 */
import type { ConsentRecord, OnlineSettings } from './contract.ts';

export const CONSENT_VERSION = 1; // whole number; raised by a material change (ADR 0007)
export const TEXT_REVISION = 0; // whole number per consent version
/** The date of the last change of the consent text (the [date] of layer 1; the version line reads "Text version [n].[r] of [date]"). */
export const TEXT_REVISION_DATE = '2026-12-26';
/** The date of the last check of Cloudflare's entry in the Data Privacy Framework list (the [date] of W-DETAILS, "Where"; the [DPF date] of layer 3). The owner updates it after each check. */
export const DPF_CHECKED_DATE = '2026-12-26';
/** SHA-256 of the consent text: see `testing/consent-digest.ts` and `consent.hash.test.ts`. */
export const CONSENT_TEXT_HASH = '359400e3b09f1c1ff3f9358f8b25d5561d4558d236df97af30dda6744fc6bef4';

export function isCurrentConsent(record: ConsentRecord | null, settings: OnlineSettings | null): boolean {
  return settings !== null && settings.onlineMode === true && record !== null && record.withdrawnAt === null && record.consentVersion === CONSENT_VERSION;
}

/** Constant message, no cause: nothing in it can leak. */
export class ConsentRequiredError extends Error {
  constructor() {
    super('online mode needs current consent');
  }
}
Object.defineProperty(ConsentRequiredError.prototype, 'name', { value: 'ConsentRequiredError', enumerable: false, writable: true, configurable: true });
