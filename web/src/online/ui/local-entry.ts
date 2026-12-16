/**
 * The entry of the local tier (UI spec, "Loading the tiers", item 1): the screens that need no network. `load-local.ts` of the shell loads it, once, when the player opens the Online tab,
 * "Online privacy", "Finished games" or layer 3. The build check of the tiers analyses the static import closure of this file: it may hold no source of the network tier.
 */
import { startChipBridge } from './chip-bridge';
import { startSweep } from './saved-sweep';

startChipBridge();
// The retention sweep of the finished games runs once per page load, when the local tier loads (UI spec, flow 12, state 12.5); it opens IndexedDB and sends no request.
void startSweep();
export { OnlineScreens } from './OnlineScreens';
// The online parts of the dialog "Continue this game?" (slice 5): they stand in the slots of the eager dialog.
export { ContinueChallenge, ContinueNotice, ContinueSource } from './ContinueOnline';
// The app lends its game host (the controller and the engine hooks) to the network tier through here, once the local tier has loaded; see `load-network.ts`.
export { setGameHost } from './load-network';
export type { GameHost } from './load-network';
