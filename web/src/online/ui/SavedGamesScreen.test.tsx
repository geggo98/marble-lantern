// @vitest-environment jsdom
/**
 * The page of the finished games (UI spec, flow 12 and "Saved games without the online mode"; criteria 44 (the DOM part), 45, 46, 47, 48 (the DOM part), 53, 66, 67).
 * Oracle: the gallery states 12.1 to 12.6 (texts and structure), the spec's rules 1 to 6 of "Saved games without the online mode" (the list reads the device only; "Delete" removes the row at once and shows the
 * notice "Game with [name] deleted. [Undo]" in the row's place; the deletion is written when the player leaves the list, deletes another game or opens a game; "Undo" writes nothing; no write in `pagehide`),
 * the P5 spec ("Retention of saved games": 90 days, never a running game in the list), ADR 0007 W-GAMES. The store is the real one on a fake IndexedDB; the page's time zone and clock are fixed.
 * Contribution: `SavedGamesScreen`, `SavedGameRow`, the sweep notice and the empty state.
 */
import 'fake-indexeddb/auto';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, flush, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { readSavedGames } from '../contacts/store.ts';
import { contactOf, freshIndexedDb } from '../contacts/testing.ts';
import { encodeLevels } from '../game/levels.ts';
import en from '../i18n/en.json';
import { forgetOpenedGame, openedGame } from './opened-game';
import { SavedGamesScreen, resetSavedCopyForTests } from './SavedGamesScreen';
import { savedRecord, seed } from './testing/saved-games';
import { encodeMoves } from '../../app/game-url';
import { makeMove } from '../../engines/engine';

/** The address of a game as the spec defines it: `#g=v1.<moves>` and the variant fields, here written by the format of the game URL from the moves that the record holds (no name, no ID). */
const gameAddressOf = (r: { moves: string; variant: { jump: 'adjacent' | 'long' } }): string => `#g=v1.${r.moves}${r.variant.jump === 'long' ? '&j=long' : ''}`;
const NOW = Date.UTC(2026, 11, 16, 16, 0); // 16 Dec 2026, 16:00 UTC
const at = (d: number, h: number, m: number): number => Date.UTC(2026, 11, d, h, m);
const A = savedRecord(1, at(16, 14, 5), { moves: encodeMoves([makeMove(1, 2), makeMove(120, 0), makeMove(3, 4)]) }, 'Grandma'); // today 14:05, opponent resigned
const B = savedRecord(2, at(15, 20, 41), { end: { reason: 'left', at: at(15, 20, 41) }, kind: 'continued', startPly: 1, updatedAt: at(15, 20, 41) }, 'Climbing club', 2); // yesterday
const C = savedRecord(3, at(2, 9, 0), { end: { reason: 'left', at: at(2, 9, 0) } }, 'Office', 3); // 2 Dec
const D = savedRecord(4, at(1, 8, 0), { seats: [{ kind: 'local' }, { kind: 'contact', contactId: null, label: 'Neighbour' }], contactIds: [] }, 'Neighbour', 4); // the contact was deleted
const RUNNING = savedRecord(9, at(16, 15, 0), { status: 'running', end: null }, 'Cousin', 5);

let m: Mounted;
beforeEach(() => {
  freshIndexedDb();
  m = mount();
  i18n.setLanguage('en');
  forgetOpenedGame();
  resetSavedCopyForTests();
});
afterEach(async () => {
  vi.useRealTimers();
  await m.unmount().catch(() => undefined);
  i18n.setLanguage('en');
  vi.restoreAllMocks();
});

