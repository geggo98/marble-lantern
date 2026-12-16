// The wait of the browser suite before a test that writes to the mailbox (e2e/online-mailbox-window.ts).
// Oracle: signal/wrangler.jsonc, binding RL_MAILBOX: 10 uses in a period of 60 s per IP pseudonym; the helper adds 2 s for the clocks (its header). Each expected value below is that 62 s window
// applied to a last use at t = 1,000,000 ms; none is read from the helper's output.
// Contribution: the boundary of the wait (61,999 ms still waits 1 ms, 62,000 ms does not) and the case of no earlier use; the cap at one window is the stamp of a clock that stands before it.
import { describe, expect, it } from 'vitest';
import { MAILBOX_WINDOW_MS, msUntilFresh } from '../e2e/online-mailbox-window.ts';

describe('msUntilFresh', () => {
  const LAST = 1_000_000;
  it('the window is the 60 s of the service plus 2 s', () => {
    expect(MAILBOX_WINDOW_MS).toBe(62_000);
  });
  it('right after a use the whole window remains', () => {
    expect(msUntilFresh(LAST, LAST)).toBe(62_000);
  });
  it('one millisecond before the end of the window it waits one millisecond', () => {
    expect(msUntilFresh(LAST, LAST + 61_999)).toBe(1);
  });
  it('at the end of the window and after it nothing remains', () => {
    expect(msUntilFresh(LAST, LAST + 62_000)).toBe(0);
    expect(msUntilFresh(LAST, LAST + 62_001)).toBe(0);
  });
  it('without an earlier use nothing is awaited', () => {
    expect(msUntilFresh(0, LAST)).toBe(0);
  });
  it('a stamp that lies in the future (another clock, a stale file) never costs more than one window', () => {
    expect(msUntilFresh(LAST, LAST - 5_000)).toBe(62_000);
  });
});
