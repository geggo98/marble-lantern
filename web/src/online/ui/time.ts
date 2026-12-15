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
