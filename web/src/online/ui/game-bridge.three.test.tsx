// @vitest-environment jsdom
// The play screen of a game of three people: the bridge names the seat on turn, the link that is down, the AI that thinks on the host's device, and ends with words that name nobody a winner after a resignation
// (UI spec docs/plans/2026-12-15-online-ui.spec.md, slice 7 and flow 8; help spec docs/plans/2026-12-14-online-help-and-three-players.spec.md, draft table "Three players" and "Ending a three-player game").
// Oracle: the draft texts of that table, typed here from it; the seat that is on turn after k moves is k mod 3 (game spec: seat 0 moves first, then 1, then 2); a view's `by` is the seat that resigned or left.
// Contribution: new tests for the branches of `startGameBridge`, `overWords` and `gameNoteOf` that belong to `players === 3`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { i18n } from '../../i18n/i18n';
import { translateIn } from '../i18n/index';
import type { GameView, OnlineGamesView, SeatView } from '../game/types.ts';
import { click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { currentPlaySlots, playCommands, setPlayCommands, setPlaySlots } from '../../online-shell/play-slots';
import type { PlaySlots } from '../../online-shell/play-slots';
import { openedGame, forgetOpenedGame } from './opened-game';
import { startGameBridge } from './game-bridge';
import type { GameBridgeDeps } from './game-bridge';
import { gameView, gamesView, link, online } from './testing/game-views';

const flush = (): Promise<void> => act(async () => new Promise<void>((r) => setTimeout(r, 0)));
const seat3 = (local: 0 | 1 | 2, ai: number | null = null): SeatView[] =>
  ([0, 1, 2] as const).map((s): SeatView => {
    if (s === local) return { seat: s, who: 'local', contactId: null, strength: null, help: 'none', lastKnown: false };
    if (s === ai) return { seat: s, who: 'ai', contactId: null, strength: 2, help: null, lastKnown: false };
    return { seat: s, who: 'contact', contactId: s === 1 ? 'contact-a' : 'contact-b', strength: null, help: 'none', lastKnown: false };
  });
const three = <P extends GameView['phase']>(phase: P, extra: Record<string, unknown> = {}): GameView =>
  gameView(phase, { players: 3, localSeat: 0, seats: seat3(0), links: [link({ seat: 1, contactId: 'contact-a' }), link({ seat: 2, contactId: 'contact-b' })], levels: [], ...extra } as never) as GameView;

interface Rig {
  stop: () => void;
  set: (g: GameView | null) => Promise<void>;
  controller: { state: { sideToMove: number; outcome: unknown; history: number[]; seats: string[] } };
  slots: () => PlaySlots;
  games: { leave: ReturnType<typeof vi.fn>; resign: ReturnType<typeof vi.fn>; restartOffer: ReturnType<typeof vi.fn> };
  deps: GameBridgeDeps;
}
async function start(initial: GameView | null): Promise<Rig> {
  let view = gamesView(initial);
  const gl = new Set<(v: OnlineGamesView) => void>();
  const cl = new Set<() => void>();
  const games = { playLocal: vi.fn(async () => undefined), resign: vi.fn(async () => undefined), undo: vi.fn(async () => 'ended' as const), leave: vi.fn(async () => undefined), reconnect: vi.fn(), rebuild: vi.fn(), setHelpLevel: vi.fn(async () => undefined), continueFromHere: vi.fn(async () => undefined), restartOffer: vi.fn(() => null) };
  const controller = { state: { sideToMove: 0, outcome: null as unknown, history: [] as number[], seats: ['human', 'remote', 'remote'] } };
  const deps: GameBridgeDeps = {
    games: { ...games, view: () => view, subscribe: (l: (v: OnlineGamesView) => void) => (gl.add(l), () => void gl.delete(l)) } as never,
    online: { retryNow: vi.fn(), state: () => ({ connection: online, contacts: {} }), subscribe: () => () => undefined } as never,
    store: {
      setRelayNoticeShown: vi.fn(async () => undefined),
      contacts: async () => [
        { id: 'contact-a', name: 'Grandma', ipChoice: null },
        { id: 'contact-b', name: 'Office', ipChoice: null },
      ],
      settings: async () => ({ onlineMode: true, hideIp: false, lobbyOnly: false, relayNoticeShown: true }),
      onChange: () => () => undefined,
    } as never,
    controller: { get state() { return controller.state; }, subscribe: (l: () => void) => (cl.add(l), () => void cl.delete(l)) } as never,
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
    stop, controller, slots: currentPlaySlots, games, deps,
    set: async (g) => {
      view = gamesView(g);
      await act(async () => gl.forEach((l) => l(view)));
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
const draw = (s: PlaySlots): Promise<void> => m.render(<>{s.strip}{s.note}{s.actionBar}{s.result}</>);

describe('the status line names the seat on turn', () => {
  it.each([
    [1, "Waiting for Grandma's move"],
    [2, "Waiting for Office's move"],
  ] as const)('seat %s on turn', async (turn, line) => {
    rig = await start(null);
    rig.controller.state.sideToMove = turn;
    await rig.set(three('playing', { turn }));
    expect(rig.slots().statusText).toBe(line);
  });
  it('the local seat on turn leaves the status to the app', async () => {
    rig = await start(null);
    await rig.set(three('playing', { turn: 'local' }));
    expect(rig.slots().statusText).toBeUndefined();
  });
  it('the seat names of the board are the contacts of their seats', async () => {
    rig = await start(three('playing'));
    expect([0, 1, 2].map((s) => rig!.slots().seatName?.(s as 0))).toEqual(['You', 'Grandma', 'Office']);
  });
});

describe('the note names the link that is down, not the first contact', () => {
  it('the link of seat 2 is down: "The connection to Office was lost."', async () => {
    rig = await start(null);
    rig.controller.state.sideToMove = 2;
    await rig.set(
      three('waiting-for-opponent', { cause: 'lost', since: 5, auto: true, links: [link({ seat: 1, contactId: 'contact-a' }), link({ seat: 2, contactId: 'contact-b', phase: 'down', cause: 'lost', since: 5 })] }),
    );
    await draw(rig.slots());
    expect(text(document.querySelector('[role="note"]'))).toContain('The connection to Office was lost.');
    expect(text(document.querySelector('[role="note"]'))).not.toContain('Grandma');
  });
  it('with two links down the one that has waited longest is named, as the view says (`since`)', async () => {
    rig = await start(null);
    await rig.set(
      three('waiting-for-opponent', {
        cause: 'lost', since: 3, auto: true,
        links: [link({ seat: 1, contactId: 'contact-a', phase: 'down', cause: 'lost', since: 9 }), link({ seat: 2, contactId: 'contact-b', phase: 'down', cause: 'lost', since: 3 })],
      }),
    );
    await draw(rig.slots());
    expect(text(document.querySelector('[role="note"]'))).toContain('The connection to Office was lost.');
  });
});

describe('the AI seat in a game of three (draft table: "The AI player is thinking on [name]\'s device")', () => {
  const aiGame = (extra: Record<string, unknown>): GameView => three('playing', { role: 'guest', localSeat: 1, hostSeat: 0, seats: seat3(1, 2), links: undefined, contactId: 'contact-a', ...extra });
  it('a guest sees where the AI thinks while the AI seat is on turn', async () => {
    rig = await start(null);
    rig.controller.state.sideToMove = 2;
    await rig.set(aiGame({ turn: 2 }));
    await draw(rig.slots());
    expect(text(document.querySelector('[role="note"]'))).toBe("The AI player is thinking on Grandma's device.");
  });
  it('the host does not: its own device thinks', async () => {
    rig = await start(null);
    rig.controller.state.sideToMove = 2;
    await rig.set(aiGame({ turn: 2, role: 'host', localSeat: 0, seats: seat3(0, 2) }));
    await draw(rig.slots());
    expect(document.querySelector('[role="note"]')).toBeNull();
  });
  it('no note when a person is on turn', async () => {
    rig = await start(null);
    rig.controller.state.sideToMove = 0;
    await rig.set(aiGame({ turn: 0 }));
    await draw(rig.slots());
    expect(document.querySelector('[role="note"]')).toBeNull();
  });
  it('a link that is down for another cause keeps its own note even while the AI is on turn (the sentence "cannot move" is for a lost connection)', async () => {
    rig = await start(null);
    rig.controller.state.sideToMove = 2;
    await rig.set(aiGame({ phase: 'waiting-for-opponent', turn: undefined, cause: 'hidden', since: 1, auto: false, relayBusy: null, relayRestartAt: null }));
    await draw(rig.slots());
    expect(text(document.querySelector('[role="note"]'))).not.toContain('AI player');
  });
  it('the host link is lost while the AI is on turn: the AI cannot move', async () => {
    rig = await start(null);
    rig.controller.state.sideToMove = 2;
    await rig.set(aiGame({ phase: 'waiting-for-opponent', turn: undefined, cause: 'lost', since: 1, auto: true, relayBusy: null, relayRestartAt: null }));
    await draw(rig.slots());
    expect(text(document.querySelector('[role="note"]'))).toBe('The AI player cannot move while the connection to Grandma is lost.');
  });
});

describe('the end of a game of three has no winner after a resignation (draft table, rows "over")', () => {
  const over = (reason: string, extra: Record<string, unknown> = {}): GameView => three('over', { reason, by: null, ...extra });
  const result = async (g: GameView): Promise<string> => {
    rig = await start(null);
    await rig.set(g);
    await draw(rig.slots());
    return text(document.querySelector('.ml-result__headline, .ml-alert__title, .ml-alert__body p'));
  };
  it('a co-player resigned: the headline names the seat `by`, not the first contact', async () => {
    expect(await result(over('opponent-resigned', { by: 2 }))).toBe('Office resigned. The game ends without a winner.');
  });
  it('another co-player resigned', async () => {
    expect(await result(over('opponent-resigned', { by: 1 }))).toBe('Grandma resigned. The game ends without a winner.');
  });
  it('this side resigned', async () => {
    expect(await result(over('resigned', { by: 0 }))).toBe('You resigned. The game ends without a winner.');
  });
  it('a co-player left', async () => {
    expect(await result(over('opponent-left', { by: 2 }))).toBe('Office left the game. The game is over.');
  });
  it('a desync names no one: the apps of the players no longer agree', async () => {
    rig = await start(null);
    await rig.set(over('desync', { commonPly: 3, cause: null }));
    await draw(rig.slots());
    expect(text(document.querySelector('.ml-alert__body'))).toContain("The game ended because the players' apps no longer agree on the moves.");
  });
  it('a win on the board names the winner by seat: seat 2 is Office', async () => {
    rig = await start(null);
    rig.controller.state.outcome = { kind: 'win', winner: 2 };
    await rig.set(over('board'));
    await draw(rig.slots());
    expect(text(document.querySelector('.ml-result__headline'))).toBe('Office wins');
  });
  it('a win of this seat says "You win"', async () => {
    rig = await start(null);
    rig.controller.state.outcome = { kind: 'win', winner: 0 };
    await rig.set(over('board'));
    await draw(rig.slots());
    expect(text(document.querySelector('.ml-result__headline'))).toBe('You win');
  });
  it('the announcer says the same words as the card', async () => {
    rig = await start(null);
    await rig.set(over('opponent-resigned', { by: 2 }));
    expect(rig.slots().announcement).toBe('Office resigned. The game ends without a winner.');
  });
});

describe('"End game" asks with the words for three', () => {
  it('the question says that the game ends for all three and names both co-players', async () => {
    rig = await start(null);
    await rig.set(three('playing'));
    await draw(rig.slots());
    await click([...document.querySelectorAll('button')].find((b) => text(b) === 'End game')!);
    await draw(rig.slots());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(text(dialog)).toContain('This ends the game for all three players. Grandma and Office see that you left.');
    expect(text(document.getElementById(dialog.getAttribute('aria-labelledby')!))).toBe(translateIn('en', 'online.three.confirm_end.title', { name: 'Grandma', co: 'Office' }));
  });
});

describe('"Continue from the common position" after a desync of three remembers the seats of the offer (re-seating, and the AI in the place of the link that failed)', () => {
  it('the button remembers the seats of the offer under its address, with the levels of its position, and opens the dialog there', async () => {
    forgetOpenedGame();
    const continueAt = vi.fn();
    setPlayCommands({ continueAt });
    rig = await start(null);
    const seats = [{ kind: 'me' }, { kind: 'contact', contactId: 'contact-a' }, { kind: 'ai', strength: 2 }];
    rig.games.restartOffer.mockImplementation((from: 'common' | 'mine') => (from === 'common' ? { ply: 3, address: '#g=v1.COMMON&p=3', seats } : { ply: 5, address: '#g=v1.MINE&p=3', seats: [] }));
    await rig.set(three('over', { reason: 'desync', by: null, commonPly: 3, cause: null, levels: [0, 0, 0, 0, 0] }));
    await draw(rig.slots());
    await click([...document.querySelectorAll('button')].find((b) => /common position/.test(text(b)))!);
    expect(continueAt).toHaveBeenCalledWith('#g=v1.COMMON&p=3');
    expect(openedGame('#g=v1.COMMON&p=3')?.seats).toEqual(seats);
  });
});

it('the translators of the three-player texts exist in both languages (no key falls back to its name)', () => {
  for (const key of ['online.three.over.resigned', 'online.three.over.opponent_resigned', 'online.three.over.opponent_left', 'online.three.over.desync', 'online.three.ai_thinking', 'online.three.ai_waits', 'online.three.confirm_end.text'] as const) {
    for (const lang of ['en', 'de'] as const) expect(translateIn(lang, key, { name: 'X', co: 'Y' }), `${lang} ${key}`).not.toBe(key);
  }
  expect(playCommands).toBeDefined();
});

// R15 in a game of three (help spec, Part G, "Draft texts": "[name] and [name] see a warning"; UI spec, gap G12, criterion 87).
// Oracle: the final text of `online.game.over.opponent_undid`, "{name} took back a move. This online game is over.", typed here with the name of the seat that took back; a view's `by` is that seat.
// The question before Undo and the line of the own card name both co-players (G12: keys with `{name}` and `{co}`, whose texts the writer sets; the placeholder keeps both names, so the test reads the names).
// Contribution: the branches of `OnlineResultCard`, `OnlineActionBar` and the announcer of `game-bridge.tsx` for `players === 3` after a take-back.
describe('a take-back in a game of three names the seat that took it back (gap G12)', () => {
  // the guest's view: seat 1 is this side, seat 0 the host (Grandma, the view's `contactId`), seat 2 the co-guest (Office)
  const guestSeats: SeatView[] = [
    { seat: 0, who: 'contact', contactId: 'contact-a', strength: null, help: 'none', lastKnown: false },
    { seat: 1, who: 'local', contactId: null, strength: null, help: 'none', lastKnown: false },
    { seat: 2, who: 'contact', contactId: 'contact-b', strength: null, help: 'none', lastKnown: false },
  ];
  const guestView = (reason: string, by: number | null): GameView =>
    three('over', { reason, by, role: 'guest', localSeat: 1, hostSeat: 0, seats: guestSeats, contactId: 'contact-a', links: [link({ seat: 0, contactId: 'contact-a' }), link({ seat: 2, contactId: 'contact-b' })], undoPly: 2, levels: [0, 0, 0, 0] });
  const hostView = (reason: string, by: number | null): GameView => three('over', { reason, by, undoPly: 2, levels: [0, 0, 0, 0] });
  const heading = async (g: GameView): Promise<string> => {
    rig = await start(null);
    await rig.set(g);
    await draw(rig.slots());
    return text(document.querySelector('.ml-alert__title'));
  };
  it('a guest: the co-guest took back, the heading names the co-guest and not the host', async () => {
    expect(await heading(guestView('opponent-undid', 2))).toBe('Office took back a move. This online game is over.');
  });
  it('a guest: the host took back, the heading names the host', async () => {
    expect(await heading(guestView('opponent-undid', 0))).toBe('Grandma took back a move. This online game is over.');
  });
  it('the host: the second guest took back, the heading names the second guest and not the first', async () => {
    expect(await heading(hostView('opponent-undid', 2))).toBe('Office took back a move. This online game is over.');
  });
  it('the host: the first guest took back', async () => {
    expect(await heading(hostView('opponent-undid', 1))).toBe('Grandma took back a move. This online game is over.');
  });
  it('the announcer says the same words as the heading', async () => {
    rig = await start(null);
    await rig.set(guestView('opponent-undid', 2));
    expect(rig.slots().announcement).toBe('Office took back a move. This online game is over.');
  });
  it('the own card after a take-back names both co-players in its line', async () => {
    rig = await start(null);
    rig.games.restartOffer.mockImplementation((from: 'common' | 'mine') => ({ ply: from === 'common' ? 2 : 4, address: '#g=v1.X', seats: [] }));
    await rig.set(hostView('undone', 0));
    await draw(rig.slots());
    const line = text(document.querySelector('[data-restart] p'));
    expect(line).toContain('Grandma');
    expect(line).toContain('Office');
  });
  it('the question before Undo names both co-players', async () => {
    rig = await start(null);
    await rig.set(three('playing', { levels: [0, 0, 0, 0] }));
    await draw(rig.slots());
    await click([...document.querySelectorAll('button')].find((b) => text(b) === 'Undo')!);
    await draw(rig.slots());
    const dialog = text(document.querySelector('[role="dialog"]'));
    expect(dialog).toContain('Grandma');
    expect(dialog).toContain('Office');
  });
});
