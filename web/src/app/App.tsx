// The app: owns the game, the engine session, the screen and the flow before a game; the screens only draw.
//
// Flow: a page without a game link asks "Do you want to begin?"; a page opened with a game link (or a link pasted into
// the address bar) asks how to continue. The engine loads in the background while the dialog is open. Once a game runs,
// every full turn is one history entry (game-nav.ts), and Back and Forward load those positions.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { EngineSession } from './session';
import { loadManifest } from './adapters';
import { SwitchableEngine } from './switchable-engine';
import { GameEngine } from './game-engine';
import { DEFAULT_SELECTION, NetSelectionStore } from './net-selection';
import { GameUrlSync, browserNavigation, isOwnEntry } from './game-nav';
import type { NavEvent, NavigationPort, UrlSnapshot } from './game-nav';
import { formatGameFragment, parseHash, variantOfLink } from './game-url';
import type { GameLink } from './game-url';
import { StrengthManager } from '../strength/manager';
import type { PlannedGame } from '../strength/manager';
import { browserStrengthStore } from '../strength/settings';
import type { StrengthStore } from '../strength/settings';
import type { StrengthChoice } from '../strength/choice';
import { browserAdaptiveStore } from '../adaptive/controller';
import type { AdaptiveStore } from '../adaptive/controller';
import { browserGameStore } from '../adaptive/record';
import type { GameStore } from '../adaptive/record';
import { estimateForVariant } from '../skill/estimate';
import { calibrationFor } from '../skill/data';
import { GUIDE_LEVELS, loadGuideLevel } from '../guides/preference';
import { GameController } from '../game/game';
import type { GameState } from '../game/game';
import { sideToMove } from '../game/board-state';
import type { Side } from '../game/board-state';
import { controllerSeats, hotSeat, humanSeatOf, humanSideOf, humanVsEngine, isDemo, isHotSeat, levelOf, variantOf, withAllEngines, withBoardRows, withForeignCamps, withHumanSeat, withLevel } from '../game/setup';
import { DEFAULT_VARIANT, campsOf, rankingOf, rowsOf, variantKey, withRanking, withRows } from '../game/variant';
import type { Player } from '../game/variant';
import { loadChoice, saveChoice, setupOfChoice } from './start-choice';
import { decideContinuation } from '../game/continuation';
import { isVariantLink, numberLevelOfLink, rungOfLink, setupFromLink, snapshotOf, snapshotOfLink, urlSnapshotOf } from './link-setup';
import type { GameSetup } from '../game/setup';
import { isNetEngine } from '../engines/engine';
import type { EngineId } from '../engines/engine';
import type { Sims } from '../engines/warnings';
import type { EnginesManifest } from '../engines/registry';
import { Footer, Header } from '../ui/Chrome';
import type { HeaderShell, Screen } from '../ui/Chrome';
import { FooterPrivacyLink } from '../online-shell/FooterPrivacyLink';
import { OnlineAppLink } from '../online-link/OnlineAppLink';
import { OnlineChip } from '../online-shell/OnlineChip';
import { IncomingNoticeHost } from '../online-shell/IncomingNoticeHost';
import { OnlineScreenHost } from '../online-shell/OnlineScreenHost';
import { OnlineTab } from '../online-shell/OnlineTab';
import { PrivacyMenuRow } from '../online-shell/PrivacyMenuRow';
import { useContinueParts } from '../online-shell/use-continue-parts';
import { parseOnlineRoute } from '../online-shell/routes';
import { useNoticeAnnouncement } from '../online-shell/incoming-store';
import { setPlayCommands, usePlaySlots } from '../online-shell/play-slots';
import { GAME_SCREEN_BUILT, gameHostOf } from './online-host';
import type { OnlineRoute } from '../online-shell/routes';
import { hrefForAbout } from '../ui/Chrome';
import type { AboutRoute } from '../about/routes';
import { DEFAULT_LEVEL, NODE_LEVELS } from '../ui/Panels';
import { isPresetLevel, nodesOfLevel } from '../skill/level';
import { SkillTracker } from '../skill/tracker';
import { browserLedgerStore } from '../skill/ledger';
import type { LedgerStore } from '../skill/ledger';
import { Sprite } from '../ui/primitives';
import { AboutScreen, BenchScreen } from '../ui/Screens';
import type { ExplainTarget, LiveInput } from '../about/live/types';
import type { BenchRunner } from '../ui/Screens';
import { StartDialog } from '../ui/StartDialog';
import type { StartDialogModel } from '../ui/StartDialog';
import { useHeadingFocus } from '../ui/useHeadingFocus';
import { OnlineStartRow } from '../online-shell/OnlineStartRow';
import { PlayScreen } from './PlayScreen';
import type { PlayModel } from './PlayScreen';
import { UpdateNotice } from '../ui/PwaUi';
import type { PwaPort } from '../pwa/pwa';

export interface AppProps {
  /** Tests replace the manifest loader; the default registers the adapters and fetches engines.json. */
  manifestLoader?: () => Promise<EnginesManifest>;
  /** The benchmark (WP10). Without it the screen says that the benchmark is not part of this build. */
  benchRunner?: BenchRunner | null;
  /** Tests replace the place where the skill measurements are kept; the default is localStorage. */
  ledgerStore?: LedgerStore;
  /** Tests replace where mode, style and guest switch are kept (`ml.strength.v1`), the staircase state (`ml.adaptive.v1`) and the game records (`ml.games.v1`); the defaults are localStorage. */
  strengthStore?: StrengthStore;
  adaptiveStore?: AdaptiveStore;
  gameStore?: GameStore;
  /** Tests pass a fake history; the default is the browser's. */
  navigation?: NavigationPort;
  /**
   * Development and test hook: when set, the app starts this game as soon as an engine is ready, without the start dialog.
   * A game link in the address (with `&j=long`, or `&p=3&s=<seats>`) takes precedence. "New game" opens the start dialog.
   */
  initialSetup?: GameSetup;
  /** The selection of the net engines (engine, model, simulations). Tests pass a store with a fake probe; the default keeps it in localStorage. */
  netSelection?: NetSelectionStore;
  /** The installable app (service worker, update notice, install entry). Only the static site passes one (main.tsx). */
  pwa?: PwaPort;
}

