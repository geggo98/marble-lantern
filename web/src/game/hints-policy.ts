/**
 * The help level and the hints rule of online games.
 *
 * Origin: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Help levels" and "Changes to the hints rule"; owner decisions R10
 * (move help is allowed in online games) and R12 (the co-players see which help a player uses: none, targets or AI). It replaces rule R9
 * of 2026-12-10 ("no engine work for either player") for live games.
 * Rationale: one pure rule for the play screen, the guides and the explain card, so no feature decides it on its own. The help level
 * follows from what the play screen shows, so the app cannot show an evaluation while it reports `none`.
 * Limits: the level describes this app only; the address holds the moves, so a player can analyse elsewhere (spec, "Non-goals"). The
 * predicate takes the view of the online game (`OnlineGamesView.game`), so a caller outside the online code needs no import of it. The rule
 * holds from the phase `starting` until the phase `over`: `challenging` is not a game yet, `over` is a finished game.
 */
import type { GuideLevel } from '../guides/preference';

/** What move help a player uses: nothing, the legal targets of the selected piece, or any engine output. */
export type HelpLevel = 'none' | 'targets' | 'ai';

export type OnlineGamePhase = 'challenging' | 'starting' | 'syncing' | 'playing' | 'waiting-for-opponent' | 'over';

/** The phases of a live game: the board shows a game against a person that has not ended. */
export const LIVE_PHASES: readonly OnlineGamePhase[] = ['starting', 'syncing', 'playing', 'waiting-for-opponent'];

/**
 * The help level that a guide level shows (spec, "Help levels"). `net` counts as `ai` with and without the net: a stored `net` that
 * works as `eval` counts the same. `netAvailable` is part of the signature because the caller knows it; it changes no result.
 */
export function helpLevelOf(guide: GuideLevel, _netAvailable: boolean): HelpLevel {
  switch (guide) {
    case 'none':
      return 'none';
    case 'targets':
      return 'targets';
    case 'eval':
    case 'net':
      return 'ai';
  }
}

/**
 * Whether the advantage strip, the card "Explain this position" and the snapshot of the about pages may show. In a live online game only at
 * the help level `ai`; in every other case (no online game, a challenge that has not started, a finished game) always.
 */
export function engineOutputAllowed(onlineGame: { phase: OnlineGamePhase } | null, level: HelpLevel): boolean {
  return onlineGame === null || !LIVE_PHASES.includes(onlineGame.phase) || level === 'ai';
}
