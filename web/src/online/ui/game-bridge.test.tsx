// @vitest-environment jsdom
// The bridge between the online game and the play screen (UI spec, "Online parts inside eager components", slot table; flow 8; "The help levels"; criteria 33 to 43, 61, 63, 67, 68): it reads the view of the game and
// sets the slots of the play screen, and every control of those slots calls the API that the spec names. The game, the connection, the store and the controller are fakes; the slots are drawn with the real parts.
// Oracle: the spec's slot table and rules (the slot `engineOutput` allows engine output only after `setHelpLevel()` resolved; "the board's moves go to playLocal"; "End game and New game ask first"; "Continue from here asks
// first, then calls continueFromHere() and opens a new tab"; "one announcer sentence per change of state"; "a co-player's level change is announced once"; W-RELAY "stays for the first relayed game"), the game spec's draft
// texts and the gallery. Contribution: kills a slot that is missing or stale, a call that goes to the wrong API, engine output that shows before the raise is stored, a sentence announced twice, and a notice that never ends.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { i18n } from '../../i18n/i18n';
import { translateIn } from '../i18n/index';
import type { GameView, OnlineGamesView } from '../game/types.ts';
import { click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { currentPlaySlots, playCommands, setPlayCommands, setPlaySlots } from '../../online-shell/play-slots';
import type { PlaySlots } from '../../online-shell/play-slots';
import { forgetOpenedGame, openedGame } from './opened-game';
import { startGameBridge } from './game-bridge';
import type { GameBridgeDeps } from './game-bridge';
import { gameView, gamesView, link, online, seatsOf } from './testing/game-views';

interface Rig {
  deps: GameBridgeDeps;
  stop: () => void;
  set: (g: GameView | null, extra?: Partial<OnlineGamesView>) => Promise<void>;
  setConnection: (c: OnlineGamesView['connection']) => Promise<void>;
  controller: { state: { sideToMove: number; outcome: unknown; history: number[]; seats: string[] }; fire: () => void };
  games: Record<'playLocal' | 'resign' | 'undo' | 'leave' | 'reconnect' | 'rebuild' | 'setHelpLevel' | 'continueFromHere' | 'restartOffer', ReturnType<typeof vi.fn>>;
  onlineCore: { retryNow: ReturnType<typeof vi.fn> };
  store: { setRelayNoticeShown: ReturnType<typeof vi.fn> };
  slots: () => PlaySlots;
}
const flush = (): Promise<void> => act(async () => new Promise<void>((r) => setTimeout(r, 0)));

async function start(initial: GameView | null, o: { relayNoticeShown?: boolean; hideIp?: boolean; ipChoice?: 'hidden' | null; connection?: OnlineGamesView['connection'] } = {}): Promise<Rig> {
  let view = gamesView(initial, o.connection ? { connection: o.connection } : {});
  const gameListeners = new Set<(v: OnlineGamesView) => void>();
  const onlineListeners = new Set<(s: { connection: OnlineGamesView['connection'] }) => void>();
  const ctlListeners = new Set<() => void>();
  let connection = view.connection;
  const games = {
    playLocal: vi.fn(async () => undefined),
    resign: vi.fn(async () => undefined),
    undo: vi.fn(async () => 'ended' as const),
    leave: vi.fn(async () => undefined),
    reconnect: vi.fn(),
    rebuild: vi.fn(),
    setHelpLevel: vi.fn(async () => undefined),
    continueFromHere: vi.fn(async () => undefined),
    // after a desync: the common position at ply 3 and this side's own position at ply 5 (the offers of the game; the address is the game's, cut to that ply)
    restartOffer: vi.fn((from: 'common' | 'mine') => (from === 'common' ? { ply: 3, address: '#g=v1.COMMON' } : { ply: 5, address: '#g=v1.MINE' })),
  };
  const onlineCore = { retryNow: vi.fn() };
  const store = {
    setRelayNoticeShown: vi.fn(async () => undefined),
    contacts: async () => [{ id: 'contact-a', name: 'Grandma', ipChoice: o.ipChoice ?? null }],
    settings: async () => ({ onlineMode: true, hideIp: o.hideIp ?? false, lobbyOnly: false, relayNoticeShown: o.relayNoticeShown ?? true }),
    onChange: () => () => undefined,
  };
  const controller = { state: { sideToMove: 0, outcome: null as unknown, history: [] as number[], seats: ['human', 'remote'] }, fire: () => ctlListeners.forEach((l) => l()) };
  const deps: GameBridgeDeps = {
    games: { ...games, view: () => view, subscribe: (l: (v: OnlineGamesView) => void) => (gameListeners.add(l), () => void gameListeners.delete(l)) } as never,
    online: { ...onlineCore, state: () => ({ connection, contacts: {} }), subscribe: (l: never) => (onlineListeners.add(l), () => void onlineListeners.delete(l)) } as never,
    store: store as never,
    controller: { get state() { return controller.state; }, subscribe: (l: () => void) => (ctlListeners.add(l), () => void ctlListeners.delete(l)) } as never,
    goLobby: vi.fn(),
    openContactPage: vi.fn(),
    openNewTab: vi.fn(),
    href: () => 'https://game.example/#g=v1.',
    copy: vi.fn(async () => 'copied' as const),
    timeZone: 'UTC',
    storedHelpLevel: () => 'targets',
  };
  const stop = startGameBridge(deps);
  await flush();
  return {
    deps,
    stop,
    controller,
    games,
    onlineCore,
    store,
    slots: currentPlaySlots,
    set: async (g, extra = {}) => {
      view = gamesView(g, { connection, ...extra });
      await act(async () => gameListeners.forEach((l) => l(view)));
      await flush();
    },
    setConnection: async (c) => {
      connection = c;
      view = { ...view, connection: c };
      await act(async () => onlineListeners.forEach((l) => l({ connection: c })));
      await flush();
    },
  };
}

let m: Mounted;
let rig: Rig | null;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
  i18n.setLanguage('en');
  m = mount();
  rig = null;
});
afterEach(async () => {
  rig?.stop();
  setPlaySlots(null);
  setPlayCommands({});
  await m.unmount();
  i18n.setLanguage('en');
  vi.useRealTimers();
});
const draw = async (nodes: React.ReactNode): Promise<void> => m.render(<>{nodes}</>);
const slotsOf = (r: Rig): PlaySlots => r.slots();
const drawAll = async (s: PlaySlots): Promise<void> => draw(<>{s.strip}{s.note}{s.actionBar}{s.result}{s.menuRows}{s.guidesLine}{s.moveListNote}</>);
const dialogs = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];

