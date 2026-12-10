/**
 * The hints rule of online games (docs/plans/2026-12-10-online-game.spec.md, "Hints and analysis"; owner decision R9 of 2026-12-10):
 * during a live game against a person the app offers no engine work for either player: no guide with evaluation, no advantage strip, no
 * "Explain this position", no snapshot for the about pages. In a finished game, in a continuation and in every game against the engine
 * all of it is available.
 *
 * Rationale: one pure predicate for the play screen, the guides and the explain card, so no feature decides it on its own.
 * Limits: the predicate takes the view of the online game (`OnlineGamesView.game`), so a caller outside the online code needs no import of
 * it. "The rule holds from the phase `starting` until the phase `over`": `challenging` is not a game yet, `over` is a finished game.
 * The rule binds this app only; the address holds the moves, so a player can analyse elsewhere (spec, "Non-goals").
 */
export type OnlineGamePhase = 'challenging' | 'starting' | 'syncing' | 'playing' | 'waiting-for-opponent' | 'over';

/** The phases of a live game: the board shows a game against a person that has not ended. */
export const LIVE_PHASES: readonly OnlineGamePhase[] = ['starting', 'syncing', 'playing', 'waiting-for-opponent'];

/** False while the loaded online game is live; true for no online game, a challenge that has not started, and a finished game. */
export function hintsAllowed(onlineGame: { phase: OnlineGamePhase } | null): boolean {
  return onlineGame === null || !LIVE_PHASES.includes(onlineGame.phase);
}
