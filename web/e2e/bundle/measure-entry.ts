// Entry of the measurement build of the online code (docs/plans/2026-12-08-online-transport.spec.md, criterion 4 and "Budgets"; UI spec docs/plans/2026-12-15-online-ui.spec.md, "Code splitting,
// network and build"). It stands in for the page of the app: it imports the app shell statically, as `main.tsx` does, so that every eager import of the shell is part of the eager closure that
// `analyse.mjs --tiers` checks; and the one loader of the local tier, `load-local.ts` of the shell directory `online-shell`, behind the same build-time test as the shell, so that the build holds
// the real local-tier entry and, through `load-network.ts`, the network-tier entry `network-entry.ts`. Used only by vite.measure.config.ts; nothing ships it.
import { App } from '../../src/app/App.tsx';
import { loadLocal } from '../../src/online-shell/load-local.ts';

// a use that the bundler cannot drop (an entry of a Vite app build keeps no exports): the whole eager closure of the app stays in the build
(globalThis as { __mlMeasure?: unknown }).__mlMeasure = App;
if (import.meta.env.VITE_ML_SIGNAL_URL) void loadLocal();
