/**
 * The possessive of a contact's name, for the texts "Code on {namePoss} device:" and "Waiting for {namePoss} device" (ADR 0006, C1 and C9: "<name>'s device").
 * Origin: ADR 0006 writes "<name>'s device"; the German form follows the Duden rule for the genitive of proper names: an s, except after s, ß, x and z, where an apostrophe stands alone.
 * Rationale: one placeholder with the same name in both languages keeps the catalogs equal (rule 4) although the two languages build the form differently.
 * Limits: a name is whatever the player typed; the rule fits names and nouns alike and cannot know an exception such as a name that ends in a silent s.
 */
export function possessive(name: string, language: 'en' | 'de'): string {
  const n = name.trimEnd();
  if (language === 'en') return `${n}'s`;
  return /[sßxz]$/i.test(n) ? `${n}'` : `${n}s`;
}