const defaults = { strip: <div data-testid="strip" />, onAnnounce: () => undefined, now: NOW, timeZone: 'UTC' };
async function show(props: Partial<React.ComponentProps<typeof SavedGamesScreen>> = {}): Promise<void> {
  await m.render(<SavedGamesScreen {...defaults} {...props} />);
  await flush();
  for (let i = 0; i < 200 && m.host.querySelector('main[aria-busy="true"]'); i++) await act(async () => new Promise((r) => setTimeout(r, 10)));
  await flush();
}
const rows = (): HTMLElement[] => [...m.host.querySelectorAll<HTMLElement>('ul.ml-ol-games > li')];
/** The name of a row is the first text of its heading; "Contact deleted" stands after it in a span. */
const nameIn = (r: HTMLElement): string | undefined => r.querySelector('.ml-ol-game__name')?.firstChild?.textContent ?? undefined;
const rowOf = (name: string): HTMLElement => rows().find((r) => nameIn(r) === name)!;
const btn = (row: ParentNode, label: RegExp | string): HTMLButtonElement => byText(row, 'button', typeof label === 'string' ? new RegExp(`^${label}`) : label) as HTMLButtonElement;
const stored = async (): Promise<string[]> => ((await readSavedGames()) ?? []).map((r) => r.id).sort();
/** Lets the writes that the page started reach the fake database (a negative check reads after this, so that a write that should not happen has had its time). */
async function idle(): Promise<void> {
  for (let i = 0; i < 6; i++) await flush();
}
/** Waits until the database holds exactly these games. Every read runs inside act: the page that started the writes updates itself while the read waits. */
async function untilStored(ids: string[]): Promise<void> {
  const want = [...ids].sort().join();
  for (let i = 0; i < 300; i++) {
    let have = '';
    await act(async () => {
      have = (await stored()).join();
    });
    if (have === want) return;
    await act(async () => new Promise((r) => setTimeout(r, 10)));
  }
}

