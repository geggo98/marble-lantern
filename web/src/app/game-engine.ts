// The engine of the game controller: one object for the whole life of the page, whose target changes between games.
//
// WHY. The GameController takes one Engine for its life (game.ts), but the engine that plays a game depends on the strength
// settings at the START of that game: the plain engine (classic play, bit-identical to before) or a ConcessionEngine that wraps
// it with a profile (concessions/concession-engine.ts). This object forwards every call to the current target and lets the app
// swap the target between games (strength/manager.ts). It owns nothing: it never disposes a target.
//
// RULE. `use(engine)` takes effect for the next call. The app swaps only at the start of a game, or on a deliberate manual change
// (the sheet), never because of a rating. Without a target it forwards to the base engine.
import type { AnalysisResult, ChooseResult, Engine, EngineInfo, EngineOutcome, FeatureReport, GameSetup, HopGainReport, LoadReport, NetForwardReport, Progress } from '../engines/engine';
import type { EngineWarning } from '../engines/warnings';
import type { Variant } from '../game/variant';

export class GameEngine implements Engine {
  private target: Engine;

  constructor(private readonly base: Engine) {
    this.target = base;
  }

  /** From the next call on, `engine` plays. It must wrap (or be) the base engine. */
  use(engine: Engine): void {
    this.target = engine;
  }

  /** The plain engine again. */
  reset(): void {
    this.target = this.base;
  }

  /** True while a wrapper, not the plain engine, plays. */
  get wrapped(): boolean {
    return this.target !== this.base;
  }

  get info(): EngineInfo {
    return this.target.info;
  }
  get warnings(): readonly EngineWarning[] | undefined {
    return this.target.warnings;
  }
  subscribeWarnings(listener: () => void): () => void {
    return this.target.subscribeWarnings?.(listener) ?? (() => undefined);
  }
  init(onProgress?: (p: Progress) => void): Promise<LoadReport> {
    return this.target.init(onProgress);
  }
  newGame(setup: GameSetup): Promise<void> {
    return this.target.newGame(setup);
  }
  legalMoves(history: readonly number[], variant?: Variant): Promise<number[]> {
    return this.target.legalMoves(history, variant);
  }
  choose(history: readonly number[], signal?: AbortSignal, variant?: Variant): Promise<ChooseResult> {
    return this.target.choose(history, signal, variant);
  }
  analyse(history: readonly number[], moves: readonly number[] | null, nodes: number, signal?: AbortSignal, variant?: Variant): Promise<AnalysisResult> {
    return this.target.analyse(history, moves, nodes, signal, variant);
  }
  evaluate3(history: readonly number[], variant?: Variant): Promise<number[]> {
    if (!this.target.evaluate3) return Promise.reject(Object.assign(new Error('evaluate3 is not offered'), { code: 'unsupported' }));
    return this.target.evaluate3(history, variant);
  }
  features(history: readonly number[], variant?: Variant): Promise<FeatureReport> {
    if (!this.target.features) return Promise.reject(Object.assign(new Error('features is not offered'), { code: 'unsupported' }));
    return this.target.features(history, variant);
  }
  hopGains(history: readonly number[], moves: readonly number[] | null, variant?: Variant): Promise<HopGainReport> {
    if (!this.target.hopGains) return Promise.reject(Object.assign(new Error('hopGains is not offered'), { code: 'unsupported' }));
    return this.target.hopGains(history, moves, variant);
  }
  netForward(history: readonly number[], signal?: AbortSignal): Promise<NetForwardReport> {
    if (!this.target.netForward) return Promise.reject(Object.assign(new Error('netForward is not offered'), { code: 'unsupported' }));
    return this.target.netForward(history, signal);
  }
  outcome(history: readonly number[], variant?: Variant): Promise<EngineOutcome> {
    return this.target.outcome(history, variant);
  }
  dispose(): void {
    // the target does not own the base engine; the session disposes it
  }
}
