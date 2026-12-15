// The consent text hash (UI spec, "Texts and languages", rule 8; criterion 10; ADR 0007, "Consent record and versioning").
// Oracle: rule 8: SHA-256 over the English and German values of every `online.consent.` key and over headings 2 and 4 to 15 of both language sections of
// docs/online-privacy-page.md; a changed consent text fails the test until the author stores the new hash next to CONSENT_VERSION and TEXT_REVISION in consent.ts.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parsePrivacyPage } from '../../tooling/privacy-page.ts';
import { CONSENT_TEXT_HASH, CONSENT_VERSION, DPF_CHECKED_DATE, TEXT_REVISION, TEXT_REVISION_DATE } from './consent.ts';
import de from './i18n/de.json';
import en from './i18n/en.json';
import { consentDigest } from './testing/consent-digest.ts';

const page = parsePrivacyPage(readFileSync(fileURLToPath(new URL('../../../docs/online-privacy-page.md', import.meta.url)), 'utf8'));
const input = { en: en as Record<string, string>, de: de as Record<string, string>, page };

describe('the stored hash of the consent text', () => {
  it('equals the hash of the committed texts (store the new hash AND raise the numbers when a consent text changes)', () => {
    expect(
      consentDigest(input),
      'A consent text changed: raise TEXT_REVISION (or CONSENT_VERSION for a material change, ADR 0007) and store this digest in CONSENT_TEXT_HASH of web/src/online/consent.ts',
    ).toBe(CONSENT_TEXT_HASH);
  });
  it('stands next to the numbers and the dates: the first published text is version 1.0', () => {
    expect([CONSENT_VERSION, TEXT_REVISION]).toEqual([1, 0]);
    expect(TEXT_REVISION_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(DPF_CHECKED_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(CONSENT_TEXT_HASH).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('what the digest covers (criterion 10)', () => {
  const base = consentDigest(input);
  it('is a SHA-256 in hex', () => {
    expect(base).toMatch(/^[0-9a-f]{64}$/);
  });
  it('changes when any English or German value of an online.consent. key changes', () => {
    const keys = Object.keys(en).filter((k) => k.startsWith('online.consent.'));
    expect(keys.length).toBeGreaterThan(50);
    for (const k of keys) {
      expect(consentDigest({ ...input, en: { ...input.en, [k]: input.en[k] + ' x' } }), `en ${k}`).not.toBe(base);
      expect(consentDigest({ ...input, de: { ...input.de, [k]: input.de[k] + ' x' } }), `de ${k}`).not.toBe(base);
    }
  });
  it('does not change when a text outside online.consent. changes', () => {
    expect(consentDigest({ ...input, en: { ...input.en, 'online.strip.go_online': 'Go online now' } })).toBe(base);
    expect(consentDigest({ ...input, de: { ...input.de, 'online.lobby.title': 'Online x' } })).toBe(base);
  });
  it('changes when a heading 2 or 4 to 15 of either language section changes', () => {
    for (const lang of ['en', 'de'] as const) {
      for (const n of [2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) {
        const changed = page[lang].map((s) => (s.n === n ? { ...s, raw: s.raw + ' x' } : s));
        expect(consentDigest({ ...input, page: { ...page, [lang]: changed } }), `${lang} heading ${n}`).not.toBe(base);
      }
    }
  });
  it('does not change when heading 1, 3 or 16 changes (a change there raises only the text revision, ADR 0007)', () => {
    for (const lang of ['en', 'de'] as const) {
      for (const n of [1, 3, 16]) {
        const changed = page[lang].map((s) => (s.n === n ? { ...s, raw: s.raw + ' x' } : s));
        expect(consentDigest({ ...input, page: { ...page, [lang]: changed } }), `${lang} heading ${n}`).toBe(base);
      }
    }
  });
  it('tells a value moved from one key to another apart from the original', () => {
    const [a, b] = Object.keys(en).filter((k) => k.startsWith('online.consent.layer1.')).slice(0, 2) as [string, string];
    const swapped = { ...input.en, [a]: input.en[b]!, [b]: input.en[a]! };
    expect(consentDigest({ ...input, en: swapped })).not.toBe(base);
  });
});
