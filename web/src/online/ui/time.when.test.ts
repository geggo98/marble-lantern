// The "until" times of the lobby, the invite and the code comparison: "Invite open until tomorrow, 14:30", "Compare codes before Friday, 09:10" (UI spec, flows 4 to 6; gallery `pending_section()`,
// `invite_open()`, `sas_screen()`), and "Added on 3 Dec 2026" (state 4.4).
// Oracle: the gallery's own words: a time on the next day reads "tomorrow, 14:30" (German "morgen, 14:30"); a time two days away reads with the weekday, "Friday, 09:10"
// (German "Freitag, 09:10"); times in the local time zone in the format of the language (UI spec, "Texts and languages", rule 6). 2026-12-16 is a Wednesday, so 2026-12-18 is the Friday.
// The gallery draws no other distance; where a time is today, or more than six days away, the rule is this module's and its tests say "characterised, not derived".
import { describe, expect, it } from 'vitest';
import { formatDate, formatWhen } from './time';

const NOW = Date.UTC(2026, 11, 16, 10, 0); // Wednesday 2026-12-16 10:00 UTC
const at = (d: number, h: number, m: number): number => Date.UTC(2026, 11, d, h, m);

describe('formatWhen', () => {
  it('tomorrow: "tomorrow, 14:30" and "morgen, 14:30"', () => {
    expect(formatWhen(at(17, 14, 30), NOW, 'en', 'UTC')).toBe('tomorrow, 14:30');
    expect(formatWhen(at(17, 14, 30), NOW, 'de', 'UTC')).toBe('morgen, 14:30');
  });
  it('two days away: the weekday, "Friday, 09:10" and "Freitag, 09:10"', () => {
    expect(formatWhen(at(18, 9, 10), NOW, 'en', 'UTC')).toBe('Friday, 09:10');
    expect(formatWhen(at(18, 9, 10), NOW, 'de', 'UTC')).toBe('Freitag, 09:10');
  });
  it('the day is the day of the time zone, not of UTC: 23:30 UTC on the 16th is the 17th in Berlin (UTC+1)', () => {
    expect(formatWhen(at(16, 23, 30), NOW, 'en', 'Europe/Berlin')).toBe('tomorrow, 00:30');
    expect(formatWhen(at(16, 23, 30), NOW, 'en', 'UTC')).toBe('today, 23:30');
  });
  // characterised, not derived: the gallery draws neither today nor a date; these pins keep the rule of this module
  it('characterised, not derived: the same day reads "today, 18:00" / "heute, 18:00"', () => {
    expect(formatWhen(at(16, 18, 0), NOW, 'en', 'UTC')).toBe('today, 18:00');
    expect(formatWhen(at(16, 18, 0), NOW, 'de', 'UTC')).toBe('heute, 18:00');
  });
  it('characterised, not derived: six days away still names the weekday, seven days away names the date', () => {
    expect(formatWhen(at(22, 9, 10), NOW, 'en', 'UTC')).toBe('Tuesday, 09:10');
    const seven = formatWhen(at(23, 9, 10), NOW, 'en', 'UTC');
    expect(seven).toContain('23');
    expect(seven).toContain('09:10');
    expect(seven).not.toContain('Wednesday');
  });
});

describe('formatDate', () => {
  // "Added on 3 Dec 2026" / "03.12.2026": the format of the language, the day of the time zone
  it('writes the date in the medium format of the language', () => {
    expect(formatDate(at(3, 12, 0), 'en', 'UTC')).toBe('Dec 3, 2026');
    expect(formatDate(at(3, 12, 0), 'de', 'UTC')).toBe('03.12.2026');
  });
});
