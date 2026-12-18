/**
 * The scenario `undo-then-restart` (lib/undo.ts): player a hosts a game of two on seat 0, plays plies 0 and 2; player b plays ply 1. Then a takes back its last move (R15): a's app ends the
 * game with END `undone`, b sees the warning, and b starts a new game from the original position (all three plies), which a accepts. Both play on until their histories are equal.
 *
 * Oracle: Part G of docs/plans/2026-12-14-online-help-and-three-players.spec.md. The move at ply i belongs to seat i mod 2, so a's last own move is ply 2 and the position after the take-back has 2 plies;
 * the original position is the whole history of b, 3 plies; the old records stay `over` with their reasons (`undone` on a, `opponent-undid` on b); the new game is one more record per side, a game of
 * kind `continued` with startPly 3. The plies come from the controller's own count, never from the code under test.
 */
import { expect, test, type TestInfo } from '@playwright/test';
import { Toxi } from './lib/clients.ts';
import { undoTitle } from './lib/undo.ts';
import { connectPlayer, freshPage, pair, resetFaults, sleep, until, type Player, type Rig, type View } from './lib/rig.ts';

const runId = process.env.FI_RUN_ID ?? 'local';
let rig: Rig;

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

type Game = { phase: string; reason?: string; by?: number | null; undoPly?: number | null; commonPly?: number | null; startPly?: number; kind?: string } | null;
const gameOf = async (p: Player): Promise<Game> => ((await p.g!.view()) as View).game as Game;

