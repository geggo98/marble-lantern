// @vitest-environment jsdom
// The container of the challenge screens: which screen shows for which state of the online game, and what each answer calls (UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 7;
// criteria 28 (the IP choice is stored when a challenge is sent or accepted), 29 ("Withdraw challenge" calls cancelChallenge()), 30 (the incoming dialog stands only while the lobby shows),
// 31 (each end maps to one text), 64 and 81 (the results and the pending state of challenge())).
// Oracle: the game spec's "API for P6" (`challenge`, `answer`, `cancelChallenge`, `leave`, `relayChoice`), rule 6 (a suspended game ends before a challenge or an acceptance), rule 9 (glare);
// ADR 0007, rows S7 and S8 ("When the player sends or accepts the challenge, the app stores the choice for this contact: hidden if the box is ticked, direct if not"; a player who leaves the
// challenge screen without sending or accepting stores nothing); the UI spec's table for 7.29 ("from the tap until `challenge()` resolves or the view shows the game in `challenging`").
// The fake game is a scripted `OnlineGames`; it decides nothing: each test sets the view that the real one would show in that state.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text, tick } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import type { OnlineGames } from '../game/index.ts';
import type { GameView, OnlineGamesView, OnlineVariant } from '../game/types.ts';
import { clearDismissed } from './dismissed-cards';
import { ChallengeHost } from './ChallengeHost';
import type { ChallengeHostProps } from './ChallengeHost';
import { startMoves } from './testing/start-moves';

const V5: OnlineVariant = { jump: 'adjacent', rows: 5, camps: 'closed' };
const NOW = Date.UTC(2026, 11, 16, 10, 0, 0);
const GRANDMA = { id: 'g', name: 'Grandma', ipChoice: null } as const;
const OFFICE = { id: 'o', name: 'Office', ipChoice: 'direct' } as const;

const emptyView = (): OnlineGamesView => ({ active: true, connection: { kind: 'online' }, incoming: [], game: null, suspended: [] });
class FakeGames {
  v: OnlineGamesView = emptyView();
  listeners = new Set<(v: OnlineGamesView) => void>();
  challenge = vi.fn<OnlineGames['challenge']>(async () => 'sent');
  answer = vi.fn<OnlineGames['answer']>(async () => undefined);
  cancelChallenge = vi.fn<OnlineGames['cancelChallenge']>();
  leave = vi.fn<OnlineGames['leave']>(async () => undefined);
  relayChoice = vi.fn<OnlineGames['relayChoice']>();
  view = (): OnlineGamesView => this.v;
  subscribe = (l: (v: OnlineGamesView) => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  set(v: Partial<OnlineGamesView>): Promise<void> {
    this.v = { ...this.v, ...v };
    return act(async () => void [...this.listeners].forEach((l) => l(this.v)));
  }
}
const base = { contactId: 'g', gameId: 'game-1', role: 'host', variant: V5, players: 2, localSeat: 0, hostSeat: 0, kind: 'new', startPly: 0, seats: [], levels: [], rebuildAt: null } as const;
const game = (extra: Record<string, unknown>): GameView => ({ ...base, ...extra }) as unknown as GameView;
const incomingEntry = (extra: Record<string, unknown> = {}) => ({
  contactId: 'g', gameId: 'in-1', variant: V5, players: 2 as const, hostSeat: 0 as const, seat: 1 as const, third: { kind: 'none' as const }, blocked: null, kind: 'new' as const, start: [] as number[], arrivedAt: NOW, answerBy: NOW + 120_000, ...extra,
});

let m: Mounted;
let fake: FakeGames;
let store: { setContactSettings: ReturnType<typeof vi.fn<(id: string, patch: { ipChoice: 'direct' | 'hidden' }) => Promise<void>>> };
let closed: ReturnType<typeof vi.fn<() => void>>;
let announced: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(NOW));
  m = mount();
  i18n.setLanguage('en');
  fake = new FakeGames();
  store = { setContactSettings: vi.fn(async () => undefined) };
  closed = vi.fn<() => void>();
  announced = [];
});
afterEach(async () => {
  clearDismissed();
  await m.unmount();
  i18n.setLanguage('en');
  vi.useRealTimers();
});
const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="dialog"]');
const title = (): string => text(dialog() && document.getElementById(dialog()!.getAttribute('aria-labelledby')!));
const button = (name: string | RegExp): HTMLButtonElement => byText(dialog()!, 'button', name) as HTMLButtonElement;
const host = (extra: Partial<ChallengeHostProps> = {}) =>
  m.render(
    <ChallengeHost
      games={fake as unknown as OnlineGames}
      store={store}
      contacts={[GRANDMA, OFFICE]}
      globalHideIp={false}
      challengeTo={null}
      onChallengeClosed={closed}
      onChallengeFor={() => undefined}
      strip={<div />}
      showIncoming
      onAnnounce={(s) => announced.push(s)}
      onChangeIp={() => undefined}
      initialVariant={V5}
      {...extra}
    />,
  );
