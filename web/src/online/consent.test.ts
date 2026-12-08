/**
 * isCurrentConsent and ConsentRequiredError. Expected values: the consent rule of the P4 spec, "Interface contract between P2 and P4",
 * "Consent rule": true exactly when onlineMode is true, a record exists, withdrawnAt is null and the version equals CONSENT_VERSION.
 * Coverage contribution: every condition of isCurrentConsent, each flipped alone from an all-true base.
 */
import { describe, expect, it } from 'vitest';
import { CONSENT_VERSION, ConsentRequiredError, TEXT_REVISION, isCurrentConsent } from './consent.ts';
import type { ConsentRecord, OnlineSettings } from './contract.ts';

const record: ConsentRecord = { consentVersion: CONSENT_VERSION, textRevision: TEXT_REVISION, language: 'en', acceptedAt: 1, withdrawnAt: null };
const settings: OnlineSettings = { onlineMode: true, hideIp: false, lobbyOnly: false, relayNoticeShown: false };

describe('consent rule', () => {
  it('constants of the spec', () => {
    expect(CONSENT_VERSION).toBe(1);
    expect(TEXT_REVISION).toBe(0);
  });
  it('is current when all four conditions hold', () => expect(isCurrentConsent(record, settings)).toBe(true));
  it('is not current without settings', () => expect(isCurrentConsent(record, null)).toBe(false));
  it('is not current without a record', () => expect(isCurrentConsent(null, settings)).toBe(false));
  it('is not current when the mode is off', () => expect(isCurrentConsent(record, { ...settings, onlineMode: false })).toBe(false));
  it('is not current after withdrawal', () => expect(isCurrentConsent({ ...record, withdrawnAt: 5 }, settings)).toBe(false));
  it.each([CONSENT_VERSION - 1, CONSENT_VERSION + 1])('is not current for consent version %i', (v) => {
    expect(isCurrentConsent({ ...record, consentVersion: v }, settings)).toBe(false);
  });
  it('the text revision does not matter', () => expect(isCurrentConsent({ ...record, textRevision: 7 }, settings)).toBe(true));
});

describe('ConsentRequiredError', () => {
  it('has a constant message and no cause', () => {
    const e = new ConsentRequiredError();
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('ConsentRequiredError');
    expect(e.message).toBe('online mode needs current consent');
    expect('cause' in e).toBe(false);
  });
});
