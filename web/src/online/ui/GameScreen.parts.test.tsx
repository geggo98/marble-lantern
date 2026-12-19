// @vitest-environment jsdom
// The parts of the game screen that the network tier hands to the slots (UI spec: `GameStrip`, `GameNote`, `HelpBadge`, the AI mark, the lines of the help disclosure, `OnlineActionBar`, `OnlineResultCard`,
// the row "Continue from here"; flow 8; criteria 33, 36, 38, 39, 41, 43, 61, 62, 63, 66).
// Oracle: the gallery (flows_b.py flow 8, `GAME_STRIP`, `game_conn`, `end_actions`, `result_card`), the game spec and help spec draft texts, and the spec's rules: "the seconds of the connect delay are plain text, never a
// live region", "a link that is not playing adds last known", "the AI seat shows its strength", "Sync paused with the pause icon and no number", "Rebuild connection keeps its slot with aria-disabled while rebuildAt is
// set", "End game and New game ask first, starting on Cancel", "the result card shows AI help in [m] of [n] moves per person". Contribution: kills a wrong title, control, state attribute, text or focus.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { translateIn } from '../i18n/index';
import { click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { ContinueRow } from './ContinueRow';
import { GameNote } from './GameNote';
import { GameStrip } from './GameStrip';
import { GuidesLine, HelpMark, ListNote, StripLine } from './HelpLines';
import { HelpBadge } from './HelpBadge';
import { OnlineActionBar } from './OnlineActionBar';
import { OnlineResultCard } from './OnlineResultCard';
import { gameStripViewOf } from './game-strip-state';
import { gameView, link, online, seatsOf } from './testing/game-views';

let m: Mounted;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
  i18n.setLanguage('en');
  m = mount();
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
  vi.useRealTimers();
});
const names = (id: string): string => ({ 'contact-a': 'Grandma', 'contact-b': 'Office' })[id] ?? id;
const handlers = () => ({ onReconnect: vi.fn(), onRebuild: vi.fn(), onContactPage: vi.fn() });

