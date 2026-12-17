// Global setup of playwright.online.config.ts: builds the app and starts the forwarder of online-ip-proxy.ts, which gives one browser another IP pseudonym.
// It does NOT start the signalling service: each spec starts its own (`freshService` of online-service.ts), because the service caps the live offers of one
// IP pseudonym at 20 (signal/src/limits.ts, `MAILBOX_MAX_LIVE_PER_PSEUDONYM`) and every browser of a run is 127.0.0.1. The forwarder passes each upgrade to
// whatever service listens on the port at that moment, so it needs none at start.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startIpProxy } from './online-ip-proxy.ts';
import { resetMailboxLedger } from './online-mailbox-window.ts';
import { PROXY_PORT, SIGNAL_PORT, SIGNAL_URL } from './online-ports.ts';

/** Builds the app as a signal-URL build for `online-ui.spec.ts`, under the base path `/app/` (served by `builtAppPlugin` of the harness config): the page then carries the policy that ships. */
function buildApp(): void {
  const web = fileURLToPath(new URL('..', import.meta.url));
  execFileSync('npm', ['exec', '--no', '--', 'vite', 'build', '--outDir', 'dist-e2e', '--emptyOutDir'], {
    cwd: web,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, VITE_ML_SIGNAL_URL: SIGNAL_URL, BASE_PATH: '/app/' },
  });
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  buildApp();
  resetMailboxLedger(); // a stamp of an earlier run only costs a wait; each service start resets it as well
  const proxy = await startIpProxy({ port: PROXY_PORT }, { host: '127.0.0.1', port: SIGNAL_PORT }, '192.0.2.7');
  return async () => {
    await proxy.stop();
  };
}
