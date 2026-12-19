import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';
import { loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { pwaPlugin } from './tooling/pwa-plugin.ts'; // with extension: Vite's native config loader needs it
import { buildPolicy, inlineScriptHashes, insertPolicyMeta } from './tooling/csp.ts';
import { privacyValuesPlugin } from './tooling/privacy-values.ts';
import { isValidSignalUrl } from './src/online/signal-url.ts'; // the same rule as the gate: a signal-URL build has a valid URL
import { resolveOnlineAppUrl } from './tooling/online-app-url.ts';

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

  /**
 * The app page of every build carries a Content Security Policy in a <meta> element, because GitHub Pages cannot set headers (ADR 0005,
 * "Switching the backend"). The offline build's policy names no service; the build with a signal URL adds exactly that service's origin to
 * `connect-src`. Hashes of inline scripts are computed here. The text of the policy and what a meta element cannot do: tooling/csp.ts.
 * The join page has a policy of its own (joinPagePlugin).
 */
export function appPageCspPlugin(signalUrl: string): Plugin {
  return {
    name: 'marble-lantern-app-page-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (ctx.path.endsWith('/join/index.html')) return html;
        return insertPolicyMeta(html, buildPolicy({ signalUrl, scriptHashes: inlineScriptHashes(html) }));
      },
    },
  };
}

// GitHub Pages serves a project site under /<repo-name>/; the build sets BASE_PATH=/marble-lantern/.
  export default defineConfig(({ mode }) => {
    const signalUrl = process.env.VITE_ML_SIGNAL_URL ?? loadEnv(mode, process.cwd(), 'VITE_').VITE_ML_SIGNAL_URL ?? '';
    const signalBuild = isValidSignalUrl(signalUrl);
    // The address of the online version, which the OFFLINE build links to (tooling/online-app-url.ts). An invalid value throws here, so a build never ships a wrong link; unset = no link.
    // A signal-URL build is the online version itself and links to nothing.
    const onlineAppUrl = resolveOnlineAppUrl(process.env.ML_ONLINE_APP_URL);
  return {
    base: process.env.BASE_PATH ?? '/',
    // pwaPlugin runs on `vite build` only: it writes dist/sw.js with the precache manifest (docs/web-ui.md, "Installable app and offline cache").
    // java-wasmgc is the default engine (ADR 0003), so its files are precached; the other engines are cached on first use.
    plugins: [react(), privacyValuesPlugin(signalBuild ? {} : { warn: () => undefined }), pwaPlugin({ precacheEngines: ['java-wasmgc'] }), joinPagePlugin(), appPageCspPlugin(signalUrl)],
    // Compile-time constant: the offline (static) build never contains the Hilla client.
    // `__ML_SIGNAL__` is true only in a build with a valid signal URL: the shell of the online mode (web/src/online-shell/) hangs behind it, so an offline build holds none of it.
    // `__ML_ONLINE_APP_URL__` is '' unless the offline build has an address of the online version: the link of src/online-link/ hangs behind it, so a build without one holds none of it.
    define: { __ONLINE__: 'false', __ML_SIGNAL__: JSON.stringify(signalBuild), __ML_ONLINE_APP_URL__: JSON.stringify(signalBuild ? '' : onlineAppUrl) },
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
      setupFiles: ['./src/test-setup/no-act-warnings.ts'],
      testTimeout: 30_000, // a loaded CI runner needs more than the default 5 s for the engine tests that hash the 12 MB table
    },
  };
});