describe('when the slots are set', () => {
  it('no slot without a game, with a challenge, with a start and with a game that did not start (criteria 84)', async () => {
    rig = await start(null);
    expect(Object.keys(slotsOf(rig))).toEqual([]);
    await rig.set(gameView('challenging'));
    expect(Object.keys(slotsOf(rig))).toEqual([]);
    await rig.set(gameView('starting'));
    expect(Object.keys(slotsOf(rig))).toEqual([]);
    await rig.set(gameView('over', { reason: 'not-started', detail: 'declined' }));
    expect(Object.keys(slotsOf(rig))).toEqual([]);
  });
  it('a game that syncs, plays, waits or has ended owns the board', async () => {
    rig = await start(gameView('syncing'));
    expect(slotsOf(rig).game).toEqual({ live: true });
    await rig.set(gameView('playing'));
    expect(slotsOf(rig).game).toEqual({ live: true });
    await rig.set(gameView('waiting-for-opponent'));
    expect(slotsOf(rig).game).toEqual({ live: true });
    await rig.set(gameView('over', { reason: 'resigned' }));
    expect(slotsOf(rig).game).toEqual({ live: false });
  });
  it('an offline game that the player starts takes the board from the finished online game: the slots go (P5 spec, "Interplay", rule 4)', async () => {
    rig = await start(gameView('over', { reason: 'resigned' }));
    expect(slotsOf(rig).game).toEqual({ live: false });
    rig.controller.state.seats = ['human', 'engine'];
    rig.controller.fire();
    await flush();
    expect(Object.keys(slotsOf(rig))).toEqual([]);
  });
  it('a game that the controller does not hold (the runner has not loaded its start position yet) owns nothing', async () => {
    rig = await start(gameView('syncing'));
    rig.controller.state.seats = ['human', 'engine'];
    rig.controller.fire();
    await flush();
    expect(Object.keys(slotsOf(rig))).toEqual([]);
  });
  it('stop() takes the slots back', async () => {
    rig = await start(gameView('playing'));
    expect(slotsOf(rig).game).toBeDefined();
    rig.stop();
    expect(Object.keys(currentPlaySlots())).toEqual([]);
  });
});

describe('the status line and the strip (criteria 61 and 68, state 8.13)', () => {
  it('syncing: the status line says why the board waits, the strip says "Sync", the note says what is checked', async () => {
    rig = await start(gameView('syncing'));
    const s = slotsOf(rig);
    expect(s.statusText).toBe('Checking that both boards match …');
    await drawAll(s);
    expect(text(m.host.querySelector('.ml-ol-conn__title'))).toBe('Sync');
    expect(text(m.host.querySelector('.ml-ol-gamenote'))).toBe('Checking that both boards match …');
  });
  it('playing, the local seat on turn: the app\'s own status ("Your move"); the co-player on turn: "Waiting for Grandma\'s move."', async () => {
    rig = await start(gameView('playing', { turn: 'local' }));
    expect(slotsOf(rig).statusText).toBeUndefined();
    rig.controller.state.sideToMove = 1;
    rig.controller.fire();
    await flush();
    expect(slotsOf(rig).statusText).toBe("Waiting for Grandma's move");
  });
  it('the strip follows the view: a lost connection shows "Reconnect", whose click asks the game', async () => {
    rig = await start(gameView('waiting-for-opponent', { cause: 'lost' }), { connection: { kind: 'waiting', cause: 'network', retryAt: 99 } });
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-ol-conn__title'))).toBe('Connection to Grandma lost');
    await click([...m.host.querySelectorAll('.ml-ol-conn__act button')].find((b) => text(b) === 'Reconnect')!);
    expect(rig.games.reconnect).toHaveBeenCalledWith('contact-a');
    expect(rig.onlineCore.retryNow).not.toHaveBeenCalled(); // `reconnect()` of the game connects the signal service itself when it has ended (D11)
  });
  it('"Contact page" opens the page of that contact', async () => {
    rig = await start(gameView('waiting-for-opponent', { cause: 'hidden' }));
    await drawAll(slotsOf(rig));
    await click(m.host.querySelector('.ml-ol-conn__act a'));
    expect(rig.deps.openContactPage).toHaveBeenCalledWith('contact-a');
  });
  it('a connect delay in a loaded game shows the short wait with the seconds (3.5)', async () => {
    rig = await start(gameView('playing'), { connection: { kind: 'delayed', attempt: 1, readyAt: Date.now() + 7_000 } });
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-ol-conn__title'))).toBe('Connecting. Please wait 7 seconds.');
  });
});

describe('"Rebuild connection" (criteria 38 and 63)', () => {
  it('a click calls rebuild() for that contact and shows "Rebuilding the connection to Grandma …" until the view changes', async () => {
    rig = await start(gameView('playing'));
    await drawAll(slotsOf(rig));
    const button = [...m.host.querySelectorAll('.ml-ol-conn__act button')].find((b) => text(b) === 'Rebuild connection')!;
    await click(button);
    expect(rig.games.rebuild).toHaveBeenCalledWith('contact-a');
    await flush();
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-ol-gamenote'))).toBe('Rebuilding the connection to Grandma …');
    await rig.set(gameView('syncing'));
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-ol-gamenote'))).toBe('Checking that both boards match …');
  });
  it('a rebuild that waits for the budget: the control stays disabled in its slot, the note has no number, no line says "Sync paused"', async () => {
    rig = await start(gameView('playing', { rebuildAt: Date.now() + 9_000 }));
    await drawAll(slotsOf(rig));
    const b = [...m.host.querySelectorAll('.ml-ol-conn__act button')].find((x) => text(x) === 'Rebuild connection')!;
    expect(b.getAttribute('aria-disabled')).toBe('true');
    await click(b);
    expect(rig.games.rebuild).not.toHaveBeenCalled();
    expect(text(m.host.querySelector('.ml-ol-gamenote'))).toBe('Rebuilding the connection to Grandma …');
    expect(m.host.textContent).not.toContain('Sync paused');
  });
});

