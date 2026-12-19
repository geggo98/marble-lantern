/**
 * The scenarios of a game of three people: three browsers (players a, b and c, each in its own container and network), player a hosting on seat 0, the lead guest b on seat 1, c on seat 2, a mesh of
 * three sessions over the `ws` relay. They run in the scope `three` (`run.zsh three`) and in `all`. Every scenario plays 12 plies, four of each player, under one fault of lib/faults.ts or lib/mesh.ts.
 *
 * Origin: step 3 of docs/plans/2026-12-14-online-help-and-three-players.spec.md. The oracle of each assertion is that spec, never the code under test: the seat of a ply is the ply modulo three; a link that
 * drops pauses the game when its seat is on turn and the game does not end by itself, no AI takes over ("A player drops"); after a "Resume" all histories are equal (criterion 29, MT2); a rebuild replaces the
 * session at once (R13); equivocation passes every row of the MOVE table and the honest boards differ until the two honest sides compare histories, which ends the game with `conflict`
 * ("Merge with two peers", Limits; finding F1, open question 16). The counts come from the controller (`played`, the plies of the histories).
 * Replaces the skipped stubs that this file held until 2026-12-15.
 */
import { expect, test, type TestInfo } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { Toxi } from './lib/clients.ts';
import { applyExpectedFailure } from './lib/expected.ts';
import { MESH_SCENARIO_NAMES, STANDARD_MESH, meshScenario, meshTitles, type MeshScenarioName } from './lib/mesh.ts';
import { connectPersistentPlayer, pairAll, resetFaults, runScenario, wipeProfile, type Outcome, type Player, type Rig, type Snap } from './lib/rig.ts';

const NAMED = (process.env.FI_FAULTS ?? '').split(',').filter((x) => x !== '');
for (const n of NAMED) if (!(MESH_SCENARIO_NAMES as readonly string[]).includes(n)) throw new Error(`unknown scenario of three people '${n}' (known: ${MESH_SCENARIO_NAMES.join(', ')})`);
const RUN: readonly MeshScenarioName[] = NAMED.length > 0 ? (NAMED as MeshScenarioName[]) : MESH_SCENARIO_NAMES;
const runId = process.env.FI_RUN_ID ?? 'local';

let rig: Rig;
const outcomes = new Map<string, Promise<Outcome>>();
const outcomeOf = (name: MeshScenarioName): Promise<Outcome> => {
  if (!outcomes.has(name)) {
    const s = meshScenario(name);
    // A test that fails starts a fresh worker, which forgets the outcomes. The result file of this run holds the outcome of a scenario that already ran: read it instead of playing the game again
    // (a scenario that threw has no such file, and runs again, as the other specs do).
    const file = `/results/${runId}/three-${name}.json`;
    if (existsSync(file)) outcomes.set(name, Promise.resolve(JSON.parse(readFileSync(file, 'utf8')) as Outcome));
    else outcomes.set(name, runScenario(rig, s.fault, { name: `three-${name}`, targetPlies: s.options.targetPlies, recoverMs: s.options.recoverMs, mesh: s.options }));
  }
  return outcomes.get(name)!;
};
const attach = async (info: TestInfo, o: Outcome): Promise<void> => {
  await info.attach(`${o.scenario}-timeline`, { body: o.timeline.join('\n'), contentType: 'text/plain' });
};

test.beforeAll(async () => {
  const players: Player[] = [];
  // the persistent browsers (player-main.mjs): the profile survives `docker stop`, so a killed player keeps its identity and its contacts
  for (const id of ['a', 'b', 'c'] as const) players.push(await connectPersistentPlayer(id));
  rig = { players, toxi: new Toxi(), runId };
  await resetFaults(rig);
  for (const p of players) await wipeProfile(p);
  await pairAll(players); // a-b, a-c, b-c with the SAS codes
});
test.afterAll(async () => {
  if (!rig) return;
  await resetFaults(rig).catch(() => undefined);
  await Promise.all(rig.players.map((p) => p.browser.close().catch(() => undefined)));
});

const prefix = (h: number[], n: number): number[] => h.slice(0, n);
const json = <T>(text: string | undefined): T => JSON.parse(text ?? 'null') as T;
const whoOf = (s: Snap): string[] => ((s.view.game as { seats?: { who: string }[] } | null)?.seats ?? []).map((x) => x.who);
const levelsOf = (s: Snap): number[] => ((s.view.game as { levels?: number[] } | null)?.levels ?? []).slice();

