/**
 * Times of the online screens.
 *
 * Origin: UI spec, "Texts and languages", rule 6 (times in the local time zone, in the format of the active language, "01:00"), and ADR 0007, W-ENDED "relay limit" and
 * W-RELAY-BUSY (the local time at which the limits restart). The daily limits of the relay restart at 00:00 UTC (ADR 0007, "Controls", "Hide my IP address ...").
 * Limits: for the limit of a room or a pair (gap G4 of the spec) no field gives the restart time; the next midnight UTC is the latest time at which every daily counter has restarted.
 */
const DAY_MS = 86_400_000;

/** The 00:00 UTC that follows `now` (also when `now` is exactly a midnight). */
export function nextUtcMidnight(now: number): number {
  return (Math.floor(now / DAY_MS) + 1) * DAY_MS;
}

/** `HH:MM` of an instant in a time zone (default: the zone of the device), 24 hours, in the format of the language. */
export function formatLocalTime(ms: number, language: 'en' | 'de', timeZone?: string): string {
  return new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) }).format(new Date(ms));
}

const DAY_NAMES_AWAY = 6; // characterised, not derived: up to six days away the weekday is unique; further away the date stands

/** The calendar day of an instant in a time zone, as a day number (days since 1970-01-01 of that zone's calendar). */
export function dayNumber(ms: number, timeZone: string | undefined): number {
  const parts = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...(timeZone ? { timeZone } : {}) }).formatToParts(new Date(ms));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  return Math.floor(Date.UTC(get('year'), get('month') - 1, get('day')) / DAY_MS);
}

/**
 * A moment as the lobby, the invite and the code comparison name it: "tomorrow, 14:30", "Friday, 09:10", in the language of the app and the time zone of the device.
 * Origin: the gallery (`flows_a.py` `pending_section()`, `invite_open()`: "tomorrow, 14:30"; `flows_b.py` `sas_screen()`: "Friday, 09:10") and UI spec, "Texts and languages", rule 6.
 * Limits: today, and a day more than six days away, are not drawn in the gallery; "today, 18:00" and "Dec 23, 2026, 09:10" are this module's rule.
 */
export function formatWhen(ms: number, now: number, language: 'en' | 'de', timeZone?: string): string {
  const away = dayNumber(ms, timeZone) - dayNumber(now, timeZone);
  const time = formatLocalTime(ms, language, timeZone);
  const zone = timeZone ? { timeZone } : {};
  if (away === 0 || away === 1) return `${new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(away, 'day')}, ${time}`;
  if (away > 1 && away <= DAY_NAMES_AWAY) return `${new Intl.DateTimeFormat(language, { weekday: 'long', ...zone }).format(new Date(ms))}, ${time}`;
  return `${formatDate(ms, language, timeZone)}, ${time}`;
}

/** A date in the medium format of the language and the day of the time zone ("Dec 3, 2026", "03.12.2026"). */
export function formatDate(ms: number, language: 'en' | 'de', timeZone?: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium', ...(timeZone ? { timeZone } : {}) }).format(new Date(ms));
}
