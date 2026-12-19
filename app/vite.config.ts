import path from 'node:path';
import { UserConfigFn } from 'vite';
import { overrideVaadinConfig } from './vite.generated.ts';
import { privacyValuesPlugin } from '../web/tooling/privacy-values.ts'; // the shared sources import the virtual module of the privacy notice

// The shared React code lives in ../web/src and has its own node_modules (or none, in CI). Two React copies break
// hooks, so react and react-dom always resolve from this project.
const repoRoot = path.resolve(__dirname, '..');

const customConfig: UserConfigFn = () => ({
  // Compile-time constant: true only in this (online) build. web/vite.config.ts sets it to false.
  // `__ML_SIGNAL__` (web/vite.config.ts) is false here: the opt-in online mode of the static site is not part of this build, but its sources are in the module graph.
  define: { __ONLINE__: 'true', __ML_SIGNAL__: 'false', __ML_ONLINE_APP_URL__: '""' },
  plugins: [privacyValuesPlugin({ warn: () => undefined })],
  resolve: { dedupe: ['react', 'react-dom'] },
  worker: { format: 'es' },
  server: { fs: { allow: [repoRoot] } },
});

export default overrideVaadinConfig(customConfig);