describe('the help disclosure (criteria 33 to 36)', () => {
  it('the badges, the names of the seats and the AI marks come from the view', async () => {
    rig = await start(gameView('playing', { seats: seatsOf('targets', 'ai', true), levels: [0, 2, 0, 2, 1] as never }));
    const s = slotsOf(rig);
    await draw(<>{s.seatBadge!(0)}|{s.seatBadge!(1)}</>);
    expect(text(m.host)).toBe('Targets|AI help (last known)');
    expect([s.seatName!(0), s.seatName!(1)]).toEqual(['You', 'Grandma']);
    await draw(<>{[0, 1, 2, 3, 4].map((i) => <span key={i}>{s.moveMark!(i)}</span>)}</>);
    expect([...m.host.children].map((x) => x.querySelector('[data-move-mark]') !== null)).toEqual([false, true, false, true, false]);
    await draw(s.moveListNote);
    // a new game has no start position: the note explains the mark only (regression: it read "Moves up to ply 0 are the start position")
    expect(text(m.host)).toBe('AI: made with AI help.');
  });
  it('no mark and no list note while no move was made with AI help and no start position exists', async () => {
    rig = await start(gameView('playing', { levels: [0, 1, 0] as never }));
    expect(slotsOf(rig).moveListNote).toBeUndefined();
    expect(slotsOf(rig).moveMark!(1)).toBeNull();
  });
  it('a continued game names its start position in the list note: moves up to ply k', async () => {
    rig = await start(gameView('playing', { kind: 'continued', startPly: 3, levels: [3, 3, 3, 0] as never }));
    await draw(slotsOf(rig).moveListNote);
    // no move has a mark yet, so the note does not explain one (regression: "AI: made with AI help." stood without any mark)
    expect(text(m.host)).toBe('Moves up to ply 3 are the start position.');
    await rig.set(gameView('playing', { kind: 'continued', startPly: 3, levels: [3, 3, 3, 0, 2] as never }));
    await draw(slotsOf(rig).moveListNote);
    expect(text(m.host)).toBe('AI: made with AI help. Moves up to ply 3 are the start position.');
  });
  it('the line in "Move guides" names the level that the play screen reported', async () => {
    rig = await start(gameView('playing'));
    await slotsOf(rig).reportHelp!('targets');
    await flush();
    await draw(slotsOf(rig).guidesLine);
    expect(text(m.host)).toBe('Everyone in this game sees which help you use: “Targets”. Moves you make with AI help are marked.');
  });
});

describe('the help level before the first HELLO (UI slice 4, found by the browser test: the co-player read "No help" and then "Targets")', () => {
  // Oracle: help spec, "Disclosure": the level goes to the co-player "with each session's HELLO"; P5 `setHelpLevel`: "Without a loaded game it only remembers the level". So the app reports the stored level of
  // the guide card when a game shows up, before the first HELLO leaves, and not only when the play screen mounts its slots. Contribution: kills a HELLO that carries a level that the player never had.
  it('reports the stored level once for each game that shows up, in whatever phase it is first seen', async () => {
    rig = await start(null);
    expect(rig.games.setHelpLevel).not.toHaveBeenCalled();
    await rig.set(gameView('challenging'));
    expect(rig.games.setHelpLevel.mock.calls).toEqual([['targets']]);
    await rig.set(gameView('starting'));
    expect(rig.games.setHelpLevel).toHaveBeenCalledTimes(1);
    await rig.set(gameView('syncing'));
    expect(rig.games.setHelpLevel).toHaveBeenCalledTimes(1);
    await rig.set(gameView('over', { reason: 'left', gameId: 'game-2' }));
    expect(rig.games.setHelpLevel).toHaveBeenCalledTimes(2);
  });
  it('a failing report does not stop the bridge', async () => {
    rig = await start(null);
    rig.games.setHelpLevel.mockRejectedValueOnce(new Error('refused'));
    await rig.set(gameView('challenging'));
    await rig.set(gameView('syncing'));
    expect(slotsOf(rig).game).toEqual({ live: true });
  });
});

describe('engine output waits for the raise of the help level (criterion 35)', () => {
  it('below ai the strip gives way to the line; a raise to ai allows engine output only after setHelpLevel resolved', async () => {
    rig = await start(gameView('playing'));
    expect(slotsOf(rig).engineOutput!.allowed).toBe(false);
    let resolve!: () => void;
    rig.games.setHelpLevel.mockImplementationOnce(() => new Promise<void>((r) => (resolve = r)));
    const reported = slotsOf(rig).reportHelp!('ai');
    await flush();
    expect(rig.games.setHelpLevel).toHaveBeenCalledWith('ai');
    expect(slotsOf(rig).engineOutput!.allowed).toBe(false); // the raise is not stored yet
    resolve();
    await reported;
    await flush();
    expect(slotsOf(rig).engineOutput!.allowed).toBe(true);
  });
  it('a change back to targets takes the engine output away at once, and none shows for a level below ai', async () => {
    rig = await start(gameView('playing'));
    await slotsOf(rig).reportHelp!('ai');
    await flush();
    expect(slotsOf(rig).engineOutput!.allowed).toBe(true);
    let resolve!: () => void;
    rig.games.setHelpLevel.mockImplementationOnce(() => new Promise<void>((r) => (resolve = r)));
    void slotsOf(rig).reportHelp!('targets');
    await flush();
    expect(slotsOf(rig).engineOutput!.allowed).toBe(false); // before the call has resolved
    resolve();
  });
  it('a raise that resolves after the player lowered the level again does not allow engine output (the report that is newest decides)', async () => {
    rig = await start(gameView('playing'));
    let resolve!: () => void;
    rig.games.setHelpLevel.mockImplementationOnce(() => new Promise<void>((r) => (resolve = r)));
    const raise = slotsOf(rig).reportHelp!('ai');
    await flush();
    await slotsOf(rig).reportHelp!('none'); // the player went back to "Off" while the raise was on its way
    resolve();
    await raise;
    await flush();
    expect(slotsOf(rig).engineOutput!.allowed).toBe(false);
  });
  it('after the game the engine output is allowed again, whatever the level', async () => {
    rig = await start(gameView('playing'));
    await rig.set(gameView('over', { reason: 'opponent-resigned' }));
    expect(slotsOf(rig).engineOutput?.allowed ?? true).toBe(true);
  });
  it('the line stands where the strip stands, in the words of the help spec', async () => {
    rig = await start(gameView('playing'));
    await draw(slotsOf(rig).engineOutput!.line);
    expect(text(m.host)).toContain('In an online game, the advantage bar and “Explain this position” count as AI help.');
  });
  it('a failing report leaves the engine output off', async () => {
    rig = await start(gameView('playing'));
    rig.games.setHelpLevel.mockRejectedValueOnce(new Error('refused'));
    await slotsOf(rig).reportHelp!('ai').catch(() => undefined);
    await flush();
    expect(slotsOf(rig).engineOutput!.allowed).toBe(false);
  });
});

