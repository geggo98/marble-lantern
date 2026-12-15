// Build of the fault-injection harness page (harness/game.html). A plain object and no `import 'vite'`: this file lives outside web/, where
// `node_modules` does not exist; the Dockerfile runs web's own `vite` binary with `--config` on this file.
// The page imports modules of web/src by relative path and is bundled with them; the output goes to `--outDir`.
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

export default {
  root: here,
  base: '/fi/',
  logLevel: 'warn',
  build: {
    target: 'es2022',
    sourcemap: false,
    emptyOutDir: true,
    rollupOptions: { input: `${here}game.html` },
  },
};
