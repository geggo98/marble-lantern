// STRENGTH MANAGER: the glue between the app, the engine and the adaptive layers. It decides, at the START of a game, how the
// engine plays that game, and it records the result when the game ends.
//
// WHAT IT DOES, IN PLAIN WORDS
//   1. Planning (`planNewGame`, `planLoad`): from the settings (settings.ts), the game setup and the rating of the person it
//      makes a `PlannedGame`: the node budget, the play style and the rung. Adaptive mode asks adaptive/profile-for-rating.ts;
//      manual mode takes the level of the slider; a game loaded from a link takes what the link says.
//   2. Beginning (`begin`): puts the engine of that plan in front of the game controller (app/game-engine.ts), sets the node
//      budget and remembers the game. A game is planned once and never changes because of a rating: no rubber banding.
//   3. Ending: when the game ends (or is abandoned) the result is classified (adaptive/counting.ts), the staircase moves
//      (adaptive/controller.ts) and one record is appended (adaptive/record.ts). One result per game id.
//
// THE RULES (decisions of the owner, 2026-12-19; plan "Phase 1", "Phase 2")
//   - Rating changes only from games that were PLANNED adaptive. A manual game, a game loaded from a link, a hot-seat game and
//     a game on a net engine are recorded but never move the rating ("manual", "loaded", ...).
//   - Adaptive needs a classical engine that can score moves (`canAnalyse`) and exactly one human seat. With a net engine, with an
//     engine on the server (it cannot analyse; reason 'server'), in hot-seat and in a demo the game is planned manual (the sheet
//     says so for a net engine and a server engine).
//   - Above CLASSIC_ABOVE_NODES (adaptive/profile-for-rating.ts) the style is classic also in manual mode: the chooser
//     scores every move with the full budget and would take seconds.
//   - Abandoned: a new game or a page that goes away ends the running game (`abandonCurrent`). From ply 30 it is judged by
//     the score of the last engine move (counting.ts); below ply 30 nothing is recorded (there is nothing to learn). When
//     the last engine move was a race move, it has no search score: a background analysis at GUIDE_NODES judges the position
//     instead (`watchRace`). A new game waits for that analysis at most ADJUDICATION_WAIT_MS (1.5 s); on pagehide there is
//     no wait, the value stored so far is used.
//   - A demo is not recorded.
//   - Undo, a guide, a side swap after move 1 and a strength or engine change in the middle of the game are noted by the app
//     (`noteUndo`, `noteSwap`, `noteChange`) and flow into the counting input.
//
// WORKED EXAMPLE (adaptive, 2 players, rating 1000 -> rung n20000, style considerate)
//   planNewGame -> profile {considerate, 20000 nodes, 0, 0}; begin -> ConcessionEngine in front; the human wins ->
//   classifyResult: counts, score 1 -> applyResult: 1000 + 160 * (1 - 0.5) = 1080 -> record appended, report "Next game:
//   slightly stronger".
//
// LIMITS. The seed of the concession engine comes from `newSeed` (Math.random by default): a game is not reproducible from its
// link. `profile` is one per browser (`profileId`). The score of a race move is an ordinary search score of the analysis at GUIDE_NODES, taken
// without the race table: rougher than the race arithmetic, so a game it cannot judge (analysis failed, aborted, late or absent) is not counted.
// `classifyResult` gets it as a plain number from this file; it knows nothing about where the number comes from.
import { ConcessionEngine, classicProfile } from '../concessions';
import type { ConcessionProfile, PlayStyle } from '../concessions';
import {
  ADJUDICATION_MIN_PLIES, RUNG_TABLE_VERSION, applyResult, appendGame, classifyResult, gameTypeOf, isCalibrated, kFor, levelPositionOfRating,
  findRung, loadState, profileForRating, rungsOf, saveState, CLASSIC_ABOVE_NODES,
} from '../adaptive';
import type { AdaptiveStore, Clamp, GameEnd, GameRecord, GameStore, GameType, RatedProfile, ResultRecord, RungId, SeatRecord } from '../adaptive';
import type { AnalysisResult, Engine, EngineInfo } from '../engines/engine';
import type { HopGainSource } from '../concessions';
import type { GameState } from '../game/game';
import { humanSeatOf, humanSeatsOf, isDemo, isHotSeat, levelOf, withHumanSeat, withLevel } from '../game/setup';
import type { GameSetup } from '../game/setup';
import type { Player, Variant } from '../game/variant';
import { GAME_URL_VERSION, encodeMoves } from '../app/game-url';
import type { LinkStyle } from '../app/game-url';
import type { GameEngine } from '../app/game-engine';
import { GUIDE_NODES } from '../engines/analysis';
import { levelForNodes, nodesOfLevel } from '../skill/level';
import type { Level } from '../skill/level';
import type { StrengthSettings, StrengthStore } from './settings';

