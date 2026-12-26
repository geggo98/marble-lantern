// The values that the app fills into the square brackets of the consent texts (ADR 0007, "Consent record and versioning"; UI spec, "Texts and languages", rules 6 and 10).
// Oracle: ADR 0007: "The app shows these values in the square brackets of W-CONSENT, W-DETAILS and layer 3": [n].[r] is consent version and text revision, [date] in layer 1 is the date of the
// text revision, [date] in W-DETAILS ("Where") and [DPF date] in layer 3 are the date of the last check of Cloudflare's listing; dates through Intl.DateTimeFormat of the active language.
import { describe, expect, it, vi } from 'vitest';
import { CONSENT_VERSION, DPF_CHECKED_DATE, TEXT_REVISION, TEXT_REVISION_DATE } from '../consent.ts';
import { fillConstants, formatDay } from './fill';

// Two different days, set here: the real dates can fall on one day (since 2026-12-26 they do), and then a text that takes the wrong date would look right.
vi.mock('../consent.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('../consent.ts')>()), TEXT_REVISION_DATE: '2026-12-15', DPF_CHECKED_DATE: '2026-12-06' }));

describe('formatDay', () => {
  it('writes a calendar day in the format of the language, whatever the time zone of the test machine', () => {
    expect(formatDay('2026-12-15', 'en')).toBe(new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date('2026-12-15T00:00:00Z')));
    expect(formatDay('2026-12-15', 'en')).toBe('Dec 15, 2026');
    expect(formatDay('2026-12-15', 'de')).toBe('15.12.2026');
  });
  it('does not shift the day in a time zone west of Greenwich either', () => {
    const before = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles'; // midnight UTC is the evening of the day before there
    try {
      expect(formatDay('2026-12-15', 'en')).toBe('Dec 15, 2026');
      expect(formatDay('2026-12-15', 'de')).toBe('15.12.2026');
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
  it('does not shift the day: a day at the edge of a month stays that day', () => {
    expect(formatDay('2026-12-01', 'de')).toBe('01.12.2026');
    expect(formatDay('2026-12-31', 'en')).toBe('Dec 31, 2026');
  });
});

describe('fillConstants', () => {
  it('fills [n].[r] with the consent version and the text revision', () => {
    expect(fillConstants('Text version [n].[r]', 'en')).toBe(`Text version ${CONSENT_VERSION}.${TEXT_REVISION}`);
  });
  it('fills [date] with the date of the text revision in layer 1 and with the date of the DPF check where the text says so', () => {
    expect(fillConstants('of [date]', 'en')).toBe(`of ${formatDay(TEXT_REVISION_DATE, 'en')}`);
    expect(fillConstants('checked on [date]', 'de', 'dpf')).toBe(`checked on ${formatDay(DPF_CHECKED_DATE, 'de')}`);
    expect(formatDay(TEXT_REVISION_DATE, 'en')).not.toBe(formatDay(DPF_CHECKED_DATE, 'en'));
  });
  it('fills [DPF date] with the date of the DPF check, whatever the kind', () => {
    expect(fillConstants('(checked on [DPF date])', 'en')).toBe(`(checked on ${formatDay(DPF_CHECKED_DATE, 'en')})`);
  });
  it('leaves other square brackets and every angle-bracket placeholder as they stand', () => {
    expect(fillConstants('[link] and <operator name> and [name]', 'en')).toBe('[link] and <operator name> and [name]');
  });
  it('leaves no square bracket of the three values behind in the real texts of layer 1', async () => {
    const en = (await import('../i18n/en.json')).default as Record<string, string>;
    const filled = fillConstants(en['online.consent.layer1.operator']!, 'en');
    expect(filled).not.toMatch(/\[(n|r|date)\]/);
    expect(filled).toContain('Text version 1.0 of Dec 15, 2026');
  });
});
