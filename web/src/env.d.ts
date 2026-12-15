/// <reference types="vite/client" />

/** Compile-time constant set by the Vite config: true only in the Hilla (online) build. */
declare const __ONLINE__: boolean;

/** Compile-time constant set by the Vite config: true only in a build with a valid signal URL (the online mode of the opt-in P2P games). */
declare const __ML_SIGNAL__: boolean;