/** What stands before the game. */
type Flow =
  | { kind: 'begin' }
  | { kind: 'link'; link: GameLink; /** The game address that the dialog works on, where it is not the address of the page (the desync card's two buttons); the online parts key their memory by it. */ address?: string }
  | { kind: 'broken'; reason: 'moves' | 'link' }
  | { kind: 'playing' };

interface Plan {
  setup: GameSetup;
  /** Absent for a new game. */
  moves?: readonly number[];
  /** The link the moves came from, when they did: its rung and style say how the engine played. */
  link?: GameLink;
  /** How the engine plays this game (strength/manager.ts); made at the start of the game, never later. */
  strength?: PlannedGame;
}

/** The online route of an address, only in a build with a valid signal URL (an offline build treats `#/online` as any unknown address: the play screen). */
function onlineRouteFromHash(hash: string): OnlineRoute | null {
  return __ML_SIGNAL__ ? parseOnlineRoute(hash) : null;
}

/** The style a plan puts in the address: absent for classic. */
const styleInLink = (planned: PlannedGame): 'considerate' | 'cooperative' | undefined => (planned.profile.style === 'classic' ? undefined : planned.profile.style);

function screenFromHash(hash: string): Screen {
  if (onlineRouteFromHash(hash)) return 'online';
  const parsed = parseHash(hash);
  return parsed.kind === 'screen' ? parsed.screen : 'play';
}

/** The topic, section and notice of the About screen; empty for every other route. */
function aboutFromHash(hash: string): AboutRoute {
  const parsed = parseHash(hash);
  if (parsed.kind !== 'screen' || parsed.screen !== 'about') return {};
  return {
    ...(parsed.topic === undefined ? {} : { topic: parsed.topic }),
    ...(parsed.section === undefined ? {} : { section: parsed.section }),
    ...(parsed.notFound ? { notFound: true } : {}),
  };
}

const sameAbout = (a: AboutRoute, b: AboutRoute): boolean => a.topic === b.topic && a.section === b.section && !!a.notFound === !!b.notFound;

/** The controller's options for a setup: who plays each seat, and the variant. */
const controllerOptions = (setup: GameSetup) => ({ seats: controllerSeats(setup), variant: variantOf(setup) });

const variantKeyOf = (setup: GameSetup): string => variantKey(variantOf(setup));

function flowFromHash(hash: string): Flow {
  const parsed = parseHash(hash);
  if (parsed.kind === 'game') return { kind: 'link', link: parsed.link };
  if (parsed.kind === 'broken') return { kind: 'broken', reason: 'link' };
  return { kind: 'begin' };
}

/** Resolves when no engine search runs; the controller clears `thinking` before it frees itself. */
function whenIdle(game: GameController): Promise<void> {
  if (!game.state.thinking) return Promise.resolve();
  return new Promise((resolve) => {
    const off = game.subscribe((s) => {
      if (!s.thinking) {
        off();
        resolve();
      }
    });
  });
}

/** A link for three players that names its seats needs no dialog: the app continues it at once. Without `s` it opens "Continue this game?" (spec "Part E", criterion 21). */
const continuesAtOnce = (link: GameLink): boolean => decideContinuation(link, { online: false }).opens === 'at-once';

