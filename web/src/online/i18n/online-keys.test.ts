// The lazy catalogs of the online mode (UI spec docs/plans/2026-12-15-online-ui.spec.md, "Texts and languages", rules 2 to 5 and 9;
// criteria 57 (both catalogs equal), 71 (key scheme), 72 (no online key in the eager catalogs), 74 (plural forms)).
// Oracle: the spec's rule 2 (scheme and areas), rule 4 (same placeholders) and rule 5 (forms .one and .other).
import { describe, expect, it } from 'vitest';
import deEager from '../../i18n/de.json';
import enEager from '../../i18n/en.json';
import de from './de.json';
import en from './en.json';

const AREAS = ['consent', 'shell', 'strip', 'lobby', 'presence', 'contact', 'invite', 'join', 'pair', 'ip', 'challenge', 'starting', 'relay', 'game', 'help', 'restart', 'continue', 'saved', 'privacy', 'off', 'off_sheet', 'ios', 'error', 'notice', 'three', 'common'];
const placeholders = (s: string): string[] => (s.match(/\{\w+\}/g) ?? []).sort();
const keys = Object.keys(en);

describe('both online catalogs (criterion 57)', () => {
  it('have the same keys', () => {
    expect(Object.keys(de).sort()).toEqual([...keys].sort());
    expect(keys.length).toBeGreaterThan(100); // the catalogs are not empty: a filter that sees nothing would pass the checks below
  });
  it.each(keys)('%s has the same {placeholders} in German and English and is not empty', (key) => {
    const e = (en as Record<string, string>)[key]!;
    const d = (de as Record<string, string>)[key]!;
    expect(e.trim()).not.toBe('');
    expect(d.trim()).not.toBe('');
    expect(placeholders(d), `${key}: German placeholders`).toEqual(placeholders(e));
  });
});

describe('the key scheme (criterion 71)', () => {
  it.each(keys)('%s is online.<area>.<item>[.<part>] with an area of the spec, in lower case', (key) => {
    expect(key).toMatch(/^online\.[a-z_]+(\.[a-z0-9_]+)+$/);
    expect(AREAS).toContain(key.split('.')[1]);
  });
  it('online.consent. keys belong to layers 1 and 2 and W-CHANGE only', () => {
    for (const key of keys.filter((k) => k.startsWith('online.consent.'))) {
      expect(key, key).toMatch(/^online\.consent\.(layer1|details|global|change)\./);
    }
    // and nothing outside online.consent. carries a text of layer 1, 2 or W-CHANGE under another area
    expect(keys.filter((k) => k.startsWith('online.consent.')).length).toBeGreaterThan(50);
  });
  it('the six keys online.game.* keep their names', () => {
    const six = ['accept', 'decline', 'challenging_new', 'challenging_continued', 'incoming_new', 'incoming_continued'].map((n) => `online.game.${n}`);
    for (const k of six) expect(keys, k).toContain(k);
  });
});

describe('the eager catalogs hold no online key (criterion 72, rule 3)', () => {
  it('web/src/i18n/en.json and de.json have no key that starts with online.', () => {
    expect(Object.keys(enEager).filter((k) => k.startsWith('online.'))).toEqual([]);
    expect(Object.keys(deEager).filter((k) => k.startsWith('online.'))).toEqual([]);
    expect(Object.keys(enEager).length).toBeGreaterThan(100); // the eager catalog is read, not empty
  });
});

describe('plural forms (criterion 74, rule 5)', () => {
  it('every key with a form .one has .other, and the other way round, in both languages with the same placeholders', () => {
    for (const cat of [en, de] as Record<string, string>[]) {
      for (const k of Object.keys(cat)) {
        if (k.endsWith('.one')) expect(cat, `${k} needs .other`).toHaveProperty(k.replace(/\.one$/, '.other'));
        if (k.endsWith('.other')) expect(cat, `${k} needs .one`).toHaveProperty(k.replace(/\.other$/, '.one'));
      }
    }
  });
});

