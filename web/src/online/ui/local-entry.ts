/**
 * The entry of the local tier (UI spec, "Loading the tiers", item 1): the screens that need no network. `load-local.ts` of the shell loads it, once, when the player opens the Online tab,
 * "Online privacy", "Finished games" or layer 3. The build check of the tiers analyses the static import closure of this file: it may hold no source of the network tier.
 */
import { startChipBridge } from './chip-bridge';

startChipBridge();
export { OnlineScreens } from './OnlineScreens';
// The app lends its game host (the controller and the engine hooks) to the network tier through here, once the local tier has loaded; see `load-network.ts`.
export { setGameHost } from './load-network';
export type { GameHost } from './load-network';
