/**
 * `createOnlineGames`: the online game of P5, as P6 uses it.
 *
 * Origin: docs/plans/2026-12-10-online-game.spec.md, "API for P6" and "View type".
 * Rationale: the instance is thin; the rules sit in `match.ts` and `invitation.ts`, the byte layouts in `codec.ts`, the work in `runner.ts`.
 * Limits: P6 loads this module with a dynamic `import()` after the activation of the tab, creates the instance after `openOnline()`
 * returned `ready`, calls `reconnect()` and `resume()` only from a click handler and `shutdown()` before `leaveOnline()`.
 */
import type { Side } from '../../game/board-state';
import type { GameController } from '../../game/game';
import type { Variant } from '../../game/variant';
import type { Clock } from '../contract.ts';
import { defaultIds } from './ids.ts';
import type { Ids } from './ids.ts';
import { Runner } from './runner.ts';
import type { RunnerStore } from './runner.ts';
import type { OnlineGameRecord, OnlineGamesView, OnlineLike, OnlineVariant } from './types.ts';

export type { OnlineGamesView, GameView, OnlineVariant, OnlineGameRecord, GameStorePort, OverReason, OverDetail, RelayLine } from './types.ts';

export interface OnlineGames {
  view(): OnlineGamesView;
  subscribe(listener: (v: OnlineGamesView) => void): () => void;
  challenge(contactId: string, offer: { variant: OnlineVariant; hostSeat: Side }): Promise<'sent' | 'offline' | 'hidden' | 'busy' | 'not-connected' | 'unsupported'>;
  /** Sends CANCEL `withdrawn`; the game ends as not-started, `cancelled`. */
  cancelChallenge(): void;
  answer(contactId: string, accept: boolean): Promise<void>;
  /** Rejects outside `playing` and `waiting-for-opponent`. */
  playLocal(move: number): Promise<void>;
  /** Rejects outside `syncing`, `playing` and `waiting-for-opponent`. */
  resign(): Promise<void>;
  /** The loaded game, or a suspended one; resolves within 1,000 ms. During `challenging` or `starting`: CANCEL `withdrawn`. */
  leave(gameId?: string): Promise<void>;
  /** "Reconnect"; only from a click handler. */
  reconnect(): void;
  /** A suspended game; only from a click handler. */
  resume(gameId: string): Promise<void>;
  /** The answer to W-RELAY-BUSY. */
  relayChoice(choice: 'try-later' | 'direct-once'): void;
  listGames(): Promise<OnlineGameRecord[]>;
  /** Only a game that is over. */
  deleteGame(gameId: string): Promise<void>;
  /** Synchronous: stops timers, releases the need. */
  shutdown(): void;
}

export interface OnlineGamesDeps {
  online: OnlineLike;
  store: RunnerStore;
  controller: GameController;
  /** The app shell readies an engine that plays the variant. */
  ensureVariant(variant: Variant): Promise<boolean>;
  clock?: Clock;
  /** The sources of random values; the default is the crypto module's (see `ids.ts`). */
  ids?: Ids;
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

export async function createOnlineGames(deps: OnlineGamesDeps): Promise<OnlineGames> {
  const runner = new Runner({ online: deps.online, store: deps.store, controller: deps.controller, ensureVariant: deps.ensureVariant, clock: deps.clock ?? realClock, ids: deps.ids ?? defaultIds });
  await runner.start();
  return {
    view: () => runner.view(),
    subscribe: (l) => runner.subscribe(l),
    challenge: (c, o) => runner.challenge(c, o),
    cancelChallenge: () => runner.cancelChallenge(),
    answer: (c, a) => runner.answer(c, a),
    playLocal: (m) => runner.playLocal(m),
    resign: () => runner.resign(),
    leave: (g) => runner.leave(g),
    reconnect: () => runner.reconnect(),
    resume: (g) => runner.resume(g),
    relayChoice: (c) => runner.relayChoice(c),
    listGames: () => runner.listGames(),
    deleteGame: (g) => runner.deleteGame(g),
    shutdown: () => runner.shutdown(),
  };
}