describe('a board that takes no move (criterion 68)', () => {
  it('is inert while the boards are checked and after the game; it takes moves while the game plays and while it waits (a move may be made while waiting)', async () => {
    rig = await start(gameView('syncing'));
    expect(slotsOf(rig).boardInert).toBe(true);
    await rig.set(gameView('playing'));
    expect(slotsOf(rig).boardInert).toBe(false);
    await rig.set(gameView('waiting-for-opponent', { cause: 'lost' }));
    expect(slotsOf(rig).boardInert).toBe(false);
    await rig.set(gameView('over', { reason: 'left' }));
    expect(slotsOf(rig).boardInert).toBe(true);
  });
});

describe('the board and the action bar', () => {
  it('the board\'s moves go to playLocal', async () => {
    rig = await start(gameView('playing'));
    await slotsOf(rig).playMove!(42);
    expect(rig.games.playLocal).toHaveBeenCalledWith(42);
  });
  it('"End game" asks first, on Cancel; Cancel changes nothing, the confirmation calls leave() (criterion 41)', async () => {
    rig = await start(gameView('playing'));
    await drawAll(slotsOf(rig));
    await click([...m.host.querySelectorAll('button')].find((b) => text(b) === 'End game')!);
    await drawAll(slotsOf(rig));
    expect(dialogs()).toHaveLength(1);
    expect(text(dialogs()[0]!.querySelector('h2'))).toBe('End the game with Grandma?');
    expect(rig.games.leave).not.toHaveBeenCalled();
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'Cancel')!);
    await drawAll(slotsOf(rig));
    expect(dialogs()).toHaveLength(0);
    expect(rig.games.leave).not.toHaveBeenCalled();
    await click([...m.host.querySelectorAll('button')].find((b) => text(b) === 'End game')!);
    await drawAll(slotsOf(rig));
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'End game')!);
    expect(rig.games.leave).toHaveBeenCalledTimes(1);
  });
  it('after "End game" the focus lands on the headline of the result card (the button that opened the question is disabled by then); a game that the co-player ends takes no focus', async () => {
    // Oracle: UI spec, "Accessibility", rule 1 ("focus returns to the control that opened it", SC 2.4.3) and criterion 60 ("end game"); decision of this fix: the opener of "End game" is disabled once the game is over, so the focus goes to the
    // first thing the card says. Contribution: kills a focus that falls to the page after "End game", and a card that takes the focus from a player who did not end the game.
    rig = await start(gameView('playing'));
    await drawAll(slotsOf(rig));
    const endButton = [...m.host.querySelectorAll('button')].find((b) => text(b) === 'End game')!;
    endButton.focus();
    await click(endButton);
    await drawAll(slotsOf(rig));
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'End game')!);
    await flush();
    await rig.set(gameView('over', { reason: 'left' }));
    await drawAll(slotsOf(rig));
    await flush();
    const heading = m.host.querySelector('.ml-result__headline, .ml-alert__title');
    expect(heading, 'the card of the end stands').not.toBeNull();
    expect(document.activeElement, `focus is on ${document.activeElement?.tagName}`).toBe(heading);
    rig.stop();
    setPlaySlots(null);
    await draw(null); // the first card goes, and its focus with it
    expect(document.activeElement).toBe(document.body);
    rig = await start(gameView('playing'));
    await rig.set(gameView('over', { reason: 'opponent-resigned' }));
    await drawAll(slotsOf(rig));
    await flush();
    expect(document.activeElement).toBe(document.body);
  });
  it('"Resign" calls resign() at once', async () => {
    rig = await start(gameView('playing'));
    await drawAll(slotsOf(rig));
    await click([...m.host.querySelectorAll('button')].find((b) => text(b) === 'Resign')!);
    expect(rig.games.resign).toHaveBeenCalledTimes(1);
  });
  it('"New game" in a live game asks first; the confirmation leaves the game and then lets the app open its dialog', async () => {
    rig = await start(gameView('playing'));
    const proceed = vi.fn();
    slotsOf(rig).newGame!(proceed);
    await flush();
    await drawAll(slotsOf(rig));
    expect(proceed).not.toHaveBeenCalled();
    expect(dialogs()).toHaveLength(1);
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'End game')!);
    await flush();
    expect(rig.games.leave).toHaveBeenCalledTimes(1);
    expect(proceed).toHaveBeenCalledTimes(1);
  });
  it('"New game" after the game, or with Cancel, never leaves a game that has ended; after Cancel nothing proceeds', async () => {
    rig = await start(gameView('over', { reason: 'left' }));
    const proceed = vi.fn();
    slotsOf(rig).newGame!(proceed);
    expect(proceed).toHaveBeenCalledTimes(1); // nothing to ask: the game is over
    expect(rig.games.leave).not.toHaveBeenCalled();
    await rig.set(gameView('playing'));
    const again = vi.fn();
    slotsOf(rig).newGame!(again);
    await flush();
    await drawAll(slotsOf(rig));
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'Cancel')!);
    expect(again).not.toHaveBeenCalled();
    expect(rig.games.leave).not.toHaveBeenCalled();
  });
});

