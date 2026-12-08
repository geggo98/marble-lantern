import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';
import { loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { pwaPlugin } from './tooling/pwa-plugin.ts'; // with extension: Vite's native config loader needs it

/**
 * The invite page of the online mode is built only when the build has a signal URL (docs/plans/2026-12-08-online-contacts.spec.md, "Join page"; ADR 0006,
 * "Key storage", Limits): a build without the online mode has no join page. The plugin writes the SHA-256 of the page's inline script into its
 * Content Security Policy, so the hash is never kept by hand.
 */
export function joinPagePlugin(): Plugin {
  return {
      name: 'marble-lantern-join-page',
      transformIndexHtml: {
        order: 'post',
        handler(html, ctx) {
          if (!ctx.path.endsWith('/join/index.html')) return html;
          const inline = /<script>([\s\S]*?)<\/script>/.exec(html);
          if (!inline) throw new Error('join page: no inline script');
          const hash = createHash('sha256').update(inline[1]!).digest('base64');
          return html.replace('__JOIN_INLINE_SHA256__', hash);
        },
      },
    };
  }

  // GitHub Pages serves a project site under /<repo-name>/; the build sets BASE_PATH=/marble-lantern/.
  export default defineConfig(({ mode }) => {
    const signalUrl = process.env.VITE_ML_SIGNAL_URL ?? loadEnv(mode, process.cwd(), 'VITE_').VITE_ML_SIGNAL_URL ?? '';
  return {
    base: process.env.BASE_PATH ?? '/',
    // pwaPlugin runs on `vite build` only: it writes dist/sw.js with the precache manifest (docs/web-ui.md, "Installable app and offline cache").
    // java-wasmgc is the default engine (ADR 0003), so its files are precached; the other engines are cached on first use.
    plugins: [react(), pwaPlugin({ precacheEngines: ['java-wasmgc'] }), joinPagePlugin()],
    // Compile-time constant: the offline (static) build never contains the Hilla client.
    define: { __ONLINE__: 'false' },
    worker: { format: 'es' },
    build: {
      target: 'es2022',
      sourcemap: false,
      // the second HTML entry exists only in a build with a signal URL
      ...(signalUrl !== '' ? { rollupOptions: { input: { main: fileURLToPath(new URL('./index.html', import.meta.url)), join: fileURLToPath(new URL('./join/index.html', import.meta.url)) } } } : {}),
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'bench/**/*.test.ts', 'tooling/**/*.test.ts'],
      // against the real local service; its own command: `npm run test:integration` (vitest.integration.config.ts)
      exclude: [...configDefaults.exclude, '**/*.integration.test.ts'],
      testTimeout: 30_000, // a loaded CI runner needs more than the default 5 s for the engine tests that hash the 12 MB table
    },
  };
});
