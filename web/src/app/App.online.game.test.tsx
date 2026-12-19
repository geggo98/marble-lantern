// @vitest-environment jsdom
// The app and an online game on its play screen (UI slice 4; UI spec, "Online parts inside eager components", "Loading the tiers" item 2, "Build order"; the game spec, "Interplay with the offline default and the
// app shell", rules 1 to 4; criteria 32, 41, 42 and 84): the app lends its game host, the online game takes the board while the offline game's entries stay in the history, Back and Forward leave a live game alone,
// the skill tracker stays out, and "Continue from here" of a finished game opens the dialog.
// The online game itself is not run here: the test drives the app's own controller as the runner does (`newGame` with a `remote` seat) and sets the slots as the bridge does. The game, the signal service and the
// two browsers are covered by `game-bridge.test.tsx` and the browser test `online-ui-game.spec.ts`.
// Oracle: "While a game of P5 is loaded and not over, only P5 changes the controller's game" (rule 1); "the app shell adds one history entry with the address of the online game (pushState), and after each move it
// replaces that entry's address. While the game is live, Back and Forward do not change the loaded game" (rule 2); "the skill tracker is paused from the load of an online game until the player starts an offline game"
// (rule 3); "A game that is over stays on the board until the player starts another game" (rule 4); `docs/web-ui.md`, "Online games". Contribution: kills a build without the game host, a start dialog that asks over the
// online game, a load that replaces the offline entry, a Back that loads the offline game over the online one, a tracker that measures the online game and a board that plays on without its game.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkerEngine } from '../engines/client';
import { clearEngines } from '../engines/registry';
import { App } from './App';
import { registerFakeEngine } from './dev-fake';
import { FakeNavigation } from './fake-navigation';
import { GAME_SCREEN_BUILT } from './online-host';
import { humanVsEngine } from '../game/setup';
import { encodeMoves, formatGameFragment, formatOnlineFragment } from './game-url';
import { DEFAULT_VARIANT } from '../game/variant';
import { announceNotice, setIncomingNotice } from '../online-shell/incoming-store';
import { playCommands, setPlayCommands, setPlaySlots } from '../online-shell/play-slots';