describe('"Continue from here" in a live game (criterion 37)', () => {
  it('asks first and says what the others see; the confirmation calls continueFromHere() and then opens the new tab with the address of the game', async () => {
    rig = await start(gameView('playing'));
    await drawAll(slotsOf(rig));
    await click([...m.host.querySelectorAll('button')].find((b) => text(b) === 'Continue from here')!);
    await drawAll(slotsOf(rig));
    expect(text(dialogs()[0]!)).toContain('Your next move then counts as made with AI help, and everyone in this game sees that.');
    expect(rig.games.continueFromHere).not.toHaveBeenCalled();
    expect(rig.deps.openNewTab).not.toHaveBeenCalled();
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'Continue')!);
    await flush();
    expect(rig.games.continueFromHere).toHaveBeenCalledTimes(1);
    expect(rig.deps.openNewTab).toHaveBeenCalledWith('https://game.example/#g=v1.');
  });
  it('opens the tab in the task of the click, not after continueFromHere() has resolved (a browser lets a popup open only while the click\'s activation lasts, and WebKit does not carry it across the wait for the database)', async () => {
    // Oracle: the game spec, "Continuing a position" ("From a live game the continuation opens in a new browser tab") and the review of UI slice 4 (finding 4: `window.open` after an `await` is blocked in browsers that
    // do not carry the user activation across it, and the level was forced to `ai` all the same). Contribution: kills an `openNewTab` that is chained to the promise of `continueFromHere()`.
    rig = await start(gameView('playing'));
    let resolve!: () => void;
    rig.games.continueFromHere.mockImplementation(() => new Promise<void>((r) => void (resolve = r)));
    await drawAll(slotsOf(rig));
    await click([...m.host.querySelectorAll('button')].find((b) => text(b) === 'Continue from here')!);
    await drawAll(slotsOf(rig));
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'Continue')!);
    expect(rig.games.continueFromHere).toHaveBeenCalledTimes(1);
    expect(rig.deps.openNewTab, 'the promise of continueFromHere() is still pending').toHaveBeenCalledWith('https://game.example/#g=v1.');
    resolve();
    await flush();
    expect(rig.deps.openNewTab).toHaveBeenCalledTimes(1);
  });
  it('a continueFromHere() that fails does not open a second tab and does not stop the bridge', async () => {
    rig = await start(gameView('playing'));
    rig.games.continueFromHere.mockRejectedValue(new Error('no'));
    await drawAll(slotsOf(rig));
    await click([...m.host.querySelectorAll('button')].find((b) => text(b) === 'Continue from here')!);
    await drawAll(slotsOf(rig));
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'Continue')!);
    await flush();
    expect(rig.deps.openNewTab).toHaveBeenCalledTimes(1);
    expect(slotsOf(rig).game).toEqual({ live: true });
  });
  it('Cancel does neither', async () => {
    rig = await start(gameView('playing'));
    await drawAll(slotsOf(rig));
    await click([...m.host.querySelectorAll('button')].find((b) => text(b) === 'Continue from here')!);
    await drawAll(slotsOf(rig));
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'Cancel')!);
    expect(rig.games.continueFromHere).not.toHaveBeenCalled();
    expect(rig.deps.openNewTab).not.toHaveBeenCalled();
  });
  it('the row stands in a live game and not after it', async () => {
    rig = await start(gameView('playing'));
    expect(slotsOf(rig).menuRows).toBeDefined();
    await rig.set(gameView('over', { reason: 'left' }));
    expect(slotsOf(rig).menuRows).toBeUndefined();
  });
});

// slice 5, state 8.12 and criterion 50. Oracle: the help spec, "Restarting a desynced game" (each button opens the dialog "Continue this game?" on this side's history cut to its ply, so the position is a link; with c equal to the
// length of the history only the first button shows) and the UI spec, "The help levels of an opened game", item 5 ("The desync card remembers its entry the same way, with `restartOffer(...).address` and the levels of the game
// view, before it opens the dialog"). Contribution: the `restart` prop of the result card, built from the two offers, and the command `continueAt` of the app.
describe('after a desync (state 8.12)', () => {
  const desynced = (extra: object = {}) => gameView('over', { reason: 'desync', commonPly: 3, cause: 'conflict', levels: [0, 2, 0, 2, 1] as never, ...extra } as never);
  const press = async (label: RegExp): Promise<void> => click([...m.host.querySelectorAll('[data-restart] button')].find((b) => label.test(text(b)))!);
  beforeEach(() => forgetOpenedGame());
  it('the card names the plies of the two offers, and the buttons remember the levels under the address of their offer and open the dialog there', async () => {
    rig = await start(desynced());
    const continueAt = vi.fn();
    setPlayCommands({ continueAt });
    await drawAll(slotsOf(rig));
    expect([...m.host.querySelectorAll('[data-restart] button')].map((b) => text(b))).toEqual(['Continue from the common position (ply 3)', 'Continue from my position (ply 5)']);
    await press(/common position/);
    expect(rig.games.restartOffer).toHaveBeenCalledWith('common');
    expect(continueAt).toHaveBeenLastCalledWith('#g=v1.COMMON');
    expect(openedGame('#g=v1.COMMON')).toEqual({ address: '#g=v1.COMMON', levels: [0, 2, 0], sourceName: 'Grandma' }); // the first 3 levels: the moves of the position
    await press(/my position/);
    expect(rig.games.restartOffer).toHaveBeenLastCalledWith('mine');
    expect(continueAt).toHaveBeenLastCalledWith('#g=v1.MINE');
    expect(openedGame('#g=v1.MINE')).toEqual({ address: '#g=v1.MINE', levels: [0, 2, 0, 2, 1], sourceName: 'Grandma' });
  });
  it('shows one button when the common ply is the length of this side\'s history', async () => {
    rig = await start(desynced({ commonPly: 5 }));
    rig.games.restartOffer.mockImplementation((from: 'common' | 'mine') => (from === 'common' ? { ply: 5, address: '#g=v1.MINE' } : { ply: 5, address: '#g=v1.MINE' }));
    await rig.set(desynced({ commonPly: 5 })); // the card is built again with the new offers
    await drawAll(slotsOf(rig));
    expect([...m.host.querySelectorAll('[data-restart] button')].map((b) => text(b))).toEqual(['Continue from the common position (ply 5)']);
  });
  it('no restart part for a game that ended in another way, or when the game has no offer', async () => {
    rig = await start(gameView('over', { reason: 'resigned', levels: [0, 0] as never }));
    await drawAll(slotsOf(rig));
    expect(m.host.querySelector('[data-restart]')).toBeNull();
    rig.games.restartOffer.mockReturnValue(null);
    await rig.set(desynced());
    await drawAll(slotsOf(rig));
    expect(m.host.querySelector('[data-restart]')).toBeNull();
  });
});

