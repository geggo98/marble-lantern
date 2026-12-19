// The play screen: status bar, board, notices (loading, result, error), controls, engine card, figures, move list.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { GameController } from '../game/game';
import { goalCells, initialOwners, playState } from '../game/board-state';
import type { Side } from '../game/board-state';
import { isDefault, moveLimit, variantKey } from '../game/variant';
import { helpLevelOf } from '../game/hints-policy';
import type { PlaySlots } from '../online-shell/play-slots';
import type { Player } from '../game/variant';
import { isNetEngine, moveFrom } from '../engines/engine';
import type { EngineId } from '../engines/engine';
import type { Sims } from '../engines/warnings';
import { Board } from '../ui/Board';
import { AdvantageBar } from '../ui/AdvantageBar';
import type { AdvantageState } from '../ui/AdvantageBar';
import { advantageOfOutcome } from '../guides/advantage';
import { AdvantageBar3 } from '../ui/AdvantageBar3';
import { GuideSettings } from '../ui/GuideSettings';
import { TrailSetting } from '../ui/TrailSetting';
import { loadTrailSeconds, saveTrailSeconds } from '../ui/trail-fade';
import { useGuides } from '../guides/useGuides';
import { useAdvantage3 } from '../guides/useAdvantage3';
import type { Evaluate3Fn } from '../guides/useAdvantage3';
import { effectiveGuideLevel, loadGuideLevel, loadNetHintsSeen, saveGuideLevel, saveNetHintsSeen } from '../guides/preference';
import { netEngineFactory, useNetHints } from '../guides/useNetHints';
import type { NetMarkKind } from '../guides/marks';
import { NetHintChip } from '../ui/NetHintChip';
import { NetHintBlock, useNetReasonText } from '../ui/NetHintBlock';
import { netNameKey } from '../ui/GuideGlyph';
import type { AnalyseFn } from '../guides/analyser';
import { estimateDistance } from '../result/distance';
import type { DistanceEstimate } from '../result/distance';
import { useDistanceEstimate } from '../result/useDistance';
import { ExplainCard } from './ExplainCard';
import type { ExplainBlock } from './ExplainCard';
import { isClassicAnySize } from '../about/live/classic';
import type { ExplainTarget } from '../about/live/types';
import { CopyLink, REPO_URL, ThemeSwitch } from '../ui/Chrome';
import { LanguageToggle } from '../ui/LanguageToggle';
import { ActionBar } from '../ui/ActionBar';
import { Menu } from '../ui/Menu';
import { QuietLive } from '../ui/live-regions';
import { useWide } from '../ui/useMedia';
import { approximateDistance, cellName, describeHistory } from '../ui/board-model';
import { EngineSheet } from '../ui/EngineSheet';
import { NetNotice, netNoticeKind } from '../ui/net-warnings';
import { DEFAULT_SIMS } from '../engines/warnings';
import {
  AlertCard, Controls, EngineCard, LoadingCard, MoveList, NewGameButton, ResultCard, SeatsCard, StatusBar, Telemetry,
} from '../ui/Panels';
import type { AlertAction } from '../ui/Panels';
import type { SideStyle } from '../ui/primitives';
import { seatNameKey, seatViews } from '../ui/seat-view';
import { useT } from '../ui/texts';
import type { TextKey } from '../ui/texts';
import { SkillCard } from '../ui/SkillCard';
import type { SkillTracker } from '../skill/tracker';
import type { StrengthManager } from '../strength/manager';
import type { StrengthChoice } from '../strength/choice';
import { levelName, resultLines, styleName } from '../strength/labels';
import type { EngineSession } from './session';
import type { SessionError } from './session';

import type { NetSelectionStore } from './net-selection';
import { InstallEntry } from '../ui/PwaUi';
import type { PwaPort } from '../pwa/pwa';

