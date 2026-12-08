// Vite development server for the harness page of the online browser tests (e2e/online-transport.spec.ts).
// It serves the repository root to the page, so that the page can import `../signal/src/protocol.ts` as the app does (Vite's dev server
// refuses files outside its root otherwise). No plugin: the harness modules are plain TypeScript. Not used by any build.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  server: { fs: { allow: [fileURLToPath(new URL('../../..', import.meta.url))] } },
  // the @noble packages are plain ESM: no dependency optimisation, so the page is never reloaded in the middle of a test
  optimizeDeps: { noDiscovery: true, include: [] },
  clearScreen: false,
});