describe('the list (states 12.1 and 12.6; criteria 44 and 45)', () => {
  it('shows the finished games of the device, newest first, and no running game (a fresh page with no click)', async () => {
    await seed([C, A, RUNNING, B, D]);
    await show();
    expect(rows().map(nameIn)).toEqual(['Grandma', 'Climbing club', 'Office', 'Neighbour']);
    expect(text(m.host.querySelector('h1'))).toBe('Finished games');
  });
  it('says what W-GAMES says above the list', async () => {
    await seed([A]);
    await show();
    expect(text(m.host.querySelector('.ml-ol-retention'))).toBe('Finished games stay on this device for 90 days, at most 200. If the device runs short of storage, the oldest go first. Each game has a link that holds only its moves.');
  });
  it('names, in each row, the co-player, the end, new or continued, the end day and "Kept until" (criterion 45)', async () => {
    await seed([A, B, C, D]);
    await show();
    const a = rowOf('Grandma');
    expect(text(a.querySelector('.ml-ol-game__res'))).toBe('Grandma resigned');
    expect(text(a.querySelector('.ml-ol-kind'))).toBe('New game');
    expect([...a.querySelectorAll('p.ml-ol-muted')].map((p) => text(p))).toEqual(['Ended today at 14:05 after 3 plies', 'Kept until Mar 16, 2027']);
    const b = rowOf('Climbing club');
    expect(text(b.querySelector('.ml-ol-game__res'))).toBe('You left');
    expect(text(b.querySelector('.ml-ol-kind'))).toBe('Continued from ply 1');
    expect(text(b.querySelectorAll('p.ml-ol-muted')[0])).toBe('Ended yesterday at 20:41 after 2 plies');
    expect(text(rowOf('Office').querySelectorAll('p.ml-ol-muted')[0])).toBe('Ended on Dec 2, 2026 after 2 plies');
  });
  it('marks a game whose contact was deleted with "Contact deleted", and no other', async () => {
    await seed([A, D]);
    await show();
    expect(text(rowOf('Neighbour'))).toContain('Contact deleted');
    expect(text(rowOf('Grandma'))).not.toContain('Contact deleted');
  });
  it('the three buttons of a row carry the game in their accessible name (criterion 45, 66)', async () => {
    await seed([A, B, C]);
    await show();
    expect([...rowOf('Grandma').querySelectorAll('.ml-ol-game__acts button')].map((b) => text(b))).toEqual([
      'Open (game with Grandma, today, 14:05)',
      'Copy link (game with Grandma, today, 14:05)',
      'Delete (game with Grandma, today, 14:05)',
    ]);
    expect(text(rowOf('Climbing club').querySelector('button'))).toBe('Open (game with Climbing club, yesterday, 20:41)');
    expect(text(rowOf('Office').querySelector('button'))).toBe('Open (game with Office, Dec 2, 2026)');
  });
  // Oracle: the final texts of the four result lines that the gallery does not draw (UI spec, "Final texts of slice 5"), one per stored reason of the game spec, "Ending a game".
  it('says how each of the four other endings went, in both languages', async () => {
    const ends = [
      savedRecord(11, at(16, 10, 0), { end: { reason: 'resigned', at: at(16, 10, 0) } }, 'Ann', 11),
      savedRecord(12, at(16, 10, 1), { end: { reason: 'opponent-left', at: at(16, 10, 1) } }, 'Ben', 12),
      savedRecord(13, at(16, 10, 2), { end: { reason: 'desync', at: at(16, 10, 2) } }, 'Cleo', 13),
      savedRecord(14, at(16, 10, 3), { end: { reason: 'local-error', at: at(16, 10, 3) } }, 'Dan', 14),
    ];
    await seed(ends);
    await show();
    const res = (): string[] => ['Ann', 'Ben', 'Cleo', 'Dan'].map((n) => text(rowOf(n).querySelector('.ml-ol-game__res')));
    expect(res()).toEqual(['You resigned', 'Ben left', 'The apps no longer agreed on the moves', 'An error in this app ended the game']);
    await m.unmount();
    m = mount();
    i18n.setLanguage('de');
    await show();
    expect(res()).toEqual(['Du hast aufgegeben', 'Ben hat das Spiel verlassen', 'Die Apps waren sich über die Züge nicht mehr einig', 'Ein Fehler in dieser App hat das Spiel beendet']);
  });
  // R15 (UI spec, "Draft texts of 2026-12-18", keys `online.saved.row.undone` and `.opponent_undid`; the expected lines are read from the catalog): the result line of a game that a take-back ended
  it('says how a game that a take-back ended went: the line of its own key', async () => {
    await seed([
      savedRecord(15, at(16, 10, 4), { end: { reason: 'undone', at: at(16, 10, 4), undoPly: 1 } }, 'Eve', 15),
      savedRecord(16, at(16, 10, 5), { end: { reason: 'opponent-undid', at: at(16, 10, 5), undoPly: 2 } }, 'Finn', 16),
    ]);
    await show();
    const key = (k: string, name: string): string => (en as Record<string, string>)[k]!.replace('{name}', name);
    expect(text(rowOf('Eve').querySelector('.ml-ol-game__res'))).toBe(key('online.saved.row.undone', 'Eve'));
    expect(text(rowOf('Finn').querySelector('.ml-ol-game__res'))).toBe(key('online.saved.row.opponent_undid', 'Finn'));
  });
  // G12 (UI spec, "API gaps"): in a game of three people the line names the seat that took back (`end.by`, stored for exactly this), not both contacts of the row.
  // Oracle: the final text of `online.saved.row.opponent_undid`, "{name} took back a move", with the label of the seat `by`; the row itself is named by both contacts, in seat order.
  it('a game of three that a co-player took back: the line names the seat `end.by`, the row both contacts', async () => {
    const three = (n: number, by: 1 | 2, minute: number): ReturnType<typeof savedRecord> => {
      const base = savedRecord(n, at(16, 10, minute), {}, 'Grandma', 1);
      return {
        ...base, players: 3, hostSeat: 0,
        seats: [{ kind: 'local' }, { kind: 'contact', contactId: base.contactIds[0]!, label: 'Grandma' }, { kind: 'contact', contactId: contactOf(2).id, label: 'Office' }],
        contactIds: [base.contactIds[0]!, contactOf(2).id], end: { reason: 'opponent-undid', at: at(16, 10, minute), by, undoPly: 1 },
      };
    };
    await seed([three(20, 2, 6), three(21, 1, 7)]); // the list shows the newest first: seat 1 took back in the first row, seat 2 in the second
    await show();
    expect(rows().map(nameIn)).toEqual(['Grandma, Office', 'Grandma, Office']);
    expect(rows().map((r) => text(r.querySelector('.ml-ol-game__res')))).toEqual(['Grandma took back a move', 'Office took back a move']);
  });
  it('reads German, with the date of the language ("Bleibt bis 16.03.2027")', async () => {
    i18n.setLanguage('de');
    await seed([A]);
    await show();
    expect(text(rowOf('Grandma').querySelector('.ml-ol-game__res'))).toBe('Grandma hat aufgegeben');
    expect([...rowOf('Grandma').querySelectorAll('p.ml-ol-muted')].map((p) => text(p))).toEqual(['Beendet heute um 14:05 nach 3 Halbzügen', 'Bleibt bis 16.03.2027']);
    expect(text(btn(rowOf('Grandma'), /^Öffnen/))).toBe('Öffnen (Spiel mit Grandma, heute, 14:05)');
  });
  it('says what will appear when there is no finished game (12.6), and offers no "Delete all"', async () => {
    await seed([RUNNING]);
    await show();
    expect(rows()).toHaveLength(0);
    expect(text(m.host.querySelector('h2'))).toBe('No finished games yet');
    expect(text(m.host)).toContain('When an online game ends, it stays here with all its moves for 90 days. You can open it, continue it from any ply or copy its link.');
    expect(byText(m.host, 'button', 'Delete all finished games')).toBeNull();
  });
  it('shows the empty state too when the database does not exist (a bookmarked address)', async () => {
    await show();
    expect(text(m.host.querySelector('h2'))).toBe('No finished games yet');
  });
  it('the page has no role="status" of its own (the page has one announcer) and no role="alert" (criterion 67)', async () => {
    await seed([A]);
    await show();
    expect(m.host.querySelector('[role="status"], [role="alert"]')).toBeNull();
  });
});

