/**
 * The scenarios of a game of three with the AI seat (lib/ai-seat.ts): the host (player a) on seat 0, the guest (player b) on seat 1, the host's AI on seat 2. They run in the scope `ai`
 * (`run.zsh ai`) and in `all`. Every scenario plays 12 plies, a third of them the AI's, under one fault of lib/faults.ts, or under the forged AI move.
 *
 * Origin: the oracle of each assertion is the spec (docs/plans/2026-12-14-online-help-and-three-players.spec.md): the seat of a ply is the ply modulo three, the host owns the AI seat,
 * every move of the AI seat has the level `ai` (R11, "Level of the AI seat"), and a MOVE of a guest for the AI seat is REJECT `not your turn` (item 19, "Seat binding and validation").
 * The counts come from the controller (`played`, the plies of the histories), never from the code under test.
 */
import { expect, test, type TestInfo } from '@playwright/test';
import { Toxi } from './lib/clients.ts';
import { applyExpectedFailure } from './lib/expected.ts';
import { AI_GAME, AI_REBUILD_FAULTS, AI_SCENARIO_NAMES, aiFault, aiScenarioName, aiTitles, type AiScenarioName } from './lib/ai-seat.ts';
import { connectPlayer, pair, resetFaults, runScenario, type Outcome, type Player, type Rig, type Snap } from './lib/rig.ts';

const NAMED = (process.env.FI_FAULTS ?? '').split(',').filter((x) => x !== '');
for (const n of NAMED) if (!(AI_SCENARIO_NAMES as readonly string[]).includes(n)) throw new Error(`unknown AI scenario '${n}' (known: ${AI_SCENARIO_NAMES.join(', ')})`);
const RUN: readonly AiScenarioName[] = NAMED.length > 0 ? (NAMED as AiScenarioName[]) : AI_SCENARIO_NAMES;
const runId = process.env.FI_RUN_ID ?? 'local';

let rig: Rig;
const outcomes = new Map<string, Promise<Outcome>>();
const outcomeOf = (name: AiScenarioName): Promise<Outcome> => {
  if (!outcomes.has(name)) outcomes.set(name, runScenario(rig, aiFault(name), { ai: AI_GAME, name: aiScenarioName(name) }));
  return outcomes.get(name)!;
};
const attach = async (info: TestInfo, o: Outcome): Promise<void> => {
  await info.attach(`${o.scenario}-timeline`, { body: o.timeline.join('\n'), contentType: 'text/plain' });
};

test.beforeAll(async () => {
  const players: Player[] = [];
  for (const id of ['a', 'b'] as const) players.push(await connectPlayer(id));
  rig = { players, toxi: new Toxi(), runId };
  await resetFaults(rig);
  await pair(players[0]!, players[1]!);
});
test.afterAll(async () => {
  if (!rig) return;
  await resetFaults(rig).catch(() => undefined);
  await Promise.all(rig.players.map((p) => p.browser.close().catch(() => undefined)));
});

/** The plies of a history that belong to the AI seat: the seat of a ply is the ply modulo the player count. */
const aiPlies = (h: number[], aiSeat: number): number => h.filter((_, ply) => ply % 3 === aiSeat).length;