describe('GameStrip', () => {
  const strip = async (g: Parameters<typeof gameView>, connection = online, h = handlers()): Promise<ReturnType<typeof handlers>> => {
    await m.render(<GameStrip view={gameStripViewOf(gameView(g[0], g[1] as never), connection)!} nameOf={names} {...h} />);
    return h;
  };
  const buttons = (): string[] => [...m.host.querySelectorAll('.ml-ol-conn__act button, .ml-ol-conn__act a')].map((b) => text(b));
  it('is one region named by its title, in the fixed game form (gallery 8.1)', async () => {
    await strip(['playing', {}]);
    const section = m.host.querySelector('section.ml-ol-conn.ml-ol-conn--game')!;
    expect(text(m.host.querySelector(`#${section.getAttribute('aria-labelledby')}`))).toBe('Direct connection to Grandma');
    expect(section.getAttribute('data-state')).toBe('direct');
  });
  it('names the titles of the other states, in English and German', async () => {
    await strip(['waiting-for-opponent', { cause: 'lost' }]);
    expect(text(m.host.querySelector('.ml-ol-conn__title'))).toBe('Connection to Grandma lost');
    await act(async () => i18n.setLanguage('de')); // the mounted view follows the language
    await strip(['waiting-for-opponent', { cause: 'lost' }]);
    expect(text(m.host.querySelector('.ml-ol-conn__title'))).toBe('Verbindung zu Grandma abgebrochen');
  });
  it('"Rebuild connection" in playing; a click calls onRebuild with the contact', async () => {
    const h = await strip(['playing', {}]);
    expect(buttons()).toEqual(['Rebuild connection']);
    await click(m.host.querySelector('.ml-ol-conn__act button'));
    expect(h.onRebuild).toHaveBeenCalledWith('contact-a');
  });
  it('a rebuild that waits keeps its slot with aria-disabled, and a click does nothing (criterion 63)', async () => {
    const h = await strip(['playing', { rebuildAt: 99 }]);
    const b = m.host.querySelector<HTMLButtonElement>('.ml-ol-conn__act button')!;
    expect(text(b)).toBe('Rebuild connection');
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.disabled).toBe(false); // aria-disabled, not disabled: it keeps focus and its place
    await click(b);
    expect(h.onRebuild).not.toHaveBeenCalled();
  });
  it('"Reconnect" in waiting-for-opponent calls onReconnect; no "Rebuild connection" there (criterion 38)', async () => {
    const h = await strip(['waiting-for-opponent', { cause: 'lost' }]);
    expect(buttons()).toEqual(['Reconnect']);
    await click(m.host.querySelector('.ml-ol-conn__act button'));
    expect(h.onReconnect).toHaveBeenCalledWith('contact-a');
  });
  it('a direct game while the service ended its connection offers both buttons', async () => {
    await strip(['playing', {}], { kind: 'ended', cause: 'idle' });
    expect(buttons()).toEqual(['Reconnect', 'Rebuild connection']);
  });
  it('a hidden contact: a link to the contact page in the action slot (8.17)', async () => {
    const h = await strip(['waiting-for-opponent', { cause: 'hidden' }]);
    expect(buttons()).toEqual(['Contact page']);
    await click(m.host.querySelector('.ml-ol-conn__act a'));
    expect(h.onContactPage).toHaveBeenCalledWith('contact-a');
  });
  it('the connect delay: the seconds are plain text that count down, outside every live region (state 3.5, criterion 61)', async () => {
    const g = gameView('playing');
    const v = gameStripViewOf(g, { kind: 'delayed', attempt: 1, readyAt: Date.now() + 7_000 })!;
    await m.render(<GameStrip view={v} nameOf={names} {...handlers()} />);
    expect(text(m.host.querySelector('.ml-ol-conn__title'))).toBe('Connecting. Please wait 7 seconds.');
    expect(m.host.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    await import('react').then(({ act }) => act(async () => void (await vi.advanceTimersByTimeAsync(2_000))));
    expect(text(m.host.querySelector('.ml-ol-conn__title'))).toBe('Connecting. Please wait 5 seconds.');
  });
  it('"Sync" has the sync icon, which turns; "Sync paused" has the pause icon and no number (criteria 39, 62)', async () => {
    await strip(['syncing', {}]);
    expect(text(m.host.querySelector('.ml-ol-conn__title'))).toBe('Sync');
    expect(m.host.querySelector('.ml-ol-conn__icon .ml-ol-spin')).not.toBeNull();
    const three = gameView('syncing', { players: 3, links: [link({ phase: 'syncing', syncPaused: true })] } as never);
    await m.render(<GameStrip view={gameStripViewOf(three, online)!} nameOf={names} {...handlers()} />);
    const title = text(m.host.querySelector('.ml-ol-conn__title'));
    expect(title).toBe('Sync paused');
    expect(title).not.toMatch(/\d/);
    expect(m.host.querySelector('.ml-ol-conn__icon .ml-ol-spin')).toBeNull(); // paused: nothing turns
    expect(m.host.querySelector('.ml-ol-conn__icon path')?.getAttribute('d')).toBe('M8 5v14M16 5v14'); // the pause icon
    expect(m.host.querySelector('section')!.getAttribute('data-state')).toBe('sync-paused');
  });
  it('a state that needs the player carries the heavy edge', async () => {
    await strip(['waiting-for-opponent', { cause: 'lost' }]);
    expect(m.host.querySelector('section')!.hasAttribute('data-needs-user')).toBe(true);
    await strip(['playing', {}]);
    expect(m.host.querySelector('section')!.hasAttribute('data-needs-user')).toBe(false);
  });
});

describe('GameNote', () => {
  it('joins the sentences of the note with the name of the contact and sits in a note region (gallery: gamenote)', async () => {
    await m.render(<GameNote note={{ icon: 'broken', parts: ['online.game.note.traffic', 'online.game.note.waits'], contactId: 'contact-a' }} nameOf={names} />);
    const note = m.host.querySelector('.ml-ol-gamenote')!;
    expect(note.getAttribute('role')).toBe('note');
    expect(text(note)).toBe('The app ended the game connection because it carried more data than a game needs. The game waits until you reconnect.');
  });
  it('fills {name}', async () => {
    await m.render(<GameNote note={{ icon: 'wait', parts: ['online.game.note.unconfirmed'], contactId: 'contact-a' }} nameOf={names} />);
    expect(text(m.host.querySelector('.ml-ol-gamenote'))).toBe("Grandma's app has not confirmed your move yet.");
  });
  it('fills the time of the relay limit in the local zone', async () => {
    await m.render(<GameNote note={{ icon: 'broken', parts: ['online.strip.ended.relay_limit.detail', 'online.game.note.waits'], contactId: 'contact-a' }} nameOf={names} timeZone="UTC" />);
    expect(text(m.host.querySelector('.ml-ol-gamenote'))).toContain('start again at 00:00 at the latest');
  });
});