const settle = (): Promise<void> => tick(0, vi); // the timers are fake: the microtasks of the promises run inside act

describe('sending a challenge (states 7.1, 7.29; criteria 28, 64 and 81)', () => {
  it('shows nothing while no screen is called for', async () => {
    await host();
    expect(dialog()).toBeNull();
  });
  it('the first challenge to a contact stores the box of W-IP before the call: unticked is direct, ticked is hidden; the seats put the sender first; a new game has no start position', async () => {
    const order: string[] = [];
    store.setContactSettings.mockImplementation(async () => void order.push('store'));
    fake.challenge.mockImplementation(async () => (order.push('challenge'), 'sent'));
    await host({ challengeTo: 'g' });
    expect(title()).toBe('Challenge Grandma');
    await click(button('Send challenge'));
    await settle();
    expect(store.setContactSettings).toHaveBeenLastCalledWith('g', { ipChoice: 'direct' });
    expect(fake.challenge).toHaveBeenLastCalledWith({ variant: V5, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'g' }], start: [] });
    expect(order).toEqual(['store', 'challenge']);
    await m.render(<div />);
    await host({ challengeTo: 'g' });
    await click(dialog()!.querySelector('input[type="checkbox"]'));
    await click(button('Send challenge'));
    await settle();
    expect(store.setContactSettings).toHaveBeenLastCalledWith('g', { ipChoice: 'hidden' });
  });
  it('a stored choice is not written again, and a player who cancels stores nothing', async () => {
    await host({ challengeTo: 'o' });
    expect(text(dialog()!)).toContain('Direct: Office sees your IP address');
    await click(button('Send challenge'));
    await settle();
    expect(store.setContactSettings).not.toHaveBeenCalled();
    await m.render(<div />);
    await host({ challengeTo: 'g' });
    await click(button('Cancel'));
    expect(closed).toHaveBeenCalled();
    expect(store.setContactSettings).not.toHaveBeenCalled();
    expect(fake.challenge).toHaveBeenCalledTimes(1);
  });
  it('the global setting shows no notice and writes nothing', async () => {
    await host({ challengeTo: 'g', globalHideIp: true });
    expect(text(dialog()!)).toContain('Hidden in all games: through a Cloudflare server');
    await click(button('Send challenge'));
    await settle();
    expect(store.setContactSettings).not.toHaveBeenCalled();
  });
  it('7.29: while the call is pending the dialog shows the pending line and a second tap sends nothing; the dialog closes when the call says "sent"', async () => {
    let resolve!: (r: 'sent') => void;
    fake.challenge.mockImplementation(() => new Promise((r) => (resolve = r)));
    await host({ challengeTo: 'o' });
    await click(button('Send challenge'));
    await click(button('Send challenge'));
    expect(fake.challenge).toHaveBeenCalledTimes(1);
    expect(button('Send challenge').getAttribute('aria-disabled')).toBe('true');
    expect(text(dialog()!)).toContain('Checking whether Office is online …');
    expect(announced).toContain('Checking whether Office is online …');
    expect(closed).not.toHaveBeenCalled();
    await act(async () => resolve('sent'));
    expect(closed).toHaveBeenCalledTimes(1);
  });
  it('7.29: two taps in the same instant send once (the second finds the call pending before the page has drawn it)', async () => {
    fake.challenge.mockImplementation(() => new Promise(() => undefined));
    await host({ challengeTo: 'o' });
    const send = button('Send challenge');
    await act(async () => {
      send.click();
      send.click();
    });
    expect(fake.challenge).toHaveBeenCalledTimes(1);
  });
  it('7.29: the dialog closes as soon as the view shows the game in `challenging`, before the call resolves', async () => {
    fake.challenge.mockImplementation(() => new Promise(() => undefined));
    await host({ challengeTo: 'o' });
    await click(button('Send challenge'));
    await fake.set({ game: game({ contactId: 'o', phase: 'challenging', answerBy: NOW + 120_000 }) });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(title()).toBe('Challenge Office');
    expect(byText(dialog()!, 'button', 'Withdraw challenge')).not.toBeNull(); // the waiting screen replaced it
  });
  it.each(['busy', 'unsupported', 'hidden', 'not-connected'] as const)('%s keeps the dialog open with its error line and sends the next tap again', async (result) => {
    fake.challenge.mockImplementation(async () => result);
    await host({ challengeTo: 'o' });
    await click(button('Send challenge'));
    await settle();
    expect(dialog()!.querySelector('[role="alert"]')).not.toBeNull();
    expect(closed).not.toHaveBeenCalled();
    expect(button('Send challenge').hasAttribute('aria-disabled')).toBe(false); // the pending state ended
    await click(button('Send challenge'));
    await settle();
    expect(fake.challenge).toHaveBeenCalledTimes(2);
  });
  // Review finding (slice 3): "An error result after the dialog closed shows nothing." (UI spec, "Results of `challenge()`"). Oracle: that sentence; a dialog that opens afresh starts clean.
  // Contribution: kills the mutants "the result is applied although the dialog closed" and "the pending flag survives a close".
  it('a result that comes after the dialog closed shows nothing: cancel while the call is pending, an error result, then the dialog of another contact opens clean', async () => {
    let resolve!: (r: 'not-connected') => void;
    fake.challenge.mockImplementation(() => new Promise((r) => (resolve = r)));
    await host({ challengeTo: 'o' });
    await click(button('Send challenge'));
    await host({ challengeTo: null }); // Cancel: the page closes the dialog
    await act(async () => resolve('not-connected'));
    await host({ challengeTo: 'g' });
    expect(title()).toBe('Challenge Grandma');
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
    expect(text(dialog()!)).not.toContain('Checking whether');
    expect(button('Send challenge').hasAttribute('aria-disabled')).toBe(false);
  });
  it('a dialog that opens while the call of an earlier one is still pending is not pending, and the late result of the earlier call does not reach it', async () => {
    let resolve!: (r: 'busy') => void;
    fake.challenge.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    await host({ challengeTo: 'o' });
    await click(button('Send challenge'));
    await host({ challengeTo: null });
    await host({ challengeTo: 'g' });
    expect(text(dialog()!)).not.toContain('Checking whether');
    expect(button('Send challenge').hasAttribute('aria-disabled')).toBe(false);
    await act(async () => resolve('busy'));
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
    await click(button('Send challenge')); // the new dialog sends on its own
    expect(fake.challenge).toHaveBeenCalledTimes(2);
  });
  it('"offline" after the dialog closed shows no card either', async () => {
    let resolve!: (r: 'offline') => void;
    fake.challenge.mockImplementation(() => new Promise((r) => (resolve = r)));
    await host({ challengeTo: 'o' });
    await click(button('Send challenge'));
    await host({ challengeTo: null });
    await act(async () => resolve('offline'));
    expect(dialog()).toBeNull();
  });
  it('"offline" closes the dialog and shows state 7.8', async () => {
    fake.challenge.mockImplementation(async () => 'offline');
    await host({ challengeTo: 'o' });
    await click(button('Send challenge'));
    await settle();
    expect(closed).toHaveBeenCalledTimes(1);
    await host({ challengeTo: null }); // the page closed the dialog, as `onChallengeClosed` asks
    expect(text(dialog()!)).toContain('Office is not online any more.');
    await click(button('Back to the lobby'));
    expect(dialog()).toBeNull();
  });
  it('a start position goes out as a continued challenge', async () => {
    await host({ challengeTo: 'o', start: startMoves(1) });
    await click(button('Send challenge'));
    await settle();
    expect(fake.challenge.mock.calls[0]![0].start).toEqual(startMoves(1));
  });
});

