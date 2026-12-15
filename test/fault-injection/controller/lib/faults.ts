/**
 * The library of named faults. A fault has a name, a one-line meaning, the layer that causes it, a window (how long it stays on) and `start` and `stop`.
 * The scenario runner (rig.ts) starts it, keeps playing for `windowMs`, then stops it and watches the recovery.
 *
 * Layers: `netem` changes the interface of a player (loss, delay, duplicates, reordering, corruption) with `tc netem`, per direction;
 * `toxiproxy` changes the TCP connection between a player and the signalling service (resets, silence in one direction, closed connections).
 * Both leave the control network of the controller alone. How to add a fault: README.md, "Add a scenario".
 */
import { Netem, Toxi, type PlayerId } from './clients.ts';
import type { Remote } from './rig.ts';

export interface FaultContext {
  toxi: Toxi;
  netem: Partial<Record<PlayerId, Netem>>;
  /** The players that take part in the game. */
  players: PlayerId[];
  /** The player whose link a one-sided fault hits (the host of the challenge). */
  victim: PlayerId;
  /** The harness page of each player (`window.G`), for faults that act on the page and not on the wire. */
  pages: Partial<Record<PlayerId, Remote>>;
  /** The contact ID that player `of` holds for player `peer`, or null (a game of three people: the pairing made all three pairs). */
  contactOf(of: PlayerId, peer: PlayerId): string | null;
  /** `docker stop` of a player's container (and its netem sidecar), through lib/docker.ts: the controller plays no more for that player until `restart`. */
  kill(id: PlayerId): Promise<void>;
  /** `docker start` of that container and a fresh page of its persistent browser, online again with the stored profile. */
  restart(id: PlayerId): Promise<void>;
  /** What a fault measured while it ran, by name; the test reads it afterwards. */
  facts: Record<string, string>;
  log(line: string): void;
}

