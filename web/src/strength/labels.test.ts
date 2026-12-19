// Words of the strength UI. Expected texts come from the plan ("Next game: slightly stronger", "last 20: 11 won", the names of the levels).
import { describe, expect, it } from 'vitest';
import { translate } from '../ui/texts';
import { i18n } from '../i18n/i18n';
import { levelName, positionText, resultLines, styleName, goalText, levelNumber } from './labels';
import type { StrengthView, GameReport } from './manager';
import { DEFAULT_STRENGTH } from './settings';

const view = (over: Partial<StrengthView> = {}): StrengthView => ({
  settings: { ...DEFAULT_STRENGTH }, type: '2p-adj-r4', calibrated: true, rough: false, rating: 800, games: 12, clamped: null,
  next: {} as StrengthView['next'], spread: 60, recent: { n: 20, won: 11 }, playing: null, report: null, ...over,
});
const report = (over: Partial<GameReport>): GameReport => ({ gameId: 'g', counted: true, reason: null, direction: 'stronger', ...over });
const n = (v: number): string => String(v);

describe('English', () => {
  it('names a position: the preset, a plus from a quarter step, a minus below level 1', () => {
    expect(levelName(2, translate)).toBe('Standard');
    expect(levelName(2.1, translate)).toBe('Standard');
    expect(levelName(2.25, translate)).toBe('Standard+');
    expect(levelName(1.4, translate)).toBe('Casual+');
    expect(levelName(4, translate)).toBe('Maximum');
    expect(levelName(-1, translate)).toBe('Beginner−');
    expect(levelName(-0.1, translate)).toBe('Beginner');
  });
  it('reads a position', () => {
    expect(positionText(1.4, translate, 'en')).toBe('currently level 2.4 (between Casual and Standard)');
    expect(positionText(0, translate, 'en')).toBe('currently level 1 (Beginner)');
    expect(positionText(4, translate, 'en')).toBe('currently level 5 (Maximum)');
    expect(positionText(-1, translate, 'en')).toBe('currently below level 1 (weaker than Beginner)');
    expect(positionText(3.97, translate, 'en')).toBe('currently level 5 (Maximum)');
  });
  it('the goal text: 50 % for two players, 33 % for three', () => {
    expect(goalText(0.5)).toBe('50 %');
    expect(goalText(1 / 3)).toBe('33 %');
  });
  it('styles', () => {
    expect(styleName('considerate', translate)).toBe('Considerate');
  });
  it('result lines: next game and the recent record from 10 games', () => {
    expect(resultLines(view({ report: report({ direction: 'stronger' }) }), translate, n)).toEqual([
      { kind: 'next', text: 'Next game: slightly stronger' },
      { kind: 'recent', text: 'Recent games: 11 of 20 won' },
    ]);
    expect(resultLines(view({ report: report({ direction: 'weaker' }), recent: null }), translate, n)).toEqual([{ kind: 'next', text: 'Next game: slightly weaker' }]);
    expect(resultLines(view({ report: report({ direction: 'same' }), recent: null }), translate, n)).toEqual([{ kind: 'next', text: 'Next game: same strength' }]);
  });
  it('result lines: a game that did not count says why', () => {
    const lines = resultLines(view({ report: report({ counted: false, reason: 'guest', direction: null }) }), translate, n);
    expect(lines).toEqual([{ kind: 'not-counted', text: 'This game did not count: a guest was playing.' }]);
  });
  // Texts of the catalogs (en.json, written for the reasons of counting.ts): every reason code has its own sentence.
  it.each([
    ['server', 'This game did not count: the engine ran on the server and cannot adapt its strength to you.'],
    ['undecided', 'This game did not count: it was stopped, and no side could be rated as clearly ahead.'],
    ['three', 'This game did not count: a game with 3 players counts only when it is played to the end.'],
    ['other', 'This game did not count.'],
  ] as const)('result lines: the reason %s has its own text', (reason, text) => {
    expect(resultLines(view({ report: report({ counted: false, reason, direction: null }) }), translate, n)).toEqual([{ kind: 'not-counted', text }]);
  });
  it('no lines without a report or for a person who set the strength by hand', () => {
    expect(resultLines(view(), translate, n)).toBeUndefined();
    expect(resultLines(view({ report: report({}), settings: { mode: 'manual', style: 'classic', guest: false } }), translate, n)).toBeUndefined();
  });
});

describe('German', () => {
  it('uses the German catalog: level names, the readout, the result lines', () => {
    i18n.setLanguage('de');
    try {
      expect(positionText(1.4, translate, 'de')).toBe('aktuell Stufe 2,4 (zwischen Leicht und Standard)'); // the example of the plan
      expect(levelNumber(1.4, 'de')).toBe('2,4');
      expect(resultLines(view({ report: report({ direction: 'stronger' }) }), translate, n)![0]!.text).toBe('Nächste Partie: etwas stärker');
      expect(styleName('cooperative', translate)).toBe('Kooperativ');
    } finally {
      i18n.setLanguage('en');
    }
  });
});
