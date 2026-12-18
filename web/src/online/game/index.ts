/**
 * `createOnlineGames`: the online game of P5, as P6 uses it.
 *
 * Origin: docs/plans/2026-12-10-online-game.spec.md, "API for P6" and "View type".
 * Rationale: the instance is thin; the rules sit in `match.ts` and `invitation.ts`, the byte layouts in `codec.ts`, the work in `runner.ts`.
 * Limits: P6 loads this module with a dynamic `import()` after the activation of the tab, creates the instance after `openOnline()`
 * returned `ready`, calls `reconnect()` and `resume()` only from a click handler and `shutdown()` before `leaveOnline()`.
 */
import type { GameController } from '../../game/game';
import type { Variant } from '../../game/variant';
import { encodeMoves } from '../../app/game-url';
import type { HelpLevel } from '../../game/hints-policy';
import type { Clock } from '../contract.ts';
import { gameAddress } from './address.ts';
import { defaultIds } from './ids.ts';
import type { Ids } from './ids.ts';
import { Runner } from './runner.ts';
import type { RunnerStore } from './runner.ts';
import type { OnlineGameRecord, OnlineGamesView, OnlineLike, OnlineVariant, Seat, SeatChoice } from './types.ts';

export type { OnlineGamesView, GameView, OnlineVariant, OnlineGameRecord, GameStorePort, OverReason, OverDetail, RelayLine, SeatView, SeatChoice, Seat, DesyncCause, StoredLevel } from './types.ts';
export type { HelpLevel } from '../../game/hints-policy';
export { gameAddress };

export interface OnlineGames {
  view(): OnlineGamesView;
  subscribe(listener: (v: OnlineGamesView) => void): () => void;
  /**
   * `seats`: one entry per seat, in seat order: exactly one `me`, one `{ kind: 'contact', contactId }`, and in a game of three the `{ kind: 'ai', strength }` (0 to 4) on the
   * third seat. Two contacts make a game of three people: both are probed first (`offline` if one is, and nothing is sent) and each is challenged; `not-contacts` when one of them
   * is no contact of this side. `start`: [] for a new game, the start position (1 to moveLimit - 1 moves of the variant with its player count) for a continued one.
   */
  challenge(offer: { variant: OnlineVariant; seats: readonly SeatChoice[]; start: readonly number[] }): Promise<'sent' | 'offline' | 'hidden' | 'busy' | 'not-connected' | 'unsupported' | 'not-contacts'>;
  /** Sends CANCEL `withdrawn`; the game ends as not-started, `cancelled`. */
  cancelChallenge(): void;
  answer(contactId: string, accept: boolean): Promise<void>;
  /** Rejects outside `playing` and `waiting-for-opponent`. */
  playLocal(move: number): Promise<void>;
  /** Rejects outside `syncing`, `playing` and `waiting-for-opponent`. */
  resign(): Promise<void>;
  /**
   * The take-back of an online game (R15; help spec, Part G): takes back this side's last move and every move after it, ends the game on every side with END `undone` and shows
   * the position after the take-back. `not-allowed` outside `playing` and `waiting-for-opponent`, or before this side's first own move at or after the start ply. Resolves like `leave()`.
   */
  undo(): Promise<'ended' | 'not-allowed'>;
  /** The loaded game, or a suspended one; resolves within 1,000 ms. During `challenging` or `starting`: CANCEL `withdrawn`. */
  leave(gameId?: string): Promise<void>;
  /** "Reconnect"; only from a click handler. In a game of three people `contactId` names the link; without it every link without a session. */
  reconnect(contactId?: string): void;
  /**
   * "Rebuild connection" (R13): in `starting` after the first START, `syncing`, `playing` and `waiting-for-opponent`. Closes the session; the host starts a new
   * attempt, the guest sends RETRY; the SYNC of the new session settles the state. Over the budget of 4 `room.open` per 60 s the attempt waits (`rebuildAt`).
   */
  rebuild(contactId?: string): void;
  /**
   * The play screen reports the help level that its guide level shows (`helpLevelOf`), at every change and when it mounts. The promise resolves
   * after the raise is stored: engine output may appear only then (spec, "The level of a move"). Without a loaded game it only remembers the level.
   */
  setHelpLevel(level: HelpLevel): Promise<void>;
  /** "Continue from here" during a live game: `ai` is in force until the player's next local move; HELP goes out at once. */
  continueFromHere(): Promise<void>;
  /**
   * After a desync: the offer of a new game from the common position (`'common'`, the default) or from this side's own position (`'mine'`), as the
   * arguments of `challenge` and as the game address that the dialog "Continue this game?" works on. `null` unless the loaded game is over with `desync`.
   */
  restartOffer(from: 'common' | 'mine'): RestartOffer | null;
  /**
   * "Play with the AI instead of [name]" (spec, "Invitation with two guests", rule 6): after the host's game of three people ended as not-started because one guest declined or
   * did not answer, the same game with the AI (strength 0 to 4, default 2) on that guest's seat, as the arguments of `challenge`. The guest that accepted must accept again.
   * `null` for any other game.
   */
  aiOffer(strength?: number): { variant: OnlineVariant; seats: SeatChoice[]; start: number[] } | null;
  /** A suspended game; only from a click handler. */
  resume(gameId: string): Promise<void>;
  /** The answer to W-RELAY-BUSY. */
  relayChoice(choice: 'try-later' | 'direct-once'): void;
  listGames(): Promise<OnlineGameRecord[]>;
  /** Only a game that is over. */
  deleteGame(gameId: string): Promise<void>;
  /** Every saved game; never a running one. */
  deleteAllGames(): Promise<void>;
  /** Synchronous: stops timers, releases the need. */
  shutdown(): void;
}