describe('a challenge that was sent, and its ends (states 7.5, 7.6 to 7.8, 7.20 to 7.23; criteria 29 and 31)', () => {
  it('7.5: the waiting screen with "Withdraw challenge", which calls cancelChallenge()', async () => {
    await host();
    await fake.set({ game: game({ phase: 'challenging', answerBy: NOW + 94_000 }) });
    expect(title()).toBe('Challenge Grandma');
    expect(text(dialog()!)).toContain('You challenged Grandma to a new game. Waiting for the answer. The challenge ends in 94 seconds.');
    await click(button('Withdraw challenge'));
    expect(fake.cancelChallenge).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['declined', 'Grandma declined.'],
    ['no-answer', 'Grandma did not answer in time.'],
    ['busy', 'Grandma is playing another game.'],
    ['unsupported', "Grandma's app cannot play this game. One of you may need to update the app."],
    ['cancelled', 'The game was cancelled before it started.'],
    ['opponent-cancelled', 'The game was cancelled before it started.'],
    ['start-failed', 'The game could not start.'],
  ] as const)('over, not-started, %s: its card with a way back, and the card stays gone once it was closed', async (detail, line) => {
    await host();
    await fake.set({ game: game({ phase: 'over', reason: 'not-started', detail, saved: false, by: null, commonPly: null, cause: null }) });
    expect(text(dialog()!.querySelector('.ml-ol-msg'))).toBe(line);
    await click(button('Back to the lobby'));
    expect(dialog()).toBeNull();
    await fake.set({}); // the same view again
    expect(dialog()).toBeNull();
  });
  // Review finding (slice 3): the runner keeps a `not-started` game in the view until the next game starts, so a card that was closed must stay closed when the player leaves the Online tab and returns.
  // Oracle: UI spec, state 7.6 ("Back to the lobby" closes the card; nothing in the spec brings it back). Contribution: kills "the dismissal lives in the component".
  it('a card that was closed stays closed when the page is left and opened again (the host is mounted anew)', async () => {
    await host();
    await fake.set({ game: game({ phase: 'over', reason: 'not-started', detail: 'declined', saved: false, by: null, commonPly: null, cause: null }) });
    await click(button('Back to the lobby'));
    expect(dialog()).toBeNull();
    await m.render(<div />); // the Play tab: the host unmounts
    await host();
    expect(dialog()).toBeNull();
    expect(announced.filter((a) => a === 'Grandma declined.')).toHaveLength(1);
  });
  it('a game that ended later in the same way (another game ID) shows its own card again', async () => {
    await host();
    const over = (gameId: string) => game({ gameId, phase: 'over', reason: 'not-started', detail: 'declined', saved: false, by: null, commonPly: null, cause: null });
    await fake.set({ game: over('game-1') });
    await click(button('Back to the lobby'));
    await fake.set({ game: over('game-2') });
    expect(text(dialog()!.querySelector('.ml-ol-msg'))).toBe('Grandma declined.');
  });
  // Review finding (slice 3): while a card stood, a new challenge was invisible (the card won, and the lobby hid the notice). Oracle: UI spec, state 7.9 / criterion 30 (an incoming challenge is shown, and announced, wherever the player is).
  it('a challenge that arrives while a card of an ended challenge stands is shown as the incoming dialog; the card is back after the answer', async () => {
    await host();
    await fake.set({ game: game({ phase: 'over', reason: 'not-started', detail: 'declined', saved: false, by: null, commonPly: null, cause: null }) });
    expect(text(dialog()!.querySelector('.ml-ol-msg'))).toBe('Grandma declined.');
    await fake.set({ incoming: [incomingEntry({ contactId: 'o', gameId: 'in-2' })] });
    expect(title()).toBe('Office challenges you');
    expect(announced).toContain('Office challenges you to a new game. Office begins. The challenge ends in 120 seconds.');
    await click(button('Decline'));
    await fake.set({ incoming: [] });
    expect(text(dialog()!.querySelector('.ml-ol-msg'))).toBe('Grandma declined.');
  });
  it('a game that is playing shows none of these screens (the game screen is slice 4)', async () => {
    await host();
    await fake.set({ game: game({ phase: 'playing', turn: 'local', path: 'direct', interrupted: false, unconfirmed: false }) });
    expect(dialog()).toBeNull();
  });
});