export interface PlayModel {
  /** The row "Online privacy" of the online mode (a signal-URL build only); it stands in the menu and in the side column. Absent offline: the screen is as before. */
  privacyRow?: React.ReactNode;
  game: GameController;
  session: EngineSession;
  /** The selection of the net engines (model, simulations) with its state hook useNetSelection; the model picker of the next UI step binds to it. */
  netSelection?: NetSelectionStore;
  /** The engine's analyse method, for the move guides. */
  analyse: AnalyseFn;
  /** The static evaluation per seat (three players), for the advantage indicator; engines without it reject with code unsupported. */
  evaluate3?: Evaluate3Fn;
  /**
   * The engine whose scores `analyse` and `evaluate3` return: the engine in use, or for a net engine the classical engine that
   * analyses for it (docs/web-ui.md, "Analysis for the net engines"). The guide caches key on it. Absent: the engine in use.
   */
  analysisId?: EngineId | null;
  humanSide: Side;
  demo: boolean;
  level: number;
  /** Skill estimate: the tracker, and the preset level that "Back to preset level" returns to. */
  tracker: SkillTracker;
  /** Adaptive strength and play style: the settings, the rating and the result lines. Absent: the plain engine sheet. */
  strength?: StrengthManager;
  presetLevel: number;
  /** Copy link: only while a human game runs. */
  canShare: boolean;
  getUrl: () => string;
  /** The card "Explain this position": a game runs (not just the start dialog), and the snapshot is stored when a link is pressed. */
  explain: { playing: boolean; onExplain: (target: ExplainTarget) => void };
  onNewGame: () => void;
  onSwap: () => void;
  onDemo: () => void;
  onUndo: () => void;
  /** "Play on for 2nd place": the game goes on under full ranking (GameController.continuePlay). */
  onPlayOn?: () => void;
  onApply: (engine: EngineId, choice: StrengthChoice, net?: { modelId?: string | null; sims: Sims }) => void;
  /** Loads the model again after a failed load (session.applyNet). */
  onRetryNet?: () => void;
  onRestart: () => void;
  onSelect: (engine: EngineId) => void;
  /** The installable app: the install entry in the side column and the menu. Absent in the online mode. */
  pwa?: PwaPort;
}

/** E1 to E4 of the design: the error code decides title, text and actions. */
function describeError(
  error: SessionError,
  model: PlayModel,
  t: ReturnType<typeof useT>['t'],
): { title: string; body: string; actions: AlertAction[] } {
  const retry: AlertAction = { label: t('retry'), primary: true, onClick: model.onRestart };
  const cpp: AlertAction = { label: t('use_cpp'), primary: true, onClick: () => model.onSelect('cpp-wasm') };
  switch (error.code) {
    case 'table-checksum':
    case 'table-truncated':
    case 'table-trailing':
    case 'table-magic':
      return { title: t('err_checksum_title'), body: t('err_checksum_body'), actions: [retry] };
    case 'wasm-gc-unsupported':
      return {
        title: t('err_wasmgc_title'),
        body: t('err_wasmgc_body'),
        actions: [cpp, { label: t('use_java_js'), onClick: () => model.onSelect('java-js') }],
      };
    case 'server-unreachable':
      return { title: t('err_server_title'), body: t('err_server_body'), actions: [retry, { ...cpp, primary: false }] };
    case 'no-engine':
      return { title: t('err_no_engine_title'), body: t('err_no_engine_body'), actions: [] };
    default:
      return {
        title: t('err_crash_title'),
        body: t('err_crash_body'),
        actions: [{ label: t('restart_engine'), primary: true, onClick: model.onRestart }],
      };
  }
}

/** No slot: the screen as it was before P6 (UI spec, criterion 84). Local on purpose: a value import of `play-slots.ts` would put it into an offline build. */
const NO_SLOTS: PlaySlots = {};
const NO_SUBSCRIBE = (): (() => void) => () => undefined;
const ZERO = (): number => 0;

