/**
 * What the app lends to the online game: its controller and the three hooks of the engine (`ensureVariant`, `checkPosition`, `chooseMove`).
 *
 * Origin: UI spec, "Loading the tiers", item 2 (`GameHost`); the game spec, "API for P6" and rules 4 and 13 (`ensureVariant` readies an engine that plays the variant; `checkPosition` replays a start position
 * with the engine under the variant: an illegal history or a finished position is refused).
 * Rationale: the online game never touches the engine itself; the app answers from the engine it already has. An engine plays a variant when it can list the moves of the first position under it.
 * Limits: eager shell file, no import from `web/src/online/` (the types are structural). `ensureVariant` asks the engine in use and loads none (the mapping to `EngineSession.setVariant`, which
 * loads another engine for a variant, comes with the game screen of slice 4). The AI seat of a game of three (`chooseMove`) belongs to slice 7: it rejects here.
 */
import type { Engine } from '../engines/engine';
import type { GameController } from '../game/game';
import type { Variant } from '../game/variant';

/**
 * Whether the app lends its game host to the online code: it does, because the game screen of slice 4 exists (the slots of `PlayScreen`, `play-slots.ts`, and the bridge of the network tier). Slice 3 held it back
 * (review of UI slice 3, finding 1): a lent host lets "Accept" start a real game, and the runner then replaces the offline game on the app's own controller (`newGame`, `loadGame`) with nothing on screen that shows or
 * plays it. With the game screen the online game takes the board and the offline game's entries stay in the history for Back (game spec, "Interplay with the offline default", rules 2 and 4).
 * Origin: UI spec, "Build order" ("each entry point appears only with the slice that fills it"), slice 4.
 */
export const GAME_SCREEN_BUILT = true;

export interface OnlineGameHost {
  controller: GameController;
  ensureVariant(variant: Variant): Promise<boolean>;
  checkPosition(variant: Variant, moves: readonly number[]): Promise<'playable' | 'illegal' | 'finished'>;
  chooseMove(variant: Variant, history: readonly number[], strength: number): Promise<number>;
}

export function gameHostOf(controller: GameController, engine: Pick<Engine, 'legalMoves' | 'outcome'>): OnlineGameHost {
  return {
    controller,
    ensureVariant: (variant) =>
      engine.legalMoves([], variant).then(
        () => true,
        () => false,
      ),
    checkPosition: async (variant, moves) => {
      let outcome: Awaited<ReturnType<Engine['outcome']>>;
      try {
        outcome = await engine.outcome(moves, variant);
      } catch {
        return 'illegal';
      }
      return outcome.kind === 'ongoing' ? 'playable' : 'finished';
    },
    chooseMove: () => Promise.reject(new Error('the AI seat of a game of three people is not built yet')),
  };
}