export interface Fault {
  name: string;
  /** What the fault does on the wire and which real-world case it stands for. */
  meaning: string;
  layer: 'netem' | 'toxiproxy' | 'page' | 'docker';
  /**
   * What the scenario has to show beyond the two standard tests ("no silent divergence", "recovers and plays on"):
   * `no-double-processing`  both histories are equal and their length equals the number of moves the players played, and the fault really sent copies;
   * `desync-restart`       the game ends with `desync` on both sides, and a new game starts from the common position and plays on. The two standard tests do
   *                        not apply to such a fault (a desynced game does not recover), so only its own test runs.
   * `ai-forgery`           like `desync-restart` in a game of three with the AI seat; the new game seats the AI where the guest sat and the guest where the AI sat.
   * `kill-restart`         a game of three people: one player's container is stopped and started; what the others show, what the restarted player shows, and the game with the AI afterwards.
   * `equivocation`         a game of three people: a modified guest sends two different moves of one ply to its two co-players (spec, residual risk F1).
   */
  proves?: 'no-double-processing' | 'desync-restart' | 'ai-forgery' | 'kill-restart' | 'equivocation';
  /** How long the fault stays on while the players keep playing. */
  windowMs: number;
  start(ctx: FaultContext): Promise<void>;
  stop(ctx: FaultContext): Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const netemOnAll = (name: string, profile: string, meaning: string, windowMs = 30_000): Fault => ({
  name,
  meaning,
  layer: 'netem',
  windowMs,
  async start(ctx) {
    for (const p of ctx.players) ctx.log(`${p}: ${await ctx.netem[p]!.apply(profile)}`);
  },
  async stop(ctx) {
    for (const p of ctx.players) ctx.log(`${p}: ${await ctx.netem[p]!.clear()}`);
  },
});

/** `forced-desync` forges its move once this many plies stand on both sides. */
const MIN_PLIES_BEFORE_FORGERY = 6;

/** The flapping loop of `flap`, one per started fault. */
let flapping: { stop: () => Promise<void> } | null = null;

export const FAULTS: Fault[] = [
  netemOnAll('lossy-5', 'lossy-5', 'Each player drops 5 % of its packets in each direction (a poor mobile link). TCP retransmits; the game sees delay, not loss.'),
  netemOnAll('jitter-300', 'jitter-300', 'Each packet is delayed 300 ms plus or minus 300 ms, normally distributed, in each direction. Packets overtake each other; TCP hides that, and the game sees uneven delay.'),
  netemOnAll('dup-20', 'dup-20', 'Each packet is sent twice with a probability of 20 % in each direction (a faulty middlebox). TCP drops the copies.'),
  netemOnAll('reorder', 'reorder', 'Packets get 50 ms delay and 25 % of them overtake the others in each direction (multipath routing). TCP restores the order.'),
  {
    name: 'blackhole-10s',
    meaning:
      'All traffic of one player is dropped silently in both directions for 10 s (the middlebox case: no reset, no error; neither side knows what arrived). ' +
      'After the window the TCP connection may live on or the client rebuilds it.',
    layer: 'netem',
    windowMs: 10_000,
    async start(ctx) {
      ctx.log(`${ctx.victim}: ${await ctx.netem[ctx.victim]!.apply('blackhole')}`);
    },
    async stop(ctx) {
      ctx.log(`${ctx.victim}: ${await ctx.netem[ctx.victim]!.clear()}`);
    },
  },
  {
    name: 'reset-signal',
    meaning: 'The TCP connection between one player and the signalling service is reset (RST) once, in both directions: the middlebox or the server drops the connection loudly.',
    layer: 'toxiproxy',
    windowMs: 2_000,
    async start(ctx) {
      for (const stream of ['upstream', 'downstream'] as const) await ctx.toxi.addToxic(ctx.victim, { name: `rst-${stream}`, type: 'reset_peer', stream, attributes: { timeout: 0 } });
    },
    async stop(ctx) {
      for (const stream of ['upstream', 'downstream']) await ctx.toxi.removeToxic(ctx.victim, `rst-${stream}`);
    },
  },
  {
    name: 'halfopen',
    meaning:
      'The service side of one player\'s connection is closed, but the player is never told: it stays silent towards the player for 60 s (a NAT that forgets the mapping, a ' +
      'phone that changed network). The player believes the connection is open and sends into the void.',
    layer: 'toxiproxy',
    windowMs: 20_000,
    async start(ctx) {
      // the player's data stops after 0 bytes: the proxy closes the service side; the close towards the player is held back for 60 s
      await ctx.toxi.addToxic(ctx.victim, { name: 'ho-hold-close', type: 'slow_close', stream: 'downstream', attributes: { delay: 60_000 } });
      await ctx.toxi.addToxic(ctx.victim, { name: 'ho-cut', type: 'limit_data', stream: 'upstream', attributes: { bytes: 1 } });
    },
    async stop(ctx) {
      for (const n of ['ho-cut', 'ho-hold-close']) await ctx.toxi.removeToxic(ctx.victim, n);
    },
  },
  {
    name: 'flap',
    meaning: 'The link of one player to the signalling service goes down and up every 5 s for the whole window: every connection is closed, every new attempt is refused while it is down.',
    layer: 'toxiproxy',
    windowMs: 30_000,
    async start(ctx) {
      let up = true;
      let alive = true;
      const loop = (async () => {
        while (alive) {
          up = !up; // down first, then up, every 5 s
          await ctx.toxi.setEnabled(ctx.victim, up).catch(() => undefined);
          await sleep(5_000);
        }
      })();
      flapping = {
        stop: async () => {
          alive = false;
          await loop;
        },
      };
    },
    async stop(ctx) {
      await flapping?.stop();
      flapping = null;
      await ctx.toxi.setEnabled(ctx.victim, true);
    },
  },
  {
    name: 'asym',
    meaning: 'One direction is dead for 15 s: what the player sends never reaches the service (held back), while the service can still reach the player. The connection looks open to both.',
    layer: 'toxiproxy',
    windowMs: 15_000,
    async start(ctx) {
      await ctx.toxi.addToxic(ctx.victim, { name: 'asym-up', type: 'timeout', stream: 'upstream', attributes: { timeout: 0 } });
    },
    async stop(ctx) {
      await ctx.toxi.removeToxic(ctx.victim, 'asym-up');
    },
  },
];

/**
 * Scenarios of the R13 slice (docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Retries and restart"). They are faults of the page and of the
 * click, not of the wire, and they are not in the list of named wire faults of the README's first table; `all` runs them.
 */
export const R13_FAULTS: Fault[] = [
  {
    name: 'app-retry',
    meaning:
      'The host sends every game message twice for 10 s: the retry of a side that rebuilt its connection and does not know what arrived (R13). ' +
      'A copy has to change nothing: the guest answers it with its ACK again and the game goes on.',
    layer: 'page',
    windowMs: 10_000,
    proves: 'no-double-processing',
    async start(ctx) {
      await ctx.pages[ctx.victim]!.setCopies(2);
    },
    async stop(ctx) {
      await ctx.pages[ctx.victim]!.setCopies(1);
    },
  },
  {
    name: 'blackhole-10s+rebuild',
    meaning:
      'blackhole-10s on one player, and 1 s into it that player clicks "Rebuild connection" while the game is in `playing` (R13: the control exists in every live phase and ' +
      'replaces the session at once). Fact `leftPlaying`: whether the game left `playing` within 5 s of the click.',
    layer: 'netem',
    windowMs: 10_000,
    async start(ctx) {
      ctx.log(`${ctx.victim}: ${await ctx.netem[ctx.victim]!.apply('blackhole')}`);
      await sleep(1_000);
      await clickRebuild(ctx);
    },
    async stop(ctx) {
      ctx.log(`${ctx.victim}: ${await ctx.netem[ctx.victim]!.clear()}`);
    },
  },
  {
    name: 'blackhole-10s+unconfirmed+rebuild',
    meaning:
      'blackhole-10s on one player; the click on "Rebuild connection" waits until one side has made a move that the other side did not receive (an unconfirmed move), ' +
      'and then replaces the session while the blackhole lasts (R13, spec item 43 and 49). After the window the new session\'s SYNC has to bring that move to the other side exactly once.',
    layer: 'netem',
    proves: 'no-double-processing',
    windowMs: 10_000,
    async start(ctx) {
      ctx.log(`${ctx.victim}: ${await ctx.netem[ctx.victim]!.apply('blackhole')}`);
      // the players keep playing (the runner drives them); the first move after the blackhole starts stays on its side, so the two histories differ in length
      const [a, b] = ctx.players.map((p) => ctx.pages[p]!) as [Remote, Remote];
      const t0 = Date.now();
      let la = 0;
      let lb = 0;
      const differ = async (): Promise<boolean> => {
        [la, lb] = [(await a.history()).length, (await b.history()).length];
        return la !== lb;
      };
      while (Date.now() - t0 < 7_000) {
        if (await differ()) {
          // the move may only be in flight: it counts as unconfirmed when the sides still differ 1 s later (the blackhole holds it back)
          await sleep(1_000);
          if (await differ()) break;
        }
        await sleep(200);
      }
      const ahead = la > lb ? ctx.players[0] : lb > la ? ctx.players[1] : null;
      ctx.facts.unconfirmedBeforeClick =
        ahead === null ? `no: both sides hold ${la} plies after ${Date.now() - t0} ms` : `yes: ${ahead} is ahead (${ctx.players[0]} ${la} plies, ${ctx.players[1]} ${lb} plies), seen after ${Date.now() - t0} ms`;
      ctx.log(`unconfirmed check: ${ctx.facts.unconfirmedBeforeClick}`);
      await clickRebuild(ctx);
    },
    async stop(ctx) {
      ctx.log(`${ctx.victim}: ${await ctx.netem[ctx.victim]!.clear()}`);
    },
  },
  {
    name: 'duplicate-20',
    meaning:
      'Both sides send every 5th game message twice for 20 s (20 % copies at the application layer, a retry that did not know what arrived). Unlike `dup-20`, which TCP hides, ' +
      'the receiver sees these copies. Every copy must change nothing: the histories end equal and as long as the number of moves played (R13).',
    layer: 'page',
    proves: 'no-double-processing',
    windowMs: 20_000,
    async start(ctx) {
      for (const p of ctx.players) await ctx.pages[p]!.setDuplicateEvery(5);
    },
    async stop(ctx) {
      for (const p of ctx.players) await ctx.pages[p]!.setDuplicateEvery(0);
    },
  },
  {
    name: 'forced-desync',
    meaning:
      'A test build forces a desync: the host plays a move and then sends a second MOVE for the same ply with another move (two contents for one ply). The guest answers REJECT `conflict`, ' +
      'both sides end with `desync`, and a new game from the common position (the longest history that every honest side confirmed) has to start and play on (R14).',
    layer: 'page',
    proves: 'desync-restart',
    windowMs: 12_000,
    async start(ctx) {
      const host = ctx.pages[ctx.victim]!;
      const others = ctx.players.filter((p) => p !== ctx.victim).map((p) => ctx.pages[p]!);
      const t0 = Date.now();
      // first a game with some history, so that the common position is not the start of the game
      while ((await host.history()).length < MIN_PLIES_BEFORE_FORGERY) {
        if (Date.now() - t0 > 60_000) throw new Error(`forced-desync: fewer than ${MIN_PLIES_BEFORE_FORGERY} plies after 60 s`);
        await sleep(250);
      }
      await host.hold(true); // the host plays no move of its own; the guest keeps playing until it is the host's turn
      let quietSince = 0;
      for (;;) {
        const v = (await host.view()) as { game: { phase: string; turn?: string } | null };
        const hs = await Promise.all([host, ...others].map((g) => g.history()));
        const equal = hs.every((h) => h.length === hs[0]!.length && h.every((m, i) => m === hs[0]![i]));
        if (v.game?.phase === 'playing' && v.game.turn === 'local' && equal) {
          if (quietSince === 0) quietSince = Date.now();
          if (Date.now() - quietSince >= 1_500) break; // equal for 1.5 s on the host's turn: the last move is confirmed
        } else quietSince = 0;
        if (Date.now() - t0 > 30_000) throw new Error('forced-desync: the host was not on turn with equal histories within 30 s');
        await sleep(250);
      }
      // the guest must not answer with a move of its own before it sees the conflict: that would add a ply that the host has not confirmed, and the two sides
      // would compute different common plies (the spec allows that, "Confirmed ply and common position", Limits; this scenario wants the case without a lost ACK)
      for (const g of others) await g.hold(true);
      const forged = await host.playForged();
      if (forged === null) throw new Error('forced-desync: the host could not play a forged move');
      ctx.facts.forgedPly = String(forged.ply);
      ctx.facts.genuineMove = String(forged.genuine);
      ctx.facts.forgedMove = String(forged.forged);
      ctx.log(`${ctx.victim}: played move ${forged.genuine} at ply ${forged.ply} and sent move ${forged.forged} for the same ply`);
    },
    async stop(ctx) {
      for (const p of ctx.players) await ctx.pages[p]!.hold(false);
    },
  },
];

/**
 * The forged AI move, for the game of three with the AI seat (`ai-seat.spec.ts`; not in `ALL_FAULTS`, because a game of two has no AI seat). The host (the victim) hosts the AI.
 * The AI "thinks" (its answer is held) while its seat is on turn and both sides hold the same confirmed history; then a modified guest sends a MOVE for the AI's ply,
 * with the AI's level. Spec, "Seat binding and validation": the AI seat is bound to the host's link, so a guest's MOVE for it is REJECT `not-your-turn` and `desync`.
 */
export const FORGED_AI_MOVE: Fault = {
  name: 'forged-ai-move',
  meaning:
    'A modified guest sends a MOVE for the ply of the AI seat while the host\'s AI is still thinking: the guest claims a seat that only the host may move. ' +
    'The host answers REJECT `not-your-turn`, both sides end with `desync`, and a new game from the common position with the AI on the other seat has to start and play on.',
  layer: 'page',
  proves: 'ai-forgery',
  windowMs: 12_000,
  async start(ctx) {
    const host = ctx.pages[ctx.victim]!;
    const guests = ctx.players.filter((p) => p !== ctx.victim).map((p) => ctx.pages[p]!);
    const forger = guests[0]!;
    const t0 = Date.now();
    while ((await host.history()).length < MIN_PLIES_BEFORE_FORGERY) {
      if (Date.now() - t0 > 60_000) throw new Error(`forged-ai-move: fewer than ${MIN_PLIES_BEFORE_FORGERY} plies after 60 s`);
      await sleep(250);
    }
    await host.aiHold(true); // from here on the AI's next answer is held back: the game stops at the AI's next turn
    let quietSince = 0;
    for (;;) {
      const v = (await host.view()) as { game: { phase: string; turn?: string | number; seats: { seat: number; who: string }[] } | null };
      const hs = await Promise.all([host, ...guests].map((g) => g.history()));
      const equal = hs.every((h) => h.length === hs[0]!.length && h.every((m, i) => m === hs[0]![i]));
      const aiSeat = v.game?.seats.find((x) => x.who === 'ai')?.seat;
      const stats = await host.aiStats();
      // the AI seat is on turn on the host, the AI was asked and has not answered, and both histories are equal (and so confirmed) for 1.5 s
      if (v.game?.phase === 'playing' && aiSeat !== undefined && v.game.turn === aiSeat && hs[0]!.length % 3 === aiSeat && equal && stats.asked > stats.answered) {
        if (quietSince === 0) quietSince = Date.now();
        if (Date.now() - quietSince >= 1_500) break;
      } else quietSince = 0;
      if (Date.now() - t0 > 60_000) throw new Error('forged-ai-move: the AI seat was not on turn with equal histories within 60 s');
      await sleep(250);
    }
    const forged = await forger.playForgedAi();
    if (forged === null) throw new Error('forged-ai-move: the guest could not send a forged AI move');
    ctx.facts.forgedPly = String(forged.ply);
    ctx.facts.forgedMove = String(forged.move);
    ctx.facts.aiSeat = String(forged.aiSeat);
    ctx.log(`${ctx.players.find((p) => p !== ctx.victim)}: sent a MOVE for ply ${forged.ply}, the turn of the AI seat ${forged.aiSeat} (move ${forged.move}, level ai) while the host's AI was thinking`);
  },
  async stop(ctx) {
    await ctx.pages[ctx.victim]!.aiHold(false);
  },
};

/**
 * The click of the victim on "Rebuild connection" (R13) and the check, 5 s later, whether the game left `playing`. Fact `leftPlaying`.
 * In a game of three people `contactId` names the link; without it every link of the victim is rebuilt.
 */
export async function clickRebuild(ctx: FaultContext, contactId?: string): Promise<void> {
  const g = ctx.pages[ctx.victim]!;
  const clickAt = await g.now();
  await g.rebuild(contactId);
  ctx.log(`${ctx.victim}: clicked "Rebuild connection"${contactId === undefined ? '' : ' for one link'} (page time ${clickAt} ms)`);
  await sleep(5_000);
  const after = (await g.events()).filter((e) => e.kind === 'game' && e.at >= clickAt);
  const left = after.find((e) => !e.text.startsWith('playing'));
  ctx.facts.leftPlaying = left ? `yes: "${left.text}" at +${left.at - clickAt} ms` : `no: ${after.length} game events after the click, all in playing`;
  ctx.log(`rebuild check: ${ctx.facts.leftPlaying}`);
}

export const ALL_FAULTS: Fault[] = [...FAULTS, ...R13_FAULTS];

export const faultByName = (name: string): Fault => {
  const f = ALL_FAULTS.find((x) => x.name === name);
  if (!f) throw new Error(`unknown fault '${name}' (known: ${ALL_FAULTS.map((x) => x.name).join(', ')})`);
  return f;
};
