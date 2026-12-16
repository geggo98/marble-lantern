/**
 * The retention sweep of the finished games when the local tier loads, and the number that the notice of state 12.5 names.
 *
 * Origin: UI spec, flow 12, state 12.5 ("the count that `sweepSavedGames(now, estimate)` of `store.ts` returned when the local tier loaded in this page load; a rejection counts as 0") and criterion 53 (the notice shows
 * the count once per page load); the gallery text of 12.5 ("This device ran short of storage, so the app deleted the 20 oldest finished games"); the P5 spec, "Retention of saved games" (age, count, pressure).
 * Rationale: `sweepSavedGames` returns every game that it deleted, those past 90 days and those above the count of 200 included. The notice says that the device ran short of storage, which is true only of the games that
 * pressure deleted, so the notice names the returned count less the games that the age and the count rule took (read before the sweep). Without that, every sweep after 90 days would claim a shortage.
 * Limits: one sweep per page load (module memory), whichever screen loads the tier first. It opens IndexedDB and sends no request; it needs no consent (gap G2). A sweep that fails counts 0; the next page load tries again.
 */
import { SAVED_MAX_AGE_MS, SAVED_MAX_COUNT, readSavedGames, sweepSavedGames } from '../contacts/store.ts';

type Estimate = (() => Promise<{ usage?: number; quota?: number }>) | null;
export interface SweepDeps {
  now?: () => number;
  /** `navigator.storage.estimate` by default; `null` for none (a browser without it skips the pressure rule). */
  estimate?: Estimate;
  sweep?: typeof sweepSavedGames;
  read?: typeof readSavedGames;
}

const browserEstimate = (): Estimate => (typeof navigator !== 'undefined' && typeof navigator.storage?.estimate === 'function' ? () => navigator.storage.estimate() : null);

let run: Promise<number> | null = null;
let noticed = false;
export function resetSweepForTests(): void {
  run = null;
  noticed = false;
}

async function sweep(deps: SweepDeps): Promise<number> {
  const now = (deps.now ?? Date.now)();
  try {
    const before = (await (deps.read ?? readSavedGames)()) ?? null;
    if (before === null) return 0; // no database: nothing to sweep, and none is created
    const saved = before.filter((r) => r.status === 'over' && r.end !== null);
    const deleted = await (deps.sweep ?? sweepSavedGames)(now, deps.estimate === undefined ? browserEstimate() : deps.estimate);
    const aged = saved.filter((r) => now - r.end!.at >= SAVED_MAX_AGE_MS).length;
    const overCount = Math.max(0, saved.length - aged - SAVED_MAX_COUNT);
    return Math.max(0, deleted - aged - overCount);
  } catch {
    return 0;
  }
}

/** Runs the sweep, once per page load; every later call returns the result of the first. */
export function startSweep(deps: SweepDeps = {}): Promise<number> {
  run ??= sweep(deps);
  return run;
}

/** The number for the notice the first time it is asked in this page load; 0 afterwards. */
export async function sweepNoticeOnce(): Promise<number> {
  const n = await startSweep();
  if (noticed) return 0;
  noticed = true;
  return n;
}
