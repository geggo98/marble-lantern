/**
 * The scenarios of a game of three people (`three-player.spec.ts`): three browsers, player a hosting on seat 0, the lead guest on seat 1 and the other guest on seat 2, each browser in its
 * own container and network, a mesh of three sessions over the `ws` relay of the signalling service. This file holds the faults that only a game of three people has, and the table of
 * scenarios; the wire faults of the game of two (lib/faults.ts) run here unchanged.
 *
 * Origin: step 3 of docs/plans/2026-12-14-online-help-and-three-players.spec.md: "Phases and the view for three", "A player drops" (the others play until the dropped player's seat is on
 * turn, then wait; no AI takes over; any player ends the game with "End game"), "Glare on the guest link" (P4 keeps the session of the smaller fingerprint), "Rebuild connection",
 * "Merge with two peers", Limits (equivocation is an accepted residual risk; the two honest boards differ until those two sides compare histories) and the criteria 29, 31 and 33 (MT2, MT3).
 * Every expected value in three-player.spec.ts comes from those texts and from the controller's own counts, never from the code under test.
 * Rationale: a game of three people has three links, so a fault can hit one link, one player or the whole mesh, and a player can come back after its container was stopped.
 * Limits: the modified builds are a harness page that sends what an honest build would not (harness/game.ts); a real modified build could do more. All three players use the persistent browser of
 * player-main.mjs, whose profile survives `docker stop`.
 */
import { clickRebuild, faultByName, type Fault, type FaultContext } from './faults.ts';
import type { PlayerId } from './clients.ts';
import type { MeshOptions, Rig, Snap, View } from './rig.ts';
import { sleep, stateText, until } from './rig.ts';

/** The names that `run.zsh three NAME...` accepts; run.zsh reads this line, so keep it on one line. */
export const MESH_SCENARIO_NAMES = ['lossy-5', 'jitter-300', 'duplicate-20', 'blackhole-10s+rebuild', 'link-blackhole-10s+rebuild', 'flap', 'killed-and-restarted', 'glare-lead-smaller', 'glare-lead-larger', 'equivocation', 'equivocation-play-on', 'reorder', 'dup-20', 'blackhole-10s', 'reset-signal', 'halfopen', 'asym', 'blackhole-10s+unconfirmed+rebuild'] as const;
export type MeshScenarioName = (typeof MESH_SCENARIO_NAMES)[number];

const MIN_PLIES = 6;

export interface MeshScenario {
  name: MeshScenarioName;
  /** One line: what happens and which real case it stands for. */
  meaning: string;
  fault: Fault | null;
  options: MeshOptions & { targetPlies?: number; recoverMs?: number };
  /** The scenario clicks "Rebuild connection" and has the test `the click replaces the session at once`. */
  rebuild?: boolean;
}

const histories = async (ctx: FaultContext): Promise<Record<string, number[]>> =>
  Object.fromEntries(await Promise.all(ctx.players.filter((p) => ctx.pages[p] !== undefined).map(async (p) => [p, await ctx.pages[p]!.history()] as const)));
const sameHistory = (x: number[], y: number[]): boolean => x.length === y.length && x.every((m, i) => m === y[i]);
const viewsText = async (ctx: FaultContext, ids: PlayerId[]): Promise<Record<string, string>> =>
  Object.fromEntries(await Promise.all(ids.map(async (p) => [p, stateText((await ctx.pages[p]!.view()) as View)] as const)));

/** One link of the mesh in the middlebox case: A's page silences its link to C in both directions, with no close and no error. */
const LINK_BLACKHOLE: Fault = {
  name: 'link-blackhole-10s+rebuild',
  meaning:
    'The page of player a silences its link to player c in both directions for 10 s (nothing leaves, nothing arrives, no close): one link of the mesh in the middlebox case; the links a-b and b-c stay clean. ' +
    '1 s into it a clicks "Rebuild connection" for that link (R13, "Rebuild connection" with `contactId`). Fact `leftPlaying`: whether the game left `playing` within 5 s of the click.',
  layer: 'page',
  windowMs: 10_000,
  async start(ctx) {
    const link = ctx.contactOf('a', 'c')!;
    await ctx.pages.a!.muteLink(link, true);
    ctx.log('a: link to c silenced at the page (both directions)');
    await sleep(1_000);
    await clickRebuild({ ...ctx, victim: 'a' }, link);
  },
  async stop(ctx) {
    const link = ctx.contactOf('a', 'c')!;
    ctx.facts.dropped = JSON.stringify(await ctx.pages.a!.dropStats());
    await ctx.pages.a!.muteLink(link, false);
    ctx.log(`a: link to c open again; the page dropped ${ctx.facts.dropped}`);
  },
};

