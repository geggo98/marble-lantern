/**
 * The setup behind the dialog of a three-player link that names no seats (docs/plans/2026-12-14-online-help-and-three-players.spec.md,
 * Part E and criterion 21: "`#g=v1.<history>&p=3` ... opens "Continue this game?""). Oracle: the invariant of `GameSetup` ("Its player count
 * equals `seats.length`", web/src/game/setup.ts) and the spec's rule that the address parses back to the same moves and variant (the variant
 * fields j, c and t survive). No seat of such a link is known, so no test names one.
 * Contribution: the `link.seats` fallback of `setupFromLink` (before: `?? []`, a setup without seats for a game of three players).
 */
import { describe, expect, it } from 'vitest';
import { isSupported, variantOf } from '../game/setup';
import { controllerSeats } from '../game/setup';
import type { Variant } from '../game/variant';
import { setupFromLink } from './link-setup';
import { parseGameFragment } from './game-url';

const FALLBACK = { humanSide: 1 as const, level: 2 };

describe('setupFromLink for a link of three players without seats', () => {
  it.each<[string, string, Variant]>([
    ['standard', '#g=v1.AgvAAA&p=3', { jump: 'adjacent', players: 3 }],
    ['long hops, open corners, five rows', '#g=v1.AgvAAA&j=long&p=3&c=open&t=5', { jump: 'long', players: 3, camps: 'open', rows: 5 }],
  ])('%s: a setup of the link\'s variant that the controller can play, one seat per player', (_name, fragment, variant) => {
    const link = parseGameFragment(fragment);
    expect(link.seats).toBeUndefined(); // the link names no seats
    const setup = setupFromLink(link, FALLBACK);
    expect(variantOf(setup)).toEqual(variant);
    expect(setup.seats).toHaveLength(3);
    expect(controllerSeats(setup)).toHaveLength(3);
    expect(isSupported(setup)).toBe(true);
  });

  it('a link with seats keeps them (existing behaviour, unchanged)', () => {
    const setup = setupFromLink(parseGameFragment('#g=v1.AgvAAA&p=3&s=hee'), FALLBACK);
    expect(controllerSeats(setup)).toEqual(['human', 'engine', 'engine']);
  });
});
