// ConcessionEngine: the thin wrapper that puts the chooser in front of a real engine.
//
// WHAT IT DOES. Implements the Engine interface by delegation. Only `choose` differs. For the classic style without error
// budget and ladder bonus it calls inner.choose (the real search, bit-identical, golden fingerprints untouched). Otherwise
// it scores all legal moves with inner.analyse (node budget profile.nodes), asks inner.hopGains for D and G, lets
// chooseMove decide, and reports the result as a ChooseResult.
//
// FORMULA / EXAMPLE. See chooser.ts. Example: profile considerate, nodes 4000, human seat 0: analyse returns scores for 40
// moves, hopGains the report, chooseMove returns an index, `move` = analysis.moves[index], `score` = analysis.scores[index].
//
// ORIGIN, RATIONALE, LIMITS. PROVISIONAL numbers (see the other files). Missing hop export: if the inner engine has no
// `hopGains`, or hopGains rejects with code 'unsupported', the choice runs without D and G (no penalty, no bonus); any other
// error is passed on. A result of this path has depth 0, raceMove false and rows1Requests 0: the analysis does not report them.
// `nodes` is the node count of the analysis (all moves together), `ms` the time of the whole choice. The wrapper does not
// own the inner engine: init, newGame, dispose and the rest go straight to it; whoever created the inner engine disposes it.
// The random generator belongs to this object: make one ConcessionEngine per game (same seed, same game, same choices).

import type { AnalysisResult, ChooseResult, Engine, EngineInfo, EngineOutcome, FeatureReport, GameSetup, LoadReport, NetForwardReport, Progress } from '../engines/engine';
import type { HopGainReport } from '../engines/hop-gains';
import type { EngineWarning } from '../engines/warnings';
import type { Variant } from '../game/variant';

import { chooseMove } from './chooser';
import { mulberry32 } from './error-budget';
import type { Rng } from './error-budget';
import type { ConcessionProfile } from './profile';

/** The hop-gain method as the Engine interface will offer it (declared locally so that this file compiles on its own). */
export type HopGainSource = {
  hopGains?: (history: readonly number[], moves: readonly number[] | null, variant?: Variant) => Promise<HopGainReport>;
};

const isUnsupported = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'unsupported';

export class ConcessionEngine implements Engine {
  private readonly rng: Rng;

  constructor(
    private readonly inner: Engine & HopGainSource,
    private humanSeats: readonly number[],
    private profile: ConcessionProfile,
    seed: number,
  ) {
    this.rng = mulberry32(seed);
  }

  /** Replaces the profile (between games or moves); the random sequence goes on. */
  setProfile(profile: ConcessionProfile): void {
    this.profile = profile;
  }

  /** Replaces the seats the engine is kind to (the person swapped sides at the start of the game); the random sequence goes on. */
  setHumanSeats(seats: readonly number[]): void {
    this.humanSeats = [...seats];
  }

  get info(): EngineInfo {
    return this.inner.info;
  }
  get warnings(): readonly EngineWarning[] | undefined {
    return this.inner.warnings;
  }
  subscribeWarnings(listener: () => void): () => void {
    return this.inner.subscribeWarnings?.(listener) ?? (() => undefined);
  }
  init(onProgress?: (p: Progress) => void): Promise<LoadReport> {
    return this.inner.init(onProgress);
  }
  newGame(setup: GameSetup): Promise<void> {
    return this.inner.newGame(setup);
  }
  legalMoves(history: readonly number[], variant?: Variant): Promise<number[]> {
    return this.inner.legalMoves(history, variant);
  }
  analyse(history: readonly number[], moves: readonly number[] | null, nodes: number, signal?: AbortSignal, variant?: Variant): Promise<AnalysisResult> {
    return this.inner.analyse(history, moves, nodes, signal, variant);
  }
  evaluate3(history: readonly number[], variant?: Variant): Promise<number[]> {
    if (!this.inner.evaluate3) return Promise.reject(Object.assign(new Error('evaluate3 is not offered by the inner engine'), { code: 'unsupported' }));
    return this.inner.evaluate3(history, variant);
  }
  features(history: readonly number[], variant?: Variant): Promise<FeatureReport> {
    if (!this.inner.features) return Promise.reject(Object.assign(new Error('features is not offered by the inner engine'), { code: 'unsupported' }));
    return this.inner.features(history, variant);
  }
  netForward(history: readonly number[], signal?: AbortSignal): Promise<NetForwardReport> {
    if (!this.inner.netForward) return Promise.reject(Object.assign(new Error('netForward is not offered by the inner engine'), { code: 'unsupported' }));
    return this.inner.netForward(history, signal);
  }
  hopGains(history: readonly number[], moves: readonly number[] | null, variant?: Variant): Promise<HopGainReport> {
    if (!this.inner.hopGains) return Promise.reject(Object.assign(new Error('hopGains is not offered by the inner engine'), { code: 'unsupported' }));
    return this.inner.hopGains(history, moves, variant);
  }
  outcome(history: readonly number[], variant?: Variant): Promise<EngineOutcome> {
    return this.inner.outcome(history, variant);
  }
  dispose(): void {
    this.inner.dispose();
  }

  async choose(history: readonly number[], signal?: AbortSignal, variant?: Variant): Promise<ChooseResult> {
    const p = this.profile;
    if (p.style === 'classic' && p.errorBudget === 0 && p.ladderBonus === 0) {
      return this.inner.choose(history, signal, variant);
    }
    const t0 = performance.now();
    const analysis = await this.inner.analyse(history, null, p.nodes, signal, variant);
    let hop: HopGainReport | null = null;
    if (this.inner.hopGains) {
      try {
        hop = await this.inner.hopGains(history, analysis.moves, variant);
      } catch (e) {
        if (!isUnsupported(e)) throw e;
      }
    }
    const index = chooseMove({ moves: analysis.moves, scores: analysis.scores, hop, humanSeats: this.humanSeats, profile: p, rng: this.rng });
    return {
      move: analysis.moves[index] ?? Number.NaN,
      score: analysis.scores[index] ?? Number.NaN,
      depth: 0,
      nodes: analysis.nodes,
      ms: performance.now() - t0,
      raceMove: false,
      rows1Requests: 0,
    };
  }
}