/**
 * A player is killed and restarted: the container of player c is stopped (`docker stop`) after 6 plies and started again after the window; its browser keeps its profile. The spec says what has to
 * happen: the other two play until the seat of c is on turn and then wait (`waiting-for-opponent`), no AI takes over, and after "Go online" and "Resume" all three histories are equal (criterion 29, MT2).
 * The facts hold what each side showed, so that the test can compare it with that text.
 */
const KILL_RESTART: Fault = {
  name: 'killed-and-restarted',
  meaning:
    'The container of player c is stopped after 6 plies (docker stop) and started again after 30 s, the browser with its stored profile. Spec, "A player drops": the other two play until the seat of c is on turn, ' +
    'then wait; no AI takes over; after "Go online" and "Resume" the three histories are equal. The scenario then ends the game by hand and continues with the AI on the seat of c.',
  layer: 'docker',
  proves: 'kill-restart',
  windowMs: 30_000,
  async start(ctx) {
    const t0 = Date.now();
    while ((await ctx.pages.a!.history()).length < MIN_PLIES) {
      if (Date.now() - t0 > 60_000) throw new Error(`killed-and-restarted: fewer than ${MIN_PLIES} plies after 60 s`);
      await sleep(250);
    }
    ctx.facts.pliesAtKill = String((await ctx.pages.a!.history()).length);
    await ctx.kill('c');
  },
  async stop(ctx) {
    // by now the two others have played on; they stop where the seat of c is on turn
    const h = await histories({ ...ctx, players: ['a', 'b'] });
    ctx.facts.othersAfterKill = JSON.stringify({ plies: { a: h.a!.length, b: h.b!.length }, equal: sameHistory(h.a!, h.b!), states: await viewsText(ctx, ['a', 'b']) });
    ctx.log(`a and b before the restart of c: ${ctx.facts.othersAfterKill}`);
    await ctx.restart('c');
    const c = ctx.pages.c!;
    ctx.facts.restartedGames = JSON.stringify(await c.listGames());
    ctx.facts.restartedView = stateText((await c.view()) as View);
    ctx.log(`c after the restart: games ${ctx.facts.restartedGames}, view ${ctx.facts.restartedView}`);
    // "Resume" as the app shell offers it: for a stored game that is `running` and not loaded
    const stored = (JSON.parse(ctx.facts.restartedGames) as { id: string; status: string }[]).filter((x) => x.status === 'running');
    if (stored.length === 0) ctx.facts.resume = 'no stored game of c to resume';
    else {
      try {
        await c.resume(stored[0]!.id);
        ctx.facts.resume = `resume() of ${stored[0]!.id.slice(0, 8)} resolved`;
      } catch (e) {
        ctx.facts.resume = `resume() rejected: ${String(e).slice(0, 160)}`;
      }
    }
    ctx.log(`resume: ${ctx.facts.resume}`);
  },
};

/**
 * Equivocation by a modified guest (spec, "Merge with two peers", Limits): player b, on seat 1 and on turn, plays its first legal move and sends it to a, and sends its second legal move for the
 * same ply to c. Then nobody moves (the controller holds all three) for 6 s, and the honest sides show whatever they show. Then a clicks "Rebuild connection" for its link to c: the SYNC of the
 * new session compares the two honest histories, which the spec says ends the game with `conflict`.
 */
