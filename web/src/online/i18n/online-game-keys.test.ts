// The texts of the challenge in the online game (spec docs/plans/2026-12-10-online-game.spec.md, "Draft texts for P6"; owner decisions R2 and R5):
// the answer button says "Accept" / "Annehmen" (R2), and a challenge says whether the game is new or continued (R5).
// Oracle: the spec's draft-text table, row by row; the placeholders are the spec's `[name]`, `[side]`, `[n]`, `[k]` and `[side to move]`.
// Moved from web/src/i18n/ to the lazy catalogs on 2026-12-16 (UI spec, "Texts and languages", rule 3). Slice 3 changed the two placeholder rows (rule 9: seats are named by turn, never by colour).
import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import type { OnlineKey } from './index';

const placeholders = (s: string): string[] => (s.match(/\{\w+\}/g) ?? []).sort();

describe('online.game keys', () => {
  it('the answer button is Accept in English and Annehmen in German; the other button is Decline and Ablehnen', () => {
    expect(en['online.game.accept']).toBe('Accept');
    expect(de['online.game.accept']).toBe('Annehmen');
    expect(en['online.game.decline']).toBe('Decline');
    expect(de['online.game.decline']).toBe('Ablehnen');
  });

  const table: [OnlineKey, string[]][] = [
    ['online.game.challenging_new', ['{n}', '{name}']],
    ['online.game.challenging_continued', ['{k}', '{n}', '{name}']],
    // rule 9 (slice 3): seats are named by turn; the colour placeholders are gone and the sentences [who begins] and [who moves next] come in
    ['online.game.incoming_new', ['{n}', '{name}', '{whoBegins}']],
    ['online.game.incoming_continued', ['{k}', '{n}', '{name}', '{whoMovesNext}']],
  ];
  it.each(table)('%s has the same placeholders in both languages', (key, expected) => {
    expect(placeholders(en[key])).toEqual([...expected].sort());
    expect(placeholders(de[key])).toEqual([...expected].sort());
  });

  it('a continued challenge says that it is not a new game, in both languages; a new one does not', () => {
    expect(en['online.game.incoming_continued']).toContain('This is not a new game.');
    expect(de['online.game.incoming_continued']).toContain('Das ist kein neues Spiel.');
    expect(en['online.game.incoming_new']).not.toContain('not a new game');
    expect(en['online.game.incoming_continued']).toContain('ply {k}');
    expect(de['online.game.incoming_continued']).toContain('Halbzug {k}');
  });
});
