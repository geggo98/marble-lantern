/**
 * The cards of ended challenges that the player closed: the game IDs, kept outside the container, so that a card stays closed when the player leaves the Online tab and comes back.
 *
 * Origin: review of UI slice 3 (finding "the dismissal is component state"); UI spec, state 7.6.
 * Rationale: the runner keeps a game that did not start in the view until the next game starts; a container that holds the dismissal itself unmounts with the page and shows the card again.
 * Limits: memory only, like the view; `load-network.ts` clears it when the tab goes offline.
 */
const closed = new Set<string>();

export function dismissCard(gameId: string): void {
  closed.add(gameId);
}
export function isDismissed(gameId: string): boolean {
  return closed.has(gameId);
}
export function clearDismissed(): void {
  closed.clear();
}
