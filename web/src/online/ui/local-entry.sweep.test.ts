// @vitest-environment jsdom
// The retention sweep starts when the local tier loads (UI spec, flow 12, state 12.5: "the count that `sweepSavedGames(now, estimate)` returned when the local tier loaded in this page load").
// Oracle: that sentence; the sweep opens IndexedDB and sends no request. The test imports the entry of the tier and counts the calls of `startSweep`.
// Contribution: the one line of `local-entry.ts` that starts the sweep.
import { describe, expect, it, vi } from 'vitest';

const startSweep = vi.hoisted(() => vi.fn(async () => 0));
vi.mock('./saved-sweep', () => ({ startSweep, sweepNoticeOnce: async () => 0, resetSweepForTests: () => undefined }));

describe('local-entry.ts', () => {
  it('starts the sweep once, when it loads', async () => {
    expect(startSweep).not.toHaveBeenCalled();
    await import('./local-entry');
    expect(startSweep).toHaveBeenCalledTimes(1);
  });
});