for (const name of RUN) {
  const fault = aiFault(name);
  if (name === 'forged-ai-move') {
    test(aiTitles.forged(name), async ({}, info) => {
      info.annotations.push({ type: 'fault', description: fault.meaning });
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      const r = o.restart!;
      const L = Number(o.facts.forgedPly); // the plies that both sides held, and had confirmed, when the forged move came
      const aiSeat = o.ai!.aiSeat;
      expect(Number.isInteger(L) && L >= 6, `the forged ply is known: ${o.facts.forgedPly}`).toBe(true);
      expect(L % 3, 'the forged MOVE names the ply of the AI seat').toBe(aiSeat);
      const prefix = (h: number[], n: number): number[] => h.slice(0, n);
      for (const p of ['a', 'b']) {
        // spec, "Seat binding and validation": the AI seat is bound to the host's link, so the guest's MOVE for it is REJECT `not-your-turn` and `desync`.
        // Both sides held L plies, all confirmed: the host's own ACKs and the guest's own moves up to ply L - 1 settle the common ply at L, and the forged move never entered a history.
        expect(r.over[p]!.state, `player ${p} shows the desync`).toMatch(/^over\(desync/);
        expect(r.over[p]!.cause, `player ${p} names the cause`).toBe('not-your-turn');
        expect(r.over[p]!.history.length, `player ${p} holds the L plies of the confirmed game and not the forged move`).toBe(L);
        expect(r.over[p]!.commonPly, `player ${p} common ply`).toBe(L);
        expect(r.offers[p], `player ${p} gets an offer`).not.toBeNull();
        expect(r.offers[p]!.ply, `player ${p} offer from the common position`).toBe(L);
        expect(r.offers[p]!.start, `player ${p} offer start`).toEqual(prefix(r.over[p]!.history, L));
      }
      expect(r.over.a!.history, 'both sides held the same history at the desync').toEqual(r.over.b!.history);
      expect(r.challengeSeats, 'the host moves the AI to the guest\'s seat and the guest to the AI\'s').toEqual(['me', 'ai', 'contact']);
      expect(r.challenge, 'the challenge from the common position').toBe('sent');
      const [ha, hb] = [r.after.a!, r.after.b!];
      expect(ha, 'both sides of the new game hold equal histories').toEqual(hb);
      expect(prefix(ha, L), 'the new game starts with the common position').toEqual(prefix(r.over.a!.history, L));
      expect(ha.length, 'the new game played on from the common position').toBeGreaterThanOrEqual(L + 4);
      // the AI sits on seat 1 now, the guest on seat 2: each side sees that, and the levels follow the new seats (3 = not recorded for the start position)
      expect(r.newGame.a, 'the new game as the host sees it').toMatchObject({ players: 3, seats: ['local', 'ai', 'contact'], startPly: L });
      expect(r.newGame.b, 'the new game as the guest sees it').toMatchObject({ players: 3, seats: ['contact', 'ai', 'local'], startPly: L });
      for (const p of ['a', 'b']) {
        const expected = ha.map((_, ply) => (ply < L ? 3 : ply % 3 === 1 ? 2 : 0));
        expect(r.newGame[p]!.levels, `player ${p}: every move of the AI's new seat has the level ai, the others none`).toEqual(expected);
      }
      const oldGames = r.gamesBefore.filter((g) => g.end === 'desync');
      expect(oldGames.length, 'the old game is stored with the end reason desync').toBe(1);
      expect(r.games.find((g) => g.id === oldGames[0]!.id), 'the old record is unchanged').toEqual(oldGames[0]);
      expect(r.games.length, 'the new game is a new record').toBe(r.gamesBefore.length + 1);
    });
    continue;
  }
  test(aiTitles.noSilent(name), async ({}, info) => {
    info.annotations.push({ type: 'fault', description: fault.meaning });
    const o = await outcomeOf(name);
    await attach(info, o);
    info.annotations.push({ type: 'outcome', description: `${o.verdict.class}: ${o.verdict.detail}` });
    expect(o.verdict.silentDivergence, `two calm sides with different histories: ${o.verdict.detail}`).toBe(false);
  });
  test(aiTitles.recovers(name), async ({}, info) => {
    applyExpectedFailure(info, test.fail);
    const o = await outcomeOf(name);
    await attach(info, o);
    expect(o.verdict.class, o.verdict.detail).toBe('recovered');
  });
  test(aiTitles.noDouble(name), async ({}, info) => {
    applyExpectedFailure(info, test.fail);
    const o = await outcomeOf(name);
    await attach(info, o);
    const [a, b] = o.final as [Snap, Snap];
    const copies = Object.values(o.sent).reduce((n, x) => n + x.copies, 0);
    const aiSeat = o.ai!.aiSeat;
    const aiMoves = aiPlies(a.history, aiSeat);
    info.annotations.push({ type: 'outcome', description: `${o.played} moves of the players and ${aiMoves} of the AI, histories ${a.history.length} and ${b.history.length}, ${copies} copies sent` });
    expect(a.history.length, 'the game was not cut short').toBeGreaterThanOrEqual(o.targetPlies);
    if (fault.layer === 'page') expect(copies, 'the fault sent copies of game messages').toBeGreaterThanOrEqual(3);
    expect(a.history, 'both histories are equal').toEqual(b.history);
    // every move that a person played, and every move that the AI made, is in the history once; the AI plays the plies that are its seat modulo three
    expect(a.history.length, `the histories hold the ${o.played} moves of the two players and the ${aiMoves} of the AI`).toBe(o.played + aiMoves);
    // the seats, as each side shows them, and the level of every move: ai for the AI seat, none for the people (the harness page asks for no help)
    const levelsOf = (s: Snap): number[] => ((s.view.game as { levels?: number[] }).levels ?? []).slice();
    const want = a.history.map((_, ply) => (ply % 3 === aiSeat ? 2 : 0));
    expect(levelsOf(a), 'levels as the host shows them').toEqual(want);
    expect(levelsOf(b), 'levels as the guest shows them').toEqual(want);
    const whoOf = (s: Snap): string[] => ((s.view.game as { seats?: { who: string }[] }).seats ?? []).map((x) => x.who);
    expect(whoOf(a), 'seats as the host shows them').toEqual(['local', 'contact', 'ai']);
    expect(whoOf(b), 'seats as the guest shows them').toEqual(['contact', 'local', 'ai']);
    // only the host's app computes the AI's moves (spec, "Part C: the AI seat")
    expect(o.aiStats.b, 'the guest never asked for an AI move').toEqual({ asked: 0, answered: 0 });
    expect(o.aiStats.a!.answered, 'the host\'s AI answered for every AI ply of the history').toBeGreaterThanOrEqual(aiMoves);
  });
  if (AI_REBUILD_FAULTS.includes(name)) {
    test(aiTitles.rebuild(name), async ({}, info) => {
      applyExpectedFailure(info, test.fail);
      const o = await outcomeOf(name);
      await attach(info, o);
      expect(o.facts.leftPlaying, 'the game did not react to the click').toMatch(/^yes/);
    });
  }
}