describe('the help badge (criteria 33 and 66)', () => {
  const badge = async (seat: ReturnType<typeof seatsOf>[number]): Promise<string> => {
    await m.render(<HelpBadge seat={seat} strengthName="Level 3" />);
    return text(m.host);
  };
  it.each([['none', 'No help'], ['targets', 'Targets'], ['ai', 'AI help']] as const)('shows the level %s as text: %s', async (help, words) => {
    expect(await badge({ ...seatsOf()[1]!, help })).toBe(words);
  });
  it('adds "last known" while the link has not delivered a HELLO since it dropped', async () => {
    expect(await badge({ ...seatsOf()[1]!, help: 'ai', lastKnown: true })).toBe('AI help (last known)');
  });
  it('shows nothing before the first HELLO of the co-player', async () => {
    expect(await badge({ ...seatsOf()[1]!, help: null })).toBe('');
  });
  it('the AI seat shows its strength, not a level', async () => {
    expect(await badge({ seat: 2, who: 'ai', contactId: null, strength: 2, help: null, lastKnown: false })).toBe('AI player (Level 3)');
  });
  it('reads in German: "Zielfelder", "KI-Hilfe (zuletzt bekannt)"', async () => {
    i18n.setLanguage('de');
    expect(await badge({ ...seatsOf()[1]!, help: 'targets' })).toBe('Zielfelder');
    expect(await badge({ ...seatsOf()[1]!, help: 'ai', lastKnown: true })).toBe('KI-Hilfe (zuletzt bekannt)');
  });
  it('carries the level as a data attribute for the style, and the text is what a reader hears', async () => {
    await m.render(<HelpBadge seat={{ ...seatsOf()[1]!, help: 'ai' }} strengthName="x" />);
    expect(m.host.querySelector('[data-help]')?.getAttribute('data-help')).toBe('ai');
  });
});

describe('the lines of the help disclosure', () => {
  it('the AI mark is the text "AI" with the accessible name "made with AI help" (criterion 36); "KI" and "mit KI-Hilfe gezogen" in German', async () => {
    await m.render(<HelpMark />);
    const mark = m.host.querySelector('[data-move-mark]')!;
    expect(text(mark)).toBe('AI');
    expect(mark.getAttribute('role')).toBe('img');
    expect(mark.getAttribute('aria-label')).toBe('made with AI help');
    await act(async () => i18n.setLanguage('de')); // the mounted view follows the language
    await m.render(<HelpMark />);
    expect(text(m.host.querySelector('[data-move-mark]'))).toBe('KI');
    expect(m.host.querySelector('[data-move-mark]')!.getAttribute('aria-label')).toBe('mit KI-Hilfe gezogen');
  });
  it('the line in "Move guides" names the level the others see', async () => {
    await m.render(<GuidesLine level="ai" />);
    expect(text(m.host)).toBe('Everyone in this game sees which help you use: “AI help”. Moves you make with AI help are marked.');
  });
  it('the line where the strip stands', async () => {
    await m.render(<StripLine />);
    expect(text(m.host)).toBe('In an online game, the advantage bar and “Explain this position” count as AI help. They appear at “With evaluation”, and then everyone in this game sees “AI help” next to your name.');
  });
  // Oracle: help spec, "Draft texts for P6", row "line under the move list, when a mark or a start position shows": each sentence stands for the thing that shows. Regression: a new game read "up to ply 0".
  it('the line under the move list explains the mark while one shows and names the start position of a continued game', async () => {
    await m.render(<ListNote startPly={3} marks />);
    expect(text(m.host.querySelector('[data-moves-note]'))).toBe('AI: made with AI help. Moves up to ply 3 are the start position.');
    await m.render(<ListNote startPly={0} marks />);
    expect(text(m.host.querySelector('[data-moves-note]')), 'a new game has no start position').toBe('AI: made with AI help.');
    await m.render(<ListNote startPly={1} marks={false} />);
    expect(text(m.host.querySelector('[data-moves-note]')), 'no mark shows, start ply 1 (the smallest start position)').toBe('Moves up to ply 1 are the start position.');
  });
});