describe('the sweep notice (state 12.5, criterion 53)', () => {
  it('names the count that the sweep returned, in the form of its number', async () => {
    await seed([A]);
    await show({ swept: 20 });
    expect(text(m.host.querySelector('.ml-ol-msg'))).toBe('This device ran short of storage, so the app deleted the 20 oldest finished games. Copy the links of games you want to keep.');
    await show({ swept: 1 });
    expect(text(m.host.querySelector('.ml-ol-msg'))).toBe('This device ran short of storage, so the app deleted the oldest finished game. Copy the links of games you want to keep.');
  });
  it('shows nothing when the sweep deleted nothing', async () => {
    await seed([A]);
    await show({ swept: 0 });
    expect(m.host.querySelector('.ml-ol-msg')).toBeNull();
  });
});

describe('Delete and Undo (state 12.3, criterion 46)', () => {
  it('"Delete" removes the row at once and shows the notice in the row\'s place, with the focus on "Undo"; nothing is written yet', async () => {
    await seed([A, B, C]);
    await show();
    await click(btn(rowOf('Climbing club'), /^Delete/));
    expect(rows().map((r) => nameIn(r) ?? 'notice')).toEqual(['Grandma', 'notice', 'Office']);
    expect(text(rows()[1])).toContain('Game with Climbing club deleted.');
    expect(document.activeElement).toBe(byText(rows()[1]!, 'button', 'Undo'));
    await idle();
    expect(await stored()).toEqual([A.id, B.id, C.id].sort());
  });
  it('"Undo" brings the row back, writes nothing, and puts the focus on the Delete of that row; the announcer says "restored"', async () => {
    const said: string[] = [];
    await seed([A, B]);
    await show({ onAnnounce: (s) => said.push(s) });
    await click(btn(rowOf('Climbing club'), /^Delete/));
    await click(byText(m.host, 'button', 'Undo'));
    expect(rows().map(nameIn)).toEqual(['Grandma', 'Climbing club']);
    expect(document.activeElement).toBe(btn(rowOf('Climbing club'), /^Delete/));
    expect(said).toContain('Game with Climbing club restored.');
    await m.unmount(); // leaving the list after an undo writes nothing
    await idle();
    expect(await stored()).toEqual([A.id, B.id].sort());
  });
  it('the deletion is written when the player leaves the list', async () => {
    await seed([A, B]);
    await show();
    await click(btn(rowOf('Climbing club'), /^Delete/));
    await m.unmount();
    await untilStored([A.id]);
    expect(await stored()).toEqual([A.id]);
  });
  it('deleting another game writes the first deletion, and the notice is now the second\'s', async () => {
    await seed([A, B, C]);
    await show();
    await click(btn(rowOf('Climbing club'), /^Delete/));
    await click(btn(rowOf('Office'), /^Delete/));
    await untilStored([A.id, C.id]);
    expect(await stored()).toEqual([A.id, C.id].sort()); // B is gone for good, C waits
    expect(text(m.host.querySelector('.ml-ol-game .ml-ol-msg'))).toContain('Game with Office deleted.');
    await click(byText(m.host, 'button', 'Undo'));
    expect(rows().map(nameIn)).toEqual(['Grandma', 'Office']);
  });
  it('opening a game writes the pending deletion', async () => {
    await seed([A, B]);
    await show({ navigate: () => undefined });
    await click(btn(rowOf('Climbing club'), /^Delete/));
    await click(btn(rowOf('Grandma'), /^Open/));
    await untilStored([A.id]);
    expect(await stored()).toEqual([A.id]);
  });
  it('a page that closes before the write keeps the game: no write in `pagehide`', async () => {
    await seed([A, B]);
    await show();
    await click(btn(rowOf('Climbing club'), /^Delete/));
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('beforeunload'));
    });
    await idle();
    expect(await stored()).toEqual([A.id, B.id].sort());
  });
});