describe('the start (states 7.11, 7.12 to 7.18; gap G6)', () => {
  it('7.11: the steps, and "Cancel" calls leave() of the loaded game', async () => {
    await host();
    await fake.set({ game: game({ phase: 'starting', session: { kind: 'handshake' }, relayBusy: null, relayRestartAt: null }) });
    expect(title()).toBe('Game with Grandma');
    await click(button('Cancel'));
    expect(fake.leave).toHaveBeenCalledTimes(1);
    expect(fake.leave).toHaveBeenCalledWith();
  });
  it('7.18: after a first try that failed "Try later" calls leave(), not relayChoice (gap G6: leave() sends CANCEL withdrawn, which the other side shows as one text for both reasons)', async () => {
    await host();
    await fake.set({ game: game({ phase: 'starting', session: { kind: 'failed', cause: 'no-path' }, relayBusy: null, relayRestartAt: null }) });
    await click(button('Try later'));
    expect(fake.leave).toHaveBeenCalledTimes(1);
    expect(fake.relayChoice).not.toHaveBeenCalled();
  });
  it('7.12 to 7.17: a relay that is busy asks W-RELAY-BUSY with the line of the view; "Try later" and "Play directly this time" call relayChoice', async () => {
    await host();
    await fake.set({ game: game({ phase: 'starting', session: { kind: 'failed', cause: 'relay-unavailable', relayLine: 'F' }, relayBusy: 'F', relayRestartAt: Date.UTC(2026, 11, 16, 16, 40) }) });
    expect(title()).toBe('Your IP address stays hidden');
    expect(text(dialog()!)).toContain('You and Grandma reached the time or data limit of the Cloudflare server for your games. These limits start again at');
    await click(button('Try later'));
    expect(fake.relayChoice).toHaveBeenLastCalledWith('try-later');
    await click(button('Play directly this time'));
    expect(fake.relayChoice).toHaveBeenLastCalledWith('direct-once');
    expect(fake.leave).not.toHaveBeenCalled();
  });
});