/** Why a game did not move the rating, as a short code the UI turns into text (labels.ts). */
export type NoCountReason =
  | 'manual' | 'net' | 'server' | 'hotseat' | 'guest' | 'loaded' | 'swapped' | 'changed' | 'undecided' | 'three' | 'other';

export interface GameReport {
  gameId: string;
  counted: boolean;
  /** Set when `counted` is false. */
  reason: NoCountReason | null;
  /** How the engine of the NEXT game differs: set when counted. */
  direction: 'stronger' | 'weaker' | 'same' | null;
}

export interface PlannedGame {
  /** The setup with the engine level of this plan (a preset index, or a node budget for an adaptive rung). */
  setup: GameSetup;
  adaptive: boolean;
  profile: ConcessionProfile;
  /** The rung this game plays, carried in the address; null for a plain level. */
  rung: RungId | null;
  type: GameType;
  humanSeats: number[];
  hotSeat: boolean;
  demo: boolean;
  loaded: boolean;
  /** A net engine plays: no adaptive strength and no style. */
  net: boolean;
  /** The settings say adaptive, but the engine cannot score moves (a server engine): planned manual for that reason alone. */
  server: boolean;
  ratingBefore: number | null;
  seed: number;
}

/** What the sheet, the cards and the result line show. A snapshot: build it again after `subscribe` fires. */
export interface StrengthView {
  settings: StrengthSettings;
  type: GameType;
  calibrated: boolean;
  /** True on a calibrated type when the rung of the next game is rough: assumed or derived (`provisional`) or measured with a half-width above UNCERTAIN_PM (`uncertain`). */
  rough: boolean;
  /** The rating of the NEXT adaptive game, the counted games behind it, and whether the last update hit the end of the table. */
  rating: number;
  games: number;
  clamped: Clamp;
  /** What an adaptive game would play now (rung, slider position), in the style of the settings. */
  next: RatedProfile;
  /** One standard deviation of the staircase in Elo, from 10 counted games; null before. */
  spread: number | null;
  /** Of the last 20 counted games of this type; null before 10 counted games. */
  recent: { n: number; won: number } | null;
  /** The game that runs now. */
  playing: { adaptive: boolean; rung: RungId | null; style: PlayStyle; nodes: number; position: number } | null;
  /** The report of the game that just ended; null while it runs. */
  report: GameReport | null;
}

interface Ctx {
  id: string;
  plan: PlannedGame;
  style: PlayStyle;
  adaptive: boolean;
  startPly: number;
  baseHistory: readonly number[];
  baseLastEngine: GameState['lastEngine'];
  armed: boolean;
  finished: boolean;
  undos: number;
  guide: number;
  swapped: boolean;
  changed: boolean;
  engine: EngineInfo | null;
  /** The last engine move that `watchRace` has looked at. */
  engineSeen: GameState['lastEngine'];
}

export interface ObservedGame {
  readonly state: GameState;
  subscribe(listener: (state: GameState) => void): () => void;
}

export interface StrengthDeps {
  game: ObservedGame;
  /** The engine in use (the switchable engine); wrapped by the concession engine. */
  base: Engine & HopGainSource;
  proxy: GameEngine;
  setNodes: (nodes: number) => void;
  settings: StrengthStore;
  adaptive: AdaptiveStore;
  games: GameStore;
  /** Node budget of the skill estimate, for the first rating of a game type; null when there is none. */
  skillNodes?: (variant: Variant) => number | null;
  /** The guide level of the person, 0 = none. */
  guideLevel?: () => number;
  engineInfo?: () => EngineInfo | null;
  /** True when the engine in use can score moves (`Engine.analyses`); default true. Without it no style and no adaptive strength is planned. */
  canAnalyse?: () => boolean;
  /**
   * The analysis of the engine in use, for the adjudication of an abandoned game that ended in the race (see `watchRace`). Absent: such a
   * game is not counted.
   */
  analyse?: (history: readonly number[], moves: readonly number[] | null, nodes: number, signal?: AbortSignal, variant?: Variant) => Promise<AnalysisResult>;
  profileId?: string;
  now?: () => Date;
  newId?: () => string;
  newSeed?: () => number;
}

