/**
 * The scenario of the take-back in a game of two (R15): two real browsers, player a on seat 0 and player b on seat 1.
 *
 * Origin: Part G of docs/plans/2026-12-14-online-help-and-three-players.spec.md (owner decision R15 of 2026-12-18: "Rückgängig, andere Clients warnen, bieten neues Spiel mit original-stand als option in der
 * warnung an (wir nehmen mal an, der spieler hat das nach absprache rückgängig gemacht)").
 * Rationale: the unit tests check the rules with fakes; this scenario checks that the END `undone` crosses the real signalling service and that a new game from the original position starts and plays on.
 * Limits: no network fault; one game of two, the fake engine of the harness page.
 */
/** The title of the test; run.zsh names the scenario `undo-then-restart`. */
export const UNDO_SCENARIO = 'undo-then-restart';
export const undoTitle = `${UNDO_SCENARIO}: A takes back, B sees the warning, both start a new game from the original position and play on to equal histories`;
export const allUndoTitles = (): string[] => [undoTitle];
