/**
 * The scenarios of the fault-injection suite (smoke: two faults; all: every fault), against the CURRENT online code: two players pair with the SAS codes, one challenge, a few moves,
 * under the faults of lib/faults.ts. Two assertions per fault:
 *
 *   `<fault>: no silent divergence`  must pass today. After the fault the two histories are equal, or at least one side shows a documented state
 *                                    (interrupted, unconfirmed, waiting for the opponent, over with a reason). Two calm sides with different
 *                                    histories fail: that is the bug the suite exists to find.
 *   `<fault>: recovers and plays on` the strict reading of R13/R14: both sides calm, equal histories, all planned plies played. Tests that fail today
 *                                    are listed in expected-failures.json with the reason and run as expected failures; none is skipped.
 */
import { expect, test, type TestInfo } from '@playwright/test';
import { Toxi } from './lib/clients.ts';
import { ALL_FAULTS, faultByName } from './lib/faults.ts';
import { applyExpectedFailure, expectedFailures } from './lib/expected.ts';
import { APP_ORIGIN, connectPlayer, pair, resetFaults, runScenario, type Outcome, type Player, type Rig } from './lib/rig.ts';

/** `smoke` runs these four (the first two are the pass-today scenarios; the last two carry the expected failures of R13); `all` runs every fault of lib/faults.ts. run.zsh sets FI_SCOPE. */
const SMOKE_FAULTS = ['lossy-5', 'blackhole-10s', 'app-retry', 'blackhole-10s+rebuild'];
const SCOPE = process.env.FI_SCOPE ?? 'smoke';
// FI_FAULTS (comma-separated names) overrides the scope: `run.zsh scenario <name>...` sets it
const NAMED = (process.env.FI_FAULTS ?? '').split(',').filter((x) => x !== '');
for (const n of NAMED) faultByName(n); // an unknown name stops the run before any container work
const RUN_FAULTS = NAMED.length > 0 ? NAMED : SCOPE === 'all' ? ALL_FAULTS.map((f) => f.name) : SMOKE_FAULTS;
const REBUILD_TEST = 'blackhole-10s+rebuild: the click replaces the session at once';
const runId = process.env.FI_RUN_ID ?? 'local';

// Not `serial`: one failing scenario must not skip the others. A test that fails unexpectedly makes Playwright start a fresh worker, which runs
// `beforeAll` again (connect and pair), so the pairing sits there and not in a test of its own.
let rig: Rig;
const outcomes = new Map<string, Promise<Outcome>>();
/** A scenario runs once; the two tests of a fault read the same outcome. */
const outcomeOf = (name: string): Promise<Outcome> => {
  if (!outcomes.has(name)) outcomes.set(name, runScenario(rig, name === 'baseline' ? null : faultByName(name)));
  return outcomes.get(name)!;
};
const attach = async (info: TestInfo, o: Outcome): Promise<void> => {
  await info.attach(`${o.scenario}-timeline`, { body: o.timeline.join('\n'), contentType: 'text/plain' });
};

test.beforeAll(async () => {
  const ids = (process.env.FI_PLAYERS ?? 'a,b').split(',').filter((x) => x === 'a' || x === 'b') as ('a' | 'b')[];
  const players: Player[] = [];
  for (const id of ids) players.push(await connectPlayer(id));
  rig = { players, toxi: new Toxi(), runId };
  await resetFaults(rig);
  await pair(players[0]!, players[1]!); // with the SAS codes, as web/e2e/online-transport.spec.ts does
});
test.afterAll(async () => {
  if (!rig) return;
  await resetFaults(rig).catch(() => undefined);
  await Promise.all(rig.players.map((p) => p.browser.close().catch(() => undefined)));
});

test('expected-failures.json names only tests that exist', () => {
  const titles = new Set(ALL_FAULTS.map((f) => f.name).flatMap((f) => [`${f}: recovers and plays on`]).concat(['baseline: recovers and plays on', REBUILD_TEST]));
  for (const e of expectedFailures()) expect(titles, `unknown test in expected-failures.json: ${e.test}`).toContain(e.test);
});

test('the production build is served and its CSP names the signal service', async () => {
  const p = rig.players[0]!;
  const page = await p.ctx.newPage();
  const response = await page.goto(`${APP_ORIGIN}/`);
  expect(response?.status()).toBe(200);
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp, 'the page carries a policy in a meta element').not.toBeNull();
  expect(csp).toContain('ws://127.0.0.1:8787'); // VITE_ML_SIGNAL_URL of the build, as compose.yaml sets it
  await page.close();
});

test('pairing with the SAS codes (in beforeAll): both sides hold the other as a contact', async () => {
  expect(rig.players[0]!.contactId).toMatch(/.{20,}/);
  expect(rig.players[1]!.contactId).toMatch(/.{20,}/);
});

test('baseline: recovers and plays on', async ({}, info) => {
  applyExpectedFailure(info, test.fail);
  const o = await outcomeOf('baseline');
  await attach(info, o);
  expect(o.verdict.class, o.verdict.detail).toBe('recovered');
});

for (const name of RUN_FAULTS) {
  const fault = ALL_FAULTS.find((f) => f.name === name)!;
  test(`${name}: no silent divergence`, async ({}, info) => {
    info.annotations.push({ type: 'fault', description: fault.meaning });
    const o = await outcomeOf(name);
    await attach(info, o);
    info.annotations.push({ type: 'outcome', description: `${o.verdict.class}: ${o.verdict.detail}` });
    expect(o.verdict.silentDivergence, `two calm sides with different histories: ${o.verdict.detail}`).toBe(false);
  });
  test(`${name}: recovers and plays on`, async ({}, info) => {
    applyExpectedFailure(info, test.fail);
    const o = await outcomeOf(name);
    await attach(info, o);
    expect(o.verdict.class, o.verdict.detail).toBe('recovered');
  });
}

if (RUN_FAULTS.includes('blackhole-10s+rebuild')) {
  test(REBUILD_TEST, async ({}, info) => {
    applyExpectedFailure(info, test.fail);
    const o = await outcomeOf('blackhole-10s+rebuild');
    await attach(info, o);
    // R13: "Rebuild connection" exists in every live phase and ends the open session; the game leaves `playing` for `starting` or `waiting-for-opponent` at once
    expect(o.facts.leftPlaying, 'the game did not react to the click').toMatch(/^yes/);
  });
}
