/// <reference types="vite/client" />

/** Compile-time constant set by the Vite config: true only in the Hilla (online) build. */
declare const __ONLINE__: boolean;

/** Compile-time constant set by the Vite config: true only in a build with a valid signal URL (the online mode of the opt-in P2P games). */
declare const __ML_SIGNAL__: boolean;

/**
 * Compile-time constant set by the Vite config: the address of the online version, or '' (the default). Only the offline build (no signal URL) can have one: the footer then links to it
 * (src/online-link/, tooling/online-app-url.ts). Every config that builds the app must define it.
 */
declare const __ML_ONLINE_APP_URL__: string;