export function PlayScreen({ model, slots = NO_SLOTS, noticeSentence = '' }: { model: PlayModel; slots?: PlaySlots; noticeSentence?: string }): React.JSX.Element {
  const { t, n } = useT();
  const { game, session, demo } = model;
  const strengthManager = model.strength;
  useSyncExternalStore(strengthManager?.subscribe ?? NO_SUBSCRIBE, strengthManager?.getVersion ?? ZERO);
  const state = useSyncExternalStore(game.subscribe.bind(game), () => game.state);
  // an online game sits on the board: the person at the board is the human seat of the controller, not the side of the app's offline setup
  const humanSide: Side = state.seats.includes('remote') ? (state.seats.indexOf('human') as Side) : model.humanSide;
  const onlineGame = slots.game !== undefined;
  // A board that holds an online game whose screen is gone (the tab went offline, the game is suspended) takes no move: only the online game plays on it (P5, rule 1).
  const orphaned = state.seats.includes('remote') && !onlineGame;
  const engineAllowed = slots.engineOutput?.allowed ?? true;
  const s = useSyncExternalStore(session.subscribe, session.getState);
  const [sheetFocus, setSheetFocus] = useState<'engines' | 'model' | null>(null); // null: the sheet is closed
  const sheet = sheetFocus !== null;
  const setSheet = (open: boolean): void => setSheetFocus(open ? 'engines' : null);
  const wide = useWide();
  const [menu, setMenu] = useState(false);
  const [trailSeconds, setTrailSeconds] = useState(() => loadTrailSeconds());
  const [closedResult, setClosedResult] = useState<string | null>(null);
  const menuButton = useRef<HTMLButtonElement | null>(null);

  const ready = s.phase === 'ready';
  const variant = state.variant;
  const three = variant.players === 3;
  // marble, name and cues of every seat (ui/seat-view.ts); two players keep the classic amber and blue
  const views = useMemo(() => seatViews(state.seats, demo), [state.seats, demo]);
  const styleOf = (side: number): SideStyle => views[side]?.style ?? 'b';
  const aSide: Player = (views.find((v) => v.style === 'a')?.seat ?? 1) as Player;
  const rotated = !three && aSide === 0; // the person at the top corner sees the board turned; three players never turn it
  // the skill estimate is for two players only; the move guides and the advantage indicator work for both player counts
  const skillable = variant.players === 2;
  // `legal` is empty for a moment after the engine's reply, before the engine has listed the moves; a tap in that moment would be lost, so the board
  // (aria-disabled, taps, the analysis of the strip) waits for the list.
  const humanTurn = ready && !demo && !state.outcome && !state.thinking && state.legal.length > 0 && state.seats[state.sideToMove] === 'human' && !orphaned && slots.boardInert !== true;
  const [guideLevel, setGuideLevel] = useState(loadGuideLevel);
  // the marks of the evaluation (bands, piece badges, legend) are on at the levels "eval" and "net"; "targets" and "none" draw none.
  // The stored level counts here: a stored "net" without the net acts as "eval", which also has them on.
  // In a live online game engine output shows only after the raise of the help level is stored (UI spec, slot `engineOutput`, criterion 35): until then the level that works is "targets".
  const shownLevel = engineAllowed || guideLevel === 'none' || guideLevel === 'targets' ? guideLevel : 'targets';
  const guidesOn = shownLevel === 'eval' || shownLevel === 'net';
  // the cache scope names the engine that computes the scores, which for a net engine is its classical analysis engine
  const guideScope = s.current ? (model.analysisId ?? s.current.info.id) + (isDefault(variant) ? '' : `@${variantKey(variant)}`) : null;
  // a net engine plays and a classical engine analyses: the guide card names it
  const analysisLabelKey =
    s.current && isNetEngine(s.current.info.id) && model.analysisId && model.analysisId !== s.current.info.id
      ? s.choices.find((c) => c.info.id === model.analysisId)?.info.labelKey
      : undefined;
  // Two players: the advantage strip needs the analysis of the human's turn at every guide level, so it runs at every level (one analysis
  // per human turn, docs/web-ui.md, "Advantage strip"). Three players: the strip takes a cheap static evaluation instead (below), and the
  // analysis runs only for the marks.
  const guides = useGuides({
    analyse: model.analyse,
    scope: guideScope,
    enabled: !demo && engineAllowed && (!three || guidesOn),
    humanTurn,
    history: state.history,
  });
  const evaluate3 = model.evaluate3;
  const advantage3 = useAdvantage3({
    evaluate3: evaluate3 ?? (() => Promise.reject(new Error('no static evaluation'))),
    scope: guideScope,
    enabled: !demo && engineAllowed && three && evaluate3 !== undefined,
    history: state.history,
  });
  // net hints (docs/web-ui.md, "Net hints"): the net searches the human's position and the hook says where it disagrees with the classical scores
  const classical = useMemo(
    () => (guides.view ? { moves: [...guides.view.scores.keys()], scores: [...guides.view.scores.values()] } : null),
    [guides.view],
  );
  // the advisor makes its own net-webgpu engine from the manifest of the session (never the engine that plays); the manifest is there once the session has started
  const advisorSource = model.session.advisorSource();
  const vKey = variantKey(variant);
  const createNetEngine = useMemo(
    () => (advisorSource ? netEngineFactory(advisorSource.manifest, advisorSource.baseUrl, variant) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the variant is named by its key
    [advisorSource?.manifest, advisorSource?.baseUrl, vKey],
  );
  const netHints = useNetHints({
    level: shownLevel,
    variant,
    humanTurn,
    // a demo and a finished game get no hints, and no "hints appear on your turn" either
    demo,
    over: Boolean(state.outcome),
    history: state.history,
    classical,
    scope: guideScope,
    createEngine: createNetEngine,
    engineSourcePending: advisorSource === null,
  });
  // The level that works now: a stored "net" without the net acts as "eval" (the stored value stays). The hook gets the stored level and
  // gates on its own availability, so there is no loop; `guidesOn` above reads the stored level, which gives the same answer for the
  // bands (eval and net both have them) and is available before the analysis runs.
  const effectiveLevel = effectiveGuideLevel(shownLevel, netHints.availability.available);
  const netLevel = effectiveLevel === 'net';
  // an online game learns the help level of the guide level: at mount and at every change (spec "Hints and analysis"; `setHelpLevel`)
  const helpLevel = helpLevelOf(guideLevel, netHints.availability.available);
  const reportHelp = slots.reportHelp;
  useEffect(() => {
    void reportHelp?.(helpLevel).catch(() => undefined);
  }, [helpLevel, reportHelp]);
  const boardNetHints = useMemo(
    () => (netLevel && netHints.state === 'marks' ? { ...(netHints.trap ? { trap: netHints.trap.move } : {}), ...(netHints.special ? { special: netHints.special.move } : {}) } : null),
    [netLevel, netHints.state, netHints.trap, netHints.special],
  );
  const netMarkKinds: NetMarkKind[] = [...(boardNetHints?.trap !== undefined ? (['trap'] as const) : []), ...(boardNetHints?.special !== undefined ? (['special'] as const) : [])];
  const netLive = netMarkKinds
    .map((kind) => t('nethints_live', { mark: t(netNameKey(kind)), cell: cellName(moveFrom(boardNetHints![kind]!)) }))
    .join(' ');
  const netReasonText = useNetReasonText(netHints.availability.reason) || t('net.reason.webgpu-lost');
  const NET_BLOCK_ID = 'ml-nethint-block';
  const NET_PANEL_ID = 'ml-nethint-panel';
  // small screens: the net block opens as a panel over the advantage strip and the action bar (design, section 3.4)
  const [netPanel, setNetPanel] = useState(false);
  const [netSeen, setNetSeen] = useState(loadNetHintsSeen);
  // the net block of the wide layout is in the guide card only at the effective level "net"; without it the chip has nothing to open
  const netBlockShown = wide && netLevel;
  const mainRef = useRef<HTMLElement | null>(null);
  /** The focus goes to the chip, or to the page when the chip is gone, so that it never falls back to the body. */
  const focusAfterPanel = (): void => {
    const chip = document.querySelector<HTMLElement>('[data-nethint-chip]');
    (chip ?? mainRef.current)?.focus({ preventScroll: true });
  };
  const closePanel = (returnFocus: boolean): void => {
    setNetPanel(false);
    if (returnFocus) focusAfterPanel();
  };
  // the panel goes with the position; the first mark that ever appears opens it by itself, once
  const plies = state.history.length;
  const previousPlies = useRef(plies);
  useEffect(() => {
    if (previousPlies.current !== plies) {
      // the panel goes with the position; a focus inside it would fall to the body when the panel is removed
      const focusInside = document.getElementById(NET_PANEL_ID)?.contains(document.activeElement) ?? false;
      closePanel(focusInside);
    }
    previousPlies.current = plies;
  }, [plies]);
  useEffect(() => {
    if (wide || netHints.state !== 'marks' || netSeen) return;
    setNetSeen(true);
    saveNetHintsSeen();
    setNetPanel(true);
  }, [wide, netHints.state, netSeen]);
  const panelShown = !wide && netPanel && netHints.state !== 'off';
  const onChip = (): void => {
    if (wide) {
      if (netBlockShown) document.getElementById(NET_BLOCK_ID)?.focus();
    } else setNetPanel((open) => !open);
  };
  const boardGuides = useMemo(() => (guidesOn && guides.view ? { pieces: guides.view.pieces, moves: guides.view.moves } : null), [guidesOn, guides.view]);
  // the advantage strip: always on the play screen (docs/web-ui.md, "Advantage strip"); this is what it shows
  const analysisGone = guides.status === 'unavailable' || guides.status === 'failed';
  // a finished two-player game shows its result, never the stale value of the position before the last move (no analysis runs after the end)
  const finished = !three && !demo && state.outcome !== undefined && state.outcome !== null;
  const advState: AdvantageState = demo ? 'unavailable' : finished ? 'value' : three ? (evaluate3 === undefined || advantage3.failed ? 'unavailable' : 'value') : guides.advantage ? 'value' : analysisGone ? 'unavailable' : 'pending';
  const seatName = (side: number): string => {
    const v = views[side];
    return v ? t(seatNameKey(v), { n: v.number }) : '';
  };
  const sideLabel = (side: number): string => {
    const v = views[side];
    if (three && v) {
      if (demo) return t(`cell_side_${v.style}` as 'cell_side_a');
      return t(v.you ? 'cell_seat_you' : v.kind === 'engine' ? 'cell_seat_engine' : 'cell_seat', { n: v.number });
    }
    // the other seat of an online game is a person, not an engine
    if (!demo && state.seats.includes('remote') && side !== humanSide) return t('cell_seat', { n: side + 1 });
    return demo ? t(styleOf(side) === 'a' ? 'cell_side_a' : 'cell_side_b') : t(side === humanSide ? 'cell_own' : 'cell_other');
  };
  const who = (side: number): string => {
    if (three) return demo ? t(`side_${styleOf(side)}` as 'side_a') : seatName(side);
    return demo ? t(styleOf(side) === 'a' ? 'side_a' : 'side_b') : t(side === humanSide ? 'side_you' : 'side_engine');
  };

  const rankText = (index: number): string => t(`rank_${index + 1}` as 'rank_1');
  const turn = useMemo(() => playState(state.history, variant), [state.history, variant]);
  // full ranking: the rank of each seat that is out, and the move after which it finished
  const rankOfSeat = new Map<number, string>((state.ranking ?? state.finished).map((seat, i) => [seat, rankText(i)] as const));
  const rankAfterMove = new Map<number, string>(turn.finishedAt.map((length, i) => [length - 1, rankText(i)] as const));
  /** "Play on": the result card (and its button) goes away; the focus moves to the page so that it does not fall back to the body. */
  const playOn = (): void => {
    model.onPlayOn?.();
    mainRef.current?.focus({ preventScroll: true });
  };

  const moves = useMemo(() => describeHistory(state.history, initialOwners(variant)), [state.history, variant]);
  const last = moves[moves.length - 1] ?? null;
  // The page's one polite region: the last move, or the sentence of an online game (a phase change, a co-player's help level); it changes only for a new move or a new sentence.
  const moveSentence = last ? t('announce_move', { side: who(last.side), from: cellName(last.from), to: cellName(last.to) }) : '';
  const [said, setSaid] = useState(moveSentence);
  const announcement = slots.announcement;
  useEffect(() => {
    if (announcement) setSaid(announcement);
  }, [announcement]);
  // An online game makes this region the page's one announcer (criterion 67): the sentence of the notice of an incoming challenge, which the shell's own region would say, comes here (`App` keeps that one quiet).
  useEffect(() => {
    if (onlineGame && noticeSentence) setSaid(noticeSentence);
  }, [onlineGame, noticeSentence]);
  useEffect(() => {
    setSaid(moveSentence);
  }, [moveSentence]);

  // status bar: whose turn, in the marble of that seat; an engine seat that is searching pulses
  let statusText = t('status_loading');
  let statusStyle: SideStyle = styleOf(state.sideToMove);
  if (ready) {
    const mover = state.sideToMove;
    if (state.outcome) statusText = t('status_over');
    else if (three && state.finished.length > 0) {
      // full ranking: a seat is out, the game is for the lower ranks
      statusText = views[mover]?.you && !state.thinking ? t('turn_you_second') : t(state.thinking ? 'thinking_seat_second' : 'turn_seat_second', { player: who(mover) });
    } else if (three) statusText = views[mover]?.you && !state.thinking ? t('turn_you') : t(state.thinking ? 'thinking_seat' : 'turn_seat', { player: who(mover) });
    else if (state.thinking) statusText = t('engine_thinking');
    else statusText = !demo && state.seats[mover] === 'human' ? t('turn_you') : t('turn_engine');
  }
  if (orphaned) statusText = t('status_over');
  if (slots.statusText !== undefined) statusText = slots.statusText;
  if (state.outcome?.kind === 'win') statusStyle = styleOf(state.outcome.winner);
  if (state.outcome?.kind === 'ranking') statusStyle = styleOf(state.outcome.ranking[0]);

  // notice slot: one place for loading, result and errors; a result on a small screen can be closed (it lies over the board)
  const sessionError = s.phase === 'failed' ? s.error : null;
  const gameError = state.error ? { code: (state.error as { code?: string }).code ?? 'internal', message: state.error.message } : null;
  const error = sessionError ?? gameError;
  const resultKey = state.outcome ? `${state.outcome.kind}@${state.history.length}` : null;
  // the distance of a win (docs/web-ui.md, "Distance of the result"): estimated while the result card is shown, aborted when it goes
  const distanceKey = state.outcome?.kind === 'win' && !error && closedResult !== resultKey ? resultKey : null;
  const distance = useDistanceEstimate(distanceKey, (signal) =>
    state.outcome?.kind === 'win'
      ? estimateDistance({ history: state.history, variant, winner: state.outcome.winner, analyse: model.analyse, signal })
      : Promise.resolve(null),
  );
  const distanceLine = (): { state: 'estimating' } | { state: 'done'; text: string } | undefined => {
    if (distance.status === 'estimating') return { state: 'estimating' };
    if (distance.status !== 'done') return undefined;
    const e: DistanceEstimate = distance.estimate;
    const count = t(e.capped ? 'result_distance_more' : 'result_distance_about', { n: n(e.plies) });
    return { state: 'done', text: t(e.kind === 'solo' ? 'result_distance_solo' : 'result_distance_second', { count }) };
  };
  // adaptive strength: the line of the engine card, and what the finished game did to the rating
  const sview = strengthManager ? strengthManager.viewFor(variant) : null;
  const strengthLines = sview && !demo && state.outcome ? resultLines(sview, t, n) : undefined;
  let notice: React.JSX.Element | null = null;
  let onlineResult = false;
  if (error) {
    const d = describeError(error, model, t);
    notice = <AlertCard title={d.title} body={d.body} code={error.code} actions={d.actions} />;
  } else if (s.phase === 'loading' || s.phase === 'discovering') {
    const label = s.current ? t(s.current.info.labelKey as TextKey) : t('status_loading');
    notice = <LoadingCard engineLabel={label} progress={s.progress} />;
  } else if (slots.result) {
    onlineResult = true;
    notice = <>{slots.result}</>; // the card of an online game (every end of it, also those that leave no outcome on the controller); on a phone it has a row of its own (its four buttons must stay reachable, which a card over the small board would not)
  } else if (state.outcome && closedResult !== resultKey) {
    const o = state.outcome;
    const onClose = !wide ? () => setClosedResult(resultKey) : undefined;
    if (o.kind === 'win') {
      const winnerView = views[o.winner];
      const headline = demo
        ? t('result_win_side', { side: who(o.winner) })
        : three
          ? winnerView?.you ? t('result_win_you') : t('result_win_seat', { player: seatName(o.winner) })
          : t(o.winner === humanSide ? 'result_win_you' : 'result_win_engine');
      notice = (
        <ResultCard
          winner={styleOf(o.winner)}
          headline={headline}
          plies={state.history.length}
          distance={distanceLine()}
          onClose={onClose}
          strengthLines={strengthLines}
          onPlayOn={three && state.canPlayOn && model.onPlayOn ? playOn : undefined}
        />
      );
    } else if (o.kind === 'ranking') {
      const goals = goalCells(variant);
      const ranks = o.ranking.map((seat, i) => ({
        style: styleOf(seat),
        label: who(seat),
        rank: rankText(i),
        // a seat that still played when the move limit or another ending stopped the game: its distance to the goal (with a complete ranking the last seat has no distance to show)
        ...(o.reason !== 'complete' && i >= state.finished.length ? { value: approximateDistance(state.owner, seat, goals) } : {}),
      }));
      const winner = o.ranking[0];
      const headline =
        o.reason === 'complete'
          ? demo
            ? t('result_win_side', { side: who(winner) })
            : views[winner]?.you
              ? t('result_win_you')
              : t('result_win_seat', { player: seatName(winner) })
          : o.reason === 'move-limit'
            ? t('result_limit')
            : t('result_nomoves');
      notice = (
        <ResultCard
          winner={o.reason === 'complete' ? styleOf(winner) : null}
          headline={headline}
          {...(o.reason === 'move-limit' ? { note: t('result_limit_note') } : {})}
          plies={o.reason === 'move-limit' ? moveLimit(variant) : state.history.length}
          ranking={ranks}
          onClose={onClose}
          strengthLines={strengthLines}
        />
      );
    } else if (o.kind === 'move-limit') {
      const goals = goalCells(variant);
      const order = three ? state.seats.map((_, i) => i) : [aSide, aSide === 0 ? 1 : 0];
      const values = new Map(order.map((seat) => [seat, approximateDistance(state.owner, seat, goals)]));
      const best = Math.min(...values.values());
      const leaders = [...values.values()].filter((v) => v === best).length;
      const rows = order
        .map((seat) => {
          const value = values.get(seat)!;
          const others = order.filter((x) => x !== seat).map((x) => values.get(x)!);
          return { style: styleOf(seat), label: who(seat), value, ahead: three ? value === best && leaders === 1 : value < others[0]! };
        })
        .sort((x, y) => (three ? x.value - y.value : 0));
      notice = (
        <ResultCard
          winner={null}
          headline={t('result_limit')}
          note={t('result_limit_note')}
          plies={moveLimit(variant)}
          distances={rows}
          leadText={three ? t('closest') : undefined}
          onClose={onClose}
          strengthLines={strengthLines}
        />
      );
    } else {
      notice = <ResultCard winner={null} headline={t('result_nomoves')} plies={state.history.length} onClose={onClose} strengthLines={strengthLines} />;
    }
  }

  /** The choice "manual at this level" in the style and guest setting that are stored; the skill card's two buttons take the strength by hand. */
  const manualChoice = (level: number): StrengthChoice => ({ mode: 'manual', level, style: sview?.settings.style ?? 'classic', guest: sview?.settings.guest ?? false });

  // net engines: what plays the moves now, from the warnings of the session (the engine decides, not the selection)
  const netEngine = !!s.current && isNetEngine(s.current.info.id);
  const netBackend: 'wasm' | 'webgpu' | 'random' | null = !netEngine
    ? null
    : s.warnings.some((w) => w.code === 'fallback-random')
      ? 'random'
      : s.warnings.some((w) => w.code === 'backend-unavailable') || s.current?.info.id === 'net-wasm'
        ? 'wasm'
        : 'webgpu';

  const noticeKind = netNoticeKind(netEngine, s.warnings);

  const halo =
    state.outcome?.kind === 'win'
      ? (goalCells(variant)[state.outcome.winner] ?? []).filter((c) => state.owner[c] === (state.outcome as { winner: Player }).winner)
      : [];

  const explainBlock: ExplainBlock | null = !model.explain.playing ? 'nogame' : state.outcome ? 'over' : !isClassicAnySize(variant) ? 'variant' : null;

  // an online game asks first (the slot calls `proceed` when the player confirms); offline it is the app's own action
  const newGame = (): void => (slots.newGame ? slots.newGame(model.onNewGame) : model.onNewGame());

  const engineCardStrength: { adaptiveText?: string; styleText?: string } = {};
  if (sview && !netEngine && !demo && sview.playing) {
    const playing = sview.playing;
    if (playing.adaptive) engineCardStrength.adaptiveText = t('engine_adaptive', { level: levelName(playing.position, t), style: styleName(playing.style, t) });
    else if (playing.style !== 'classic') engineCardStrength.styleText = styleName(playing.style, t);
  }

  const controls = (part: 'all' | 'secondary'): React.JSX.Element => (
    <Controls
      part={part}
      canSwap={state.canSwap}
      disabled={!ready}
      canUndo={state.history.length > 0}
      demoRunning={model.demo && (state.thinking || (!state.outcome && ready && game.isEngineTurn()))}
      onNewGame={newGame}
      onUndo={model.onUndo}
      onSwap={model.onSwap}
      onDemo={model.onDemo}
    />
  );
  // One source of content, two presentations: the side column of a wide screen and the menu of a small one.
  const cards = (
    <>
      {(three || slots.seatBadge) && (
        <SeatsCard
          seats={views.map((v) => ({ seat: v.seat, style: v.style, name: slots.seatName?.(v.seat) ?? seatName(v.seat), onMove: !state.outcome && state.sideToMove === v.seat, ...(rankOfSeat.has(v.seat) ? { rank: rankOfSeat.get(v.seat)! } : {}) }))}
          hotSeat={state.seats.filter((k) => k === 'human').length === 2}
          badge={slots.seatBadge}
        />
      )}
      <GuideSettings
        three={three}
        {...(slots.guidesLine ? { line: slots.guidesLine } : {})}
        level={guideLevel}
        {...(analysisLabelKey ? { analysisLabelKey } : {})}
        status={guidesOn ? guides.status : 'off'}
        net={{ availability: netHints.availability, state: netHints.state, trap: netHints.trap, special: netHints.special, block: wide, blockId: NET_BLOCK_ID }}
        onChange={(level) => {
          setGuideLevel(level);
          saveGuideLevel(level);
        }}
      />
      <TrailSetting
        seconds={trailSeconds}
        onChange={(n) => {
          setTrailSeconds(n);
          saveTrailSeconds(n);
        }}
      />
      <CopyLink getUrl={model.getUrl} disabled={!model.canShare} />
      {engineAllowed && <ExplainCard blocked={explainBlock} onExplain={model.explain.onExplain} />}
      <InstallEntry {...(model.pwa ? { pwa: model.pwa } : {})} />
      <EngineCard
        info={s.current?.info ?? null}
        level={model.level}
        {...engineCardStrength}
        onChange={() => setSheet(true)}
        warnings={s.warnings}
        {...(netBackend ? { net: { sims: model.netSelection?.selection.sims ?? DEFAULT_SIMS, backend: netBackend } } : {})}
        onWarningAction={{ 'choose-model': () => setSheetFocus('model'), 'choose-other': () => setSheetFocus('model'), ...(model.onRetryNet ? { retry: model.onRetryNet } : {}) }}
      />
      {!demo && !onlineGame && skillable && s.current && (
        <SkillCard
          tracker={model.tracker}
          level={model.level}
          onMatch={(level) => model.onApply(s.current!.info.id, manualChoice(level))}
          onReset={() => model.onApply(s.current!.info.id, manualChoice(model.presetLevel))}
        />
      )}
      <Telemetry result={state.lastEngine} stale={state.thinking} />
      <MoveList moves={moves} styleOf={styleOf} defaultOpen={wide} perRow={variant.players} ranks={rankAfterMove} mark={slots.moveMark} note={slots.moveListNote} />
    </>
  );

  return (
    <QuietLive.Provider value={onlineGame}>
    <main ref={mainRef} tabIndex={-1} className={`ml-play${noticeKind ? ' ml-play--net' : ''}${onlineGame ? ' ml-play--online' : ''}${!wide && onlineResult ? ' ml-play--result' : ''}`}>
      <div className="ml-play__stage">
        <StatusBar
          state={state.thinking ? 'thinking' : 'ready'}
          style={statusStyle}
          text={statusText}
          ply={state.history.length}
          limit={moveLimit(variant)}
        />
        <NetNotice netEngine={netEngine} warnings={s.warnings} onOpen={() => setSheet(true)} />
        {slots.strip}
        <div className="ml-play__boardwrap">
          <Board
            owner={state.owner}
            legal={state.legal}
            interactive={humanTurn}
            inert={!humanTurn}
            over={Boolean(state.outcome)}
            guides={boardGuides}
            netHints={boardNetHints}
            corner={
              <NetHintChip
                state={netHints.state}
                marks={netMarkKinds}
                live={netLive}
                unavailableReason={netReasonText}
                {...(panelShown || netBlockShown ? { controls: wide ? NET_BLOCK_ID : NET_PANEL_ID } : {})}
                {...(wide ? { interactive: netBlockShown } : { expanded: netPanel })}
                onToggle={onChip}
              />
            }
            targetMarks={guideLevel !== 'none'}
            dimOthers={guidesOn}
            aSide={aSide as Side}
            rotated={rotated}
            plies={state.history.length}
            last={last}
            trailSeconds={trailSeconds}
            halo={halo}
            sideLabel={sideLabel}
            seatStyle={styleOf}
            goals={goalCells(variant).map((cells, seat) => ({ cells, style: styleOf(seat) }))}
            onMove={(move) => {
              guides.noteMove(move);
              // the move of an online game goes to the online game, which plays it on the controller after the co-player's app has it (P5 rule 1)
              void (slots.playMove ? slots.playMove(move) : game.play(move)).catch(() => undefined);
            }}
          />
          {!wide && notice && !onlineResult && <div className="ml-play__notice">{notice}</div>}
        </div>
        {/* the slot is always there and keeps its height in every state: nothing on the screen moves when the value arrives */}
        <div className="ml-play__adv" data-adv-state={engineAllowed ? (advState === 'value' && three && !advantage3.shares ? 'pending' : advState) : 'line'}>
          {!engineAllowed ? (
            slots.engineOutput?.line
          ) : three && advState === 'value' ? (
            <AdvantageBar3 shares={advantage3.shares} names={views.map((v) => seatName(v.seat))} styles={views.map((v) => v.style)} stale={advantage3.stale} />
          ) : (
            <AdvantageBar
              state={advState}
              info={finished ? advantageOfOutcome(state.outcome!, humanSide) : guides.advantage}
              stale={!finished && guides.advantageStale}
              ends={demo || three ? null : { engine: styleOf(humanSide === 0 ? 1 : 0), you: styleOf(humanSide) }}
            />
          )}
        </div>
        {!wide && onlineResult && <div className="ml-play__result">{notice}</div>}
        {!wide && slots.note}
        {panelShown && (
          <aside
            id={NET_PANEL_ID}
            className="ml-nethints-panel"
            aria-labelledby={`${NET_PANEL_ID}-title`}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                closePanel(true);
              }
            }}
          >
            <div className="ml-nethints-panel__head">
              <h2 className="ml-nethints-panel__title" id={`${NET_PANEL_ID}-title`}>{t('nethints_panel_title')}</h2>
              <button type="button" className="ml-nethints-panel__close" onClick={() => closePanel(true)}>{t('nethints_panel_close')}</button>
            </div>
            <NetHintBlock state={netHints.state} trap={netHints.trap} special={netHints.special} unavailableReason={netReasonText} />
          </aside>
        )}
        <p className="ml-visually-hidden" role="status" aria-live="polite">
          {said}
        </p>
      </div>
      {wide ? (
        <div className="ml-play__side">
          {notice}
          {slots.actionBar ? (
            <>
              {slots.actionBar}
              <NewGameButton disabled={!ready} onClick={newGame} />
            </>
          ) : (
            controls('all')
          )}
          {slots.note}
          {cards}
          {model.privacyRow}
          {slots.menuRows}
        </div>
      ) : (
        <ActionBar
          inert={panelShown}
          disabled={!ready}
          canUndo={state.history.length > 0}
          menuOpen={menu}
          menuId="ml-menu"
          menuRef={menuButton}
          onUndo={model.onUndo}
          onNewGame={newGame}
          onMenu={() => setMenu(true)}
          {...(slots.actionBar ? { lead: slots.actionBar } : {})}
        />
      )}
      {!wide && menu && (
        <Menu id="ml-menu" onClose={() => setMenu(false)} inert={sheet} returnFocusTo={menuButton}>
          {!onlineGame && controls('secondary')}
          {cards}
          {model.privacyRow}
          {slots.menuRows}
          <div className="ml-menu__foot">
            <ThemeSwitch />
            <LanguageToggle inDialog />
            <p className="ml-menu__note">
              {t('footer_note')} · <a href={REPO_URL} rel="noreferrer">{t('source_code')}</a>
            </p>
          </div>
        </Menu>
      )}
      {sheet && (
        <EngineSheet
          choices={s.choices}
          currentId={s.current?.info.id ?? null}
          level={model.level}
          onClose={() => setSheet(false)}
          initialFocus={sheetFocus ?? 'engines'}
          netStore={model.netSelection}
          variant={variant}
          onApply={(engine, level, net) => {
            setSheet(false);
            model.onApply(engine, manualChoice(level), net);
          }}
          strength={
            sview
              ? {
                  view: sview,
                  onApply: (engine, choice, net) => {
                    setSheet(false);
                    model.onApply(engine, choice, net);
                  },
                }
              : undefined
          }
        />
      )}
    </main>
    </QuietLive.Provider>
  );
}
