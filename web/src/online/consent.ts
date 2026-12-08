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