/** A new game waits at most this long for the analysis of an abandoned game that ended in the race. */
export const ADJUDICATION_WAIT_MS = 1500;
const SPREAD_FROM_GAMES = 10;
const RECENT = 20;
/** Slope of the logistic curve at 50 % per Elo: ln(10) / 400 / 4. */
const SLOPE = Math.LN10 / 400 / 4;
/**
 * Standard deviation of the rating of the staircase around its fixed point, in Elo. Derivation: near the fixed point the update
 * is d' = d (1 - K slope) + K e with var(e) = var(S) = 1/4 (a win or a loss with probability 1/2), so the stationary variance is
 * K^2 / 4 / (1 - (1 - K slope)^2), about K / (8 slope). K = 48: slope 0.00144 gives about 65 Elo. Two players; for three players
 * (target 1/3) the figure is a little smaller, and it is shown as a rough guide only.
 */
export const staircaseSpread = (k: number): number => Math.sqrt((k * 0.25) / (2 * SLOPE));

const randomId = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export function noCountReason(reason: string): NoCountReason {
  // no code for 'demo': finish() returns before it writes a report for a demo, so counting.ts never sees one from here
  if (reason.startsWith('hot seat')) return 'hotseat';
  if (reason.startsWith('guest')) return 'guest';
  if (reason.startsWith('game loaded')) return 'loaded';
  if (reason.startsWith('sides swapped')) return 'swapped';
  if (reason.startsWith('strength or engine')) return 'changed';
  // no code for 'abandoned before ply 30': abandonCurrent returns below ply 30 before finish() runs, so counting.ts never sees that case from here
  if (reason.startsWith('abandoned three')) return 'three';
  if (reason.startsWith('abandoned, score') || reason.startsWith('abandoned without')) return 'undecided'; // from ply 30, no side clearly ahead or no score
  return 'other';
}

const sameProfile = (a: ConcessionProfile, b: ConcessionProfile): boolean => a.style === b.style && a.nodes === b.nodes && a.errorBudget === b.errorBudget && a.ladderBonus === b.ladderBonus;

/** True when the engine needs the concession wrapper: anything but the classic style without budget and bonus. */
export const needsWrapper = (p: ConcessionProfile): boolean => !(p.style === 'classic' && p.errorBudget === 0 && p.ladderBonus === 0);

export class StrengthManager {
  private ctx: Ctx | null = null;
  /** The concession engine in front of the game, when there is one; kept so that a side swap can retarget it. */
  private concession: ConcessionEngine | null = null;
  /** The adjudication score of the last engine move when that was a race move (see `watchRace`). */
  private race: { last: object; score: number | null; pending: boolean; controller: AbortController; done: Promise<void> } | null = null;
  private report: GameReport | null = null;
  private version = 0;
  private listeners = new Set<() => void>();
  private readonly profileId: string;
  private cachedView: { version: number; type: GameType; value: StrengthView } | null = null;

  constructor(private readonly deps: StrengthDeps) {
    this.profileId = deps.profileId ?? 'device';
  }

  // ---- state for React -----------------------------------------------------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getVersion = (): number => this.version;
  private notify(): void {
    this.version++;
    for (const l of this.listeners) l();
  }

  get settings(): StrengthSettings {
    return this.deps.settings.load();
  }

  /** Changes the settings; the next planned game uses them. */
  update(patch: Partial<StrengthSettings>): void {
    this.deps.settings.save({ ...this.deps.settings.load(), ...patch });
    this.notify();
  }

  /** Follows the game: call once; the returned function stops following. */
  attach(): () => void {
    return this.deps.game.subscribe((state) => this.onState(state));
  }

  // ---- planning ------------------------------------------------------------------------------------------------------

  private canAnalyse(): boolean {
    return this.deps.canAnalyse?.() ?? true;
  }

  private skillNodes(variant: Variant): number | null {
    return this.deps.skillNodes?.(variant) ?? null;
  }

  private base(setup: GameSetup, loaded: boolean, net: boolean, server = false): Omit<PlannedGame, 'adaptive' | 'profile' | 'rung' | 'ratingBefore' | 'setup'> {
    const variant = setup.variant ?? { jump: 'adjacent', players: 2 };
    return {
      type: gameTypeOf(variant), humanSeats: humanSeatsOf(setup), hotSeat: isHotSeat(setup), demo: isDemo(setup), loaded, net, server,
      seed: (this.deps.newSeed ?? (() => Math.floor(Math.random() * 2 ** 31)))(),
    };
  }