for (const name of RUN) {
  const sc = meshScenario(name);
  if (STANDARD_MESH(name)) {
    test(meshTitles.noSilent(name), async ({}, info) => {
      info.annotations.push({ type: 'fault', description: sc.meaning });
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      info.annotations.push({ type: 'outcome', description: `${o.verdict.class}: ${o.verdict.detail}` });
      expect(o.verdict.silentDivergence, `calm sides with different histories: ${o.verdict.detail}`).toBe(false);
    });
    test(meshTitles.recovers(name), async ({}, info) => {
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      expect(o.verdict.class, o.verdict.detail).toBe('recovered');
    });
    test(meshTitles.noDouble(name), async ({}, info) => {
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      const copies = Object.values(o.sent).reduce((n, x) => n + x.copies, 0);
      info.annotations.push({ type: 'outcome', description: `${o.played} moves played, histories ${o.final.map((f) => f.history.length).join(' / ')}, ${copies} copies sent` });
      const [a, b, c] = o.final as [Snap, Snap, Snap];
      expect(a.history.length, 'the game was not cut short').toBeGreaterThanOrEqual(o.targetPlies);
      if (sc.fault?.proves === 'no-double-processing' && sc.fault.layer === 'page') expect(copies, 'the fault sent copies of game messages').toBeGreaterThanOrEqual(3);
      expect(b.history, 'a and b hold equal histories').toEqual(a.history);
      expect(c.history, 'a and c hold equal histories').toEqual(a.history);
      // every move that a person played is in the history once; nobody else moves in this game, so a copy that was processed would add a ply and a move lost in a rebuild would remove one
      expect(a.history.length, `the histories hold the ${o.played} moves that the three players played`).toBe(o.played);
      // the seat of a ply is the ply modulo three; the guests are on seat 1 and 2 as the controller challenged (b is the lead guest, except in the glare scenarios)
      const [lead, other] = o.mesh!.guests;
      const seatOf = (id: string): number => (id === 'a' ? 0 : id === lead ? 1 : 2);
      expect([seatOf('a'), seatOf(lead), seatOf(other)].sort(), 'three different seats').toEqual([0, 1, 2]);
      for (const s of o.final) {
        const mine = seatOf(s.player);
        expect(whoOf(s), `seats as player ${s.player} shows them`).toEqual([0, 1, 2].map((q) => (q === mine ? 'local' : 'contact')));
        expect(levelsOf(s), `levels as player ${s.player} shows them (the harness page asks for no help)`).toEqual(a.history.map(() => 0));
      }
    });
    if (sc.rebuild) {
      test(meshTitles.rebuild(name), async ({}, info) => {
        applyExpectedFailure(info, test.fail);
        const o = await outcomeOf(name);
        await attach(info, o);
        expect(o.facts.leftPlaying, 'the game did not react to the click').toMatch(/^yes/);
        if (name === 'blackhole-10s+unconfirmed+rebuild') expect(o.facts.unconfirmedBeforeClick, 'a move was unconfirmed before the click').toMatch(/^yes/);
        if (name === 'link-blackhole-10s+rebuild') {
          // the click closes the session at once, so after it nothing is sent on the link; what the page dropped is what was in flight in either direction
          const d = JSON.parse(o.facts.dropped ?? '{"out":0,"in":0}') as { out: number; in: number };
          expect(d.out + d.in, 'the silenced link dropped messages').toBeGreaterThan(0);
        }
      });
    }
    if (name.startsWith('glare-')) {
      test(meshTitles.glareOneSession(name), async ({}, info) => {
        applyExpectedFailure(info, test.fail);
        const o = await outcomeOf(name);
        await attach(info, o);
        // after the glare the guest link is one session and both guests show it as `playing`: the links of each guest, in seat order of its co-players
        const links = (s: Snap): string[] => ((s.view.game as { links?: { phase: string }[] } | null)?.links ?? []).map((l) => l.phase);
        for (const s of o.final) expect(links(s), `links of ${s.player}`).toEqual(['playing', 'playing']);
        expect(o.final[0]!.history.length).toBeGreaterThanOrEqual(o.targetPlies);
      });
    }
    continue;
  }
  if (name === 'killed-and-restarted') {
    test(meshTitles.killPause, async ({}, info) => {
      info.annotations.push({ type: 'fault', description: sc.meaning });
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      const k = json<{ plies: { a: number; b: number }; equal: boolean; states: { a: string; b: string } }>(o.facts.othersAfterKill);
      const killedAt = Number(o.facts.pliesAtKill);
      expect(killedAt, 'the kill came after 6 plies').toBeGreaterThanOrEqual(6);
      expect(k.equal, 'a and b hold equal histories').toBe(true);
      info.annotations.push({ type: 'outcome', description: `killed at ${killedAt} plies; a and b stand at ${k.plies.a} and ${k.plies.b}; ${JSON.stringify(k.states)}` });
      // the seat of a ply is the ply modulo three: seat 2 is on turn when the history length is 2 modulo 3. The others play on from the kill until the history has such a length (at most three
      // more plies: c may have moved just before the kill, and then a and b play the two seats after it) and stop there. An AI that moved for c would make the length 0 modulo 3.
      expect(k.plies.a % 3, 'the others stand on the turn of seat 2: the history length is 2 modulo 3').toBe(2);
      expect(k.plies.a, 'the others stand at the first such length from the kill on').toBeGreaterThanOrEqual(killedAt);
      expect(k.plies.a, 'and no later than three plies after it').toBeLessThanOrEqual(killedAt + 3);
      for (const p of ['a', 'b'] as const) expect(k.states[p], `player ${p} waits for the dead seat`).toMatch(/^waiting-for-opponent\(lost\)/);
      // what the others show at the end of the scenario is the business of the next test: after "Resume" the game goes on, so the history is no longer at the turn of seat 2
    });
    test(meshTitles.killResume, async ({}, info) => {
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      info.annotations.push({ type: 'outcome', description: `${o.facts.resume}; c shows ${o.facts.restartedView}; ${o.verdict.detail}` });
      // spec, criterion 29 and MT2: after "Go online" and "Resume" all three boards match
      expect(o.facts.resume, 'c had a stored game to resume').toMatch(/resolved/);
      expect(o.verdict.class, o.verdict.detail).toBe('recovered');
    });
    test(meshTitles.killAi, async ({}, info) => {
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      expect(o.facts.challengeWithAi, 'the challenge with the AI on the dead player\'s seat').toBe('sent');
      const g = json<{ plies: { a: number; b: number }; equal: boolean; startsWithPosition: boolean; seats: { a: string[]; b: string[] }; levels: { a: number[]; b: number[] }; startPly: { a: number; b: number } }>(o.facts.aiGame);
      const k = Number(o.facts.positionPlies);
      expect(g.equal, 'a and b hold equal histories in the new game').toBe(true);
      expect(g.startsWithPosition, 'the new game starts with the position of the paused game').toBe(true);
      expect(g.plies.a, 'the new game played on from the position').toBeGreaterThanOrEqual(k + 6);
      expect(g.seats.a, 'seats as a shows them').toEqual(['local', 'contact', 'ai']);
      expect(g.seats.b, 'seats as b shows them').toEqual(['contact', 'local', 'ai']);
      expect(g.startPly, 'both start at the position').toEqual({ a: k, b: k });
      // every move of the AI seat has the level ai (2), the people none (0); the moves of the start position are not recorded (3)
      for (const p of ['a', 'b'] as const) expect(g.levels[p], `levels as ${p} shows them`).toEqual(Array.from({ length: g.plies[p] }, (_, ply) => (ply < k ? 3 : ply % 3 === 2 ? 2 : 0)));
    });
    continue;
  }
  if (name === 'equivocation-play-on') {
    test(meshTitles.playOnEnds, async ({}, info) => {
      info.annotations.push({ type: 'fault', description: sc.meaning });
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      const d = json<Record<string, { phase: string; reason: string | null; detail: string | null; commonPly: number | null; cause: string | null } | null>>(o.facts.overDetails);
      info.annotations.push({ type: 'outcome', description: `after play on: ${o.facts.afterPlayOn}; after the compare: ${JSON.stringify(d)}` });
      // The spec names the end (desync) but not the first cause once honest sides move on diverged boards: the observed causes are recorded in the annotation, and every side must end with desync.
      for (const p of ['a', 'b', 'c']) {
        expect(d[p]?.phase, `player ${p} is over`).toBe('over');
        expect(d[p]?.reason, `player ${p} reason`).toBe('desync');
      }
    });
    continue;
  }
  if (name === 'equivocation') {
    test(meshTitles.equivocationSilent, async ({}, info) => {
      info.annotations.push({ type: 'fault', description: sc.meaning });
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      const e = json<{ moveAtForgedPly: { a: number | null; b: number | null; c: number | null }; plies: { a: number; b: number; c: number }; states: { a: string; b: string; c: string } }>(o.facts.afterEquivocation);
      const ply = Number(o.facts.forgedPly);
      info.annotations.push({ type: 'outcome', description: `ply ${ply}: a holds ${e.moveAtForgedPly.a}, b ${e.moveAtForgedPly.b}, c ${e.moveAtForgedPly.c}; ${JSON.stringify(e.states)}` });
      expect(ply % 3, 'the forger is on seat 1').toBe(1);
      expect(Number(o.facts.moveToA), 'the two moves differ').not.toBe(Number(o.facts.moveToC));
      // spec, "Merge with two peers", Limits: each MOVE comes from the owner of the seat on the owner's link, so both pass every row of the MOVE table: nobody rejects and nobody desyncs
      expect(e.moveAtForgedPly.a, 'a holds the move that b sent to a').toBe(Number(o.facts.moveToA));
      expect(e.moveAtForgedPly.c, 'c holds the move that b sent to c').toBe(Number(o.facts.moveToC));
      expect(e.plies, 'every side holds the forged ply and nothing after it').toEqual({ a: ply + 1, b: ply + 1, c: ply + 1 });
      for (const p of ['a', 'c'] as const) expect(e.states[p], `honest player ${p} sees nothing wrong`).not.toMatch(/^over/);
    });
    test(meshTitles.equivocationCompare, async ({}, info) => {
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      const d = json<Record<string, { phase: string; reason: string | null; detail: string | null; commonPly: number | null; cause: string | null } | null>>(o.facts.overDetails);
      const ply = Number(o.facts.forgedPly);
      info.annotations.push({ type: 'outcome', description: `${JSON.stringify(d)}; after the compare ${o.facts.afterCompare}` });
      // spec: "that merge then ends the game with `conflict`" and "A conflict on one session ends the game for all three: REJECT `conflict` on that session and END `desync` to both co-players";
      for (const p of ['a', 'b', 'c']) {
        expect(d[p]?.phase, `player ${p} is over`).toBe('over');
        expect(d[p]?.reason, `player ${p} reason`).toBe('desync');
      }
      expect(d.a!.cause, 'a found the conflict on its own session').toBe('conflict');
      expect(['conflict', null], 'c found the conflict on its own session (conflict) or learned it from the END (null)').toContain(d.c!.cause);
      // Common ply, spec "Confirmed ply and common position": after a desync in a game of three people a co-player's confirmed ply comes from source 3 only, "the largest value, over every SYNC and END
      // history of that co-player that this side compared in this game, of the longest common prefix of that history and this side's history"; the common ply is the smallest value over both co-players,
      // and the prefix is "a prefix of every honest side's history". Limits: source 3 alone can give "a lower c ... down to the largest prefix shared with a history compared with that co-player in this
      // game", and "two honest sides can compute different common plies". The honest histories of a and c share the plies before `ply` and differ at `ply`, so no side may show more than `ply`.
      // Per co-player, a side shows `ply` if it compared a history that shares `ply` plies with its own (the compare of a with c; a history of b, which holds the move that b sent to a), else the start ply,
      // which is 0 here (the challenge of the scenario names no start position). So a and c show `ply` or 0, depending on whether an END of b reached them; b compared both ENDs and shows `ply`.
      const common = (p: 'a' | 'b' | 'c'): number => {
        const v = d[p]?.commonPly;
        expect(typeof v, `player ${p} shows a common ply`).toBe('number');
        return v as number;
      };
      for (const p of ['a', 'b', 'c'] as const) expect(common(p), `the common ply of ${p} is a prefix of both honest histories: at most the forged ply`).toBeLessThanOrEqual(ply);
      expect(common('b'), 'b compared the history of a and the history of c: its common ply is the forged ply').toBe(ply);
      for (const p of ['a', 'c'] as const) expect([0, ply], `${p}: the forged ply (a history of b compared) or the start ply 0 (none compared)`).toContain(common(p));
      if (d.b!.cause === 'conflict') {
        // b found the conflict on its own session (it merged the END of c first) and sent "END desync to both co-players" with its history: a and c both compared a history of b
        expect(common('a'), 'b ended with an END to both: a compared the history of b, the common ply is the forged ply').toBe(ply);
        expect(common('c'), 'b ended with an END to both: c compared the history of b, the common ply is the forged ply').toBe(ply);
      } else {
        // b learned the desync from an END (the END of a came first) and relays it once, to the other co-player only: that co-player compared the history of b, the sender of the first END did not (0)
        expect(Math.max(common('a'), common('c')), 'b relayed the END it learned from to one co-player: that one compared the history of b').toBe(ply);
      }
    });
    continue;
  }
}
