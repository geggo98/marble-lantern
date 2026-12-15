/**
 * The values of the square brackets in the consent texts: the app fills them from the constants of `consent.ts`.
 *
 * Origin: ADR 0007, "Consent record and versioning" (the app shows consent version, text revision, the date of the text revision and the date of the last DPF check in the square
 * brackets of W-CONSENT, W-DETAILS and layer 3); UI spec, "Texts and languages", rules 6 and 10 ("The app fills the placeholders in square brackets from the constants of `consent.ts`").
 * Rationale: the texts keep their brackets, so the consent hash does not change with a date.
 * Limits: `[date]` means the date of the text revision (layer 1) unless the text is the "Where" section of W-DETAILS, which names the DPF check (`dateOf: 'dpf'`).
 */
import { CONSENT_VERSION, DPF_CHECKED_DATE, TEXT_REVISION, TEXT_REVISION_DATE } from '../consent.ts';

/** A calendar day `YYYY-MM-DD` in the format of the language (`Intl.DateTimeFormat`, medium); the day is read as UTC and written as UTC, so the zone of the device never shifts it. */
export function formatDay(iso: string, language: 'en' | 'de'): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
}

export function fillConstants(text: string, language: 'en' | 'de', dateOf: 'revision' | 'dpf' = 'revision'): string {
  return text
    .replaceAll('[n].[r]', `${CONSENT_VERSION}.${TEXT_REVISION}`)
    .replaceAll('[DPF date]', formatDay(DPF_CHECKED_DATE, language))
    .replaceAll('[date]', formatDay(dateOf === 'dpf' ? DPF_CHECKED_DATE : TEXT_REVISION_DATE, language));
}