  /** The profile of a manual or linked game: the style with its node budget; classic above the cap. */
  private manualProfile(nodes: number, errorBudget: number, style: PlayStyle): ConcessionProfile {
    const effective: PlayStyle = nodes > CLASSIC_ABOVE_NODES ? 'classic' : style;
    return { style: effective, nodes, errorBudget, ladderBonus: 0 };
  }

  /** The plan of a NEW game: adaptive when the settings say so and the game is one person against one classical engine. */
  planNewGame(setup: GameSetup, opts: { netEngine: boolean; fallbackLevel: number }): PlannedGame {
    const settings = this.settings;
    const base = this.base(setup, false, opts.netEngine, settings.mode === 'adaptive' && !opts.netEngine && !this.canAnalyse());
    const variant = setup.variant ?? { jump: 'adjacent', players: 2 };
    const one = base.humanSeats.length === 1 && !base.hotSeat;
    const plain = opts.netEngine || !this.canAnalyse(); // a net engine, or an engine that cannot score moves (server): no style, no adaptive strength
    if (settings.mode === 'adaptive' && one && !plain && !base.demo) {
      const state = loadState(this.deps.adaptive, this.profileId, base.type, this.skillNodes(variant));
      const rated = profileForRating(base.type, state.rating, settings.style);
      return { ...base, setup: withLevel(setup, levelForNodes(rated.profile.nodes)), adaptive: true, profile: rated.profile, rung: rated.rung, ratingBefore: state.rating };
    }
    const level = levelOf(setup, opts.fallbackLevel);
    const nodes = nodesOfLevel(level, opts.fallbackLevel);
    const style: PlayStyle = plain || base.demo ? 'classic' : settings.style;
    return { ...base, setup, adaptive: false, profile: this.manualProfile(nodes, 0, style), rung: null, ratingBefore: null };
  }

  /** The plan of a game loaded from a link: manual, with the rung and style the link names (a link without them is classic). */
  planLoad(setup: GameSetup, link: { rungId: RungId | null; style: LinkStyle | undefined; level: number }, opts: { netEngine: boolean }): PlannedGame {
    const base = this.base(setup, true, opts.netEngine);
    const rung = link.rungId ? findRung(base.type, link.rungId, link.style ?? 'classic') ?? null : null;
    const nodes = rung ? rung.nodes : nodesOfLevel(link.level);
    const plain = opts.netEngine || !this.canAnalyse();
    const style: PlayStyle = plain ? 'classic' : (link.style ?? 'classic');
    const profile = this.manualProfile(nodes, plain ? 0 : (rung?.errorBudget ?? 0), style);
    return { ...base, setup: withLevel(setup, rung ? levelForNodes(rung.nodes) : link.level), adaptive: false, profile, rung: rung?.id ?? null, ratingBefore: null };
  }

  // ---- beginning a game ----------------------------------------------------------------------------------------------

  private use(plan: PlannedGame): void {
    if (needsWrapper(plan.profile)) {
      this.concession = new ConcessionEngine(this.deps.base, plan.humanSeats, plan.profile, plan.seed);
      this.deps.proxy.use(this.concession);
    } else {
      this.concession = null;
      this.deps.proxy.reset();
    }
    this.deps.setNodes(plan.profile.nodes);
  }

  /** Ends the running game (abandoned), then puts the engine of `plan` in front of the controller and remembers the game. Call before `game.newGame` / `loadGame`. */
  begin(plan: PlannedGame, startPly = 0): void {
    this.abandonCurrent();
    this.dropRace();
    this.use(plan);
    const state = this.deps.game.state;
    this.ctx = {
      id: (this.deps.newId ?? randomId)(), plan, style: plan.profile.style, adaptive: plan.adaptive, startPly,
      baseHistory: state.history, baseLastEngine: state.lastEngine, armed: false, finished: false,
      undos: 0, guide: 0, swapped: false, changed: false, engine: this.deps.engineInfo?.() ?? null, engineSeen: state.lastEngine,
    };
    this.report = null;
    this.notify();
  }