test(undoTitle, async ({}, info: TestInfo) => {
  const [pa, pb] = rig.players as [Player, Player];
  const timeline: string[] = [];
  const t0 = Date.now();
  const note = (m: string): void => void timeline.push(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${m}`);
  try {
    await Promise.all(rig.players.map((p) => freshPage(p)));
    // the leftovers of an earlier scenario: a game that is still saved as running would block the challenge
    for (const p of rig.players) for (const r of await p.g!.listGames()) if (r.status === 'running') await p.g!.leave(r.id).catch(() => undefined);
    await until('A can challenge B (it is online)', 90_000, async () => (await pa.g!.challenge(pa.contactId!, 0)) === 'sent', 2_000);
    await until('B sees the challenge', 60_000, async () => ((await pb.g!.view()) as View).incoming.length > 0);
    await pb.g!.answer(pb.contactId!, true);
    await until('both sides play', 150_000, async () => (await Promise.all(rig.players.map(async (p) => (await gameOf(p))?.phase))).every((x) => x === 'playing'));
    note('both sides playing');

    // plies 0 and 2 are a's, ply 1 is b's (the seat of a ply is the ply modulo two); each side plays when its seat is on turn, and the next ply starts when both agree on the last
    const played: number[] = [];
    for (let ply = 0; ply < 3; ply++) {
      const mover = ply % 2 === 0 ? pa : pb;
      await until(`the ply ${ply} is played by ${mover.id}`, 60_000, async () => (await mover.g!.playOne()) !== null);
      await until(`both sides hold ${ply + 1} plies`, 60_000, async () => (await Promise.all(rig.players.map((p) => p.g!.history()))).every((h) => h.length === ply + 1));
    }
    const original = await pa.g!.history();
    played.push(...original);
    expect(original, 'both sides hold the same three plies').toEqual(await pb.g!.history());
    note(`three plies played: ${original.length}`);

    const gamesBefore = { a: await pa.g!.listGames(), b: await pb.g!.listGames() };

    // ---- a takes back its last move (ply 2): the position after the take-back has 2 plies
    expect(await pa.g!.undo(), 'a may take back: it has moved at ply 2').toBe('ended');
    note('a took back its last move');
    await until('b shows the warning', 60_000, async () => (await gameOf(pb))?.phase === 'over');
    const [ga, gb] = [await gameOf(pa), await gameOf(pb)];
    expect(ga, 'a: the own card').toMatchObject({ phase: 'over', reason: 'undone', by: 0, undoPly: 2, commonPly: null });
    expect(gb, 'b: the warning').toMatchObject({ phase: 'over', reason: 'opponent-undid', by: 0, undoPly: 2, commonPly: null });
    expect(await pa.g!.history(), 'the board of a shows the position after the take-back').toEqual(original.slice(0, 2));
    expect(await pb.g!.history(), 'the board of b keeps what it had').toEqual(original);
    const [offerA, offerB] = [await pa.g!.offers(), await pb.g!.offers()];
    expect(offerA.common, 'a: the position after the take-back').toMatchObject({ ply: 2, start: original.slice(0, 2) });
    expect(offerA.mine, 'a: the original position').toMatchObject({ ply: 3, start: original });
    expect(offerB.common, 'b: the position after the take-back').toMatchObject({ ply: 2, start: original.slice(0, 2) });
    expect(offerB.mine, 'b: the original position').toMatchObject({ ply: 3, start: original });

    // ---- b starts a new game from the original position; a accepts; both play on to equal histories
    const restart = await pb.g!.restart('mine');
    note(`b challenges from the original position: ${restart.result}`);
    expect(restart.result, 'the challenge from the original position').toBe('sent');
    await until('a sees the challenge', 60_000, async () => ((await pa.g!.view()) as View).incoming.length > 0);
    await pa.g!.answer(pa.contactId!, true);
    await until('both sides play the new game', 150_000, async () => (await Promise.all(rig.players.map(async (p) => (await gameOf(p))?.phase))).every((x) => x === 'playing'));
    const target = 3 + 4;
    const end = Date.now() + 90_000;
    let hs: number[][] = [];
    for (;;) {
      await Promise.all(rig.players.map((p) => p.g!.playOne().catch(() => null)));
      hs = await Promise.all(rig.players.map((p) => p.g!.history()));
      if (hs.every((h) => h.length >= target) && hs[0]!.length === hs[1]!.length && hs[0]!.every((m, i) => m === hs[1]![i])) break;
      if (Date.now() > end) break;
      await sleep(300);
    }
    await sleep(1_000);
    hs = await Promise.all(rig.players.map((p) => p.g!.history()));
    note(`new game: histories of ${hs.map((h) => h.length).join(' and ')} plies`);
    expect(hs[0], 'both sides of the new game hold equal histories').toEqual(hs[1]);
    expect(hs[0]!.length, 'the new game played on from the original position').toBeGreaterThanOrEqual(target);
    expect(hs[0]!.slice(0, 3), 'the new game starts with the original position').toEqual(original);
    const [na, nb] = [await gameOf(pa), await gameOf(pb)];
    expect(na, 'a sees a continued game that starts at ply 3').toMatchObject({ kind: 'continued', startPly: 3 });
    expect(nb, 'b sees a continued game that starts at ply 3').toMatchObject({ kind: 'continued', startPly: 3 });

    // ---- the old records stay as they ended; the new game is one more record on each side
    const gamesAfter = { a: await pa.g!.listGames(), b: await pb.g!.listGames() };
    for (const [p, reason] of [[pa, 'undone'], [pb, 'opponent-undid']] as const) {
      const before = gamesBefore[p.id as 'a' | 'b'];
      const after = gamesAfter[p.id as 'a' | 'b'];
      const old = after.filter((g) => g.end === reason);
      expect(old.length, `${p.id}: the old game is stored with the end reason ${reason}`).toBe(1);
      expect(before.find((g) => g.id === old[0]!.id), `${p.id}: the old game was the running one`).toMatchObject({ status: 'running' });
      expect(after.length, `${p.id}: the new game is one more record`).toBe(before.length + 1);
    }
  } finally {
    await info.attach('undo-then-restart-timeline', { body: timeline.join('\n'), contentType: 'text/plain' });
  }
});
