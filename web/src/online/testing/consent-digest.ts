/**
 * The digest of the consent text (not shipped: only `consent.hash.test.ts` and the script that stores the hash import it).
 *
 * Origin: UI spec "Texts and languages", rule 8; ADR 0007, "Consent record and versioning": SHA-256 over the English and German values of all `online.consent.` keys and
 * over the layer 3 page; the spec narrows the page to headings 2 and 4 to 15 of both language sections, which `docs/online-privacy-page.md` calls consent text.
 * Rationale: a changed consent text must fail a test until the author stores the new hash next to the numbers, so no change goes unnoticed.
 * Limits: the digest sees the text as committed, with the placeholders; the operator's details and the dates of the constants change nothing.
 */
import { createHash } from 'node:crypto';
import type { PageSection } from '../../../tooling/privacy-page.ts';

export interface DigestInput {
  en: Record<string, string>;
  de: Record<string, string>;
  page: { en: PageSection[]; de: PageSection[] };
}
/** Headings 1, 3 and 16 summarise or cover only the static app and the imprint (ADR 0007): a change there raises only the text revision. */
const CONSENT_HEADINGS = new Set([2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);

export function consentDigest({ en, de, page }: DigestInput): string {
  const h = createHash('sha256');
  const keys = Object.keys(en).filter((k) => k.startsWith('online.consent.')).sort();
  for (const k of keys) h.update(`key\0${k}\0en\0${en[k]}\0de\0${de[k] ?? ''}\n`);
  for (const lang of ['en', 'de'] as const) {
    for (const s of page[lang].filter((x) => CONSENT_HEADINGS.has(x.n))) h.update(`page\0${lang}\0${s.n}\0${s.raw}\n`);
  }
  return h.digest('hex');
}