  /** A manual change in the middle of a game (the sheet, "match engine to my strength"): the engine of `plan` plays from the next move. */
  switchManual(plan: PlannedGame): void {
    const c = this.ctx;
    if (!c || c.finished) {
      this.use(plan);
      this.notify();
      return;
    }
    if (!sameProfile(plan.profile, c.plan.profile) || c.adaptive) this.noteChange();
    c.plan = { ...c.plan, profile: plan.profile, rung: plan.rung, adaptive: false };
    c.style = plan.profile.style;
    c.adaptive = false;
    this.use({ ...plan, humanSeats: c.plan.humanSeats });
    this.notify();
  }

  /** A net engine, or an engine that cannot score moves (a server engine), took over: it plays without concessions. */
  netEngineIn(): void {
    const c = this.ctx;
    this.deps.proxy.reset();
    this.concession = null;
    if (c && !c.finished && c.style !== 'classic') {
      this.noteChange();
      c.style = 'classic';
      c.adaptive = false;
    }
    this.notify();
  }

  // ---- what the app tells --------------------------------------------------------------------------------------------

  noteUndo(): void {
    const c = this.ctx;
    if (c && !c.finished && this.deps.game.state.history.length > 0) c.undos++;
  }
  /**
   * The person changed sides. After move 1 the game stops counting. At ply 0 or 1 it still counts, for the NEW seat: `seat` (the seat
   * the person plays now) becomes the human seat of the plan, of the setup that scores the result and of the concession engine.
   */
  noteSwap(seat?: number): void {
    const c = this.ctx;
    if (!c || c.finished) return;
    if (this.deps.game.state.history.length > 1) {
      c.swapped = true;
      return;
    }
    if (seat === undefined || c.plan.humanSeats.length !== 1) return;
    c.plan = { ...c.plan, humanSeats: [seat], setup: withHumanSeat(c.plan.setup, seat as Player, levelOf(c.plan.setup, 0)) };
    this.concession?.setHumanSeats([seat]);
  }
  /** The strength or the engine was changed; counts only when a move has been played. */
  noteChange(): void {
    const c = this.ctx;
    if (c && !c.finished && this.deps.game.state.history.length > 0) c.changed = true;
  }

  /**
   * True when no game runs that the manager still tracks: none began yet, or the running one is over (its result is recorded, or it was
   * dropped). A position of that game that is loaded again is a NEW game; `begin` it, do not reuse this one.
   */
  gameFinished(): boolean {
    return this.ctx?.finished ?? true;
  }

  /** The address: the rung of the game that runs, or the plain level. */
  urlLevel(plain: number): Level {
    const rung = this.ctx?.plan.rung;
    return rung ? { rung } : plain;
  }
  /** The address: the style of the game that runs when it is not classic. */
  urlStyle(): LinkStyle | undefined {
    const s = this.ctx?.style;
    return s === 'considerate' || s === 'cooperative' ? s : undefined;
  }

  // ---- ending a game -------------------------------------------------------------------------------------------------

  private onState(state: GameState): void {
    const c = this.ctx;
    if (!c || c.finished) return;
    // A person at a remote seat plays on the controller: an online game, not the engine game this manager planned. It is never rated or recorded.
    if (state.seats.includes('remote')) {
      c.finished = true;
      return;
    }
    if (!c.armed) {
      if (state.history === c.baseHistory) return; // an emit of the game that was on before this one
      c.armed = true;
    }
    const g = this.deps.guideLevel?.() ?? 0;
    if (g > c.guide) c.guide = g;
    if (state.lastEngine !== c.engineSeen) {
      c.engineSeen = state.lastEngine;
      this.watchRace(c, state);
    }
    const outcome = state.outcome;
    if (outcome && outcome.kind !== 'resigned' && outcome.kind !== 'stopped') this.finish(outcome); // both kinds exist only in online games
  }