describe('"Delete all finished games" (state 12.4, criterion 47)', () => {
  it('asks first, starts on "Cancel", and says how many games it deletes', async () => {
    await seed([A, B, RUNNING]);
    await show();
    await click(byText(m.host, 'button', 'Delete all finished games'));
    const dialog = document.querySelector('dialog, [role="dialog"]')!;
    expect(text(dialog)).toContain('Delete all finished games?');
    expect(text(dialog)).toContain('This deletes the 2 finished games on this device. You cannot undo this. Links that you copied keep working, because a link holds the moves.');
    expect(document.activeElement).toBe(byText(dialog, 'button', 'Cancel'));
    await click(byText(dialog, 'button', 'Cancel'));
    await idle();
    expect(await stored()).toEqual([A.id, B.id, RUNNING.id].sort());
  });
  it('deletes every finished game and never a running one, and the list is then empty', async () => {
    await seed([A, B, RUNNING]);
    await show();
    await click(byText(m.host, 'button', 'Delete all finished games'));
    await click(byText(document, 'button', 'Delete all'));
    await untilStored([RUNNING.id]);
    await idle();
    expect(await stored()).toEqual([RUNNING.id]);
    expect(text(m.host.querySelector('h2'))).toBe('No finished games yet');
  });
  // Oracle: WCAG 2.2 SC 2.4.3 Focus Order and SC 4.1.3 Status Messages; UI spec criterion 60 ("every dialog returns the focus"; the opener of this dialog leaves the page with the last game) and the review of slice 5.
  // The sentence is the catalog key `online.saved.delete_all.done` ("All finished games deleted.", written in the writer review of slice 6).
  // Contribution: the end of `deleteAll` (focus target and announcement when the list is empty afterwards).
  it('moves the focus to the heading of the empty list and announces it once, because the button "Delete all" leaves the page with the last game', async () => {
    await seed([A, B]);
    const said: string[] = [];
    await show({ onAnnounce: (s) => said.push(s) });
    byText(m.host, 'button', 'Delete all finished games')!.focus(); // a click in a browser focuses the button that opens the dialog
    await click(byText(m.host, 'button', 'Delete all finished games'));
    await click(byText(document, 'button', 'Delete all'));
    await untilStored([]);
    await idle();
    const heading = m.host.querySelector<HTMLElement>('h2')!;
    expect(text(heading)).toBe('No finished games yet');
    expect(heading.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement, `the focus is on ${document.activeElement?.tagName}`).toBe(heading);
    expect(said).toEqual([(en as Record<string, string>)['online.saved.delete_all.done']]);
  });
  it('announces nothing and keeps the focus on "Delete all finished games" when a game is still there after the deletion (a running game is no finished game, so use a failed delete)', async () => {
    await seed([A]);
    const said: string[] = [];
    await show({ onAnnounce: (s) => said.push(s) });
    const store = await import('../contacts/store.ts');
    vi.spyOn(store, 'deleteAllSavedGames').mockRejectedValue(new Error('blocked'));
    byText(m.host, 'button', 'Delete all finished games')!.focus(); // a click in a browser focuses the button that opens the dialog
    await click(byText(m.host, 'button', 'Delete all finished games'));
    await click(byText(document, 'button', 'Delete all'));
    await idle();
    expect(rows()).toHaveLength(1);
    expect(said).toEqual([]);
    expect(document.activeElement).toBe(byText(m.host, 'button', 'Delete all finished games'));
  });
  it('counts a game that waits for its undo too: the deletion of all takes it with the rest', async () => {
    await seed([A, B]);
    await show();
    await click(btn(rowOf('Climbing club'), /^Delete/));
    await click(byText(m.host, 'button', 'Delete all finished games'));
    expect(text(document.querySelector('dialog, [role="dialog"]'))).toContain('the finished game on this device'); // one game is left in the list
    await click(byText(document, 'button', 'Delete all'));
    await untilStored([]);
    await idle(); // the page reads the list again after the deletion and updates itself; let that finish inside act
    expect(await stored()).toEqual([]);
  });
});