const equivocation = (playOn: boolean): Fault => ({
  name: playOn ? 'equivocation-play-on' : 'equivocation',
  meaning: playOn ? 'Like `equivocation`, but after the forged ply the three players keep playing for 12 s before a compares its history with c: whatever the honest sides then do with the diverged boards is recorded, not assumed. ' +
  'The spec says only that the honest boards differ until the two sides compare histories; it does not say what a later honest move does on a board that the mover does not share with the receiver. ' :
    'The modified guest b sends move 1 of ply L to a and move 2 of the same ply to c (both pass every row of the MOVE table). Nobody moves for 6 s. Then a rebuilds its link to c, and the new SYNC compares the two honest histories. ' +
    'Spec: the honest boards differ without a desync until those two sides compare histories; that merge ends the game with `conflict`. Accepted as a residual risk (finding F1, open question 16).',
  layer: 'page',
  proves: 'equivocation',
  windowMs: 15_000,
  async start(ctx) {
    const t0 = Date.now();
    const [a, b, c] = [ctx.pages.a!, ctx.pages.b!, ctx.pages.c!];
    while ((await a.history()).length < MIN_PLIES) {
      if (Date.now() - t0 > 60_000) throw new Error(`equivocation: fewer than ${MIN_PLIES} plies after 60 s`);
      await sleep(250);
    }
    await b.hold(true); // b plays nothing of its own: a and c play until the seat of b is on turn
    let quietSince = 0;
    for (;;) {
      const v = (await b.view()) as View & { game: { turn?: string } | null };
      const hs = Object.values(await histories(ctx));
      const equal = hs.every((x) => sameHistory(x, hs[0]!));
      if (v.game?.phase === 'playing' && v.game.turn === 'local' && equal && hs[0]!.length % 3 === 1) {
        if (quietSince === 0) quietSince = Date.now();
        if (Date.now() - quietSince >= 1_500) break; // equal for 1.5 s on b's turn: every earlier move is confirmed
      } else quietSince = 0;
      if (Date.now() - t0 > 60_000) throw new Error('equivocation: b was not on turn with equal histories within 60 s');
      await sleep(250);
    }
    await Promise.all([a.hold(true), c.hold(true)]); // from here on nobody moves but the forger, once
    const forged = await b.equivocate(ctx.contactOf('b', 'c')!);
    if (forged === null) throw new Error('equivocation: b could not play its two moves');
    ctx.facts.forgedPly = String(forged.ply);
    ctx.facts.moveToA = String(forged.genuine);
    ctx.facts.moveToC = String(forged.forged);
    ctx.log(`b: ply ${forged.ply}: move ${forged.genuine} to a (and to nobody else), move ${forged.forged} to c`);
    await sleep(6_000);
    if (playOn) {
      // the honest players move on from their own boards; the controller plays for all three until the window of 12 s is over or a game is over
      for (const p of ctx.players) await ctx.pages[p]!.hold(false);
      const until12 = Date.now() + 12_000;
      const anyOver = async (): Promise<boolean> => (await Promise.all(ctx.players.map(async (p) => ((await ctx.pages[p]!.view()) as View).game?.phase === 'over'))).some(Boolean);
      // the runner's own driver stopped when the window of the fault ended, long before this point, so this loop plays: each player its first legal move when it is on turn
      const plays: string[] = [];
      while (Date.now() < until12 && !(await anyOver())) {
        for (const p of ctx.players) {
          try {
            const m = await ctx.pages[p]!.playOne();
            if (m !== null) plays.push(`${p}:${m}`);
          } catch (e) {
            plays.push(`${p}:rejected ${String(e).slice(0, 100)}`);
          }
        }
        await sleep(300);
      }
      ctx.facts.playedOn = plays.join(' ');
      const h3 = await histories(ctx);
      ctx.facts.afterPlayOn = JSON.stringify({ plies: { a: h3.a!.length, b: h3.b!.length, c: h3.c!.length }, equalAB: sameHistory(h3.a!, h3.b!), equalAC: sameHistory(h3.a!, h3.c!), states: await viewsText(ctx, ['a', 'b', 'c']) });
      ctx.log(`after 12 s of play on the diverged boards: ${ctx.facts.afterPlayOn}`);
      for (const p of ctx.players) await ctx.pages[p]!.hold(true); // from here on nobody moves: the compare below is about the histories as they stand
    }
    const h = await histories(ctx);
    const at = (x: number[]): number | null => x[forged.ply] ?? null;
    ctx.facts.afterEquivocation = JSON.stringify({ moveAtForgedPly: { a: at(h.a!), b: at(h.b!), c: at(h.c!) }, plies: { a: h.a!.length, b: h.b!.length, c: h.c!.length }, states: await viewsText(ctx, ['a', 'b', 'c']) });
    ctx.log(`after the equivocation: ${ctx.facts.afterEquivocation}`);
    // the compare: a new session between the two honest sides
    const clickAt = await a.now();
    await a.rebuild(ctx.contactOf('a', 'c')!);
    ctx.log('a: clicked "Rebuild connection" for the link to c');
    const t1 = Date.now();
    await until('a game shows over after the compare', 90_000, async () => (await Promise.all(['a', 'b', 'c'].map(async (p) => ((await ctx.pages[p as PlayerId]!.view()) as View).game?.phase))).some((x) => x === 'over'), 500).catch(() => undefined);
    ctx.facts.compareTookMs = String(Date.now() - t1);
    await sleep(3_000); // the END of the first side to learn it reaches the others
    const h2 = await histories(ctx);
    ctx.facts.afterCompare = JSON.stringify({ plies: { a: h2.a!.length, b: h2.b!.length, c: h2.c!.length }, states: await viewsText(ctx, ['a', 'b', 'c']), clickAt });
    const overs = await Promise.all(['a', 'b', 'c'].map(async (p) => [p, ((await ctx.pages[p as PlayerId]!.view()) as View).game] as const));
    ctx.facts.overDetails = JSON.stringify(Object.fromEntries(overs.map(([p, g]) => [p, g === null ? null : { phase: g.phase, reason: g.reason ?? null, detail: g.detail ?? null, commonPly: g.commonPly ?? null, cause: g.cause ?? null }])));
    ctx.log(`after the compare (${ctx.facts.compareTookMs} ms): ${ctx.facts.afterCompare}`);
  },
  async stop(ctx) {
    for (const p of ctx.players) await ctx.pages[p]!.hold(false);
  },
});
const EQUIVOCATION = equivocation(false);
const EQUIVOCATION_PLAY_ON = equivocation(true);

