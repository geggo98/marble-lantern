/**
 * The help level and the online rule of the engine output.
 * Source of every expected value: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Help levels" (the table: `none` -> none,
 * `targets` -> targets, `eval` -> ai, `net` -> ai), "Changes to the hints rule" and criterion 1; owner decisions R10 and R12.
 * Contribution: `helpLevelOf` (all four guide levels, both values of `netAvailable`), `engineOutputAllowed` (every phase x every level),
 * `LIVE_PHASES`. Criteria 1 and the predicate part of criterion 2.
 */
import { describe, expect, it } from 'vitest';
import { engineOutputAllowed, helpLevelOf, LIVE_PHASES } from './hints-policy';
import type { HelpLevel, OnlineGamePhase } from './hints-policy';
import type { GuideLevel } from '../guides/preference';

describe('helpLevelOf (criterion 1)', () => {
  it.each<[GuideLevel, boolean, HelpLevel]>([
    ['none', true, 'none'],
    ['none', false, 'none'],
    ['targets', true, 'targets'],
    ['targets', false, 'targets'],
    ['eval', true, 'ai'],
    ['eval', false, 'ai'],
    ['net', true, 'ai'],
    ['net', false, 'ai'], // a stored `net` that works as `eval` counts the same
  ])('guide level %s, net available %s: help level %s', (guide, netAvailable, expected) => {
    expect(helpLevelOf(guide, netAvailable)).toBe(expected);
  });
});

describe('engineOutputAllowed: the strip, "Explain this position" and the about snapshot', () => {
  const live: OnlineGamePhase[] = ['starting', 'syncing', 'playing', 'waiting-for-opponent'];
  const notLive: OnlineGamePhase[] = ['challenging', 'over'];

  it('the live phases are exactly the four of the spec: starting to waiting-for-opponent', () => {
    expect([...LIVE_PHASES].sort()).toEqual([...live].sort());
  });
  it.each(live.flatMap((p) => (['none', 'targets', 'ai'] as HelpLevel[]).map((l) => [p, l] as const)))('live phase %s at level %s', (phase, level) => {
    expect(engineOutputAllowed({ phase }, level)).toBe(level === 'ai');
  });
  it.each(notLive.flatMap((p) => (['none', 'targets', 'ai'] as HelpLevel[]).map((l) => [p, l] as const)))('phase %s (not live) at level %s: allowed', (phase, level) => {
    expect(engineOutputAllowed({ phase }, level)).toBe(true);
  });
  it.each(['none', 'targets', 'ai'] as HelpLevel[])('no online game (against the engine) at level %s: allowed', (level) => {
    expect(engineOutputAllowed(null, level)).toBe(true);
  });
  it('does not depend on anything else of the view (an unconfirmed move, the turn)', () => {
    const view = { phase: 'playing' as const, turn: 'local', unconfirmed: true };
    expect(engineOutputAllowed(view, 'targets')).toBe(false);
    expect(engineOutputAllowed(view, 'ai')).toBe(true);
  });
});
