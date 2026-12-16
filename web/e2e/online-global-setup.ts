// Global setup of playwright.online.config.ts: starts the real local signalling service (`wrangler dev --local` from ../signal) on a fixed port,
// with the harness page's origin as the only allowed origin, and stops it afterwards. A service that cannot start is an error here, not a skip:
// the browser suite exists to run against it. It also starts the forwarder of online-ip-proxy.ts, which gives one browser another IP pseudonym.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startLocalService } from '../src/online/transport/testing/local-service.ts';
import { startIpProxy } from './online-ip-proxy.ts';
import { resetMailboxLedger } from './online-mailbox-window.ts';
import { HARNESS_ORIGIN, PROXY_PORT, SIGNAL_PORT, SIGNAL_URL } from './online-ports.ts';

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
  resetMailboxLedger(); // the service below starts with a full mailbox budget
  const r = await startLocalService({ port: SIGNAL_PORT, origin: HARNESS_ORIGIN });
  if (r.kind === 'skipped') throw new Error(r.message);
  const proxy = await startIpProxy({ port: PROXY_PORT }, { host: '127.0.0.1', port: SIGNAL_PORT }, '192.0.2.7');
  return async () => {
    await proxy.stop();
    await r.service.stop();
  };
}