describe('an incoming challenge (states 7.9, 7.19, 7.27, 7.28; criterion 30)', () => {
  it('stands as a dialog while the lobby shows, and not otherwise (then the notice of the shell stands)', async () => {
    await host({ showIncoming: false });
    await fake.set({ incoming: [incomingEntry()] });
    expect(dialog()).toBeNull();
    await host({ showIncoming: true });
    expect(title()).toBe('Grandma challenges you');
    expect(announced).toEqual(['Grandma challenges you to a new game. Grandma begins. The challenge ends in 120 seconds.']);
  });
  it('"Accept" stores the choice of W-IP, then answers true; "Decline" answers false and stores nothing', async () => {
    const order: string[] = [];
    store.setContactSettings.mockImplementation(async () => void order.push('store'));
    fake.answer.mockImplementation(async () => void order.push('answer'));
    await host();
    await fake.set({ incoming: [incomingEntry()] });
    await click(dialog()!.querySelector('input[type="checkbox"]'));
    await click(button('Accept'));
    await settle();
    expect(store.setContactSettings).toHaveBeenLastCalledWith('g', { ipChoice: 'hidden' });
    expect(fake.answer).toHaveBeenLastCalledWith('g', true);
    expect(order).toEqual(['store', 'answer']);
    await m.render(<div />);
    await host();
    await click(button('Decline'));
    await settle();
    expect(fake.answer).toHaveBeenLastCalledWith('g', false);
    expect(store.setContactSettings).toHaveBeenCalledTimes(1);
  });
  it('7.27: a continued challenge shows the position and who moves next', async () => {
    await host();
    await fake.set({ incoming: [incomingEntry({ kind: 'continued', start: startMoves(1), variant: { ...V5, rows: 4 } })] });
    expect(text(dialog()!.querySelector('.ml-ol-kind'))).toBe('Continued game from ply 1');
    expect(dialog()!.querySelector('figure.ml-ol-preview')).not.toBeNull();
  });
  it('7.19: when the entry leaves while the dialog is open and the player did not answer, the dialog says that it ran out; "Close" ends it', async () => {
    await host();
    await fake.set({ incoming: [incomingEntry()] });
    await fake.set({ incoming: [] });
    expect(text(dialog()!.querySelector('.ml-ol-msg'))).toBe('The challenge from Grandma has ended. Challenge Grandma yourself, or ask for a new challenge.');
    await click(button('Close'));
    expect(dialog()).toBeNull();
  });
  it('7.19: a challenge that came and went while only the notice stood (no dialog) does not make the lobby say that it ran out', async () => {
    await host({ showIncoming: false });
    await fake.set({ incoming: [incomingEntry()] });
    await fake.set({ incoming: [] });
    await host({ showIncoming: true });
    expect(dialog()).toBeNull();
  });
  it('7.19: "Challenge Grandma" opens the challenge dialog for that contact', async () => {
    const onChallenge = vi.fn();
    await host({ onChallengeFor: onChallenge });
    await fake.set({ incoming: [incomingEntry()] });
    await fake.set({ incoming: [] });
    await click(button('Challenge Grandma'));
    expect(onChallenge).toHaveBeenCalledWith('g');
    expect(dialog()).toBeNull();
  });
  it('an entry that left because the player answered does not say that it ran out', async () => {
    await host();
    await fake.set({ incoming: [incomingEntry()] });
    await click(button('Accept'));
    await settle();
    await fake.set({ incoming: [], game: game({ phase: 'starting', session: null, relayBusy: null, relayRestartAt: null }) });
    expect(title()).toBe('Game with Grandma');
  });
  it('7.28: after the glare the yielding side sees the kept challenge with the note above it, not the card of the crossed challenge', async () => {
    await host();
    await fake.set({ incoming: [incomingEntry()], game: game({ phase: 'over', reason: 'not-started', detail: 'crossed', saved: false, by: null, commonPly: null, cause: null }) });
    expect(title()).toBe('Grandma challenges you');
    expect(text(dialog()!.querySelector('.ml-ol-msg'))).toContain('You and Grandma challenged each other at the same time.');
    expect(byText(dialog()!, 'button', 'Accept')).not.toBeNull();
  });
  it('7.28: without a kept challenge the crossed end is a card of its own', async () => {
    await host();
    await fake.set({ game: game({ phase: 'over', reason: 'not-started', detail: 'crossed', saved: false, by: null, commonPly: null, cause: null }) });
    expect(text(dialog()!.querySelector('.ml-ol-msg'))).toContain('You and Grandma challenged each other at the same time.');
    expect(byText(dialog()!, 'button', 'Back to the lobby')).not.toBeNull();
  });
});