export function App({ manifestLoader, benchRunner = null, navigation, ledgerStore, strengthStore, adaptiveStore, gameStore, initialSetup, netSelection, pwa }: AppProps): React.JSX.Element {
  const nav = useMemo(() => navigation ?? browserNavigation(), [navigation]);
  const [screen, setScreenState] = useState<Screen>(() => screenFromHash(nav.hash));
  /** The screen as the last navigation set it: the listener of the controller runs outside the render and reads it (the address is the game's only while the play screen shows). */
  const screenRef = useRef(screen);
  const setScreen = (next: Screen): void => {
    screenRef.current = next;
    setScreenState(next);
  };
  const [onlineRoute, setOnlineRoute] = useState<OnlineRoute | null>(() => onlineRouteFromHash(nav.hash));
  const [about, setAboutState] = useState<AboutRoute>(() => aboutFromHash(nav.hash));
  const setAbout = (next: AboutRoute): void => setAboutState((current) => (sameAbout(current, next) ? current : next));
  /** A jump in the "On this page" list: the entry is replaced, so that Back leaves the topic instead of stepping through its sections. */
  const jumpSection = (section: string): void => {
    nav.replace(hrefForAbout(about.topic, section));
    setAbout({ ...about, section });
  };
  const [flow, setFlowState] = useState<Flow>(() => {
    const parsed = parseHash(nav.hash);
    if (parsed.kind === 'game' && continuesAtOnce(parsed.link)) return { kind: 'playing' };
    if (initialSetup && parsed.kind !== 'game' && parsed.kind !== 'broken') return { kind: 'playing' };
    return flowFromHash(nav.hash);
  });
  const [setup, setSetupState] = useState<GameSetup>(() => {
    const parsed = parseHash(nav.hash);
    if (parsed.kind === 'game' && isVariantLink(parsed.link)) return setupFromLink(parsed.link, { humanSide: 1, level: DEFAULT_LEVEL });
    // The board behind the dialog: for a link that carries a game, the one it was played on (a link without t= is a 4-row game: only
    // 5-row links carry t=5), otherwise the one the start dialog preselects (the stored choice, or the default).
    const rows = parsed.kind === 'game' ? 4 : loadChoice().rows;
    return initialSetup ?? withBoardRows(humanVsEngine(1, DEFAULT_LEVEL), rows);
  });
  /** The game as it was when "Explain this position" was last pressed; memory only, lost on reload (about/live/types.ts). */
  const [explain, setExplain] = useState<LiveInput | null>(null);
  const explainCount = useRef(0);
  const flowRef = useRef(flow);
  const setupRef = useRef(setup);
  /** The side the human played last; stays while a demo runs, so that "new game" returns to it. */
  const lastHuman = useRef<Side>(humanSideOf(setup) ?? 1);
  const levelRef = useRef(levelOf(setup, DEFAULT_LEVEL));
  /** The last preset level: where "Back to preset level" of the skill card goes back to. */
  const presetLevel = useRef(DEFAULT_LEVEL);
  const started = useRef(false);
  const booted = useRef(false);
  const plan = useRef<Plan | null>(null);
  /** The dialog of a game link that the page load opened is still the one on screen (no navigation, no command has opened another since). */
  const bootDialog = useRef(flow.kind === 'link');

  const setFlow = (next: Flow): void => {
    flowRef.current = next;
    setFlowState(next);
  };
  const applySetup = (next: GameSetup): void => {
    setupRef.current = next;
    levelRef.current = levelOf(next, DEFAULT_LEVEL);
    if (isPresetLevel(levelRef.current)) presetLevel.current = levelRef.current;
    const human = humanSideOf(next);
    if (human !== null) lastHuman.current = human;
    setSetupState(next);
  };

  const parts = useMemo(() => {
    const engine = new SwitchableEngine();
    const nodes = NODE_LEVELS[DEFAULT_LEVEL];
    engine.setNodes(nodes);
    // The board behind the start dialog has the size the dialog preselects (the stored or default choice; for a link that carries a game, the size of that game: 4 rows without t=).
    const rows = rowsOf(variantOf(setupRef.current));
    const proxy = new GameEngine(engine);
    const game = new GameController({ engine: proxy, mode: 'human-vs-engine', humanSide: 1, nodes: [nodes, nodes], ...(rows === 4 ? {} : { variant: withRows(DEFAULT_VARIANT, rows) }) });
    const baseUrl = import.meta.env.BASE_URL;
    const netStore = netSelection ?? new NetSelectionStore();
    // The session always starts with a classical engine (never a net engine, defaultChoice): the stored net engine does not play, so it
    // must not warn. Model and simulations stay; the engine in the store follows what is really loaded (the effect below).
    if (isNetEngine(netStore.selection.engine)) netStore.setSelection({ engine: DEFAULT_SELECTION.engine });
    const session = new EngineSession({
      // The model is picked per game: each newGame asks for the model of its variant (resolveModel in engines/net/selection.ts).
      net: () => ({ model: netStore.modelFor, sims: netStore.selection.sims }),
      engine,
      baseUrl,
      loadManifest: manifestLoader ?? (() => loadManifest(baseUrl)),
      nodes: () => nodesOfLevel(levelRef.current),
      variant: () => variantOf(setupRef.current),
    });
    const sync = new GameUrlSync(nav);
    // skill estimate (docs/web-ui.md, "Skill estimate"): measures the human's moves in the background
    const tracker = new SkillTracker({
      engine,
      game,
      humanSide: () => humanSideOf(setupRef.current),
      // the skill tracker is paused while an online game is on the controller, until the player starts an offline game (P5 spec, "Interplay with the offline default", rule 3)
      isReady: () => session.getState().phase === 'ready' && !game.state.seats.includes('remote'),
      store: ledgerStore ?? browserLedgerStore(),
    });
    // adaptive strength and play style (docs/web-ui.md, "Adaptive strength"): plans each game at its start, records the result
    const strength = new StrengthManager({
      game,
      base: engine,
      proxy,
      setNodes: (nodes) => engine.setNodes(nodes),
      settings: strengthStore ?? browserStrengthStore(),
      adaptive: adaptiveStore ?? browserAdaptiveStore(),
      games: gameStore ?? browserGameStore(),
      skillNodes: (variant) => {
        const estimate = estimateForVariant(tracker.ledgerFor(variant), calibrationFor(rowsOf(variant)), variant);
        return estimate?.enough ? estimate.nodes : null;
      },
      guideLevel: () => GUIDE_LEVELS.indexOf(loadGuideLevel()),
      engineInfo: () => session.getState().current?.info ?? null,
      canAnalyse: () => engine.analyses,
      analyse: (history, moves, nodes, signal, variant) => engine.analyse(history, moves, nodes, signal, variant ?? variantOf(setupRef.current)),
    });
    return { engine, game, session, sync, tracker, netStore, strength };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one instance for the life of the page
  }, []);
  const { engine, game, session, sync, tracker, netStore, strength } = parts;
  const sessionState = useSyncExternalStore(session.subscribe, session.getState);
  // The store names the engine in use, not the one that was wanted last: after a load that ended in another engine (a failed load, a
  // variant that the engine cannot play) the start dialog and the sheet judge what plays.
  const loadedId = sessionState.phase === 'ready' ? sessionState.current?.info.id : undefined;
  useEffect(() => {
    if (loadedId && netStore.selection.engine !== loadedId) netStore.setSelection({ engine: loadedId });
  }, [loadedId, netStore]);

  // The service worker registers after the first engine load (ready or failed), so that its precache does not compete with that download.
  const settled = sessionState.phase === 'ready' || sessionState.phase === 'failed';
  useEffect(() => {
    if (settled) void pwa?.start();
  }, [settled, pwa]);

  /** The positions that the running game wrote to the address (key: its moves). Back and Forward to one of them stay in this game; cleared when another game begins. */
  const entryKeys = useRef(new Set<string>());
  const keyOfMoves = (moves: readonly number[]): string => moves.join(',');
  // what the address shows for the game on the controller: an online game and a hot-seat game write no seats
  const snapshotOfState = (state: Pick<GameState, 'history' | 'seats' | 'variant'>): UrlSnapshot => {
    entryKeys.current.add(keyOfMoves(state.history));
    return urlSnapshotOf(state, setupRef.current, lastHuman.current, strength.urlLevel(levelRef.current), strength.urlStyle());
  };
  const snapshot = (): UrlSnapshot => snapshotOfState(game.state);
  /** Another game begins (the running one is abandoned by the manager): its entries are not those of the game before. */
  const beginGame = (planned: PlannedGame, startPly = 0, moves?: readonly number[]): void => {
    strength.begin(planned, startPly);
    entryKeys.current.clear();
    sync.forgetLags();
    if (moves) entryKeys.current.add(keyOfMoves(moves));
  };
  const netEngineNow = (): boolean => {
    const id = session.getState().current?.info.id;
    return id !== undefined && isNetEngine(id);
  };

  // A page opened with a game link: the URL shows that game already.
  const adoptedLink = useRef(false);
  if (!adoptedLink.current) {
    adoptedLink.current = true;
    const parsed = parseHash(nav.hash);
    if (parsed.kind === 'game') {
      sync.adopt(snapshotOfLink(parsed.link, { humanSide: 1, level: DEFAULT_LEVEL }));
    }
  }

  /** Loads the position of a history entry that this app wrote (Back, Forward). No dialog: it is the user's own game. */
  const travel = (link: GameLink): void => {
    const fallback = { humanSide: lastHuman.current, level: levelRef.current };
    const next = setupFromLink(link, fallback);
    const level = levelOf(next, levelRef.current);
    const current = game.state.history;
    const same = current.length === link.moves.length && link.moves.every((m, i) => m === current[i]);
    sync.adopt(snapshotOfLink(link, fallback));
    const sameSeats = controllerSeats(next).join() === controllerSeats(setupRef.current).join();
    if (same && sameSeats && level === levelRef.current && variantKeyOf(next) === variantKeyOf(setupRef.current) && !isDemo(setupRef.current)) return;
    // Back or Forward inside the running game is undo and redo: the game, its plan and its rating stay; no new record. Only an entry of
    // ANOTHER game (other variant or seats, moves that do not follow from this game, an entry the running game never wrote) ends the
    // running game as abandoned and loads the entry as a game of its own.
    const related = link.moves.every((m, i) => m === current[i]) || current.every((m, i) => m === link.moves[i]);
    // A game that is over (its result is recorded once) is no game to undo in: Back inside it, then playing on, is a NEW game, loaded with the
    // moves of that entry (not counted, like any loaded game).
    const sameGame = sameSeats && variantKeyOf(next) === variantKeyOf(setupRef.current) && !isDemo(setupRef.current) && related && entryKeys.current.has(keyOfMoves(link.moves)) && !strength.gameFinished();
    if (sameGame) {
      if (same) return;
      if (link.moves.length < current.length) strength.noteUndo();
      void game.loadGame(link.moves, controllerOptions(next)).catch(() => setFlow({ kind: 'broken', reason: 'moves' }));
      return;
    }
    const planned = strength.planLoad(next, { rungId: rungOfLink(link)?.id ?? null, style: link.style, level }, { netEngine: netEngineNow() });
    applySetup(planned.setup);
    engine.setNodes(planned.profile.nodes);
    void (async () => {
      const switching = session.setVariant(); // the engine in use may not play the variant of that entry
      if (switching && !(await switching)) return;
      await strength.whenAdjudicated(); // the game that ran ends as abandoned: its result waits for the analysis of a race move
      beginGame(planned, link.moves.length, link.moves);
      await game.loadGame(link.moves, controllerOptions(next));
    })().catch(() => setFlow({ kind: 'broken', reason: 'moves' }));
  };

  /** Counts the times a screen replaced the begin dialog: the focus then goes to the heading of that screen. */
  const [headingRequest, setHeadingRequest] = useState(0);
  useHeadingFocus(headingRequest);

  const onNav = (event: NavEvent): void => {
    bootDialog.current = false; // a navigation opens every later dialog: the line after a reload belongs to the dialog of the page load only
    const parsed = parseHash(event.hash);
    if (parsed.kind === 'screen') {
      const target = screenFromHash(event.hash);
      if (screenRef.current === 'play' && target !== 'play' && flowRef.current.kind === 'begin') {
        // The begin dialog was left for another screen. Over a running game this is "keep my game": the game goes on, and the play screen shows it, not the dialog.
        if (started.current) {
          setFlow({ kind: 'playing' });
          tracker.pump();
        }
        setHeadingRequest((n) => n + 1);
      }
      setScreen(target);
      setOnlineRoute(onlineRouteFromHash(event.hash));
      setAbout(aboutFromHash(event.hash));
      if (target === 'play' && flowRef.current.kind === 'playing' && !isDemo(setupRef.current)) {
        showGameAddress(); // the way back from another screen
      }
      return;
    }
    setScreen('play');
    if (onlineLiveRef.current && !isOwnEntry(event.state)) {
      // A game link, pasted or opened from the list of finished games, while an online game is live: only P5 changes the controller's game, and "New game" asks first (game spec, "Interplay", rule 1). The
      // least destructive answer is that the link changes nothing: no dialog, no load, and the address shows the live game again.
      nav.replace(formatGameFragment(snapshot()));
      sync.adopt(snapshot());
      return;
    }
    if (parsed.kind === 'broken') {
      setFlow({ kind: 'broken', reason: 'link' });
      return;
    }
    if (flowRef.current.kind === 'playing' && isOwnEntry(event.state)) {
      if (onlineLiveRef.current) {
        // A live online game never changes by Back or Forward: that would be a takeback that the co-players never agreed to. The browser goes back to the game's entry (UI spec, criterion 42).
        const current = formatGameFragment(snapshot());
        if (event.hash === current) return;
        if (event.hash === sync.fragment) {
          // The game's own entry, reached from another screen's entry: a move came meanwhile and was not written there, so the entry still holds the older address. This is the way back, not a takeback: the address shows the game again.
          nav.replace(current);
          sync.adopt(snapshot());
          return;
        }
        nav.go(1); // an older entry (the offline game's): the browser goes on to the game's entry
        return;
      }
      if (sync.lags(event.hash, game.state.history)) showGameAddress(); // the way back to an entry that missed a move
      else travel(parsed.link); // Back or Forward through the entries of this page
      return;
    }
    // a pasted link, or the first state of a page that waits for its dialog
    sync.adopt(snapshotOfLink(parsed.link, { humanSide: 1, level: DEFAULT_LEVEL }));
    if (continuesAtOnce(parsed.link)) {
      startSetup(setupFromLink(parsed.link, { humanSide: lastHuman.current, level: levelRef.current }), parsed.link.moves, parsed.link);
      return;
    }
    setFlow({ kind: 'link', link: parsed.link });
  };
  const onNavRef = useRef(onNav);
  const onlineLiveRef = useRef(false);
  onNavRef.current = onNav;

  useEffect(() => nav.subscribe((event) => onNavRef.current(event)), [nav]);

  useEffect(() => {
    const onHash = (): void => {
      setScreen(screenFromHash(nav.hash));
      setOnlineRoute(onlineRouteFromHash(nav.hash));
      setAbout(aboutFromHash(nav.hash));
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [nav]);

  // The skill tracker follows the game; an engine that is loading, failing or replaced drops its running analysis.
  useEffect(() => {
    const detach = tracker.attach();
    let engineId = session.getState().current?.info.id;
    const off = session.subscribe(() => {
      const s = session.getState();
      if (s.phase !== 'ready') tracker.abort();
      if (s.current?.info.id !== engineId) {
        engineId = s.current?.info.id;
        tracker.reset(); // another engine may support analysis
      }
      tracker.pump();
    });
    return () => {
      detach();
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The strength manager follows the game: it records the result when the game ends. A page that goes away ends the running game
  // (abandoned: from ply 30 it is judged by the last engine score); a page that goes into the back/forward cache does not.
  useEffect(() => {
    const detach = strength.attach();
    const onHide = (event: PageTransitionEvent): void => {
      if (!event.persisted) strength.abandonCurrent();
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      detach();
      window.removeEventListener('pagehide', onHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A net engine, and an engine that cannot score moves (a server engine), play without concessions (the style needs the analysis of a classical engine).
  useEffect(() => {
    if (loadedId && (isNetEngine(loadedId) || !engine.analyses)) strength.netEngineIn();
  }, [loadedId, strength, engine]);

  // One history entry per turn: write the position to the URL whenever the history of the game changes.
  useEffect(() => {
    let seen = game.state.history;
    return game.subscribe((state) => {
      // The controller decides the ranking rule (Play on, or undo back before the win): the setup follows it.
      if (rankingOf(state.variant) !== rankingOf(variantOf(setupRef.current))) {
        const current = setupRef.current;
        applySetup({ ...current, variant: withRanking(variantOf(current), rankingOf(state.variant)) });
      }
      if (state.history === seen) return; // a patch (thinking, figures), not a move
      const previous = seen;
      seen = state.history;
      if (isDemo(setupRef.current)) return;
      // The entry of another screen (`#/online`, `#/about`, the privacy notice) is not the game's entry, and behind "New game" nothing is written either: the way back to the play screen writes the address.
      // Behind the dialog of a link the entry holds that link, so there is no entry of the game to note.
      if (flowRef.current.kind === 'begin' || (flowRef.current.kind === 'playing' && screenRef.current !== 'play')) return sync.missed(previous, state.history);
      if (flowRef.current.kind !== 'playing') return;
      // An online game and a hot-seat game write an address without seats (spec "The address of an online game"): the controller says which.
      sync.observe(snapshotOfState(state));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runPlan = async (p: Plan): Promise<void> => {
    const startedBefore = started.current;
    started.current = true;
    // how the engine plays this game is decided here, once; a plan without it (a link that continues at once, the test hook) gets it now
    let planned = p.strength;
    if (!planned) {
      planned = p.moves
        ? strength.planLoad(p.setup, { rungId: p.link ? rungOfLink(p.link)?.id ?? null : null, style: p.link?.style, level: levelOf(p.setup, levelRef.current) }, { netEngine: netEngineNow() })
        : strength.planNewGame(p.setup, { netEngine: netEngineNow(), fallbackLevel: levelRef.current });
      applySetup(planned.setup);
      p = { ...p, setup: planned.setup };
    }
    beginGame(planned, p.moves?.length ?? 0, p.moves);
    if (p.moves) {
      try {
        await game.loadGame(p.moves, controllerOptions(p.setup));
      } catch {
        started.current = startedBefore;
        setFlow({ kind: 'broken', reason: 'moves' });
      }
      return;
    }
    await game.newGame(controllerOptions(p.setup));
  };

  /** After an engine is ready: run the plan the dialog made, or let the engine continue a game that waits for it. */
  const afterReady = async (): Promise<void> => {
    if (plan.current) {
      const next = plan.current;
      plan.current = null;
      await runPlan(next);
      return;
    }
    if (!started.current) return; // the dialog is still open
    await whenIdle(game);
    if (game.state.outcome || !game.isEngineTurn()) return;
    await game.stepEngine();
  };

  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    const parsed = parseHash(nav.hash);
    if (parsed.kind === 'game' && continuesAtOnce(parsed.link)) {
      plan.current = { setup: setupRef.current, moves: parsed.link.moves, link: parsed.link };
      tracker.startAt(parsed.link.moves.length);
    } else if (initialSetup && parsed.kind !== 'game' && parsed.kind !== 'broken') {
      plan.current = { setup: initialSetup };
    }
    void session.start().then(async (ok) => { if (ok) await afterReady(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * True while a start waits for the analysis of the game that ran (`startSetup`, `onDemo`). Another start during that wait is ignored: one click that
   * arrives twice must not begin two games. Set before the wait, checked again after it, cleared in `finally`.
   */
  const starting = useRef(false);
  /** Starts the game of `next`, new or (with `moves`) continuing a link, once an engine that plays its variant is ready. */
  const startSetup = (chosen: GameSetup, moves?: readonly number[], link?: GameLink): void => {
    if (starting.current) return;
    if (strength.adjudicationPending()) {
      // the game that ran ended in the race: its result waits (at most 1.5 s) for the analysis that judges it, then this game starts
      starting.current = true;
      void (async () => {
        try {
          await strength.whenAdjudicated();
          starting.current = false; // the wait is over; the start below is the one that was asked for
          startSetup(chosen, moves, link);
        } finally {
          starting.current = false;
        }
      })();
      return;
    }
    if (moves) tracker.startAt(moves.length); // the moves of a link were not necessarily played by this person
    strength.abandonCurrent(); // the game that ran is over for the person; its result is judged before the rating is read for the next one
    // The engine of the new game is planned now, from the settings and the rating: adaptive for a new game, what the link says for a link.
    const planned = moves
      ? strength.planLoad(chosen, { rungId: link ? rungOfLink(link)?.id ?? null : null, style: link?.style, level: levelOf(chosen, levelRef.current) }, { netEngine: netEngineNow() })
      : strength.planNewGame(chosen, { netEngine: netEngineNow(), fallbackLevel: levelRef.current });
    const next = planned.setup;
    const level = levelOf(next, levelRef.current);
    applySetup(next);
    engine.setNodes(planned.profile.nodes);
    setFlow({ kind: 'playing' });
    if (moves) {
      // The entry that holds the link becomes an entry of this game, so that Back can return to it without a dialog.
      // two players on this device: the address says no seats (owner decision R4); every other game writes its side and strength
      const landingLevel = planned.rung ? { rung: planned.rung } : level;
      const landing = isHotSeat(next)
        ? urlSnapshotOf({ history: moves, seats: controllerSeats(next), variant: variantOf(next) }, next, lastHuman.current, landingLevel, styleInLink(planned))
        : snapshotOf(moves, next, lastHuman.current, landingLevel, styleInLink(planned));
      sync.adopt(landing);
      nav.replace(formatGameFragment(landing));
    }
    plan.current = moves ? { setup: next, moves, strength: planned, ...(link ? { link } : {}) } : { setup: next, strength: planned };
    const switching = session.setVariant(); // the engine in use may not play this variant
    if (switching) void switching.then(async (ok) => { if (ok) await afterReady(); });
    else if (session.getState().phase === 'ready') void afterReady();
  };

  /** The dialog is answered: start a new game, or continue the game of a link, on the chosen side. */
  const startGame = (humanSide: Side, moves?: readonly number[], level = levelRef.current, variant = variantOf(setupRef.current), link?: GameLink): void => {
    startSetup(withBoardRows(withForeignCamps(humanVsEngine(humanSide, level, variant.jump), campsOf(variant)), rowsOf(variant)), moves, link);
  };

  /** The entry that is current shows the running game at its position. Not for the engine demo: the entries belong to the person's own game. */
  const showGameAddress = (): void => {
    if (isDemo(setupRef.current)) return;
    const now = snapshot();
    sync.adopt(now); // the entry holds this address now: the Back guard of a live online game compares with it
    nav.replace(formatGameFragment(now));
  };

  const closeDialog = (): void => {
    setFlow({ kind: 'playing' });
    tracker.pump(); // "New game" stopped the analysis of the person's moves; it picks up where it was
  };

  /** Escape, a click beside the dialog or "keep my game": the dialog closes, the running game goes on untouched, the address shows it again. */
  const keepGame = (): void => {
    closeDialog();
    showGameAddress();
  };

  /**
   * A link of the begin dialog is about to be followed. Over a running game, the entry gets the game's current address first, at once: Back then returns to that position. A link that leaves the app
   * gets no navigation event, so the dialog closes here, after the browser has taken the link.
   */
  const followDialogLink = (external: boolean): void => {
    if (!started.current) return;
    showGameAddress();
    if (external) setTimeout(closeDialog, 0);
  };

  // While a link waits in the dialog, ask the engine whether its moves are legal as soon as the engine is ready.
  useEffect(() => {
    if (flow.kind !== 'link' || sessionState.phase !== 'ready') return;
    let alive = true;
    engine.legalMoves(flow.link.moves, flow.link.variant).catch((e: unknown) => {
      if (alive && (e as { code?: unknown } | null)?.code === 'illegal-history') setFlow({ kind: 'broken', reason: 'moves' });
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow, sessionState.phase]);

  const humanSide = humanSideOf(setup) ?? lastHuman.current;
  const demo = isDemo(setup);
  const level = levelOf(setup, DEFAULT_LEVEL);
  const playing = flow.kind === 'playing';

  const model: PlayModel = {
    // the extra row of the side column and of the menu: in a signal-URL build "Online privacy"; in an offline build with an address of the online version, the link to it (src/online-link/);
    // without either, no key at all (the constants make the rest dead code, so such a build holds none of it)
    ...(__ML_SIGNAL__ ? { privacyRow: <PrivacyMenuRow /> } : __ML_ONLINE_APP_URL__ !== '' ? { privacyRow: <OnlineAppLink url={__ML_ONLINE_APP_URL__} variant="menu" /> } : {}),
    game,
    session,
    netSelection: netStore,
    analyse: (history, moves, nodes, signal, variant) => engine.analyse(history, moves, nodes, signal, variant ?? variantOf(setupRef.current)),
    evaluate3: (history) => engine.evaluate3(history, variantOf(setupRef.current)),
    analysisId: engine.analysisId,
    humanSide,
    demo,
    level,
    tracker,
    strength,
    ...(pwa ? { pwa } : {}),
    presetLevel: presetLevel.current,
    canShare: playing && !demo,
    getUrl: () => nav.href,
    explain: {
      playing,
      // The link then navigates by itself; this only stores the snapshot. No engine starts here.
      onExplain: (_target: ExplainTarget) => {
        const now = game.state;
        setExplain({
          snapshot: { id: ++explainCount.current, history: [...now.history], variant: now.variant, ply: now.history.length, over: now.outcome !== null },
          sources: () => ({ classical: session.analysisSource(), net: session.netSource() }),
        });
      },
    },
    onNewGame: () => {
      tracker.abort();
      // ask for the game again, like at the start; Escape or "keep my game" returns to the game that runs
      setFlow({ kind: 'begin' });
    },
    onSwap: () => {
      if (!game.state.canSwap) return; // hot-seat: two humans share the board, nothing to swap
      tracker.abort();
      const current = humanSeatOf(setupRef.current);
      const players = variantOf(setupRef.current).players;
      // two players: the other side; three players: the next seat, the board stays
      const next = (current === null ? lastHuman.current : players === 2 ? (current === 1 ? 0 : 1) : (current + 1) % players) as Player;
      strength.noteSwap(next);
      applySetup(withHumanSeat(setupRef.current, next, levelRef.current));
      tracker.startAt(game.state.history.length); // the moves so far were not all the person's
      if (playing) sync.observe(snapshot()); // the address shows the new side, same position
      void game.swapSides(next);
    },
    onDemo: () => {
      if (demo && (game.state.thinking || game.isEngineTurn())) {
        game.cancel();
        return;
      }
      if (starting.current) return;
      starting.current = true;
      void (async () => {
        let demoSetup: GameSetup;
        try {
          // the game that ran ends as abandoned: its result waits (at most 1.5 s) for the analysis of a race move, like a new game does
          await strength.whenAdjudicated();
          demoSetup = withAllEngines(setupRef.current, levelRef.current);
          applySetup(demoSetup);
          beginGame(strength.planNewGame(demoSetup, { netEngine: netEngineNow(), fallbackLevel: levelRef.current }));
          await game.newGame(controllerOptions(demoSetup));
        } finally {
          starting.current = false;
        }
        await game.runEngineVsEngine();
      })();
    },
    onPlayOn: () => {
      if (!game.state.canPlayOn) return;
      tracker.abort();
      // the address gets a new entry for the same moves (r=full); the listener above writes it when the controller has switched
      void game.continuePlay().catch(() => undefined);
    },
    onUndo: () => {
      tracker.abort();
      strength.noteUndo();
      void game.undo();
    },
    onApply: (id: EngineId, choice: StrengthChoice, net?: { modelId?: string | null; sims: Sims }) => {
      void (async () => {
        game.cancel();
        tracker.abort();
        await whenIdle(game);
        const engineBefore = session.getState().current?.info.id;
        strength.update({ mode: choice.mode, style: choice.style, guest: choice.guest });
        // Manual: the level of the slider plays from the next move on, as always. Adaptive: the game that runs keeps its strength;
        // the rating decides at the start of the next game (never in the middle of one).
        const nextLevel = choice.mode === 'manual' ? choice.level : levelRef.current;
        applySetup(withLevel(setupRef.current, nextLevel));
        if (id !== engineBefore) strength.noteChange();
        if (choice.mode === 'manual' || isNetEngine(id)) {
          const manual = strength.planNewGame(setupRef.current, { netEngine: isNetEngine(id), fallbackLevel: nextLevel });
          strength.switchManual(manual);
        }
        if (playing && !isDemo(setupRef.current)) sync.observe(snapshot()); // the strength is part of the address
        netStore.setSelection({ engine: id, ...(net ?? {}) });
        if (id !== session.getState().current?.info.id || session.getState().phase !== 'ready') {
          if (await session.select(id)) await afterReady();
        } else if (isNetEngine(id)) {
          // same net engine: new model or simulations, no reload of the engine
          if (await session.applyNet()) await afterReady();
        } else {
          const nodes = nodesOfLevel(nextLevel);
          await engine.newGame({ nodes: [nodes, nodes], variant: variantOf(setupRef.current) });
          await afterReady();
        }
        tracker.pump();
      })();
    },
    onRetryNet: () => {
      void session.applyNet().then(async (ok) => { if (ok) await afterReady(); });
    },
    onRestart: () => {
      void session.restart().then(async (ok) => { if (ok) await afterReady(); });
    },
    onSelect: (id: EngineId) => {
      netStore.setSelection({ engine: id });
      void session.select(id).then(async (ok) => { if (ok) await afterReady(); });
    },
  };

  // the online parts of the dialog of a link without `h`, for two or three players (a signal-URL build only; the constant makes the call dead code in every other build, so the hook order never changes)
  const linkFlow = flow.kind === 'link' ? flow.link : null;
  const continueParts = __ML_SIGNAL__
    ? // eslint-disable-next-line react-hooks/rules-of-hooks -- behind a build-time constant
      useContinueParts(linkFlow !== null && linkFlow.humanSide === undefined, {
        moves: linkFlow?.moves ?? [],
        variant: linkFlow ? variantOfLink(linkFlow) : DEFAULT_VARIANT,
        address: (flow.kind === 'link' ? flow.address : undefined) ?? nav.hash,
        fromPageLoad: bootDialog.current,
      })
    : undefined;
  let dialogModel: StartDialogModel | null = null;
  if (flow.kind === 'begin') {
    dialogModel = {
      kind: 'begin',
      initial: loadChoice(),
      net: netStore,
      // the ways out of the dialog that differ per build; the constants make the rest dead code, so a build holds only its own
      ...(__ML_SIGNAL__ ? { onlineRow: <OnlineStartRow />, privacyLink: <FooterPrivacyLink /> } : __ML_ONLINE_APP_URL__ !== '' ? { appLink: <OnlineAppLink url={__ML_ONLINE_APP_URL__} variant="start" /> } : {}),
      onFollowLink: followDialogLink,
      onStart: (choice, humanBegins) => {
        saveChoice(choice);
        startSetup(setupOfChoice(choice, humanBegins, levelRef.current));
      },
    };
  } else if (flow.kind === 'link') {
    const { link } = flow;
    dialogModel = {
      kind: 'link',
      ply: link.moves.length,
      jump: variantOfLink(link).jump,
      variant: variantOfLink(link),
      net: netStore,
      sideToMove: sideToMove(link.moves.length),
      preferred: link.humanSide,
      // the two buttons against the engine are for two players; a link of three players has none until slice 7 builds its dialog
      ...(variantOfLink(link).players === 2 ? { onContinueAs: (side: Side, ply: number) => startGame(side, link.moves.slice(0, ply), numberLevelOfLink(link, levelRef.current), variantOfLink(link), link) } : {}),
      // the step control and "Two players on this device" serve every two-player link without `h` (the address of an online game, of a saved game, of a position of the dialog); a link with `h` keeps its dialog
      // (UI spec, "StartDialog in the eager shell", item 1; the game spec, "The address of an online game")
      ...(variantOfLink(link).players === 2 && link.humanSide === undefined
        ? {
            steps: { moves: link.moves },
            onTwoPlayers: (ply: number) => startSetup(hotSeat(variantOfLink(link)), link.moves.slice(0, ply)),
          }
        : {}),
      // the online parts serve every link without `h`; a link of three players has no step control, so its parts stand at the length of the link (slice 7: its challenge keeps three seats)
      ...(continueParts && link.humanSide === undefined ? { online: continueParts } : {}),
      onNew: () => {
        // the linked game stays reachable with Back: its entry becomes an entry of this page
        const landing = snapshotOfLink(link, { humanSide: lastHuman.current, level: levelRef.current });
        sync.adopt(landing);
        nav.replace(formatGameFragment(landing));
        setFlow({ kind: 'begin' });
      },
    };
  } else if (flow.kind === 'broken') {
    dialogModel = { kind: 'broken', reason: flow.reason, onNew: () => setFlow({ kind: 'begin' }) };
  }
  const showDialog = screen === 'play' && dialogModel !== null;

  const online = __ONLINE__;
  // the slots of an online game (UI spec, "Online parts inside eager components"); the constant makes the call dead code in every build without a signal URL, so the hook order never changes
  const slots = __ML_SIGNAL__ ? usePlaySlots() : undefined;
  onlineLiveRef.current = slots?.game?.live ?? false;
  // An online game takes the app's controller (the runner calls `newGame` when the co-player's HELLO passes): the play screen shows it at once, the question "Do you want to begin?" never stands over it, and its
  // address becomes an entry of the history after those of the offline game, which stay for Back (spec: the game spec, "Interplay with the offline default", rules 1 to 4).
  const onlineOwns = slots?.game !== undefined;
  const noticeSentence = __ML_SIGNAL__ ? useNoticeAnnouncement() : '';
  const owned = useRef(false);
  useEffect(() => {
    if (onlineOwns && !owned.current) {
      tracker.abort();
      started.current = true;
      setScreen('play');
      setOnlineRoute(null);
      setFlow({ kind: 'playing' });
      sync.observe(snapshot());
    }
    owned.current = onlineOwns;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when an online game takes or leaves the board
  }, [onlineOwns]);
  // "Continue from here" of a finished online game: the app opens "Continue this game?" for the position on the board (the network tier calls it; UI spec, state 8.10)
  useEffect(() => {
    if (!__ML_SIGNAL__) return undefined;
    setPlayCommands({
      continueHere: () => {
        bootDialog.current = false;
        setFlow({ kind: 'link', link: { moves: game.state.history, variant: game.state.variant } });
      },
      // the two buttons of the desync card: "Continue this game?" on the address that the game cut to the common position, or to this side's own
      continueAt: (address: string) => {
        bootDialog.current = false;
        const parsed = parseHash(address);
        if (parsed.kind === 'game') setFlow({ kind: 'link', link: parsed.link, address });
      },
    });
    return () => setPlayCommands({});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one registration for the life of the page
  }, []);
  // what the online game needs of the app: its controller and the hooks of its engine (lent to the online code when the player opens an online screen), once the game screen exists (slice 4)
  const gameHost = useMemo(() => (__ML_SIGNAL__ && GAME_SCREEN_BUILT ? gameHostOf(game, engine) : undefined), [game, engine]);
  // The online mode's own parts of the page: only a build with a valid signal URL has them (the constant makes the rest dead code in every other build).
  const shell: HeaderShell | undefined = __ML_SIGNAL__
    ? { chip: <OnlineChip />, tab: <OnlineTab current={screen === 'online' && (onlineRoute === 'lobby' || onlineRoute === 'games')} /> }
    : undefined;
  return (
    <>
      <div className="ml-app" data-screen={screen} {...(showDialog ? { inert: true } : {})}>
        <Sprite />
        <Header screen={screen} online={online} shell={shell} />
        {__ML_SIGNAL__ && <IncomingNoticeHost announcer={screen !== 'online' && !(screen === 'play' && onlineOwns)} />}
        {__ML_SIGNAL__ && screen === 'online' && onlineRoute && <OnlineScreenHost route={onlineRoute} gameHost={gameHost} />}
        {screen === 'play' && <PlayScreen model={model} {...(slots ? { slots, noticeSentence } : {})} />}
        {screen === 'bench' && <BenchScreen runner={benchRunner} />}
        {screen === 'about' && <AboutScreen {...about} onJumpSection={jumpSection} {...(explain ? { live: explain } : {})} {...(__ML_SIGNAL__ ? { privacyLink: <FooterPrivacyLink /> } : {})} />}
        {/* The footer's one extra link: the privacy notice of a signal-URL build, or, in an offline build with an address of the online version, the link to it (the slot is named after the first). */}
        <Footer privacyLink={__ML_SIGNAL__ ? <FooterPrivacyLink /> : __ML_ONLINE_APP_URL__ !== '' ? <OnlineAppLink url={__ML_ONLINE_APP_URL__} variant="footer" /> : undefined} />
        <UpdateNotice {...(pwa ? { pwa } : {})} />
      </div>
      {showDialog && dialogModel && <StartDialog model={dialogModel} onCancel={started.current ? keepGame : undefined} />}
    </>
  );
}