/** A new game from the position of a desynced game: a new game ID follows from `challenge`, and the old game stays stored with the reason `desync`. */
export interface RestartOffer {
  contactId: string;
  variant: OnlineVariant;
  hostSeat: Seat;
  /** The seats of the new game, as `challenge` takes them: this side where it sat, the contact and the AI where they sat. */
  seats: SeatChoice[];
  /** The moves of the start position: empty for a new game (k = 0), else the first k moves of this side's history. */
  start: number[];
  /** k: the common ply, or the length of this side's own history. */
  ply: number;
  /** `#g=v1.<moves>` with the variant fields: moves and variant only (owner decision R4). */
  address: string;
}

export interface OnlineGamesDeps {
  online: OnlineLike;
  store: RunnerStore;
  controller: GameController;
  /** The app shell readies an engine that plays the variant. */
  ensureVariant(variant: Variant): Promise<boolean>;
  /** The app shell replays the moves with the engine under the variant (rule 13); it never touches the controller's game. */
  checkPosition(variant: Variant, moves: readonly number[]): Promise<'playable' | 'illegal' | 'finished'>;
  /**
   * The move of the AI seat of a game of three that this side hosts (spec, Part C): the engine of the session, at `strength` 0 to 4, plays the position after `history`
   * under `variant`. It never touches the controller's game. Called only on the host, only when the AI seat is on turn; a rejection ends the game as `local-error`.
   */
  chooseMove(variant: Variant, history: readonly number[], strength: number): Promise<number>;
  clock?: Clock;
  /** `navigator.storage.estimate`; the default is the browser's where it exists. Pass `null` for none. */
  estimate?: (() => Promise<{ usage?: number; quota?: number }>) | null;
  /** The sources of random values; the default is the crypto module's (see `ids.ts`). */
  ids?: Ids;
  /** The screens can show a game of three people (the co-guest, its IP choice, `blocked`). Default `false`: such a CHALLENGE is declined `unsupported` (see `RunnerDeps.threePeople`). */
  threePeople?: boolean;
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

const browserEstimate = (): (() => Promise<{ usage?: number; quota?: number }>) | null =>
  typeof navigator !== 'undefined' && typeof navigator.storage?.estimate === 'function' ? () => navigator.storage.estimate() : null;

/**
 * The sweep of the saved games by time, count and storage pressure, without an online instance. The app shell calls it once per page load
 * whenever the stored consent is current, so that the 90 days of ADR 0007 (D16, layer 2) hold for a player who never clicks "Go online"
 * again (D8). It opens IndexedDB and sends no network request. A failing sweep (no consent, a store that fails) returns 0; the next one tries again.
 */
export async function sweepSavedGames(store: Pick<RunnerStore, 'sweepGames'>, deps: { clock?: Clock; estimate?: OnlineGamesDeps['estimate'] } = {}): Promise<number> {
  try {
    return await store.sweepGames((deps.clock ?? realClock).now(), deps.estimate === undefined ? browserEstimate() : deps.estimate);
  } catch {
    return 0;
  }
}

export async function createOnlineGames(deps: OnlineGamesDeps): Promise<OnlineGames> {
  const runner = new Runner({ online: deps.online, store: deps.store, controller: deps.controller, ensureVariant: deps.ensureVariant, checkPosition: deps.checkPosition, chooseMove: deps.chooseMove, clock: deps.clock ?? realClock, ids: deps.ids ?? defaultIds, estimate: deps.estimate === undefined ? browserEstimate() : deps.estimate, threePeople: deps.threePeople ?? false });
  await runner.start();
  return {
    view: () => runner.view(),
    subscribe: (l) => runner.subscribe(l),
    challenge: (o) => runner.challenge(o),
    cancelChallenge: () => runner.cancelChallenge(),
    answer: (c, a) => runner.answer(c, a),
    playLocal: (m) => runner.playLocal(m),
    resign: () => runner.resign(),
    undo: () => runner.undo(),
    leave: (g) => runner.leave(g),
    reconnect: (c) => runner.reconnect(c),
    rebuild: (c) => runner.rebuild(c),
    setHelpLevel: (l) => runner.setHelpLevel(l),
    continueFromHere: () => runner.continueFromHere(),
    restartOffer: (from) => {
      const o = runner.restartOffer(from);
      return o && { ...o, address: gameAddress({ moves: encodeMoves(o.start), variant: o.variant, players: o.seats.length as 2 | 3 }) };
    },
    aiOffer: (strength) => runner.aiOffer(strength),
    resume: (g) => runner.resume(g),
    relayChoice: (c) => runner.relayChoice(c),
    listGames: () => runner.listGames(),
    deleteGame: (g) => runner.deleteGame(g),
    deleteAllGames: () => runner.deleteAllGames(),
    shutdown: () => runner.shutdown(),
  };
}
