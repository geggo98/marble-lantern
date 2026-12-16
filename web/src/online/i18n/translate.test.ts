// The typed lookup of the lazy catalogs (UI spec, gap G9 and "Texts and languages", rules 4 to 6; criteria 73 and 74).
// Oracle: rule 4 (a missing German text falls back to English, never an empty string), rule 5 (forms by Intl.PluralRules), rule 6 (numbers and dates).
import { describe, expect, it } from 'vitest';
import { createTranslator, translateIn, translatePlural, onlineCatalogs } from './index';

const fake = createTranslator({
  en: { 'online.x.only_en': 'English only {name}', 'online.x.both': 'both en', 'online.x.n.one': '{n} second', 'online.x.n.other': '{n} seconds', 'online.x.empty': 'en text' },
  de: { 'online.x.both': 'beide de', 'online.x.n.one': '{n} Sekunde', 'online.x.n.other': '{n} Sekunden', 'online.x.empty': '' },
});

describe('translateIn (criterion 73)', () => {
  it('a key whose German value is missing shows the English value', () => {
    expect(fake.translateIn('de', 'online.x.only_en', { name: 'Oma' })).toBe('English only Oma');
  });
  it('a key whose German value is an empty string shows the English value, never an empty string', () => {
    expect(fake.translateIn('de', 'online.x.empty')).toBe('en text');
  });
  it('a text that is empty in both languages shows the key, not an empty string', () => {
    const both = createTranslator({ en: { 'online.x.blank': '  ' }, de: { 'online.x.blank': '' } });
    expect(both.translateIn('de', 'online.x.blank')).toBe('online.x.blank');
    expect(both.translateIn('en', 'online.x.blank')).toBe('online.x.blank');
  });
  it('a key that no catalog has shows the key itself', () => {
    expect(fake.translateIn('en', 'online.x.nowhere' as never)).toBe('online.x.nowhere');
  });
  it('fills {placeholders} and leaves an unknown one as it stands', () => {
    expect(fake.translateIn('en', 'online.x.only_en', { name: 'Grandma' })).toBe('English only Grandma');
    expect(fake.translateIn('en', 'online.x.only_en')).toBe('English only {name}');
  });
  it('answers in the language asked', () => {
    expect(fake.translateIn('de', 'online.x.both')).toBe('beide de');
    expect(fake.translateIn('en', 'online.x.both')).toBe('both en');
  });
  it('the real catalogs answer in both languages', () => {
    expect(translateIn('en', 'online.strip.go_online')).toBe('Go online');
    expect(translateIn('de', 'online.strip.go_online')).toBe('Online gehen');
    expect(onlineCatalogs.de['online.strip.go_online']).toBe('Online gehen');
  });
});

describe('translatePlural (criterion 74)', () => {
  it.each([
    [0, 'en', '0 seconds'],
    [1, 'en', '1 second'],
    [2, 'en', '2 seconds'],
    [5, 'en', '5 seconds'],
    [0, 'de', '0 Sekunden'],
    [1, 'de', '1 Sekunde'],
    [2, 'de', '2 Sekunden'],
    [5, 'de', '5 Sekunden'],
  ] as const)('count %i in %s picks the form of Intl.PluralRules', (n, lang, expected) => {
    expect(fake.translatePlural(lang, 'online.x.n', n)).toBe(expected);
  });
  it('uses Intl.PluralRules of the language, not a rule of its own', () => {
    for (const lang of ['en', 'de'] as const) {
      for (const n of [0, 1, 2, 5, 21]) {
        const form = new Intl.PluralRules(lang).select(n);
        expect(fake.translatePlural(lang, 'online.x.n', n)).toBe(lang === 'en' ? `${n} second${form === 'one' ? '' : 's'}` : `${n} Sekunde${form === 'one' ? '' : 'n'}`);
      }
    }
  });
  it('is exported for the real catalogs too', () => {
    expect(typeof translatePlural).toBe('function');
  });
});