describe('"Open" and "Copy link" (criteria 48 and 49: moves and variant only; the levels go to memory)', () => {
  it('"Open" remembers the levels and the co-player under the game address and goes to that address', async () => {
    const withLevels = savedRecord(5, at(16, 13, 0), { moves: encodeMoves([makeMove(1, 2), makeMove(120, 0), makeMove(3, 4)]), help: encodeLevels([0, 2, 1]) }, 'Grandma');
    await seed([withLevels]);
    const navigate = vi.fn();
    await show({ navigate });
    await click(btn(rowOf('Grandma'), /^Open/));
    expect(navigate).toHaveBeenCalledTimes(1);
    const address = navigate.mock.calls[0]![0] as string;
    expect(address).toMatch(/^#g=v1\.[A-Za-z0-9_-]+$/);
    expect(address).not.toMatch(/&[hlsr]=/);
    expect(openedGame(address)).toEqual({ address, levels: [0, 2, 1], sourceName: 'Grandma' });
  });
  it('"Copy link" copies the address, shows "Link copied" and announces it; the line clears after 2 s', async () => {
    await seed([A]);
    const said: string[] = [];
    const copy = vi.fn(async (_url: string) => 'copied' as const);
    await show({ copy, onAnnounce: (s) => said.push(s) });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // after the store has been read: the fake IndexedDB needs real timers
    await click(btn(rowOf('Grandma'), /^Copy link/));
    expect(copy).toHaveBeenCalledTimes(1);
    // the link is the address of this page and the game address as its fragment: moves and variant only (criterion 48)
    expect(copy.mock.calls[0]![0]).toBe(`${window.location.origin}${window.location.pathname}${window.location.search}${gameAddressOf(A)}`);
    expect(text(rowOf('Grandma').querySelector('.ml-ol-game__tip'))).toBe('Link copied');
    expect(said).toContain('Link copied');
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(text(rowOf('Grandma').querySelector('.ml-ol-game__tip'))).toBe('Link copied');
    await act(async () => vi.advanceTimersByTimeAsync(2));
    expect(text(rowOf('Grandma').querySelector('.ml-ol-game__tip'))).toBe('');
  });
  it('a copy that fails says so and keeps the button; a copy that the browser cannot do shows the link as text and drops the button for the rest of the page load', async () => {
    await seed([A, B]);
    const copy = vi.fn<(url: string) => Promise<'failed' | 'unsupported'>>(async () => 'failed');
    await show({ copy });
    await click(btn(rowOf('Grandma'), /^Copy link/));
    expect(text(rowOf('Grandma').querySelector('.ml-ol-game__tip'))).toBe('The app could not copy the link. Select the link and copy it yourself.');
    expect(btn(rowOf('Grandma'), /^Copy link/)).not.toBeNull();
    copy.mockResolvedValue('unsupported');
    await click(btn(rowOf('Climbing club'), /^Copy link/));
    expect(btn(rowOf('Climbing club'), /^Copy link/)).toBeNull();
    expect(text(rowOf('Climbing club'))).toContain(`${window.location.origin}${window.location.pathname}${window.location.search}${gameAddressOf(B)}`);
    expect(btn(rowOf('Grandma'), /^Copy link/)).toBeNull(); // the browser cannot copy: no row offers it
  });
});

describe('the keys of the page exist in both languages (criterion 57)', () => {
  it('has no text that waits for a writer in the parts that the gallery draws', async () => {
    await seed([A, B]);
    await show({ swept: 3 });
    expect(text(m.host)).not.toContain('TEXT NEEDED');
  });
});