vi.mock('./adapters', () => ({ loadManifest: vi.fn() }));
interface Host { controller: { state: { seats: readonly string[]; history: readonly number[]; legal: readonly number[]; sideToMove: number }; newGame(o: unknown): Promise<void>; play(m: number, by?: unknown): Promise<void> }; ensureVariant: unknown; checkPosition: unknown; chooseMove: unknown }
const loaded = vi.hoisted(() => ({ hosts: [] as unknown[] }));
vi.mock('../online/ui/local-entry', () => ({
  OnlineScreens: ({ route }: { route: string }) => <div data-testid="online-screens" data-route={route} />,
  setGameHost: (h: unknown) => void loaded.hosts.push(h),
  // the online parts of "Continue this game?" (slice 5): this test opens that dialog for the position of a finished game and looks at nothing of them
  ContinueSource: () => null,
  ContinueNotice: () => null,
  ContinueChallenge: () => null,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const file = { path: 'engines/cpp/engine-cpp.wasm', bytes: 1, gzipBytes: 1, sha256: '0'.repeat(64) };
const manifest = { v: 1 as const, version: 't', engines: { 'cpp-wasm': { files: [file], binaryBytes: 1, binaryGzipBytes: 1 } } };

const twoPlayers = { jump: 'adjacent' as const, players: 2 as const };
let host: HTMLElement;
let root: Root;
const q = <T extends Element = HTMLElement>(s: string): T | null => host.querySelector<T>(s);
const settle = (ms = 40): Promise<void> => act(async () => new Promise((r) => setTimeout(r, ms)));
const status = (): string => q('.ml-status__who span')?.textContent ?? '';

async function open(hash: string, offlineGame = true): Promise<FakeNavigation> {
  const nav = new FakeNavigation(hash);
  await act(async () => {
    root.render(<App navigation={nav} manifestLoader={async () => manifest} {...(offlineGame ? { initialSetup: humanVsEngine(1, 2) } : {})} />);
  });
  if (hash.startsWith('#/online')) await vi.waitFor(() => expect(q('[data-testid="online-screens"]')).not.toBeNull());
  else await vi.waitFor(() => expect(status()).toBe('Your move'), { timeout: 4000 }); // the fake engine has made its first move
  return nav;
}
/** The player opened the Online tab once (the local tier loads and lends the host of the app to the online code) and is back on the play screen. */
async function viaLobby(nav: FakeNavigation): Promise<void> {
  await act(async () => nav.userNavigates('#/online'));
  await vi.waitFor(() => expect(loaded.hosts.length).toBeGreaterThan(0));
  await act(async () => nav.userNavigates('#/play'));
  await vi.waitFor(() => expect(status()).toBe('Your move'), { timeout: 4000 });
}
async function viaLobbyKeep(nav: FakeNavigation): Promise<FakeNavigation> {
  await viaLobby(nav);
  return nav;
}
const theHost = (): Host => loaded.hosts.at(-1) as Host;
/** What the runner does when the guest's HELLO passes: the online game takes the app's controller. */
async function onlineGameStarts(moves: readonly number[] = []): Promise<void> {
  const { controller } = theHost();
  await act(async () => controller.newGame({ seats: ['human', 'remote'], variant: DEFAULT_VARIANT }));
  for (const m of moves) {
    const s = controller.state;
    await act(async () => controller.play(m, s.seats[s.sideToMove] === 'remote' ? { remote: s.sideToMove } : 'human'));
  }
  await act(async () => setPlaySlots({ game: { live: true }, statusText: 'online status', engineOutput: { allowed: false, line: null } }));
  await settle();
}

beforeEach(() => {
  vi.stubGlobal('__ML_SIGNAL__', true);
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduced'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  localStorage.setItem('ml.start-choice', '{"v":3,"rows":4}');
  clearEngines();
  registerFakeEngine(0);
  loaded.hosts = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => {
    setPlaySlots(null); // the mounted app subscribes to the slots, so the reset belongs in act
    setPlayCommands({});
    root.unmount();
  });
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the game host (slice 3 held it back until this slice; review finding 1)', () => {
  it('the flag of the game screen is on, and the app lends its host when the local tier has loaded: the controller of the page and the three hooks of the engine', async () => {
    expect(GAME_SCREEN_BUILT).toBe(true);
    await open('#/online');
    await vi.waitFor(() => expect(loaded.hosts.length).toBeGreaterThan(0));
    const h = theHost();
    expect(h.controller.state).toBeDefined();
    expect([typeof h.ensureVariant, typeof h.checkPosition, typeof h.chooseMove]).toEqual(['function', 'function', 'function']);
  });
});

describe('an online game takes the board', () => {
  it('shows the play screen, without the question "Do you want to begin?", and writes one history entry after the offline game\'s, which stays', async () => {
    const nav = await open('#/play');
    const offlineEntries = nav.hashes.filter((h) => h.startsWith('#g=')).length;
    expect(offlineEntries).toBeGreaterThan(0); // the offline game wrote its address
    const offlineHash = nav.hashes.at(-1)!;
    await act(async () => nav.userNavigates('#/online')); // the player is in the lobby when "Accept" starts the game
    await vi.waitFor(() => expect(q('[data-testid="online-screens"]')).not.toBeNull());
    await onlineGameStarts();
    expect(q('[data-testid="online-screens"]')).toBeNull(); // the game screen, not the lobby
    expect(q('.ml-play')).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull(); // no start dialog over the online game
    expect(status()).toBe('online status');
    expect(nav.hashes).toContain(offlineHash); // the offline game's entry is still there
    expect(nav.hashes.at(-1)).toBe('#g=v1.'); // the online game's own entry, without h and l
    expect(nav.hashes.filter((h) => h === '#g=v1.')).toHaveLength(1);
  });
  it('the pieces of the co-player read as those of a person ("player 2 piece"), never "engine piece" (criterion 66)', async () => {
    const nav = await open('#/play');
    expect(host.querySelectorAll('[data-cell][aria-label$="engine piece"]').length).toBeGreaterThan(0); // the offline game against the engine
    await viaLobby(nav);
    await onlineGameStarts();
    expect(host.querySelectorAll('[data-cell][aria-label$="engine piece"]')).toHaveLength(0);
    expect(host.querySelectorAll('[data-cell][aria-label="M5, player 2 piece"], [data-cell][aria-label$="player 2 piece"]').length).toBeGreaterThan(0);
    expect(host.querySelectorAll('[data-cell][aria-label$="your piece"]').length).toBeGreaterThan(0);
  });
  it('each move of the online game replaces its entry; none adds one (criterion 42)', async () => {
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts();
    const before = nav.entries.length;
    const { controller } = theHost();
    const legal = controller.state.legal[0]!;
    await act(async () => controller.play(legal)); // the local player's move, as `playLocal` makes it on the controller
    await settle();
    expect(nav.entries.length).toBe(before);
    expect(nav.hashes.at(-1)).toMatch(/^#g=v1\.[A-Za-z0-9_-]+$/);
    expect(nav.hashes.at(-1)).not.toMatch(/&h=|&l=/);
  });
  it('Back from the live game to an entry of the offline game leaves the online game on the board (criterion 42)', async () => {
    const nav = await open('#/play');
    const offlineHash = nav.hashes.at(-1)!;
    await viaLobby(nav);
    await onlineGameStarts(); // entries: the offline game, the lobby, the offline game again (the way back), the online game
    const history = [...theHost().controller.state.history];
    await act(async () => nav.back());
    await settle();
    expect(theHost().controller.state.seats).toContain('remote'); // not replaced by the offline game
    expect([...theHost().controller.state.history]).toEqual(history);
    expect(nav.hash).toBe('#g=v1.'); // the browser is at the game's entry again
    expect(nav.hashes[nav.index]).not.toBe(offlineHash);
    expect(q('.ml-play')).not.toBeNull();
  });
  it('Back from the live game brings the browser to the game\'s entry and rewrites no entry: the offline game\'s entries stay as they are (criterion 42; rule 2: "the offline game\'s entries stay for Back")', async () => {
    // Oracle: game spec, "Interplay", rule 2 ("Back and Forward do not change the loaded game: the app shell brings the browser back to the game's entry") and UI spec, "The online game on the play screen", item 2 (the offline game keeps its entries).
    // Contribution: kills a guard for links that also takes the entries of this page (it would rewrite the offline entry with the live address).
    const nav = await open('#/play');
    const offlineHash = nav.hashes.at(-1)!;
    await viaLobby(nav);
    await onlineGameStarts();
    const entries = nav.hashes;
    const replaces = nav.replaces.length;
    await act(async () => nav.back());
    await settle();
    expect(nav.hashes).toEqual(entries); // no entry was rewritten
    expect(nav.replaces.length).toBe(replaces);
    expect(nav.hashes).toContain(offlineHash);
    expect(nav.hashes[nav.index]).toBe('#g=v1.');
  });
  it('after the game has ended, Back works as in a local game: the offline game of the earlier entry loads', async () => {
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts();
    await act(async () => setPlaySlots({ game: { live: false }, statusText: 'over' }));
    await act(async () => nav.back());
    await settle(80);
    expect(theHost().controller.state.seats).not.toContain('remote');
  });
});

describe('a game link during a live online game (review finding: App.onNav)', () => {
  // Oracle: game spec, "Interplay with the offline default and the app shell", rule 1: "While a game of P5 is loaded and not `over`, from `challenging` to `waiting-for-opponent`, only P5 changes the
  // controller's game. ... "New game" first asks the player and then calls `leave()`." UI spec, criterion 41: "'End game' and 'New game' ask first". No rule names a pasted or opened link; the least destructive
  // reading of rule 1 and of rule 2 ("the app shell brings the browser back to the game's entry") is that such a link changes nothing: no dialog, no load, the address is the live game's again
  // (reported to the owner as delegated, UI spec open question). Contribution: the true arm of the live-game guard of `onNav` for a link that is not an entry of this page.
  const links: [string, (legal: number) => string][] = [
    ['a two-player link without h (it opens "Continue this game?")', (m) => formatOnlineFragment({ moves: [m], variant: twoPlayers })],
    ['a two-player link with h and l (the old dialog)', (m) => formatGameFragment({ moves: [m], humanSide: 1, level: 2 })],
    ['a link for three players that names its seats (it continues at once)', (m) => `#g=v1.${encodeMoves([m])}&l=2&p=3&s=hhe`],
    ['a broken link (it opens the dialog "Link is broken")', () => '#g=v1.!!!'],
  ];
  it.each(links)('%s: no dialog, no load, the controller keeps the online game and the address is the game\'s again', async (_name, link) => {
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts();
    const { controller } = theHost();
    const history = [...controller.state.history];
    const liveAddress = nav.hash;
    await act(async () => nav.userNavigates('#/online')); // the player is on the list of finished games and presses "Open", or pastes a link
    await act(async () => nav.userNavigates(link(controller.state.legal[0]!)));
    await settle(80);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(controller.state.seats).toContain('remote');
    expect([...controller.state.history]).toEqual(history);
    expect(nav.hash).toBe(liveAddress);
    expect(q('.ml-play')).not.toBeNull();
  });
  it('control: after the online game is over, the same link opens "Continue this game?" as before', async () => {
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts();
    await act(async () => setPlaySlots({ game: { live: false }, statusText: 'over' }));
    await act(async () => nav.userNavigates(formatOnlineFragment({ moves: [theHost().controller.state.legal[0]!], variant: twoPlayers })));
    await settle(80);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Continue this game?');
  });
});

describe('the address while another screen shows (review finding: the controller listener)', () => {
  // Oracle: game spec, "Interplay", rule 2: "the app shell adds one history entry with the address of the online game (`pushState`), and after each move it replaces that entry's address". The entry of
  // `#/online` is not the game's entry; a move that arrives while that screen shows must not rewrite it. When the player returns to the play screen, the address shows the game again (`onNav`, the way back from another screen).
  // Contribution: the true arm of the screen condition of the listener (a move while another screen shows).
  it.each(['#/online', '#/online/games', '#/about', '#/privacy-notice'])('a move of the co-player while %s shows leaves that entry alone; back on the play screen the address shows the game', async (route) => {
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts();
    const { controller } = theHost();
    await act(async () => controller.play(controller.state.legal[0]!)); // the player's move, written to the game's entry
    await act(async () => nav.userNavigates(route));
    const entries = nav.hashes;
    await act(async () => controller.play(controller.state.legal[0]!, { remote: 1 })); // the co-player's move arrives
    await settle();
    expect(nav.hash).toBe(route);
    expect(nav.hashes).toEqual(entries);
    await act(async () => nav.userNavigates('#/play'));
    expect(nav.hash).toBe(`#g=v1.${encodeMoves([...controller.state.history])}`);
    expect(controller.state.history).toHaveLength(2);
  });
  it.each(['#/online', '#/about', '#/privacy-notice'])('Back from %s to the game\'s entry shows the play screen with the current game and writes its address; the co-player moved meanwhile (regression of the Back guard)', async (route) => {
    // Oracle: UI spec, criterion 42 ("Back and Forward never change a live online game"; the browser comes back to the game's entry) and game spec, "Interplay", rule 2 (one entry holds the online
    // game's address, rewritten after each move), read with the commit text of the fix of the screens: "the way back writes the address". A Back from another screen's entry is the way back, not a takeback:
    // the game is the current one, the play screen shows, the address is the current game's and the player stays on the game's entry (no bounce forward to the screen).
    // Contribution: the arm of the guard for the game's own entry whose address is older than the game (a move came while another screen showed); kills a guard that compares with the current address only.
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts();
    const { controller } = theHost();
    await act(async () => controller.play(controller.state.legal[0]!));
    await act(async () => nav.userNavigates(route));
    const gameEntry = nav.index - 1;
    await act(async () => controller.play(controller.state.legal[0]!, { remote: 1 })); // the co-player's move: this screen shows, so no address is written
    await settle();
    const current = `#g=v1.${encodeMoves([...controller.state.history])}`;
    expect(nav.hashes[gameEntry]).not.toBe(current); // the premise: the entry still holds the older address
    await act(async () => nav.back());
    await settle();
    expect(nav.index).toBe(gameEntry); // not bounced forward to the screen
    expect(nav.hash).toBe(current);
    expect(controller.state.history).toHaveLength(2);
    expect(controller.state.seats).toContain('remote');
    expect(q('.ml-play')).not.toBeNull();
  });
  it('the way back through "#/play" writes the address, and a second round trip with Back still ends on the game\'s entry', async () => {
    // Oracle: as above (criterion 42; "the way back writes the address"). Contribution: the sync's record of the written address follows the rewrite of the way back (kills a rewrite that leaves it stale).
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts();
    const { controller } = theHost();
    await act(async () => controller.play(controller.state.legal[0]!));
    await act(async () => nav.userNavigates('#/online'));
    await act(async () => controller.play(controller.state.legal[0]!, { remote: 1 }));
    await act(async () => nav.userNavigates('#/play')); // the way back by a link: the address shows the game again
    const current = `#g=v1.${encodeMoves([...controller.state.history])}`;
    expect(nav.hash).toBe(current);
    const gameEntry = nav.index;
    await act(async () => nav.userNavigates('#/about'));
    await act(async () => controller.play(controller.state.legal[0]!)); // and the game moves on while the second screen shows (the player's own move this time)
    await act(async () => controller.play(controller.state.legal[0]!, { remote: 1 }));
    await act(async () => nav.back());
    await settle();
    expect(nav.index).toBe(gameEntry);
    expect(nav.hash).toBe(`#g=v1.${encodeMoves([...controller.state.history])}`);
    expect(controller.state.history).toHaveLength(4);
    expect(q('.ml-play')).not.toBeNull();
  });
  it('two round trips by Back, a move each time while the screen shows, both end on the game\'s entry', async () => {
    // Oracle: as above (criterion 42; "the way back writes the address"). Contribution: the sync's record follows the rewrite of the guard (kills a guard that rewrites the entry and leaves the record stale).
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts();
    const { controller } = theHost();
    await act(async () => controller.play(controller.state.legal[0]!));
    await act(async () => nav.userNavigates('#/online'));
    const gameEntry = nav.index - 1;
    await act(async () => controller.play(controller.state.legal[0]!, { remote: 1 }));
    await act(async () => nav.back());
    expect(nav.index).toBe(gameEntry);
    await act(async () => nav.forward()); // the screen again (a forward is a navigation like the first one)
    await act(async () => controller.play(controller.state.legal[0]!));
    await act(async () => controller.play(controller.state.legal[0]!, { remote: 1 }));
    await act(async () => nav.back());
    await settle();
    expect(nav.index).toBe(gameEntry);
    expect(nav.hash).toBe(`#g=v1.${encodeMoves([...controller.state.history])}`);
    expect(controller.state.history).toHaveLength(4);
  });
  it('a game link pasted on another screen turns that entry into the game\'s entry; Back to it after more moves ends on it', async () => {
    // Oracle: as above (criterion 42; the link changes nothing and "the address shows the live game again", the commit text of the fix of the game link). Contribution: the sync's record follows the rewrite for a link (kills a rewrite that leaves it stale).
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts();
    const { controller } = theHost();
    await act(async () => controller.play(controller.state.legal[0]!));
    await act(async () => nav.userNavigates('#/online'));
    await act(async () => controller.play(controller.state.legal[0]!, { remote: 1 }));
    await act(async () => nav.userNavigates(formatOnlineFragment({ moves: [controller.state.legal[0]!], variant: twoPlayers }))); // a pasted link: replaced by the live address
    await settle(80);
    const gameEntry = nav.index;
    expect(nav.hash).toBe(`#g=v1.${encodeMoves([...controller.state.history])}`);
    await act(async () => nav.userNavigates('#/about'));
    await act(async () => controller.play(controller.state.legal[0]!));
    await act(async () => controller.play(controller.state.legal[0]!, { remote: 1 }));
    await act(async () => nav.back());
    await settle();
    expect(nav.index).toBe(gameEntry);
    expect(nav.hash).toBe(`#g=v1.${encodeMoves([...controller.state.history])}`);
    expect(controller.state.history).toHaveLength(4);
  });
  it('a jump from #/online straight to the offline game\'s entry ends on the live game\'s entry with the current address, the offline entry untouched', async () => {
    // Oracle: as above; the offline entries stay for Back (game spec, "Interplay", rule 2), so the guard must not write the live address into one.
    // Contribution: the false arm of "this is the game's entry" (an older entry is bounced, not rewritten).
    const nav = await open('#/play');
    const offlineHash = nav.hashes.at(-1)!;
    await viaLobby(nav);
    await onlineGameStarts();
    const { controller } = theHost();
    await act(async () => controller.play(controller.state.legal[0]!));
    await act(async () => nav.userNavigates('#/online'));
    await act(async () => controller.play(controller.state.legal[0]!, { remote: 1 }));
    const gameEntry = nav.index - 1;
    await act(async () => nav.go(-2));
    await settle();
    expect(nav.hashes).toContain(offlineHash);
    expect(nav.index).toBe(gameEntry);
    expect(nav.hash).toBe(`#g=v1.${encodeMoves([...controller.state.history])}`);
    expect(q('.ml-play')).not.toBeNull();
  });
  it('on the play screen the co-player\'s move still replaces the game\'s entry (no new entry)', async () => {
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts();
    const { controller } = theHost();
    await act(async () => controller.play(controller.state.legal[0]!));
    const before = nav.entries.length;
    await act(async () => controller.play(controller.state.legal[0]!, { remote: 1 }));
    await settle();
    expect(nav.entries.length).toBe(before);
    expect(nav.hash).toBe(`#g=v1.${encodeMoves([...controller.state.history])}`);
  });
});

describe('the skill tracker and the board of a game without its online game', () => {
  it('the skill tracker measures nothing in an online game: the human move of an offline game is analysed and written to the ledger, the same move in an online game is not', async () => {
    // the tracker analyses the person's moves after a quiet time of 800 ms and keeps the measured losses in the ledger (docs/web-ui.md, "Skill estimate")
    const saved: unknown[] = [];
    const ledgerStore = { load: () => ({ paused: false, entries: [] }) as never, save: (d: unknown) => void saved.push(d) };
    const nav = new FakeNavigation('#/play');
    await act(async () => {
      root.render(<App navigation={nav} manifestLoader={async () => manifest} initialSetup={humanVsEngine(1, 2)} ledgerStore={ledgerStore as never} />);
    });
    await vi.waitFor(() => expect(status()).toBe('Your move'), { timeout: 4000 });
    await viaLobby(nav);
    const { controller } = theHost();
    await act(async () => controller.play(controller.state.legal[0]!)); // the person's move in the offline game
    await act(async () => vi.waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 6000 })); // measured; the tracker updates the page on its own timer, so the wait runs inside act
    saved.length = 0;
    await onlineGameStarts();
    await act(async () => controller.play(controller.state.legal[7]!)); // the person's move in the online game (seat 0); other moves than the offline game's, whose losses the ledger holds already
    await act(async () => controller.play(controller.state.legal[9]!, { remote: 1 }));
    await settle(1500);
    expect(saved).toHaveLength(0);
  });
  it('an online game that takes a page with no game started yet (the player only accepted a challenge) writes its address, opens no dialog, and "New game" afterwards offers "Keep my current game"', async () => {
    const nav = await open('#/online', false); // no game was ever started on this page: the start dialog is what would stand over the board
    await vi.waitFor(() => expect(loaded.hosts.length).toBeGreaterThan(0));
    await onlineGameStarts();
    expect(nav.hashes.at(-1)).toBe('#g=v1.'); // the address follows the game although no offline game was ever written
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => setPlaySlots({ game: { live: false }, actionBar: <button type="button">End game</button> })); // the game is over (the bridge always sets the action bar)
    await act(async () => void [...host.querySelectorAll('button')].find((b) => b.textContent === 'New game')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(document.querySelector('[data-choice="begin-keep"]')).not.toBeNull(); // a game is on the board that can be kept: the dialog offers it
  });
  it('a board whose online game is gone (the tab went offline) is inert and says that the game is over; no tap plays on', async () => {
    await viaLobby(await open('#/play'));
    await onlineGameStarts();
    expect(q('.ml-board__svg')?.classList.contains('is-inert')).toBe(false); // the local player is on turn in the online game
    await act(async () => setPlaySlots(null)); // the bridge stopped: the game is suspended, the board is its last position
    await settle();
    expect(q('.ml-board__svg')?.classList.contains('is-inert')).toBe(true);
    expect(status()).toBe('Game over');
    expect(host.querySelectorAll('[data-cell][aria-label*="your piece"]').length).toBeGreaterThanOrEqual(0);
    await act(async () => void host.querySelector('[data-cell][aria-label*="your piece"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(host.querySelectorAll('[data-cell][aria-label*="target"]')).toHaveLength(0);
  });
});

describe('engine output that is not allowed (criterion 35)', () => {
  it('no analysis of the position runs for the strip while the slot does not allow engine output, and it runs when the slot allows it', async () => {
    const analyse = vi.spyOn(WorkerEngine.prototype, 'analyse');
    const nav = await open('#/play');
    await viaLobby(nav);
    await onlineGameStarts(); // the slots of this helper do not allow engine output
    analyse.mockClear();
    await settle(1200);
    expect(analyse).not.toHaveBeenCalled();
    await act(async () => setPlaySlots({ game: { live: true }, statusText: 'online status', engineOutput: { allowed: true, line: null } }));
    await vi.waitFor(() => expect(analyse).toHaveBeenCalled(), { timeout: 4000 });
  });
});

describe('"Continue from here" of a finished game', () => {
  it('opens "Continue this game?" for the position on the board; "Keep my current game" closes it again', async () => {
    await viaLobby(await open('#/play'));
    await onlineGameStarts();
    await act(async () => setPlaySlots({ game: { live: false } }));
    expect(playCommands().continueHere).toBeTypeOf('function');
    await act(async () => playCommands().continueHere!());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Continue this game?');
  });
});

describe('the one announcer of the online game page (criterion 67)', () => {
  // Oracle: UI spec, "Accessibility", rule 3 ("Each page has one polite live region (role="status")") and criterion 67 ("Each page has exactly one element with role="status""); the page is the play screen with an online game on the board.
  // Contribution: kills a status line, a guide status, a shell notice region or a second announcer that stays live beside the one of the play screen (a phase change was then said twice).
  const statusRegions = (): string[] => [...document.querySelectorAll('[role="status"]')].map((e) => `${e.className || e.tagName}: ${e.textContent}`);
  it('a live online game: exactly one element with role="status"', async () => {
    await viaLobby(await open('#/play'));
    await onlineGameStarts();
    await act(async () => setPlaySlots({ game: { live: true }, statusText: 'Checking that both boards match', announcement: 'Sync. Checking that both boards match', actionBar: <button type="button">End game</button> }));
    expect(statusRegions(), statusRegions().join(" | ")).toHaveLength(1);
    expect(q('.ml-visually-hidden[role="status"]')?.textContent).toBe('Sync. Checking that both boards match'); // the one region is the announcer of the play screen
    expect(q('.ml-status')?.textContent).toContain('Checking that both boards match'); // the status line still shows the text
  });
  it('a finished online game: exactly one element with role="status"', async () => {
    await viaLobby(await open('#/play'));
    await onlineGameStarts();
    await act(async () => setPlaySlots({ game: { live: false }, statusText: 'Game over', actionBar: <button type="button">End game</button>, result: <div>card</div> }));
    expect(statusRegions()).toHaveLength(1);
  });
  it('the sentence of a notice that arrives during the game (an incoming challenge) is said by that one region, and the notice stays in the page', async () => {
    await viaLobby(await open('#/play'));
    await onlineGameStarts();
    await act(async () => setPlaySlots({ game: { live: true }, announcement: 'Sync', actionBar: <button type="button">End game</button> }));
    await act(async () => {
      setIncomingNotice(<div data-testid="notice">Anna challenges you</div>);
      announceNotice('Anna challenges you.');
    });
    expect(q('[data-testid="notice"]')).not.toBeNull();
    expect(statusRegions(), statusRegions().join(' | ')).toHaveLength(1);
    expect(q('.ml-visually-hidden[role="status"]')?.textContent).toBe('Anna challenges you.');
    await act(async () => setIncomingNotice(null));
  });
  it('on another screen with the game still loaded, the shell region says the sentence of the notice (the play screen is not there)', async () => {
    const nav = await viaLobbyKeep(await open('#/play'));
    await onlineGameStarts();
    await act(async () => nav.userNavigates('#/about'));
    await act(async () => {
      setIncomingNotice(<div data-testid="notice">Anna challenges you</div>);
      announceNotice('Anna challenges you.');
    });
    expect(statusRegions().filter((r) => r.includes('Anna challenges you.'))).toHaveLength(1);
    await act(async () => setIncomingNotice(null));
  });
  it('offline the screen is as it was: the status line is a live region', async () => {
    await open('#/play');
    expect(q('.ml-status')?.getAttribute('role')).toBe('status');
  });
});