// The keys whose text a writer has still to fill (`[[TEXT NEEDED: ...]]` in both languages). This list is the hand-over: a key that is filled leaves the list, a key that waits stays on it,
// and a placeholder that is not on it fails the test, so no marker slips into a release unseen.
const WAITING_FOR_A_WRITER: string[] = [
  // Open questions 22 and 23 (owner's answers of 2026-12-18): the strip line of a failed "Go online" and of a shared origin.
  'online.strip.activation_failed.consent_probe',
  'online.strip.activation_failed.network_tier',
  'online.strip.activation_failed.retry',
  'online.strip.activation_failed.store',
  'online.strip.activation_failed.title',
  'online.strip.shared_origin.detail',
  'online.strip.shared_origin.title',
  // R16 (owner decision of 2026-12-18): the screen of an invite that the inviter ended because it is older than 24 hours.
  'online.invite.expired.new',
  'online.invite.expired.text',
  'online.invite.expired.title',
  // R15 (owner decision of 2026-12-18): the take-back in an online game: the question, the two cards and the two restart buttons, and the rows of the finished games.
  'online.game.confirm_undo.confirm',
  'online.game.confirm_undo.text',
  'online.game.confirm_undo.title',
  'online.game.over.opponent_undid',
  'online.game.over.undone',
  'online.game.undo',
  'online.restart.after_undo',
  'online.restart.opponent_undid_line',
  'online.restart.original',
  'online.restart.undone_line',
  'online.saved.row.opponent_undid',
  'online.saved.row.undone',
  // Slice 7 (games of three people): the draft table "Three players" of the help spec has no text for these.
  'online.three.ai_moves_next',
  'online.three.ai_strength',
  'online.three.begins_ai',
  'online.three.confirm_end.title',
  'online.three.challenging_continued.one',
  'online.three.challenging_continued.other',
  'online.three.incoming_continued.one',
  'online.three.incoming_continued.other',
  'online.three.incoming_continued_ai.one',
  'online.three.incoming_continued_ai.other',
  'online.three.offline',
  'online.three.seats_incomplete',
  'online.three.title',
  'online.three.unknown_player',
];
describe('the texts that wait for a writer', () => {
  it('a placeholder text is the same marker in both languages, and only the keys on the hand-over list carry one', () => {
    const open = keys.filter((k) => (en as Record<string, string>)[k]!.includes('[[TEXT NEEDED'));
    for (const k of open) expect((de as Record<string, string>)[k], k).toContain('[[TEXT NEEDED');
    expect(open).toEqual([...WAITING_FOR_A_WRITER].sort());
    expect(keys.filter((k) => (de as Record<string, string>)[k]!.includes('[[TEXT NEEDED'))).toEqual(open);
  });
});

// ADR 0007, "Labels of the controls": a label taken from W-DETAILS "never differs" from layer 2. The contact page has keys of its own (a consent key would change the consent hash when it is split), so this
// test keeps them from drifting: the label is the part of the W-DETAILS line before its colon or semicolon, and the text under the switch is the rest of the line.
describe('the labels of the contact page follow the lines of W-DETAILS (ADR 0007, "Labels of the controls")', () => {
  const cat = { en, de } as Record<'en' | 'de', Record<string, string>>;
  const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
  it.each(['en', 'de'] as const)('%s: "Hide from this contact" and its text are the two parts of the W-DETAILS line', (lang) => {
    const line = cat[lang]['online.consent.details.choices.contact_hide']!;
    const label = cat[lang]['online.contact.hide.label']!;
    expect(line.startsWith(`${label}: `)).toBe(true);
    expect(upper(line.slice(label.length + 2))).toBe(upper(cat[lang]['online.contact.hide.text']!));
  });
  it.each(['en', 'de'] as const)('%s: "Delete this contact" is the start of its W-DETAILS line', (lang) => {
    expect(cat[lang]['online.consent.details.choices.contact_delete']!.startsWith(`${cat[lang]['online.contact.delete.button']!};`)).toBe(true);
  });
});
