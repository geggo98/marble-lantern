// The possessive of a contact's name in the texts "Code on {namePoss} device:" and "Waiting for {namePoss} device" (UI spec, "Flow 6"; ADR 0006 C1 and C9: "<name>'s device").
// Oracle: English forms the possessive with 's (ADR 0006 writes "<name>'s device"); German adds an s, except after s, ß, x and z, where an apostrophe stands alone (Duden, rule for the
// genitive of proper names). The gallery's own sample, `NAME_POSS = ("Grandma's", 'Omas')`, is the first row of each table.
import { describe, expect, it } from 'vitest';
import { possessive } from './names';

describe('possessive', () => {
  it.each([
    ['Grandma', "Grandma's"],
    ['Climbing club', "Climbing club's"],
    ['James', "James's"],
  ])('English: %s -> %s', (name, want) => {
    expect(possessive(name, 'en')).toBe(want);
  });
  it.each([
    ['Oma', 'Omas'],
    ['Kletterclub', 'Kletterclubs'],
    ['Hans', "Hans'"],
    ['Max', "Max'"],
    ['Moritz', "Moritz'"],
    ['Voß', "Voß'"],
  ])('German: %s -> %s', (name, want) => {
    expect(possessive(name, 'de')).toBe(want);
  });
  it('German: the ending is read after a trailing space and in any letter case', () => {
    expect(possessive('Max ', 'de')).toBe("Max'");
    expect(possessive('MAX', 'de')).toBe("MAX'");
    expect(possessive('OMA', 'de')).toBe('OMAs');
  });
});
