// Shared settings of the property-based tests (fast-check).
// Determinism (skill `testing`, "Deterministic Tests"): every run uses a fixed default seed, logged once per
// test file. Set FC_SEED to explore other seeds; a failure prints the seed and the shrunk counterexample, which
// then becomes a fixed regression test.
import fc from "fast-check";

const DEFAULT_SEED = 20261208;

function seedFromEnv(): number {
  const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.FC_SEED;
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isInteger(n) ? n : DEFAULT_SEED;
}

export const SEED = seedFromEnv();
let logged = false;

/** Parameters for `fc.assert`: fixed seed, bounded runs, and one log line per test file. */
export function params(numRuns = 200): fc.Parameters<unknown> {
  if (!logged) {
    logged = true;
    // eslint-disable-next-line no-console
    console.info(`[prop] fast-check seed ${SEED} (override with FC_SEED)`);
  }
  return { seed: SEED, numRuns, endOnFailure: false };
}

export { fc };
