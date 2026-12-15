// The list of expected failures (expected-failures.json) and the call that applies it to a test.
import { readFileSync } from 'node:fs';
import type { TestInfo } from '@playwright/test';

export interface ExpectedFailure {
  test: string;
  reason: string;
  /** What has to exist before the test can pass, in a few words. */
  until: string;
}

export const expectedFailures = (): ExpectedFailure[] => (JSON.parse(readFileSync(new URL('../expected-failures.json', import.meta.url), 'utf8')) as { entries: ExpectedFailure[] }).entries;

/** Marks the running test as expected to fail when it is listed. Call it first in the test body. */
export function applyExpectedFailure(info: TestInfo, fail: (cond: boolean, reason: string) => void): void {
  const e = expectedFailures().find((x) => x.test === info.title);
  if (e) fail(true, `${e.reason} (until: ${e.until})`);
}