describe('OnlineActionBar (criterion 41; R15 and criterion 86: Undo in an online game)', () => {
  const props = () => ({
    name: 'Grandma', live: true, canResign: true, canUndo: true, confirm: null as 'end' | 'new' | 'undo' | null, cancelsStart: false,
    onResign: vi.fn(), onUndo: vi.fn(), onEnd: vi.fn(), onConfirm: vi.fn(), onCancel: vi.fn(),
  });
  const labels = (): string[] => [...m.host.querySelectorAll('button')].map((b) => text(b));
  // the test reads the texts of the take-back from the catalog under the keys that the spec names
  const T = (key: Parameters<typeof translateIn>[1], values?: Record<string, string>): string => translateIn('en', key, values);
  it('has Undo, Resign and End game: its own Undo stands in place of the app\'s (R15)', async () => {
    await m.render(<OnlineActionBar {...props()} />);
    expect(labels()).toEqual([T('online.game.undo'), 'Resign', 'End game']);
  });
  it('Undo, Resign and End game call their handlers; after the game they are disabled (gallery 8.10)', async () => {
    const p = props();
    await m.render(<OnlineActionBar {...p} />);
    await click(m.host.querySelectorAll('button')[0]!);
    await click(m.host.querySelectorAll('button')[1]!);
    await click(m.host.querySelectorAll('button')[2]!);
    expect(p.onUndo).toHaveBeenCalledTimes(1);
    expect(p.onResign).toHaveBeenCalledTimes(1);
    expect(p.onEnd).toHaveBeenCalledTimes(1);
    await m.render(<OnlineActionBar {...p} live={false} />);
    expect([...m.host.querySelectorAll('button')].every((b) => b.disabled)).toBe(true);
  });
  it('Undo is disabled where the game says that there is nothing to take back (help spec, criterion 52), and only Undo', async () => {
    await m.render(<OnlineActionBar {...props()} canUndo={false} />);
    expect(m.host.querySelectorAll<HTMLButtonElement>('button')[0]!.disabled).toBe(true);
    expect(m.host.querySelectorAll<HTMLButtonElement>('button')[1]!.disabled).toBe(false);
    expect(m.host.querySelectorAll<HTMLButtonElement>('button')[2]!.disabled).toBe(false);
  });
  it('the question before the take-back stands on Cancel, names the contact, and its two buttons call their handlers (criterion 86)', async () => {
    const p = props();
    await m.render(<OnlineActionBar {...p} confirm="undo" />);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(text(dialog.querySelector('h2'))).toBe(T('online.game.confirm_undo.title', { name: 'Grandma' }));
    expect(text(dialog)).toContain(T('online.game.confirm_undo.text', { name: 'Grandma' }));
    expect(text(document.activeElement)).toBe('Cancel');
    await click([...dialog.querySelectorAll('button')].find((b) => text(b) === T('online.game.confirm_undo.confirm'))!);
    expect(p.onConfirm).toHaveBeenCalledTimes(1);
    await click([...dialog.querySelectorAll('button')].find((b) => text(b) === 'Cancel')!);
    expect(p.onCancel).toHaveBeenCalledTimes(1);
    expect(p.onUndo).not.toHaveBeenCalled();
  });
  it('Resign is disabled where P5 rejects it (outside syncing, playing and waiting-for-opponent)', async () => {
    await m.render(<OnlineActionBar {...props()} canResign={false} />);
    expect(m.host.querySelectorAll<HTMLButtonElement>('button')[1]!.disabled).toBe(true);
    expect(m.host.querySelectorAll<HTMLButtonElement>('button')[0]!.disabled).toBe(false);
    expect(m.host.querySelectorAll<HTMLButtonElement>('button')[2]!.disabled).toBe(false);
  });
  it('the question stands on Cancel, names the contact and says that the contact sees it (8.20)', async () => {
    const p = props();
    await m.render(<OnlineActionBar {...p} confirm="end" />);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(text(dialog.querySelector('h2'))).toBe('End the game with Grandma?');
    expect(text(dialog)).toContain('This ends your game with Grandma. Grandma sees that you left.');
    expect(text(document.activeElement)).toBe('Cancel');
    await click([...dialog.querySelectorAll('button')].find((b) => text(b) === 'End game')!);
    expect(p.onConfirm).toHaveBeenCalledTimes(1);
    await click([...dialog.querySelectorAll('button')].find((b) => text(b) === 'Cancel')!);
    expect(p.onCancel).toHaveBeenCalledTimes(1);
  });
  it('before a game has started the question says that it cancels the game', async () => {
    await m.render(<OnlineActionBar {...props()} confirm="new" cancelsStart />);
    expect(text(document.querySelector('[role="dialog"]'))).toContain('This cancels your game with Grandma before it starts.');
  });
  it('shows no dialog without a question', async () => {
    await m.render(<OnlineActionBar {...props()} />);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe('OnlineResultCard (states 8.10 to 8.12, 8.21 to 8.23, 12.7; criterion 43)', () => {
  const baseProps = () => ({ name: 'Grandma', onNewChallenge: vi.fn(), onContinue: vi.fn(), onCopy: vi.fn(), onBack: vi.fn(), copy: null as null | 'copied' | 'unsupported' | 'failed', link: 'https://game.example/#g=v1.', board: null });
  const over = (reason: string, extra: object = {}) => gameView('over', { reason, levels: [0, 2, 0, 2, 3] as never, ...extra } as never);
  const render = async (g: ReturnType<typeof over>, extra: Partial<ReturnType<typeof baseProps>> = {}) => {
    const p = { ...baseProps(), ...extra };
    await m.render(<OnlineResultCard game={g as never} {...p} />);
    return p;
  };
  const headline = (): string => text(m.host.querySelector('.ml-result__headline'));
  it.each([
    ['resigned', 'You resigned. Grandma wins.'],
    ['opponent-resigned', 'Grandma resigned. You win.'],
    ['left', 'You left the game.'],
    ['opponent-left', 'Grandma left the game.'],
  ])('%s: "%s"', async (reason, words) => {
    await render(over(reason));
    expect(headline()).toBe(words);
  });
  it('draws the marble of the winner: the local player\'s (a) or the co-player\'s (b); none for an end without a winner (gallery 8.10, 8.21)', async () => {
    const marble = (): string | null => m.host.querySelector('.ml-result__headline use')?.getAttribute('href') ?? null;
    await render(over('opponent-resigned'));
    expect(marble()).toBe('#ml-piece-a');
    await render(over('resigned'));
    expect(marble()).toBe('#ml-piece-b');
    await render(over('left'));
    expect(marble()).toBeNull();
    await render(over('board'), { board: { winner: 'local' } as never });
    expect(marble()).toBe('#ml-piece-a');
    await render(over('board'), { board: { winner: 'contact' } as never });
    expect(marble()).toBe('#ml-piece-b');
    await render(over('board'), { board: { winner: null, why: 'limit' } as never });
    expect(marble()).toBeNull();
  });
  it('a game that ended without a winner on the board says why: the move limit or no legal move', async () => {
    await render(over('board'), { board: { winner: null, why: 'limit' } as never });
    expect(headline()).toBe('No winner at the move limit'); // the app's own text of the move limit (ui/texts.ts), as the offline result card shows it
    await render(over('board'), { board: { winner: null, why: 'no-moves' } as never });
    expect(headline()).toBe('No legal move');
  });
  it('says in meta how long it lasted, or that it ended without a result (gallery 8.10, 8.11)', async () => {
    await render(over('resigned', { levels: new Array(13).fill(0) }));
    expect(text(m.host.querySelector('.ml-result__meta'))).toBe('The game ended after 13 plies.');
    await render(over('left'));
    expect(text(m.host.querySelector('.ml-result__meta'))).toBe('The game ended without a result.');
  });
  it('a win on the board names the winner: "You win" or "Grandma wins"', async () => {
    await render(over('board'), { board: { winner: 'local' } as never });
    expect(headline()).toBe('You win');
    await render(over('board'), { board: { winner: 'contact' } as never });
    expect(headline()).toBe('Grandma wins');
  });
  it('shows for each person how many moves had AI help (criterion 43)', async () => {
    await render(over('resigned', { levels: [2, 0, 2, 2, 0, 3] }));
    const lines = [...m.host.querySelectorAll('[data-help-summary] li')].map((l) => text(l));
    // seat 0 is the local player: plies 0, 2, 4 -> 2 of 3; seat 1 is Grandma: plies 1, 3 (ply 5 is not recorded) -> 1 of 2
    expect(lines).toEqual(['You: AI help in 2 of 3 moves', 'Grandma: AI help in 1 of 2 moves']);
  });
  it('desync and a local error are an error card with the heading "The game has ended" (gallery 8.12, 8.23)', async () => {
    await render(over('desync', { commonPly: 3 }));
    expect(text(m.host.querySelector('.ml-alert__title'))).toBe('The game has ended');
    expect(text(m.host.querySelector('.ml-alert'))).toContain("The game ended because your app and Grandma's app no longer agree on the moves.");
    await render(over('local-error'));
    expect(text(m.host.querySelector('.ml-alert'))).toContain('The game ended because of an error in this app.');
  });
  it('the end actions: New challenge, Continue from here, Copy link, Back to the lobby; each calls its handler', async () => {
    const p = await render(over('opponent-resigned'));
    const all = [...m.host.querySelectorAll('.ml-ol-endacts button')];
    expect(all.map((b) => text(b))).toEqual(['New challenge', 'Continue from here', 'Copy link', 'Back to the lobby']);
    for (const b of all) await click(b);
    expect(p.onNewChallenge).toHaveBeenCalledTimes(1);
    expect(p.onContinue).toHaveBeenCalledTimes(1);
    expect(p.onCopy).toHaveBeenCalledTimes(1);
    expect(p.onBack).toHaveBeenCalledTimes(1);
  });
  it('the card is no live region of its own: the page has one announcer, which says the result once (criterion 67)', async () => {
    await render(over('opponent-resigned'));
    expect(m.host.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    expect(text(m.host.querySelector('.ml-result__said'))).toContain('Grandma resigned. You win.');
    expect(m.host.querySelector('.ml-result__said button')).toBeNull();
  });
  it('a game that could not be saved says so and offers "Copy link" (12.7)', async () => {
    await render(over('resigned', { saved: false }));
    expect(text(m.host)).toContain('This game could not be saved on this device. Copy its link to keep it.');
    await render(over('resigned', { saved: true }));
    expect(text(m.host)).not.toContain('could not be saved');
  });
  it('the result of "Copy link": copied, not possible (the link as text), failed', async () => {
    await render(over('left'), { copy: 'copied' });
    expect(text(m.host.querySelector('[data-copy-line]'))).toBe('Link copied');
    await render(over('left'), { copy: 'failed' });
    expect(text(m.host.querySelector('[data-copy-line]'))).toBe('The app could not copy the link. Select the link and copy it yourself.');
    expect(text(m.host.querySelector('[data-copy-line]'))).not.toBe('Link copied');
    await render(over('left'), { copy: 'unsupported', link: 'https://game.example/#g=v1.abc' });
    expect(text(m.host.querySelector('[data-copy-line]'))).toContain('This browser cannot copy or share. Select the link and copy it:');
    expect(text(m.host.querySelector('[data-copy-link]'))).toBe('https://game.example/#g=v1.abc');
    expect([...m.host.querySelectorAll('.ml-ol-endacts button')].map((b) => text(b))).not.toContain('Copy link'); // the button goes for this page load
  });
});

describe('ContinueRow ("Continue from here" in a live game, 11.4)', () => {
  const row = async (confirming: boolean) => {
    const h = { onAsk: vi.fn(), onConfirm: vi.fn(), onCancel: vi.fn() };
    await m.render(<ContinueRow name="Grandma" confirming={confirming} {...h} />);
    return h;
  };
  it('is a card with the button and the note that the game goes on here (gallery NEW_TAB)', async () => {
    const h = await row(false);
    expect(text(m.host.querySelector('h2'))).toBe('This position');
    expect(text(m.host.querySelector('button'))).toBe('Continue from here');
    expect(text(m.host)).toContain('Opens in a new tab. Your game with Grandma goes on here.');
    await click(m.host.querySelector('button'));
    expect(h.onAsk).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it('asks first and says that the co-players see AI help (criterion 37); the question starts on Cancel', async () => {
    const h = await row(true);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(text(dialog)).toContain('This opens the position in a new tab with full analysis. Your next move then counts as made with AI help, and everyone in this game sees that.');
    expect(text(document.activeElement)).toBe('Cancel');
    await click([...dialog.querySelectorAll('button')].find((b) => text(b) === 'Continue')!);
    expect(h.onConfirm).toHaveBeenCalledTimes(1);
    await click([...dialog.querySelectorAll('button')].find((b) => text(b) === 'Cancel')!);
    expect(h.onCancel).toHaveBeenCalledTimes(1);
  });
});

// ---- slice 5: the desync card with the cause and the two restart buttons (state 8.12; criterion 50)
// Oracle: the help spec, "Restarting a desynced game" and "Retries and restart": the over screen shows the cause when known (`mismatch` names different game settings; `illegal-move` and `rules` different rules and an update;
// `conflict` the common ply c; `wrong-ply`, `not-your-turn` and `protocol` a message that does not fit; an END `desync` carries no code, so no cause), the line "The common position is the last one that both apps confirmed ...",
// and two buttons: "Continue from the common position (ply [k])", the default with the focus, and "Continue from my position (ply [m])"; when c equals this side's history length, only the first one shows. The texts are
// those of the help spec's table, except "both apps" for "all apps" in a game of two (UI spec, "Final texts of slice 5"); the heading and the first sentence are the game spec's.
describe('OnlineResultCard after a desync (state 8.12; criterion 50)', () => {
  const baseProps = () => ({ name: 'Grandma', onNewChallenge: vi.fn(), onContinue: vi.fn(), onCopy: vi.fn(), onBack: vi.fn(), copy: null as null | 'copied' | 'unsupported' | 'failed', link: 'https://game.example/#g=v1.', board: null });
  const desync = (extra: object = {}) => gameView('over', { reason: 'desync', levels: [0, 0, 0, 0, 0] as never, commonPly: 3, cause: null, ...extra } as never);
  const restart = (extra: object = {}) => ({ commonPly: 3, ownPly: 5, onCommon: vi.fn(), onMine: vi.fn(), ...extra });
  const draw = async (g: ReturnType<typeof desync>, r: ReturnType<typeof restart> | undefined, extra: object = {}) => {
    const p = { ...baseProps(), ...extra };
    await m.render(<OnlineResultCard game={g as never} {...p} {...(r ? { restart: r } : {})} />);
    return p;
  };
  const buttons = (): HTMLButtonElement[] => [...m.host.querySelectorAll<HTMLButtonElement>('[data-restart] button')];
  it.each([
    ['mismatch', 'The apps use different game settings.'],
    ['illegal-move', 'The apps disagree on the rules. One of you may need to update the app.'],
    ['rules', 'The apps disagree on the rules. One of you may need to update the app.'],
    ['conflict', 'The move lists differ after ply 3.'],
    ['wrong-ply', 'An app sent a message that does not fit the game.'],
    ['not-your-turn', 'An app sent a message that does not fit the game.'],
    ['protocol', 'An app sent a message that does not fit the game.'],
  ])('the cause %s reads "%s"', async (cause, line) => {
    await draw(desync({ cause }), restart());
    expect(text(m.host.querySelector('[data-cause]'))).toBe(line);
  });
  it('shows no cause line when the side learned of the desync from an END (cause null)', async () => {
    await draw(desync({ cause: null }), restart());
    expect(m.host.querySelector('[data-cause]')).toBeNull();
  });
  it('says what the common position is and that this game stays saved', async () => {
    await draw(desync(), restart());
    expect(text(m.host.querySelector('[data-restart]'))).toContain('The common position is the last one that both apps confirmed. You can continue from there in a new game; this game stays saved as it ended.');
  });
  it('offers "Continue from the common position (ply 3)" with the focus and "Continue from my position (ply 5)", and each calls its handler', async () => {
    const r = restart();
    await draw(desync(), r);
    expect(buttons().map((b) => text(b))).toEqual(['Continue from the common position (ply 3)', 'Continue from my position (ply 5)']);
    expect(document.activeElement).toBe(buttons()[0]);
    await click(buttons()[1]!);
    expect(r.onMine).toHaveBeenCalledTimes(1);
    expect(r.onCommon).not.toHaveBeenCalled();
    await click(buttons()[0]!);
    expect(r.onCommon).toHaveBeenCalledTimes(1);
  });
  it('shows only the first button when the common ply is the length of this side\'s history (both sides of the boundary)', async () => {
    await draw(desync({ commonPly: 5 }), restart({ commonPly: 5, ownPly: 5 }));
    expect(buttons().map((b) => text(b))).toEqual(['Continue from the common position (ply 5)']);
    await draw(desync({ commonPly: 4 }), restart({ commonPly: 4, ownPly: 5 }));
    expect(buttons()).toHaveLength(2);
  });
  it('a common position at ply 0 is a new game: the button says ply 0', async () => {
    await draw(desync({ commonPly: 0 }), restart({ commonPly: 0, ownPly: 5 }));
    expect(text(buttons()[0])).toBe('Continue from the common position (ply 0)');
  });
  it('the game stays as it ended: "Continue from here" gives way to the two restart buttons, and the other end actions stay', async () => {
    await draw(desync(), restart());
    expect([...m.host.querySelectorAll('.ml-ol-endacts button')].map((b) => text(b))).toEqual(['New challenge', 'Copy link', 'Back to the lobby']);
  });
  it('shows no restart part for another end, also when the caller passes one', async () => {
    await m.render(<OnlineResultCard game={gameView('over', { reason: 'local-error', levels: [] as never } as never) as never} {...baseProps()} restart={restart()} />);
    expect(m.host.querySelector('[data-restart]')).toBeNull();
    await m.render(<OnlineResultCard game={gameView('over', { reason: 'resigned', levels: [] as never } as never) as never} {...baseProps()} restart={restart()} />);
    expect(m.host.querySelector('[data-restart]')).toBeNull();
  });
  it('reads German', async () => {
    i18n.setLanguage('de');
    await draw(desync({ cause: 'conflict' }), restart());
    expect(buttons().map((b) => text(b))).toEqual(['Ab der gemeinsamen Stellung weiterspielen (Halbzug 3)', 'Ab meiner Stellung weiterspielen (Halbzug 5)']);
    expect(text(m.host.querySelector('[data-cause]'))).toBe('Die Zuglisten unterscheiden sich nach Halbzug 3.');
  });
});

// ---- R15: the card of a game that a take-back ended, own and warning (help spec, Part G, "The over card after a take-back"; UI spec, criterion 87)
// Oracle: Part G: "Both sides show a warning card with two buttons, in this order: 1. 'Continue from the position after the take-back', the default with the focus: `restartOffer('common')`. 2. 'Continue from the original
// position': `restartOffer('mine')`", and "When `undoPly` equals the length of this side's stored history ... only the first button shows"; the keys are those of the UI spec, "Draft texts of 2026-12-18" (the texts wait for a
// writer, so the expected strings are read from the catalog under those keys). The card keeps the end actions of the desync card ("Continue from here" gives way to the buttons).
describe('OnlineResultCard after a take-back (R15; criterion 87)', () => {
  const baseProps = () => ({ name: 'Grandma', onNewChallenge: vi.fn(), onContinue: vi.fn(), onCopy: vi.fn(), onBack: vi.fn(), copy: null as null | 'copied' | 'unsupported' | 'failed', link: 'https://game.example/#g=v1.', board: null });
  const undone = (reason: 'undone' | 'opponent-undid', extra: object = {}) => gameView('over', { reason, levels: [0, 0, 0, 0, 0] as never, by: 0, undoPly: 3, commonPly: null, cause: null, ...extra } as never);
  const restart = (extra: object = {}) => ({ commonPly: 3, ownPly: 5, onCommon: vi.fn(), onMine: vi.fn(), ...extra });
  const T = (key: Parameters<typeof translateIn>[1], values?: Record<string, string | number>): string => translateIn('en', key, values);
  const draw = async (g: ReturnType<typeof undone>, r: ReturnType<typeof restart> | undefined) => {
    const p = baseProps();
    await m.render(<OnlineResultCard game={g as never} {...p} {...(r ? { restart: r } : {})} />);
    return p;
  };
  const buttons = (): HTMLButtonElement[] => [...m.host.querySelectorAll<HTMLButtonElement>('[data-restart] button')];
  it.each([
    ['undone', 'online.game.over.undone', 'online.restart.undone_line'],
    ['opponent-undid', 'online.game.over.opponent_undid', 'online.restart.opponent_undid_line'],
  ] as const)('%s: its own heading and its own line above the two buttons', async (reason, headingKey, lineKey) => {
    await draw(undone(reason), restart());
    expect(text(m.host.querySelector('h2'))).toBe(T(headingKey, { name: 'Grandma' }));
    expect(text(m.host.querySelector('[data-restart] p'))).toBe(T(lineKey, { name: 'Grandma' }));
    expect(m.host.querySelector('[data-cause]')).toBeNull();
  });
  it.each(['undone', 'opponent-undid'] as const)('%s: "after the take-back (ply 3)" has the focus, "original position (ply 5)" follows, and each calls its handler', async (reason) => {
    const r = restart();
    await draw(undone(reason), r);
    expect(buttons().map((b) => text(b))).toEqual([T('online.restart.after_undo', { k: 3 }), T('online.restart.original', { m: 5 })]);
    expect(document.activeElement).toBe(buttons()[0]);
    await click(buttons()[1]!);
    expect(r.onMine).toHaveBeenCalledTimes(1);
    expect(r.onCommon).not.toHaveBeenCalled();
    await click(buttons()[0]!);
    expect(r.onCommon).toHaveBeenCalledTimes(1);
  });
  it('shows only the first button when undoPly is the length of this side\'s history (both sides of the boundary)', async () => {
    await draw(undone('opponent-undid', { undoPly: 5 }), restart({ commonPly: 5, ownPly: 5 }));
    expect(buttons().map((b) => text(b))).toEqual([T('online.restart.after_undo', { k: 5 })]);
    await draw(undone('opponent-undid', { undoPly: 4 }), restart({ commonPly: 4, ownPly: 5 }));
    expect(buttons()).toHaveLength(2);
  });
  it('the other end actions stay and "Continue from here" gives way, as after a desync', async () => {
    await draw(undone('undone'), restart());
    expect([...m.host.querySelectorAll('.ml-ol-endacts button')].map((b) => text(b))).toEqual(['New challenge', 'Copy link', 'Back to the lobby']);
  });
});
