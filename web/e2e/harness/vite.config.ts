// Vite development server for the harness page of the online browser tests (e2e/online-transport.spec.ts).
// It serves the repository root to the page, so that the page can import `../signal/src/protocol.ts` as the app does (Vite's dev server
// refuses files outside its root otherwise). One plugin, the policy of the pages (below); the harness modules are plain TypeScript. Not used by any build.
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { buildPolicy, inlineScriptHashes, insertPolicyMeta } from '../../tooling/csp.ts';
import { PROXY_PORT } from '../online-ports.ts';

/**
 * The harness pages run under the policy that the online build of the app gets (tooling/csp.ts), so that the online transport is tested under it:
 * a socket to the local service, WebRTC, WebCrypto and the modules of the page must all work. The signal URL comes from the environment, as in the app.
 * The development server adds only external scripts (`/@vite/client` and the modules), which 'self' allows. The one difference to the app's policy: the page of
 * the second browser reaches the service through the forwarder of online-ip-proxy.ts (another port, another IP pseudonym), so its origin is added to connect-src.
 */
function harnessPolicyPlugin(): Plugin {
  return {
    name: 'harness-csp',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => {
        const policy = buildPolicy({ signalUrl: process.env.VITE_ML_SIGNAL_URL ?? '', scriptHashes: inlineScriptHashes(html) });
        return insertPolicyMeta(html, policy.replace(/(connect-src [^;]*)/, `$1 ws://127.0.0.1:${PROXY_PORT}`));
      },
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  server: { fs: { allow: [fileURLToPath(new URL('../../..', import.meta.url))] } },
  // the @noble packages are plain ESM: no dependency optimisation, so the page is never reloaded in the middle of a test
  optimizeDeps: { noDiscovery: true, include: [] },
  plugins: [harnessPolicyPlugin()],
  clearScreen: false,
});