describe('the end of a game', () => {
  it('the result card replaces the app\'s card; the end actions work', async () => {
    rig = await start(gameView('over', { reason: 'opponent-resigned', levels: [0, 0, 0] as never }));
    setPlayCommands({ continueHere: vi.fn() });
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-result__headline'))).toBe('Grandma resigned. You win.');
    const press = async (label: string): Promise<void> => click([...m.host.querySelectorAll('.ml-ol-endacts button')].find((b) => text(b) === label)!);
    await press('New challenge');
    expect(rig.deps.goLobby).toHaveBeenCalledWith('contact-a', 'challenge');
    await press('Back to the lobby');
    expect(rig.deps.goLobby).toHaveBeenLastCalledWith('contact-a');
    await press('Continue from here');
    expect(playCommands().continueHere).toHaveBeenCalledTimes(1);
  });
  it('"Copy link" copies the address of the game and announces it', async () => {
    rig = await start(gameView('over', { reason: 'left' }));
    await drawAll(slotsOf(rig));
    await click([...m.host.querySelectorAll('.ml-ol-endacts button')].find((b) => text(b) === 'Copy link')!);
    await flush();
    expect(rig.deps.copy).toHaveBeenCalledWith('https://game.example/#g=v1.');
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('[data-copy-line]'))).toBe('Link copied');
    expect(slotsOf(rig).announcement).toBe('Link copied');
  });
  it('a win on the board names the winner from the controller: the local seat, or the co-player', async () => {
    rig = await start(gameView('over', { reason: 'board', localSeat: 0 }));
    rig.controller.state.outcome = { kind: 'win', winner: 0 };
    rig.controller.fire();
    await flush();
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-result__headline'))).toBe('You win');
    rig.controller.state.outcome = { kind: 'win', winner: 1 };
    rig.controller.fire();
    await flush();
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-result__headline'))).toBe('Grandma wins');
  });
});

describe('the sentences of the announcer (criteria 34 and 67)', () => {
  it('says one sentence per change of state, with the title and the note, and nothing again while nothing changes', async () => {
    rig = await start(gameView('syncing'));
    expect(slotsOf(rig).announcement).toBe('Sync. Checking that both boards match …');
    await rig.set(gameView('playing', { turn: 'local' }));
    expect(slotsOf(rig).announcement).toBe('Direct connection to Grandma');
    const before = slotsOf(rig);
    await rig.set(gameView('playing', { turn: 1 })); // the turn changes, the state of the connection does not
    expect(slotsOf(rig).announcement).toBe('Direct connection to Grandma');
    expect(before.announcement).toBe(slotsOf(rig).announcement);
    await rig.set(gameView('waiting-for-opponent', { cause: 'lost', auto: true }));
    expect(slotsOf(rig).announcement).toBe(
      'Connection to Grandma lost. The connection to Grandma was lost. The app is trying to reconnect. The game waits; you can still make your move, and Grandma gets it after the reconnect.',
    );
  });
  // Oracle: W-ENDED "relay limit" (ADR 0007) names the local time at which the limits restart, and the announcer says what the note shows (spec, "Accessibility", rule 3). Regression: the sentence read
  // "start again at  at the latest" (the time was left empty). The clock is 2026-12-16T10:00Z and the zone UTC, so the next 00:00 UTC reads "00:00".
  it('the relay limit is said with the time at which the limits restart, as the note shows it', async () => {
    rig = await start(gameView('waiting-for-opponent', { cause: 'relay-limit' }));
    expect(slotsOf(rig).announcement).toBe(
      'Server limit reached. The game reached the time or data limit of the Cloudflare server. These limits start again at 00:00 at the latest; before then, a new game through this server can fail. The game waits until you reconnect.',
    );
  });
  // Oracle: the title of the connect delay is a full sentence that ends with a full stop (gallery, `GAME_STRIP` "game-wait"); the sentences of the announcer join as written prose. Regression: "seconds.. Grandma's".
  it('a title that ends with a full stop gets no second one before the note', async () => {
    rig = await start(gameView('playing', { unconfirmed: true }));
    await rig.setConnection({ kind: 'delayed', attempt: 1, readyAt: Date.now() + 7_000 });
    expect(slotsOf(rig).announcement).toBe("Connecting. Please wait 7 seconds. Grandma's app has not confirmed your move yet.");
  });
  it('says "Sync paused. The app goes on by itself." for a link that stands still (criterion 62), and "Sync" again when it goes on', async () => {
    rig = await start(gameView('syncing', { players: 3, links: [link({ phase: 'syncing', syncPaused: true })] } as never));
    expect(slotsOf(rig).announcement).toContain('Sync paused. The app goes on by itself.');
    await rig.set(gameView('syncing', { players: 3, links: [link({ phase: 'syncing', syncPaused: false })] } as never));
    expect(slotsOf(rig).announcement).toContain('Sync');
    expect(slotsOf(rig).announcement).not.toContain('Sync paused');
  });
  it('a co-player\'s change of level is announced once: "Grandma now plays with AI help." (criterion 34)', async () => {
    rig = await start(gameView('playing', { seats: seatsOf('none', 'none') }));
    await rig.set(gameView('playing', { seats: seatsOf('none', 'ai') }));
    expect(slotsOf(rig).announcement).toBe('Grandma now plays with AI help.');
    await rig.set(gameView('playing', { seats: seatsOf('none', 'ai'), turn: 1 }));
    // the same level again says nothing new: the sentence stays what it was and is not set a second time
    expect(slotsOf(rig).announcement).toBe('Grandma now plays with AI help.');
    await rig.set(gameView('playing', { seats: seatsOf('none', 'targets'), turn: 1 }));
    expect(slotsOf(rig).announcement).toBe('Grandma now plays with targets.');
  });
  it('the own level and a first HELLO are no change of a co-player\'s level', async () => {
    rig = await start(gameView('playing', { seats: seatsOf('none', null) }));
    const first = slotsOf(rig).announcement;
    await rig.set(gameView('playing', { seats: seatsOf('ai', null) })); // the own level changes
    expect(slotsOf(rig).announcement).toBe(first);
    await rig.set(gameView('playing', { seats: seatsOf('ai', 'ai') })); // the first HELLO of the co-player
    expect(slotsOf(rig).announcement).toBe(first);
  });
  it('the end of a game is said once, with the result', async () => {
    rig = await start(gameView('playing'));
    await rig.set(gameView('over', { reason: 'opponent-resigned' }));
    expect(slotsOf(rig).announcement).toBe('Grandma resigned. You win.');
  });
});

