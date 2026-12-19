// Vite configuration of the measurement build of the online code: `VITE_ML_SIGNAL_URL=ws://127.0.0.1:8787/v2/ws npm exec --no -- vite build --config e2e/bundle/vite.measure.config.ts
// --outDir <relative scratch directory>` from web/, then `node e2e/bundle/analyse.mjs <directory>`. Source maps and the manifest are on (P1 criterion 46, method).
// The output directory must be given relative to web/. The options match vite.config.ts (target, worker format); the entry is measure-entry.ts instead of the app's HTML pages.
// Without the React plugin: the sources use the automatic JSX runtime of tsconfig.json, which Vite's own transform reads.
import { fileURLToPath } from 'node:url';
import { privacyValuesPlugin } from '../../tooling/privacy-values.ts';

export default {
  root: fileURLToPath(new URL('../..', import.meta.url)),
  configFile: false,
  // a signal-URL build: the shell of the online mode (web/src/online-shell/) and the virtual module of the privacy notice need the same two things as web/vite.config.ts
  define: { __ONLINE__: 'false', __ML_SIGNAL__: 'true', __ML_ONLINE_APP_URL__: '""' },
  plugins: [privacyValuesPlugin({ warn: () => undefined })],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    sourcemap: true,
    manifest: true,
    emptyOutDir: true,
    rollupOptions: { input: { measure: fileURLToPath(new URL('./measure-entry.ts', import.meta.url)) } },
  },
  logLevel: 'warn',
};
