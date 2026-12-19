// Vite development server for the harness page of the online browser tests (e2e/online-transport.spec.ts).
// It serves the repository root to the page, so that the page can import `../signal/src/protocol.ts` as the app does (Vite's dev server
// refuses files outside its root otherwise). One plugin, the policy of the pages (below); the harness modules are plain TypeScript. Not used by any build.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { buildPolicy, inlineScriptHashes, insertPolicyMeta } from '../../tooling/csp.ts';
import { PROXY_PORT } from '../online-ports.ts';

/**
 * The harness pages run under the policy that the network build of the app gets (tooling/csp.ts), so that the online transport is tested under it:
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

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.map': 'application/json', '.gz': 'application/gzip',
};
/**
 * Serves the built app of `online-global-setup.ts` (a signal-URL build with the base path `/app/`) at `/app/`, from the origin of the harness, which is the one origin that the local
 * service accepts. The dev server would inject styles as <style> elements, which the policy of a build forbids (`style-src 'self'`); the built page carries the policy that ships (criterion 14).
 */
function builtAppPlugin(): Plugin {
  const root = fileURLToPath(new URL('../../dist-e2e', import.meta.url));
  return {
    name: 'harness-built-app',
    configureServer(server) {
      server.middlewares.use('/app', (req, res, next) => {
        const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0]!)).replace(/^(\.\.[/\\])+/, '');
        let file = join(root, path === '/' || path === '.' ? 'index.html' : path);
        if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = join(file, 'index.html');
        if (!file.startsWith(root) || !existsSync(file)) return next();
        res.setHeader('content-type', MIME[extname(file)] ?? 'application/octet-stream');
        res.end(readFileSync(file));
      });
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  server: { fs: { allow: [fileURLToPath(new URL('../../..', import.meta.url))] } },
  // the @noble packages are plain ESM: no dependency optimisation, so the page is never reloaded in the middle of a test
  optimizeDeps: { noDiscovery: true, include: [] },
  plugins: [harnessPolicyPlugin(), builtAppPlugin()],
  clearScreen: false,
});