describe('W-RELAY: the notice of the first relayed game (state 8.2)', () => {
  it('stands as the note while the game is relayed and the setting is off, with the second sentence only while the IP address is hidden', async () => {
    rig = await start(gameView('playing', { path: 'relay' }), { relayNoticeShown: false });
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-ol-gamenote'))).toBe('Connected through a Cloudflare server.');
    rig.stop();
    rig = await start(gameView('playing', { path: 'ws', relayOnly: true }), { relayNoticeShown: false, hideIp: true });
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-ol-gamenote'))).toBe('Connected through a Cloudflare server. Grandma does not get your IP address in this game.');
    rig.stop();
    rig = await start(gameView('playing', { path: 'ws', relayOnly: true }), { relayNoticeShown: false, ipChoice: 'hidden' });
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-ol-gamenote'))).toContain('does not get your IP address in this game');
    rig.stop();
    rig = await start(gameView('playing', { path: 'ws', relayOnly: false }), { relayNoticeShown: false, hideIp: true });
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-ol-gamenote'))).toBe('Connected through a Cloudflare server.');
  });
  it('is written as shown when that game ends, once, and never for a direct game or a notice already shown', async () => {
    rig = await start(gameView('playing', { path: 'relay' }), { relayNoticeShown: false });
    expect(rig.store.setRelayNoticeShown).not.toHaveBeenCalled(); // it stays for the whole game
    await rig.set(gameView('over', { reason: 'left' }));
    expect(rig.store.setRelayNoticeShown).toHaveBeenCalledTimes(1);
    await rig.set(gameView('over', { reason: 'left', gameId: 'game-1' }));
    expect(rig.store.setRelayNoticeShown).toHaveBeenCalledTimes(1);
    rig.stop();
    rig = await start(gameView('playing', { path: 'direct' }), { relayNoticeShown: false });
    await rig.set(gameView('over', { reason: 'left' }));
    expect(rig.store.setRelayNoticeShown).not.toHaveBeenCalled();
    rig.stop();
    rig = await start(gameView('playing', { path: 'relay' }), { relayNoticeShown: true });
    await rig.set(gameView('over', { reason: 'left' }));
    expect(rig.store.setRelayNoticeShown).not.toHaveBeenCalled();
  });
});

describe('the language', () => {
  it('a change of language redraws the slots in the new language (names stay)', async () => {
    rig = await start(gameView('playing'));
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-ol-conn__title'))).toBe('Direct connection to Grandma');
    await act(async () => i18n.setLanguage('de'));
    await flush();
    await drawAll(slotsOf(rig));
    expect(text(m.host.querySelector('.ml-ol-conn__title'))).toBe('Direkte Verbindung zu Grandma');
    expect(slotsOf(rig).seatName!(0)).toBe('Du');
  });
});

describe('the relay that does not work during a game (state 8.18)', () => {
  it('the dialog of line B stands over the game, and its two answers call relayChoice', async () => {
    rig = await start(gameView('waiting-for-opponent', { cause: 'lost', relayBusy: 'B' }));
    (rig.deps.games as unknown as { relayChoice: ReturnType<typeof vi.fn> }).relayChoice = vi.fn();
    await rig.set(gameView('waiting-for-opponent', { cause: 'lost', relayBusy: 'B' }));
    await drawAll(slotsOf(rig));
    expect(text(dialogs()[0]!)).toContain('The Cloudflare server is busy right now, or you asked for it too often.');
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'Try later')!);
    expect((rig.deps.games as unknown as { relayChoice: ReturnType<typeof vi.fn> }).relayChoice).toHaveBeenCalledWith('try-later');
  });
  it('no dialog without a relay problem', async () => {
    rig = await start(gameView('waiting-for-opponent', { cause: 'lost', relayBusy: null }));
    await drawAll(slotsOf(rig));
    expect(dialogs()).toHaveLength(0);
  });
});