/** The guests of a glare scenario: the lead guest (seat 1) is the one whose fingerprint is smaller (`lead-smaller`) or larger. Fingerprints compare as bytes, as P4 does. */
const glareGuests = (rig: Rig, lead: 'smaller' | 'larger'): [PlayerId, PlayerId] => {
  const [x, y] = [rig.players.find((p) => p.id === 'b')!, rig.players.find((p) => p.id === 'c')!];
  const xSmaller = Buffer.compare(Buffer.from(x.fp!, 'base64url'), Buffer.from(y.fp!, 'base64url')) < 0;
  return xSmaller === (lead === 'smaller') ? ['b', 'c'] : ['c', 'b'];
};

/**
 * After the kill: the two others end the game by hand ("End game" is a leave) and continue from the position with the AI on the seat of c: a new challenge with the start position
 * (spec, R14: "re-seat the co-player or AI and continue from the position"; the dialog "Continue this game?").
 */
async function continueWithAi(rig: Rig, note: (m: string) => void, facts: Record<string, string>, final: Snap[]): Promise<void> {
  const [a, b] = [rig.players.find((p) => p.id === 'a')!, rig.players.find((p) => p.id === 'b')!];
  const base = final.find((s) => s.player === 'a')!.history;
  facts.positionPlies = String(base.length);
  await a.g!.leave();
  note(`a ended the game by hand (End game) at ${base.length} plies`);
  await until('b sees the game over', 60_000, async () => ((await b.g!.view()) as View).game?.phase === 'over');
  facts.bAfterLeave = stateText((await b.g!.view()) as View);
  note(`b after a's leave: ${facts.bAfterLeave}`);
  const sent = await a.g!.challengeSeats(['me', a.contacts.b!, 'ai'], base);
  facts.challengeWithAi = String(sent);
  note(`a challenges b with the AI on seat 2 from the position of ${base.length} plies: ${sent}`);
  if (sent !== 'sent') return;
  await until('b sees the challenge', 60_000, async () => ((await b.g!.view()) as View).incoming.length > 0);
  await b.g!.answer(b.contacts.a!, true);
  await until('a and b play the new game', 150_000, async () => (await Promise.all([a, b].map(async (p) => ((await p.g!.view()) as View).game?.phase))).every((x) => x === 'playing'));
  const target = base.length + 6;
  const end = Date.now() + 90_000;
  for (;;) {
    for (const p of [a, b]) await p.g!.playOne().catch(() => null);
    const hs = await Promise.all([a, b].map((p) => p.g!.history()));
    if (hs.every((h) => h.length >= target) && sameHistory(hs[0]!, hs[1]!)) break;
    if (Date.now() > end) {
      note(`the game with the AI did not reach ${target} plies in 90 s (plies ${hs.map((h) => h.length).join('/')})`);
      break;
    }
    await sleep(300);
  }
  // nobody plays any more; wait until the histories stop changing (the AI's last move and the last ACK are in flight) and are equal
  await until('the histories of a and b settle', 30_000, async () => {
    const h1 = await Promise.all([a, b].map((p) => p.g!.history()));
    await sleep(1_500);
    const h2 = await Promise.all([a, b].map((p) => p.g!.history()));
    return h1.every((h, i) => sameHistory(h, h2[i]!)) && sameHistory(h2[0]!, h2[1]!);
  }, 100).catch(() => note('the histories of a and b did not settle within 30 s'));
  const [va, vb] = [(await a.g!.view()) as View & { game: { seats?: { who: string }[]; levels?: number[]; startPly?: number } | null }, (await b.g!.view()) as View & { game: { seats?: { who: string }[]; levels?: number[]; startPly?: number } | null }];
  const [ha, hb] = await Promise.all([a.g!.history(), b.g!.history()]);
  facts.aiGame = JSON.stringify({
    plies: { a: ha.length, b: hb.length }, equal: sameHistory(ha, hb), startsWithPosition: sameHistory(ha.slice(0, base.length), base),
    seats: { a: va.game?.seats?.map((x) => x.who), b: vb.game?.seats?.map((x) => x.who) }, levels: { a: va.game?.levels, b: vb.game?.levels }, startPly: { a: va.game?.startPly, b: vb.game?.startPly },
    states: { a: stateText(va), b: stateText(vb) },
  });
  note(`the game with the AI: ${facts.aiGame}`);
}