  // ---- the adjudication of a game that was abandoned in the race ------------------------------------------------------
  // The engine reports the score 0 for a race move (the race table decides, there is no search score), so an abandoned game whose last
  // engine move was a race move has no score for counting.ts. After each engine race move of a two-player game that can count, this
  // asks the analysis of the position after the move (GUIDE_NODES, in the background; play never waits for it). The mover of that
  // position is the person, so the engine's score is minus the best score of the analysis. The analysis has no race table: it is an
  // ordinary search score, rougher than the race arithmetic, and a game it cannot judge (failure, abort, no analysis) is not counted.
  private watchRace(c: Ctx, state: GameState): void {
    this.dropRace();
    const last = state.lastEngine;
    const analyse = this.deps.analyse;
    if (!last || !last.raceMove || !analyse || !c.adaptive || c.plan.demo || state.variant.players !== 2) return;
    const controller = new AbortController();
    const race = { last, score: null as number | null, pending: true, controller, done: Promise.resolve() };
    race.done = analyse(state.history, null, GUIDE_NODES, controller.signal, state.variant)
      .then((result) => {
        if (controller.signal.aborted || this.race !== race || result.scores.length === 0) return;
        const best = Math.max(...result.scores);
        if (Number.isFinite(best)) race.score = -best;
      })
      .catch(() => undefined)
      .finally(() => { race.pending = false; });
    this.race = race;
  }

  private dropRace(): void {
    this.race?.controller.abort();
    this.race = null;
  }

  /** True while the analysis that would judge an abandoned game still runs; false below ply 30, where an abandoned game is not judged. */
  adjudicationPending(): boolean {
    const c = this.ctx;
    return !!this.race?.pending && !!c && !c.finished && this.deps.game.state.history.length >= ADJUDICATION_MIN_PLIES;
  }

