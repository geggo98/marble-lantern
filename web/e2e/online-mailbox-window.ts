// The mailbox budget of the local signalling service, shared by every spec of the browser suite of the online mode.
//
// Origin: the flake of 'criteria 22 and 25' of online-ui-contacts.spec.ts in the full run. The service lets one IP pseudonym use the mailbox 10 times in 60 s (`RL_MAILBOX` in signal/wrangler.jsonc,
// owner decision on the service's rate limits), and every browser of the suite reaches the service as 127.0.0.1, so they share one budget. One pairing needs about 5 of the 10, so two pairings
// within 60 s are already at the limit and the third one waits for answers that the service refuses (the screen then stays on "Preparing" or never says "Contact added").
// Rationale: the limit is part of what the suite tests against, so it is not raised; each test that writes to the mailbox waits until 62 s have passed since the last write of any test, in any file.
// The last use is a time stamp in a file of the temporary directory, because the spec files do not share memory (each one is its own module instance, and Playwright starts a new worker after a failure).
// Limits: the stamp is the time of the last test that called `usedMailbox()`, not a count of the writes of the service. A test that writes without calling it is not seen; a stale stamp of an earlier run
// only costs a wait of at most 62 s, and the global setup removes it. One worker only (`workers: 1`): two workers would share the stamp and could both pass the wait.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { SIGNAL_PORT } from './online-ports.ts';

/** 60 s of the service's window plus 2 s for the clocks of the service and of the test. */
export const MAILBOX_WINDOW_MS = 62_000;
const LEDGER = join(tmpdir(), `ml-e2e-mailbox-${SIGNAL_PORT}.stamp`);

/** The milliseconds that remain until `windowMs` have passed since `lastUse`: 0 when they have or when nothing was used, and never more than one window (a stamp from the future is a stale file). */
export function msUntilFresh(lastUse: number, now: number, windowMs: number = MAILBOX_WINDOW_MS): number {
  return lastUse <= 0 ? 0 : Math.min(windowMs, Math.max(0, lastUse + windowMs - now));
}

function lastUse(): number {
  try {
    const n = Number(readFileSync(LEDGER, 'utf8'));
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0; // no stamp: nothing used the mailbox in this run
  }
}

/** Global setup: a new service has a full budget. */
export function resetMailboxLedger(): void {
  rmSync(LEDGER, { force: true });
}

/** A test calls it after its last write to the mailbox (and a test with several steps after each step that writes). */
export function usedMailbox(): void {
  writeFileSync(LEDGER, String(Date.now()));
}

/** A test calls it before its first write to the mailbox: it waits until the budget of the service is full again. */
export async function mailboxWindow(p: Page): Promise<void> {
  const wait = msUntilFresh(lastUse(), Date.now());
  if (wait > 0) await p.waitForTimeout(wait);
}