const wire = (name: string, extra: Partial<MeshScenario['options']> = {}, meaning?: string): MeshScenario => ({
  name: name as MeshScenarioName,
  meaning: meaning ?? faultByName(name).meaning,
  fault: faultByName(name),
  options: extra,
});

/** The scenarios, by name. Faults of the wire (lib/faults.ts) run with the victim named here; netem faults hit every link of the victim, as they do in a game of two. */
export function meshScenario(name: MeshScenarioName): MeshScenario {
  switch (name) {
    case 'lossy-5':
    case 'jitter-300':
    case 'duplicate-20':
    case 'reorder':
    case 'dup-20':
      return wire(name); // every player has the fault
    case 'blackhole-10s+rebuild':
      return { ...wire(name, { victim: 'c' }), rebuild: true };
    case 'blackhole-10s+unconfirmed+rebuild':
      return { ...wire(name, { victim: 'a' }), rebuild: true };
    case 'blackhole-10s':
    case 'asym':
      return wire(name, { victim: 'c' });
    case 'flap':
    case 'reset-signal':
    case 'halfopen':
      return wire(name, { victim: 'b' }); // the lead guest: it starts the guest link again by itself
    case 'link-blackhole-10s+rebuild':
      return { name, meaning: LINK_BLACKHOLE.meaning, fault: LINK_BLACKHOLE, options: { victim: 'a' }, rebuild: true };
    case 'killed-and-restarted':
      // after "Resume" the links come back by RETRY and by the automatic attempts: a RETRY that arrives while the lead guest's own attempt for C runs starts none (spec, "Retries without double
      // processing"), so that link waits for the end of that attempt (15,000 ms) and the next automatic one (the lead guest makes one per 30,000 ms): measured 2026-12-15, 24 s in one run and
      // more than 30 s in the next. 60,000 ms covers that wait with a margin.
      return { name, meaning: KILL_RESTART.meaning, fault: KILL_RESTART, options: { victim: 'c', recoverMs: 60_000, epilogue: continueWithAi } };
    case 'equivocation':
      return { name, meaning: EQUIVOCATION.meaning, fault: EQUIVOCATION, options: { victim: 'b', recoverMs: 30_000 } };
    case 'equivocation-play-on':
      return { name, meaning: EQUIVOCATION_PLAY_ON.meaning, fault: EQUIVOCATION_PLAY_ON, options: { victim: 'b', recoverMs: 30_000 } };
    case 'glare-lead-smaller':
    case 'glare-lead-larger': {
      const lead = name === 'glare-lead-smaller' ? 'smaller' : 'larger';
      return {
        name,
        meaning:
          `No fault on the wire: the guest on seat 2 is a modified build that connects to the lead guest at once, on a session ID of its own, when it honours the lead guest's START, so that both guests call connect (spec, "Glare on the guest link"). ` +
          `The lead guest's fingerprint is the ${lead} of the two, so P4 keeps ${lead === 'smaller' ? "the lead guest's" : "the modified guest's"} session.`,
        fault: null,
        options: {
          // the game may not start: wait for the 300,000 ms of the start deadline (spec, "Invitation with two guests", rule 9) and a little more, and report what the sides show
          startMs: 330_000,
          tolerateNoStart: true,
          guests: (rig) => glareGuests(rig, lead),
          setup: async (rig, note) => {
            const [first, other] = glareGuests(rig, lead);
            const modified = rig.players.find((p) => p.id === other)!;
            await modified.g!.setGlare(modified.contacts[first]!);
            note(`${other}: modified build, connects to the lead guest as well`);
          },
        },
      };
    }
  }
}

