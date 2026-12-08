// Global setup of playwright.online.config.ts: starts the real local signalling service (`wrangler dev --local` from ../signal) on a fixed port,
// with the harness page's origin as the only allowed origin, and stops it afterwards. A service that cannot start is an error here, not a skip:
// the browser suite exists to run against it.
import { startLocalService } from '../src/online/transport/testing/local-service.ts';
import { HARNESS_ORIGIN, SIGNAL_PORT } from './online-ports.ts';

export default async function globalSetup(): Promise<() => Promise<void>> {
  const r = await startLocalService({ port: SIGNAL_PORT, origin: HARNESS_ORIGIN });
  if (r.kind === 'skipped') throw new Error(r.message);
  return () => r.service.stop();
}