// R15 (owner decision of 2026-12-18), UI spec criteria 86 and 87. Oracle: help spec, Part G: "Undo ... is enabled in the phases `playing` and `waiting-for-opponent` while this side's history holds a move of the local seat at or
// after the start ply. It is disabled in `starting`, `syncing` and `over`, and in a continued game before the player's first own move"; "A dialog asks before anything is sent and starts on 'Cancel'"; "Both sides show a warning
// card with two buttons ... `restartOffer('common')` ... `restartOffer('mine')`"; the move at ply i belongs to seat i mod players. The expected strings are read from the catalog under the spec's keys.
describe('Undo in an online game (R15; criteria 86 and 87)', () => {
  const T = (key: Parameters<typeof translateIn>[1], values?: Record<string, string | number>): string => translateIn('en', key, values);
  const undoButton = (): HTMLButtonElement => [...m.host.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === T('online.game.undo'))!;
  beforeEach(() => forgetOpenedGame());

  it.each([
    // [view, enabled, why]
    [gameView('playing', { levels: [0] as never }), true, 'seat 0 moved at ply 0'],
    [gameView('playing', { levels: [] as never }), false, 'no move yet'],
    [gameView('playing', { levels: [0] as never, localSeat: 1 }), false, 'seat 1 has not moved: ply 0 is seat 0\'s'],
    [gameView('playing', { levels: [0, 0] as never, localSeat: 1 }), true, 'seat 1 moved at ply 1'],
    [gameView('waiting-for-opponent', { levels: [0, 0, 0] as never }), true, 'also while waiting'],
    [gameView('syncing', { levels: [0] as never }), false, 'not while syncing'],
    [gameView('playing', { levels: [3, 0] as never, startPly: 1, localSeat: 1 }), true, 'a continued game: ply 1 = the start ply is the first own move'],
    [gameView('playing', { levels: [3] as never, startPly: 1, localSeat: 0 }), false, 'a continued game: ply 0 is part of the start position'],
    [gameView('playing', { levels: [0, 0, 0, 0, 0, 0] as never, localSeat: 2, players: 3, seats: [...seatsOf(), { seat: 2, who: 'contact', contactId: 'contact-b', strength: null, help: 'none', lastKnown: false }] as never }), true, 'three seats: seat 2 moved at plies 2 and 5'],
    [gameView('playing', { levels: [0, 0] as never, localSeat: 2, players: 3, seats: [...seatsOf(), { seat: 2, who: 'contact', contactId: 'contact-b', strength: null, help: 'none', lastKnown: false }] as never }), false, 'three seats: seat 2 has not moved'],
  ])('%#: enabled %s (%s)', async (view, enabled, _why) => {
    rig = await start(view);
    await drawAll(slotsOf(rig));
    expect(undoButton().disabled).toBe(!enabled);
  });

  it('the question starts on Cancel; Cancel sends nothing; "Take back" calls undo() once', async () => {
    rig = await start(gameView('playing', { levels: [0] as never }));
    await drawAll(slotsOf(rig));
    await click(undoButton());
    await drawAll(slotsOf(rig));
    expect(dialogs()).toHaveLength(1);
    expect(text(dialogs()[0]!.querySelector('h2'))).toBe(T('online.game.confirm_undo.title', { name: 'Grandma' }));
    expect(text(document.activeElement)).toBe('Cancel');
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === 'Cancel')!);
    await drawAll(slotsOf(rig));
    expect(dialogs()).toHaveLength(0);
    expect(rig.games.undo).not.toHaveBeenCalled();
    expect(rig.games.leave).not.toHaveBeenCalled();
    await click(undoButton());
    await drawAll(slotsOf(rig));
    await click([...dialogs()[0]!.querySelectorAll('button')].find((b) => text(b) === T('online.game.confirm_undo.confirm'))!);
    expect(rig.games.undo).toHaveBeenCalledTimes(1);
    expect(rig.games.resign).not.toHaveBeenCalled();
    expect(rig.games.leave).not.toHaveBeenCalled();
    await drawAll(slotsOf(rig));
    expect(dialogs()).toHaveLength(0);
  });

  it('a co-player\'s END that arrives while the question stands takes the question away: the game is over, there is nothing to take back', async () => {
    rig = await start(gameView('playing', { levels: [0] as never }));
    await drawAll(slotsOf(rig));
    await click(undoButton());
    await rig.set(gameView('over', { reason: 'opponent-undid', by: 1, undoPly: 1, levels: [0] as never }));
    await drawAll(slotsOf(rig));
    expect(dialogs()).toHaveLength(0);
    expect(rig.games.undo).not.toHaveBeenCalled();
  });

  it.each([
    ['undone', 'online.game.over.undone'],
    ['opponent-undid', 'online.game.over.opponent_undid'],
  ] as const)('the card of %s: the offers are asked for under common and mine; each button remembers the levels of its position and opens the dialog there; the announcer says the heading once', async (reason, headingKey) => {
    rig = await start(gameView('playing', { levels: [0, 2, 0, 2, 1] as never }));
    await rig.set(gameView('over', { reason, by: 0, undoPly: 3, levels: [0, 2, 0, 2, 1] as never }));
    const continueAt = vi.fn();
    setPlayCommands({ continueAt });
    await drawAll(slotsOf(rig));
    expect(rig.games.restartOffer).toHaveBeenCalledWith('common');
    expect(rig.games.restartOffer).toHaveBeenCalledWith('mine');
    expect([...m.host.querySelectorAll('[data-restart] button')].map((b) => text(b))).toEqual([T('online.restart.after_undo', { k: 3 }), T('online.restart.original', { m: 5 })]);
    expect(slotsOf(rig).announcement).toBe(T(headingKey, { name: 'Grandma' }));
    const press = async (label: string): Promise<void> => click([...m.host.querySelectorAll('[data-restart] button')].find((b) => text(b) === label)!);
    await press(T('online.restart.after_undo', { k: 3 }));
    expect(continueAt).toHaveBeenLastCalledWith('#g=v1.COMMON');
    expect(openedGame('#g=v1.COMMON')).toEqual({ address: '#g=v1.COMMON', levels: [0, 2, 0], sourceName: 'Grandma' });
    await press(T('online.restart.original', { m: 5 }));
    expect(continueAt).toHaveBeenLastCalledWith('#g=v1.MINE');
    expect(openedGame('#g=v1.MINE')).toEqual({ address: '#g=v1.MINE', levels: [0, 2, 0, 2, 1], sourceName: 'Grandma' });
  });

  it('with no offer from the game there is no restart part', async () => {
    rig = await start(gameView('over', { reason: 'opponent-undid', by: 1, undoPly: 1, levels: [0, 0] as never }));
    rig.games.restartOffer.mockReturnValue(null);
    await rig.set(gameView('over', { reason: 'opponent-undid', by: 1, undoPly: 1, levels: [0, 0] as never }));
    await drawAll(slotsOf(rig));
    expect(m.host.querySelector('[data-restart]')).toBeNull();
  });
});
