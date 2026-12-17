// A fresh local signalling service for the specs of the browser suite of the online mode (playwright.online.config.ts).
//
// Origin: the share per IP pseudonym of the service (`MAILBOX_MAX_LIVE_PER_PSEUDONYM` = 20 live offers, signal/src/limits.ts, commit 58ea57d). Every browser of an e2e run reaches the service as
// 127.0.0.1 (no `CF-Connecting-IP`, one pseudonym), so all offers of a run on ONE service shared one budget of 20, and from the 21st invite on every spec failed with "Der Server ist ausgelastet".
// Rationale: the cap is production behaviour and stays as it is (no test-only variable in signal/src). A new service has an empty mailbox, a full `RL_MAILBOX` budget and no connections, so
// the cap never sees more than the offers of one test (at most three pairings in one test) or, for a file of serial tests that share their browsers, of one file. The service is started by the
// spec, not by the global setup, so that a spec run alone and a full run behave the same. The ledger of e2e/online-mailbox-window.ts is reset with each service, so a test no longer waits
// the 62 s of an earlier test's mailbox use: a fresh service has the budget back.
// Limits: `'test'` starts and stops a service around every test (a start took 0.77 s and a stop 0.11 s, three runs on 2026-12-17 on the development machine), so a spec whose tests keep
// browser contexts open across tests (`test.describe.configure({ mode: 'serial' })` with a `beforeAll`) uses `'file'`. A test that needs the state of an earlier test of another file does not exist.
// A worker that Playwright restarts after a failed test runs the `beforeAll` of the file again: the rest of the file then talks to a new service. Test code only: nothing here ships.
import { test } from '@playwright/test';
import { startLocalService, type LocalService } from '../src/online/transport/testing/local-service.ts';
import { resetMailboxLedger } from './online-mailbox-window.ts';
import { HARNESS_ORIGIN, SIGNAL_PORT } from './online-ports.ts';

/** Starts the real local service on the fixed port of the suite, with the harness page's origin as the only allowed one. A service that cannot start is an error, not a skip. */
export async function startFreshService(): Promise<LocalService> {
  resetMailboxLedger(); // the new service has a full mailbox budget
  const r = await startLocalService({ port: SIGNAL_PORT, origin: HARNESS_ORIGIN });
  if (r.kind === 'skipped') throw new Error(r.message);
  return r.service;
}

/**
 * Call once at the top level of a spec file. `'test'`: a new service before every test, stopped after it. `'file'`: one new service before the first test of the file, stopped after the last
 * (for the serial tests of a file that share their browsers).
 */
export function freshService(unit: 'test' | 'file'): void {
  let service: LocalService | null = null;
  const start = async (): Promise<void> => {
    await service?.stop(); // a service that an earlier hook left behind holds the port
    service = await startFreshService();
  };
  const stop = async (): Promise<void> => {
    const s = service;
    service = null;
    await s?.stop();
  };
  if (unit === 'test') {
    test.beforeEach(start);
    test.afterEach(stop);
  } else {
    test.beforeAll(start);
    test.afterAll(stop);
  }
}