  /** Resolves when the analysis of the last race move has answered, or after `ms` (then the analysis is aborted). A new game calls this before it begins. */
  async whenAdjudicated(ms = ADJUDICATION_WAIT_MS): Promise<void> {
    const race = this.race;
    if (!race?.pending) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([race.done, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
    clearTimeout(timer);
    if (race.pending) {
      race.controller.abort();
      race.pending = false;
    }
  }

  /** The running game is over for the person (a new game starts, the page goes away). From ply 30 it is judged by the last engine score. */
  abandonCurrent(): void {
    const c = this.ctx;
    if (!c || c.finished) return;
    const state = this.deps.game.state;
    if (!c.armed && state.history === c.baseHistory) return; // `begin` was called, the game did not start yet
    if (state.outcome) {
      c.finished = true; // recorded when it ended
      return;
    }
    const plies = state.history.length;
    if (c.plan.demo || plies <= c.startPly || plies < ADJUDICATION_MIN_PLIES) {
      c.finished = true;
      return;
    }
    this.finish({ kind: 'abandoned' });
  }

  private finish(end: GameEnd): void {
    const c = this.ctx!;
    c.finished = true;
    const plan = c.plan;
    if (plan.demo) return;
    const state = this.deps.game.state;
    const settings = this.settings;
    const plies = state.history.length;
    const last = state.lastEngine !== c.baseLastEngine ? state.lastEngine : null;
    // a race move has no search score: the analysis of `watchRace` stands in for it (null when there is none)
    const engineScore = last ? (last.raceMove ? (this.race?.last === last ? this.race.score : null) : last.score) : null;
    const humanSeat = humanSeatOf(plan.setup);
    const cls = classifyResult({
      type: plan.type, end, humanSeat: humanSeat ?? 0, plies,
      adjudicationScore: engineScore !== null && Number.isFinite(engineScore) ? engineScore : null,
      demo: false, hotSeat: plan.hotSeat, guest: settings.guest, loadedWithMoves: plan.loaded, sideSwapped: c.swapped,
      changedMidGame: c.changed, undos: c.undos, guideLevel: c.guide,
    });
    const counted = cls.counts && c.adaptive;
    const before = loadState(this.deps.adaptive, this.profileId, plan.type, this.skillNodes(state.variant));
    let after = before;
    let k = 0;
    if (counted) {
      const applied = applyResult(before, { gameId: c.id, counts: true, score: cls.score }, plan.type);
      if (applied.applied) {
        k = kFor(before.games);
        after = applied.state;
        saveState(this.deps.adaptive, this.profileId, plan.type, after);
      }
    }
    const rec: GameRecord = {
      v: 1, id: c.id, profile: this.profileId, type: plan.type, date: (this.deps.now ?? (() => new Date()))().toISOString(),
      seats: this.seatRecords(c, state),
      result: resultOf(end, plies),
      flags: { undos: c.undos, guideLevel: c.guide, swapped: c.swapped, loaded: plan.loaded, changedMidGame: c.changed, adjudicated: cls.flags.adjudicated, guest: settings.guest },
      counted: counted && after !== before, score: counted ? cls.score : null,
      rating: { before: before.rating, after: after.rating, k, tableVersion: RUNG_TABLE_VERSION },
      moves: `${GAME_URL_VERSION}.${encodeMoves(state.history)}`,
    };
    appendGame(this.deps.games, rec);
    this.dropRace();
    const direction = rec.counted ? (after.rating > before.rating ? 'stronger' : after.rating < before.rating ? 'weaker' : 'same') : null;
    this.report = {
      gameId: c.id, counted: rec.counted, direction,
      reason: rec.counted ? null : cls.counts ? (plan.net ? 'net' : plan.server ? 'server' : 'manual') : noCountReason(cls.reason),
    };
    this.notify();
  }

  private seatRecords(c: Ctx, state: GameState): SeatRecord[] {
    const p = c.plan;
    return state.seats.map((kind, seat): SeatRecord =>
      kind === 'human'
        ? { kind: 'human', profile: this.profileId }
        : {
            kind: 'engine', engine: c.engine?.id ?? 'unknown', engineVersion: c.engine?.version ?? '', style: c.style,
            rung: p.rung ?? `n${p.profile.nodes}`, nodes: p.profile.nodes, errorBudget: p.profile.errorBudget,
          },
    );
  }

  // ---- what the UI shows ---------------------------------------------------------------------------------------------

  viewFor(variant: Variant): StrengthView {
    const type = gameTypeOf(variant);
    if (this.cachedView && this.cachedView.version === this.version && this.cachedView.type === type) return this.cachedView.value;
    const settings = this.settings;
    const state = loadState(this.deps.adaptive, this.profileId, type, this.skillNodes(variant));
    const next = profileForRating(type, state.rating, settings.style);
    const nextRung = findRung(type, next.rung, settings.style);
    const calibrated = isCalibrated(type);
    const recentRecords = this.deps.games.load().filter((r) => r.counted && r.type === type && r.profile === this.profileId).slice(-RECENT);
    const c = this.ctx;
    let playing: StrengthView['playing'] = null;
    if (c) {
      const rung = c.plan.rung ? findRung(c.plan.type, c.plan.rung, c.style) : undefined;
      playing = {
        adaptive: c.adaptive, rung: c.plan.rung, style: c.style, nodes: c.plan.profile.nodes,
        position: rung ? levelPositionOfRating(c.plan.type, rung.rating) : positionOfNodes(c.plan.type, c.plan.profile.nodes),
      };
    }
    const value: StrengthView = {
      settings, type, calibrated, rough: calibrated && !!nextRung && (nextRung.provisional || nextRung.uncertain), rating: state.rating, games: state.games, clamped: state.clamped, next,
      spread: state.games >= SPREAD_FROM_GAMES ? Math.round(staircaseSpread(kFor(state.games)) / 10) * 10 : null,
      recent: state.games >= SPREAD_FROM_GAMES && recentRecords.length > 0 ? { n: recentRecords.length, won: recentRecords.filter((r) => (r.score ?? 0) > 0.6).length } : null,
      playing, report: this.report,
    };
    this.cachedView = { version: this.version, type, value };
    return value;
  }
}

/** Slider position of a plain node budget of a game type (the rating of that budget, linear in log(nodes)). */
function positionOfNodes(type: GameType, nodes: number): number {
  const c = rungsOf(type).filter((r) => r.errorBudget === 0);
  const first = c[0]!;
  const last = c[c.length - 1]!;
  if (nodes <= first.nodes) return levelPositionOfRating(type, first.rating);
  if (nodes >= last.nodes) return levelPositionOfRating(type, last.rating);
  for (let i = 0; i + 1 < c.length; i++) {
    const a = c[i]!;
    const b = c[i + 1]!;
    if (nodes <= b.nodes) {
      const t = (Math.log(nodes) - Math.log(a.nodes)) / (Math.log(b.nodes) - Math.log(a.nodes));
      return levelPositionOfRating(type, a.rating + t * (b.rating - a.rating));
    }
  }
  return levelPositionOfRating(type, last.rating);
}

function resultOf(end: GameEnd, plies: number): ResultRecord {
  switch (end.kind) {
    case 'win': return { kind: 'win', winner: end.winner, plies };
    case 'ranking': return { kind: 'ranking', ranking: [...end.ranking], plies };
    case 'draw': return { kind: 'draw', plies };
    case 'move-limit': return { kind: 'move-limit', plies };
    case 'no-moves': return { kind: 'no-moves', plies };
    case 'abandoned': return { kind: 'abandoned', plies };
  }
}
