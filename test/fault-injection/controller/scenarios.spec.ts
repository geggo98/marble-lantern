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
import { allAiTitles } from './lib/ai-seat.ts';
import { allMeshTitles } from './lib/mesh.ts';
import { allUndoTitles } from './lib/undo.ts';
import { APP_ORIGIN, connectPlayer, pair, resetFaults, runScenario, type Outcome, type Player, type Rig, type Snap } from './lib/rig.ts';

/** `smoke` runs these four (the first two are the pass-today scenarios; the last two carry the expected failures of R13); `all` runs every fault of lib/faults.ts. run.zsh sets FI_SCOPE. */
const SMOKE_FAULTS = ['lossy-5', 'blackhole-10s', 'app-retry', 'blackhole-10s+rebuild'];
const SCOPE = process.env.FI_SCOPE ?? 'smoke';
// FI_FAULTS (comma-separated names) overrides the scope: `run.zsh scenario <name>...` sets it
const NAMED = (process.env.FI_FAULTS ?? '').split(',').filter((x) => x !== '');
for (const n of NAMED) faultByName(n); // an unknown name stops the run before any container work
const RUN_FAULTS = NAMED.length > 0 ? NAMED : SCOPE === 'all' ? ALL_FAULTS.map((f) => f.name) : SMOKE_FAULTS;
/** The faults whose scenario clicks "Rebuild connection"; each has the test `<name>: the click replaces the session at once`. */
const REBUILD_FAULTS = ['blackhole-10s+rebuild', 'blackhole-10s+unconfirmed+rebuild'];
const rebuildTest = (name: string): string => `${name}: the click replaces the session at once`;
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
  const titles = new Set<string>(['baseline: recovers and plays on', ...REBUILD_FAULTS.map(rebuildTest)]);
  for (const f of ALL_FAULTS) {
    if (f.proves === 'desync-restart') titles.add(`${f.name}: desync on both sides, restart from the common position`);
    else titles.add(`${f.name}: recovers and plays on`);
    if (f.proves === 'no-double-processing') titles.add(`${f.name}: no double processing`);
  }
  for (const t of allAiTitles()) titles.add(t); // the tests of ai-seat.spec.ts
  for (const t of allMeshTitles()) titles.add(t); // the tests of three-player.spec.ts
  for (const t of allUndoTitles()) titles.add(t); // the test of undo-restart.spec.ts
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
  if (fault.proves === 'desync-restart') {
    // a desynced game does not recover, so the two standard tests do not apply: this one test holds the whole scenario
    test(`${name}: desync on both sides, restart from the common position`, async ({}, info) => {
      info.annotations.push({ type: 'fault', description: fault.meaning });
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      const r = o.restart!;
      const L = Number(o.facts.forgedPly); // the plies that both sides held, and had confirmed, before the forged move
      expect(Number.isInteger(L) && L >= 6, `the forged ply is known: ${o.facts.forgedPly}`).toBe(true);
      const prefix = (h: number[], n: number): number[] => h.slice(0, n);
      for (const p of ['a', 'b']) {
        // spec, "Retries without double processing": another content for one ply is REJECT `conflict` and `desync`; "Confirmed ply": no message was lost,
        // so both sides confirm the genuine move too, and the common ply is L + 1, the length of both histories (the forged move never entered one)
        expect(r.over[p]!.state, `player ${p} shows the desync`).toMatch(/^over\(desync/);
        expect(r.over[p]!.history.length, `player ${p} holds the genuine move and not the forged one`).toBe(L + 1);
        expect(r.over[p]!.commonPly, `player ${p} common ply`).toBe(L + 1);
        expect(r.offers[p], `player ${p} gets an offer`).not.toBeNull();
        expect(r.offers[p]!.ply, `player ${p} offer from the common position`).toBe(L + 1);
        expect(r.offers[p]!.start, `player ${p} offer start`).toEqual(prefix(r.over[p]!.history, L + 1));
      }
      expect(r.over.a!.history, 'both sides held the same history at the desync').toEqual(r.over.b!.history);
      expect(r.challenge, 'the challenge from the common position').toBe('sent');
      const [ha, hb] = [r.after.a!, r.after.b!];
      expect(ha, 'both sides of the new game hold equal histories').toEqual(hb);
      expect(prefix(ha, L + 1), 'the new game starts with the common position').toEqual(prefix(r.over.a!.history, L + 1));
      expect(ha.length, 'the new game played on from the common position').toBeGreaterThanOrEqual(L + 1 + 4);
      // the old record stays as it ended, and the new game is a record of its own
      const oldGames = r.gamesBefore.filter((g) => g.end === 'desync');
      expect(oldGames.length, 'the old game is stored with the end reason desync').toBe(1);
      expect(r.games.find((g) => g.id === oldGames[0]!.id), 'the old record is unchanged').toEqual(oldGames[0]);
      expect(r.games.length, 'the new game is a new record').toBe(r.gamesBefore.length + 1);
    });
    continue;
  }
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
  if (fault.proves === 'no-double-processing') {
    test(`${name}: no double processing`, async ({}, info) => {
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      const [a, b] = o.final as [Snap, Snap];
      const copies = Object.values(o.sent).reduce((n, x) => n + x.copies, 0);
      info.annotations.push({ type: 'outcome', description: `${o.played} moves played, histories ${a.history.length} and ${b.history.length}, ${copies} copies sent` });
      // a game that ended early proves nothing: the scenario must have reached its target of plies
      expect(a.history.length, 'the game was not cut short by the copies').toBeGreaterThanOrEqual(o.targetPlies);
      // a page fault must really have sent copies, or the test proves nothing
      if (fault.layer === 'page') expect(copies, 'the fault sent copies of game messages').toBeGreaterThanOrEqual(name === 'duplicate-20' ? 3 : 1);
      expect(a.history, 'both histories are equal').toEqual(b.history);
      // every move that a player played is in the history once: a copy that was processed would add a ply, a lost move would remove one
      expect(a.history.length, `the histories hold as many plies as the players played (${o.played})`).toBe(o.played);
    });
  }
}

for (const name of REBUILD_FAULTS) {
  if (!RUN_FAULTS.includes(name)) continue;
  test(rebuildTest(name), async ({}, info) => {
    applyExpectedFailure(info, test.fail);
    const o = await outcomeOf(name);
    await attach(info, o);
    // the second fault clicks only after one side made a move that the other did not receive: the click then has an unconfirmed move to carry over
    if (name === 'blackhole-10s+unconfirmed+rebuild') expect(o.facts.unconfirmedBeforeClick, 'a move was unconfirmed at the click').toMatch(/^yes/);
    // R13: "Rebuild connection" exists in every live phase and ends the open session; the game leaves `playing` for `starting` or `waiting-for-opponent` at once
    expect(o.facts.leftPlaying, 'the game did not react to the click').toMatch(/^yes/);
  });
}
