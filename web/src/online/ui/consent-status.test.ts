// Which consent screen a stored state asks for (ADR 0007, rows S1, S4 and "Consent record and versioning"; UI spec criteria 2 and 6).
// Oracle: ADR 0007: "If the setting is on but no record exists, or the record holds a consent version higher than the current one (after a rollback of the app), the app sets the setting to off and
// connects nothing; the next user action shows layer 1"; row S4: "online mode on, stored consent version lower than the current one: W-CHANGE"; row S1: "the stored setting is off or absent".
import { describe, expect, it } from 'vitest';
import { CONSENT_VERSION } from '../consent.ts';
import type { ConsentRecord, OnlineSettings } from '../contract.ts';
import { consentStatusOf } from './consent-status';

const record = (over: Partial<ConsentRecord> = {}): ConsentRecord => ({ consentVersion: CONSENT_VERSION, textRevision: 0, language: 'en', acceptedAt: 1, withdrawnAt: null, ...over });
const settings = (onlineMode: boolean): OnlineSettings => ({ onlineMode, hideIp: false, lobbyOnly: false, relayNoticeShown: false });

describe('consentStatusOf', () => {
  it('without a database nothing was ever stored: "none" (layer 1)', () => {
    expect(consentStatusOf(null)).toBe('none');
  });
  it('the mode is off (never on, turned off, record withdrawn): "off" (layer 1 again)', () => {
    expect(consentStatusOf({ record: null, settings: settings(false) })).toBe('off');
    expect(consentStatusOf({ record: record({ withdrawnAt: 5 }), settings: settings(false) })).toBe('off');
    expect(consentStatusOf({ record: record(), settings: null })).toBe('off');
    expect(consentStatusOf({ record: record(), settings: settings(false) })).toBe('off'); // the mode off wins over a record of the current version
  });
  it('the mode is on with the current version: "current"', () => {
    expect(consentStatusOf({ record: record(), settings: settings(true) })).toBe('current');
  });
  it('the mode is on with a lower version: "change" (W-CHANGE); with the version one below, and with 0', () => {
    expect(consentStatusOf({ record: record({ consentVersion: CONSENT_VERSION - 1 }), settings: settings(true) })).toBe('change');
  });
  it('the mode is on with a higher version or without a record: "off" (the store repairs it; layer 1)', () => {
    expect(consentStatusOf({ record: record({ consentVersion: CONSENT_VERSION + 1 }), settings: settings(true) })).toBe('off');
    expect(consentStatusOf({ record: null, settings: settings(true) })).toBe('off');
  });
  it('the mode is on but the record says withdrawn: an inconsistent state is "off"', () => {
    expect(consentStatusOf({ record: record({ withdrawnAt: 9 }), settings: settings(true) })).toBe('off');
  });
});