// the test titles; expected-failures.json names them, and scenarios.spec.ts checks that each name exists
export const meshTitles = {
  noSilent: (n: string): string => `${n}, three people: no silent divergence`,
  recovers: (n: string): string => `${n}, three people: recovers and plays on`,
  noDouble: (n: string): string => `${n}, three people: no double processing, every seat shows the right players`,
  rebuild: (n: string): string => `${n}, three people: the click replaces the session at once`,
  killPause: 'killed-and-restarted, three people: the other two play until the seat of the dead player is on turn, then wait, and no AI takes over',
  killResume: 'killed-and-restarted, three people: after Go online and Resume all three histories are equal',
  killAi: 'killed-and-restarted, three people: the other two continue from the position with the AI on the dead player\'s seat',
  glareOneSession: (n: string): string => `${n}, three people: the guest link is up and the game plays on over it`,
  equivocationSilent: 'equivocation, three people: both MOVEs pass, and the two honest boards differ without a desync',
  equivocationCompare: 'equivocation, three people: the compare of the two honest sides ends the game with conflict on all three',
  playOnEnds: 'equivocation-play-on, three people: after play on diverged boards the game ends with desync on all three sides',
};
/** The scenarios that have the standard tests (no silent divergence, recovers, no double processing). */
export const STANDARD_MESH = (n: MeshScenarioName): boolean => n !== 'killed-and-restarted' && !n.startsWith('equivocation');
/** Every title of the spec, for the check that expected-failures.json names only existing tests. */
export function allMeshTitles(): string[] {
  const out: string[] = [];
  for (const n of MESH_SCENARIO_NAMES) {
    if (n === 'killed-and-restarted') out.push(meshTitles.killPause, meshTitles.killResume, meshTitles.killAi);
    else if (n === 'equivocation') out.push(meshTitles.equivocationSilent, meshTitles.equivocationCompare);
    else if (n === 'equivocation-play-on') out.push(meshTitles.playOnEnds);
    else {
      out.push(meshTitles.noSilent(n), meshTitles.recovers(n), meshTitles.noDouble(n));
      if (meshScenario(n).rebuild) out.push(meshTitles.rebuild(n));
      if (n.startsWith('glare-')) out.push(meshTitles.glareOneSession(n));
    }
  }
  return out;
}
