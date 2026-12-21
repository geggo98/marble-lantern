// The shapes of the mesh simulator's traces (web/src/about/data/mesh-sim.json). Types only, no code: the generator
// (web/src/online/game/testing/mesh-sim-trace.ts) and the figure (MeshSimFigure.tsx) both import them, and the figure imports nothing else
// that the generator uses.
//
// A trace is a recording, not a model: every state was read from three running instances of the game code after one event, and the figure
// only replays it. What each field was read from stands at the field.

/** The three sides of the game. A hosts on seat 0, B sits on seat 1 and C on seat 2, so the plies go A, B, C, A, ... */
export type Peer = 'A' | 'B' | 'C';
export const PEERS: readonly Peer[] = ['A', 'B', 'C'];

/** A game message of a session, or the app signal END that travels through the signalling service. */
export type PacketKind = 'hello' | 'sync' | 'move' | 'ack' | 'help' | 'linked' | 'resign' | 'leave' | 'reject' | 'end';

export interface SimPacket {
  /** Unique in one scenario, in send order. */
  id: number;
  from: Peer;
  to: Peer;
  kind: PacketKind;
  /** `session`: a record of the session of this pair, delivered in send order. `service`: an app signal (END) through the signalling service. */
  via: 'session' | 'service';
  /** MOVE: its ply. ACK: its n. SYNC and END: the number of moves that it carries. HELP: the level (0 none, 1 targets, 2 ai). */
  n?: number;
  /** A second sending of a message that was sent before (a copy in the sense of the spec's "Retries without double processing"). */
  copy?: true;
  /** The record is on its way and does not arrive yet (a slow path): everything behind it on the same session and direction waits too. */
  stuck?: true;
}

/** A message that arrived and waits at the receiver: a MOVE held one ply early, or a message that waits for the receiver's start (rule 9). */
export interface SimWaiting {
  kind: 'move' | 'sync' | 'ack';
  n?: number;
}

/** One link as one side sees it. */
export interface SimLink {
  /** `LinkView.phase` of the game's view. */
  phase: 'down' | 'syncing' | 'playing';
  /** `LinkView.syncPaused`. */
  paused: boolean;
  /** `LinkView.unconfirmed`: the oldest MOVE on this link has waited 10,000 ms for its ACK. */
  unconfirmed: boolean;
  /**
   * The ACK queue: the plies of this side's MOVEs on this session that wait for an ACK. The game keeps it in a private field, so the generator
   * follows it on the wire and lets the real table `meshAckVerdict` decide each ACK.
   */
  queue: number[];
  /** What arrived on this link and waits at this side (followed on the wire, like the queue). */
  waiting: SimWaiting[];
  /**
   * The confirmed ply of the co-player by content: the longest prefix of this side's history that a SYNC or END history of the co-player was
   * compared to hold (the real `commonPrefix`; the generator checks its smallest value against `commonPly` of the view after a desync).
   */
  compared: number;
}

export type SidePhase = 'starting' | 'syncing' | 'playing' | 'waiting' | 'over' | 'faulty';

export interface SimOver {
  /** `reason` of the view of a game that is over. */
  reason: 'resigned' | 'opponent-resigned' | 'left' | 'opponent-left' | 'desync' | 'undone' | 'opponent-undid' | 'board' | 'local-error' | 'not-started';
  /** `commonPly` of the view: the common position after a desync, else `null`. */
  commonPly: number | null;
  /** `undoPly` of the view: the length of the history after a take-back, else `null`. */
  undoPly: number | null;
}

export interface SimSide {
  /** The phase of the game's view (`waiting-for-opponent` is `waiting`). `faulty`: the side is played by the script of the scenario and has no state. */
  phase: SidePhase;
  /** The number of moves on this side's board (the history of its game controller): the next ply. */
  moves: number;
  /** The number of moves in this side's stored record (it can be larger than `moves` after a take-back). */
  stored: number;
  /** This side's seat is on turn on its own board. */
  turn: boolean;
  /** The help level in force of this side, as its view reports it: 0 none, 1 targets, 2 ai. */
  help: 0 | 1 | 2;
  over: SimOver | null;
  /** The two links of this side, by co-player. */
  links: Partial<Record<Peer, SimLink>>;
}

export interface SimState {
  sides: Record<Peer, SimSide>;
  /** Every message that was sent and has neither arrived nor been lost, in send order. */
  flight: SimPacket[];
}

export interface SimStep {
  /** The caption of the step: a key of `CAPTIONS` in mesh-sim-model.ts. */
  cap: string;
  /** The values of the caption's placeholders. */
  args: Record<string, string | number>;
  /** The side that acts, when the step is a local action. */
  actor?: Peer;
  /** The packets (of the state before the step) that arrive in this step. */
  deliver: number[];
  /** The packets (of the state before the step) that never arrive: their session ended. */
  lost: number[];
  /** The pair whose session ends (`down`), opens (`up`), or ends and is followed by a new one (`renew`) in this step. */
  link?: { pair: string; change: 'down' | 'up' | 'renew' };
  state: SimState;
}

export interface SimScenario {
  id: string;
  /** The state before the first step. */
  start: SimState;
  steps: SimStep[];
}

export interface SimTraces {
  generator: { script: string; note: string };
  scenarios: SimScenario[];
}
