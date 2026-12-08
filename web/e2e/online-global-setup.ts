// Global setup of playwright.online.config.ts: starts the real local signalling service (`wrangler dev --local` from ../signal) on a fixed port,
// with the harness page's origin as the only allowed origin, and stops it afterwards. A service that cannot start is an error here, not a skip:
// the browser suite exists to run against it. It also starts the forwarder of online-ip-proxy.ts, which gives one browser another IP pseudonym.
import { startLocalService } from '../src/online/transport/testing/local-service.ts';
import { startIpProxy } from './online-ip-proxy.ts';
import { HARNESS_ORIGIN, PROXY_PORT, SIGNAL_PORT } from './online-ports.ts';

export default async function globalSetup(): Promise<() => Promise<void>> {
  const r = await startLocalService({ port: SIGNAL_PORT, origin: HARNESS_ORIGIN });
  if (r.kind === 'skipped') throw new Error(r.message);
  const proxy = await startIpProxy({ port: PROXY_PORT }, { host: '127.0.0.1', port: SIGNAL_PORT }, '192.0.2.7');
  return async () => {
    await proxy.stop();
    await r.service.stop();
  };
}
