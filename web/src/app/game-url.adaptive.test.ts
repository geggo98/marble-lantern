// The adaptive fields of the game link: `l=r<id>` (the rung that was played) and `&y=c|k` (style). Old links keep their meaning; parsing stays strict.
import { describe, expect, it } from 'vitest';
import { makeMove } from '../engines/engine';
import { formatGameFragment, parseGameFragment, parseHash } from './game-url';
import type { GameLink } from './game-url';
import { numberLevelOfLink, rungOfLink, setupFromLink, snapshotOfLink } from './link-setup';
import { levelOf } from '../game/setup';

const moves = [makeMove(1, 2)];
const link = (over: Partial<GameLink>): GameLink => ({ moves, humanSide: 1, ...over });
const body = formatGameFragment({ moves }).replace(/^#/, ''); // g=v1.<payload>
const frag = (rest: string): string => `#${body}${rest}`;

describe('format', () => {
  it('writes the rung after l= with an r, and the style after l', () => {
    expect(formatGameFragment(link({ level: { rung: 'n5000' }, style: 'considerate' }))).toBe(frag('&h=1&l=rn5000&y=c'));
    expect(formatGameFragment(link({ level: { rung: 'e35' }, style: 'cooperative' }))).toBe(frag('&h=1&l=re35&y=k'));
  });
  it('classic writes no y, and the numbers are written as before', () => {
    expect(formatGameFragment(link({ level: 2 }))).toBe(frag('&h=1&l=2'));
    expect(formatGameFragment(link({ level: 12345 }))).toBe(frag('&h=1&l=12345'));
  });
});

describe('parse', () => {
  it('l=2 and l=12345 keep their meaning, and no y means classic', () => {
    const a = parseGameFragment(frag('&h=1&l=2'));
    expect(a.level).toBe(2);
    expect(a.style).toBeUndefined();
    expect(parseGameFragment(frag('&h=1&l=12345')).level).toBe(12345);
  });

  it('round-trips a rung and a style', () => {
    for (const original of [link({ level: { rung: 'n1000' }, style: 'considerate' }), link({ level: { rung: 'e70' } }), link({ level: 3, style: 'cooperative' })]) {
      expect(parseGameFragment(formatGameFragment(original))).toEqual({ ...original });
    }
  });

  it('rungs of the three-player and the 5-row tables are valid for those games', () => {
    expect(parseGameFragment(frag('&p=3&s=hee&l=rn2236')).level).toEqual({ rung: 'n2236' });
    expect(parseGameFragment(frag('&h=0&t=5&l=rn223607')).level).toEqual({ rung: 'n223607' }); // only the 5-row table has this rung
  });

  it.each([
    ['empty rung', '&l=r'],
    ['rung id without n or e', '&l=r1000'],
    ['rung with a letter after the number', '&l=rn1000x'],
    ['uppercase', '&l=Rn1000'],
    ['zero nodes', '&l=rn0'],
    ['leading zero', '&l=rn01000'],
    ['no such rung', '&l=rn1234'],
    ['error budget that is not a rung', '&l=re7'],
    ['rung of the 5-row table on a 4-row game', '&l=rn223607'],
    ['rung twice', '&l=rn1000&l=rn1000'],
    ['rung and number', '&l=rn1000&l=2'],
    ['style empty', '&y='],
    ['style unknown', '&y=x'],
    ['style spelled out', '&y=considerate'],
    ['style uppercase', '&y=C'],
    ['style twice', '&y=c&y=k'],
    ['style two letters', '&y=ck'],
  ])('rejects %s as a broken link', (_what, rest) => {
    expect(() => parseGameFragment(frag(`&h=1${rest}`))).toThrow();
    expect(parseHash(frag(`&h=1${rest}`)).kind).toBe('broken');
  });

  it('a link never carries an adaptive flag: a field "a" is rejected', () => {
    expect(() => parseGameFragment(frag('&h=1&a=1'))).toThrow();
    expect(() => parseGameFragment(frag('&h=1&m=adaptive'))).toThrow();
  });
});

describe('link to setup', () => {
  it('a rung gives the number level of its node budget (levelForNodes), the preset when it is one', () => {
    expect(numberLevelOfLink(parseGameFragment(frag('&h=1&l=rn5000')), 2)).toBe(1); // 5,000 nodes is preset level 1
    expect(numberLevelOfLink(parseGameFragment(frag('&h=1&l=rn500')), 2)).toBe(500);
    expect(numberLevelOfLink(parseGameFragment(frag('&h=1&l=re55')), 2)).toBe(50); // error-budget rungs play 50 nodes
    expect(numberLevelOfLink(parseGameFragment(frag('&h=1')), 2)).toBe(2);
  });
  it('rungOfLink finds the rung and the setup takes its level', () => {
    const l = parseGameFragment(frag('&h=1&l=rn20000&y=c'));
    expect(rungOfLink(l)?.nodes).toBe(20000);
    expect(levelOf(setupFromLink(l, { humanSide: 1, level: 0 }), 9)).toBe(2);
    expect(rungOfLink(parseGameFragment(frag('&h=1&l=2')))).toBeNull();
  });
  it('the address snapshot of a link keeps its rung and style', () => {
    const l = parseGameFragment(frag('&h=1&l=rn5000&y=k'));
    expect(snapshotOfLink(l, { humanSide: 1, level: 2 })).toMatchObject({ level: { rung: 'n5000' }, style: 'cooperative' });
  });
});
