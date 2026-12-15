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
  /** What a fault measured while it ran, by name; the test reads it afterwards. */
  facts: Record<string, string>;
  log(line: string): void;
}

export interface Fault {
  name: string;
  /** What the fault does on the wire and which real-world case it stands for. */
  meaning: string;
  layer: 'netem' | 'toxiproxy' | 'page';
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
      'Today a copy of a MOVE is a protocol violation; R13 makes a copy harmless.',
    layer: 'page',
    windowMs: 10_000,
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
      const g = ctx.pages[ctx.victim]!;
      await sleep(1_000);
      const clickAt = await g.now();
      await g.reconnect();
      ctx.log(`${ctx.victim}: clicked "Rebuild connection" (page time ${clickAt} ms)`);
      await sleep(5_000);
      const after = (await g.events()).filter((e) => e.kind === 'game' && e.at >= clickAt);
      const left = after.find((e) => !e.text.startsWith('playing'));
      ctx.facts.leftPlaying = left ? `yes: "${left.text}" at +${left.at - clickAt} ms` : `no: ${after.length} game events after the click, all in playing`;
      ctx.log(`rebuild check: ${ctx.facts.leftPlaying}`);
    },
    async stop(ctx) {
      ctx.log(`${ctx.victim}: ${await ctx.netem[ctx.victim]!.clear()}`);
    },
  },
];

export const ALL_FAULTS: Fault[] = [...FAULTS, ...R13_FAULTS];

export const faultByName = (name: string): Fault => {
  const f = ALL_FAULTS.find((x) => x.name === name);
  if (!f) throw new Error(`unknown fault '${name}' (known: ${ALL_FAULTS.map((x) => x.name).join(', ')})`);
  return f;
};
