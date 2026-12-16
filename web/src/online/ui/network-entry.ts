/**
 * The entry of the network tier (UI spec, "Loading the tiers", item 3): it imports the pairing runner and the online game statically, so that they load together, once, after an activation click.
 * Nothing of the local tier imports this file statically; `load-network.ts` loads it with `import()` after `openOnline()` returned `ready`. The screens of flows 3 to 8 join it with later slices.
 */
export { createPairing } from '../contacts/pairing-runner.ts';
export type { Pairing } from '../contacts/pairing-runner.ts';
export { createOnlineGames } from '../game/index.ts';
export type { OnlineGames, OnlineGamesDeps } from '../game/index.ts';
// The screens of flows 5 and 6 that need the invite code of the contacts module (the share text, the paste field), which belongs to the network tier (UI spec, tier table): the local tier reaches them
// only through `session().screens`.
export { PairingScreen } from './PairingScreen';
export { PasteInvite } from './PasteInvite';
// The screens of flow 7 (UI spec, "Loading the tiers", item 3): the challenge, the answer to it and the start of a game.
export { ChallengeHost } from './ChallengeHost';
export { startNoticeBridge } from './notice-bridge';
// The game screen (UI slice 4): the bridge that fills the slots of the play screen while an online game owns the board, and what it needs of the browser.
export { startGameBridge } from './game-bridge';
export { browserBridgeDeps } from './game-bridge-browser';
// A game that stopped when the page closed or reloaded, in the lobby (UI slice 5, state 8.19).
export { SuspendedCard } from './SuspendedCard';