describe('a stopped game ends before a new one (state 7.24; game spec, rule 6)', () => {
  const suspended = [{ contactId: 'o', gameId: 'old-1', updatedAt: NOW - 1000 }];
  it('before "Send challenge" the question comes first; nothing is sent until the player confirms; confirming ends the stopped game, then sends', async () => {
    const order: string[] = [];
    fake.leave.mockImplementation(async (id) => void order.push(`leave:${id}`));
    fake.challenge.mockImplementation(async () => (order.push('challenge'), 'sent'));
    await host({ challengeTo: 'g' });
    await fake.set({ suspended });
    await click(button('Send challenge'));
    await settle();
    expect(title()).toBe('End the game with Office?');
    expect(fake.challenge).not.toHaveBeenCalled();
    await click(button('End it and challenge Grandma'));
    await settle();
    expect(order).toEqual(['leave:old-1', 'challenge']);
  });
  it('"Cancel" sends nothing and leaves the stopped game alone', async () => {
    await host({ challengeTo: 'g' });
    await fake.set({ suspended });
    await click(button('Send challenge'));
    await settle();
    await click(button('Cancel'));
    await settle();
    expect(fake.challenge).not.toHaveBeenCalled();
    expect(fake.leave).not.toHaveBeenCalled();
  });
  it('before "Accept" the question comes first too', async () => {
    await host();
    await fake.set({ suspended, incoming: [incomingEntry()] });
    await click(button('Accept'));
    await settle();
    expect(title()).toBe('End the game with Office?');
    expect(fake.answer).not.toHaveBeenCalled();
  });
});
