// The model of the mesh simulator (MeshSimFigure.tsx): which state and which packets a step shows, where they stand on the stage, what an
// edge looks like, and which part of the formal model each caption cites. Pure functions and tables, no React and no text.
//
// The figure replays recorded traces (web/src/about/data/mesh-sim.json, types in mesh-sim-types.ts). Nothing here decides what a side does:
// the game code decided it when the trace was recorded. This file only lays the recorded states out.
import type { Peer, SimPacket, SimScenario, SimState, SimStep } from './mesh-sim-types';
import { PEERS } from './mesh-sim-types';

/** The scenarios in the order of the picker. */
export const SCENARIO_IDS = ['happy', 'lost', 'duplicate', 'outage', 'start', 'pause', 'desync', 'undo'] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

/** The playback speeds: milliseconds per step. */
export const SPEEDS = { slow: 2400, normal: 1400, fast: 700 } as const;
export type Speed = keyof typeof SPEEDS;

// ---- what a caption cites ----

/** Where the model directory lies in the repository. */
export const MODEL_DIR = 'docs/verification/online-mesh';

/**
 * What a step corresponds to in docs/verification/online-mesh: a proved lemma, a definition of the model (a decision table, a predicate or a step
 * function), a row of the assumption ledger, or nothing, because the model leaves the message out. mesh-sim-model.test.ts checks every name against the files.
 */
export type ModelRef =
  | { kind: 'lemma'; name: string; file: string }
  | { kind: 'def'; name: string; file: string }
  | { kind: 'ledger'; row: string }
  | { kind: 'outside' };

const lemma = (name: string, file: string): ModelRef => ({ kind: 'lemma', name, file });
const def = (name: string, file: string): ModelRef => ({ kind: 'def', name, file });
const ledger = (row: string): ModelRef => ({ kind: 'ledger', row });

/** One entry per caption that a trace can name. */
export const CAPTIONS: Record<string, ModelRef> = {
  // a local move
  play: lemma('P3_OneEntryPerMove', 'MeshTheorems.dfy'),
  'play.stuck': lemma('P3_OneEntryPerMove', 'MeshTheorems.dfy'),
  'play.gap': lemma('P3_OneEntryPerMove', 'MeshTheorems.dfy'),
  'play.split': lemma('F1_EquivocationSplitsHonestSides', 'FindingF1.dfy'),
  // MOVE
  'move.apply': lemma('ReceiveSound', 'Node.dfy'),
  'move.wave': lemma('P2_Validity', 'MeshTheorems.dfy'),
  'move.copy': lemma('CopyChangesNothing', 'Node.dfy'),
  'move.hold': def('OnMove', 'Node.dfy'),
  'move.wait': ledger('A17'),
  // ACK
  'ack.confirmed': lemma('P7_AckQueue', 'SessionTheorems.dfy'),
  'ack.copy': lemma('P7_AckQueue', 'SessionTheorems.dfy'),
  'ack.wave': lemma('P7_AckQueue', 'SessionTheorems.dfy'),
  'ack.settled': lemma('P7_SyncWindow', 'SessionTheorems.dfy'),
  'ack.settle.wave': lemma('P7_SyncWindow', 'SessionTheorems.dfy'),
  'ack.settle.all': lemma('P7_SyncWindow', 'SessionTheorems.dfy'),
  'ack.wait': ledger('A17'),
  // HELP, RESIGN, END
  'help.on': lemma('P4_LevelOfLocalMove', 'MeshTheorems.dfy'),
  'help.wave': { kind: 'outside' },
  'resign.act': lemma('ResignTolerance', 'SessionTheorems.dfy'),
  'resign.wave': lemma('ResignTolerance', 'SessionTheorems.dfy'),
  'end.wave': lemma('MergeSound', 'Node.dfy'),
  // time, sessions
  'time.unconfirmed': ledger('A11'),
  'time.paused': lemma('PauseA_NoWindowCloseWhileHeld', 'SessionPauseProof.dfy'),
  rebuild: def('LeaveA', 'Session.dfy'),
  'rebuild.compare': def('LeaveA', 'Session.dfy'),
  drop: ledger('A2'),
  'session.back': def('OpenA', 'Session.dfy'),
  'session.guests': def('OpenA', 'Session.dfy'),
  'hello.wave': def('OpenA', 'Session.dfy'),
  'hello.linked': def('CanSendLinked', 'Start.dfy'),
  // SYNC
  'sync.merge': lemma('MergeSound', 'Node.dfy'),
  'sync.merge.release': lemma('ReleaseSound', 'Node.dfy'),
  'sync.behind': def('PeerWaits', 'Node.dfy'),
  'sync.hold': def('HoldsSync', 'Node.dfy'),
  'sync.conflict': def('Merge', 'Node.dfy'),
  // the start
  'start.hello': def('HelloBoth', 'Start.dfy'),
  'start.sync': lemma('MergeSound', 'Node.dfy'),
  'start.ack': lemma('P7_SyncWindow', 'SessionTheorems.dfy'),
  'start.sync.guests': lemma('MergeSound', 'Node.dfy'),
  'start.ack.guests': lemma('P7_SyncWindow', 'SessionTheorems.dfy'),
  'linked.again': def('CanSendLinked', 'Start.dfy'),
  'linked.wait': def('CanStart', 'Start.dfy'),
  'linked.start': lemma('LinkedRule', 'Start.dfy'),
  'linked.release': lemma('PauseRun', 'SessionPauseProof.dfy'),
  // copies
  'copy.move': def('ResendMoveA', 'Session.dfy'),
  'copy.ack': def('ResendAckA', 'Session.dfy'),
  // the faulty side and the common position
  'faulty.split': lemma('F1_EquivocationSplitsHonestSides', 'FindingF1.dfy'),
  'faulty.acks': ledger('A13'),
  'faulty.reads': ledger('A13'),
  'faulty.end': lemma('P6_ContentCommonWithFaultySide', 'MeshTheorems.dfy'),
  'desync.ends': def('ContentConfirmed', 'Mesh.dfy'),
  'end.after': lemma('P6_ContentCommonWithFaultySide', 'MeshTheorems.dfy'),
  'desync.offer': lemma('P6_RestartIsAValidStart', 'MeshTheorems.dfy'),
  // the take-back
  undo: ledger('A18'),
  'end.undone': ledger('A18'),
  'end.relay': ledger('A18'),
  'undo.offer': ledger('A18'),
};

/** The repository path that a reference points to. */
export function refPath(ref: ModelRef): string {
  if (ref.kind === 'lemma' || ref.kind === 'def') return `${MODEL_DIR}/${ref.file}`;
  return ref.kind === 'ledger' ? `${MODEL_DIR}/LEDGER.md` : `${MODEL_DIR}/README.md`;
}

// ---- frames ----

/** What the stage shows at one position of the stepper: position 0 is the state before the first step. */
export interface Frame {
  state: SimState;
  /** The step that led here, or `null` at position 0. */
  step: SimStep | null;
  /** The packets that arrived in this step, and those that were lost in it (both from the state before). */
  arrived: SimPacket[];
  lost: SimPacket[];
  /** The packets that this step put on the way. */
  fresh: number[];
}

export function frameAt(s: SimScenario, position: number): Frame {
  const k = Math.min(s.steps.length, Math.max(0, Math.floor(position)));
  if (k === 0) return { state: s.start, step: null, arrived: [], lost: [], fresh: [] };
  const step = s.steps[k - 1]!;
  const before = k === 1 ? s.start : s.steps[k - 2]!.state;
  const known = new Set(before.flight.map((p) => p.id));
  const pick = (ids: readonly number[]): SimPacket[] => before.flight.filter((p) => ids.includes(p.id));
  return { state: step.state, step, arrived: pick(step.deliver), lost: pick(step.lost), fresh: step.state.flight.filter((p) => !known.has(p.id)).map((p) => p.id) };
}

/** The sides that a step touches: who acts, who receives, and who sent something new. */
export function activeSides(f: Frame): Set<Peer> {
  const out = new Set<Peer>();
  if (f.step?.actor) out.add(f.step.actor);
  for (const p of f.arrived) out.add(p.to);
  return out;
}

// ---- edges ----

export const PAIRS = ['AB', 'AC', 'BC'] as const;
export type Pair = (typeof PAIRS)[number];

export type EdgeState = 'down' | 'syncing' | 'paused' | 'playing';

/**
 * A link as the stage draws it, from the two ends' views: `paused` when an end reports the sync pause, `syncing` when an end is between its
 * SYNC and the peer's ACK, `playing` when both ends play, else `down`. The end of a faulty side has no view; the honest end decides alone.
 */
export function edgeState(state: SimState, pair: Pair): EdgeState {
  const [x, y] = pair.split('') as [Peer, Peer];
  const ends = [state.sides[x].links[y], state.sides[y].links[x]].filter((l) => l !== undefined);
  if (ends.length === 0) return 'down';
  if (ends.some((l) => l.paused)) return 'paused';
  if (ends.some((l) => l.phase === 'syncing')) return 'syncing';
  return ends.every((l) => l.phase === 'playing') ? 'playing' : 'down';
}

/** The directed deliveries of a frame, one per sender and receiver: the arrows that the stage highlights. */
export function arrows(f: Frame): { from: Peer; to: Peer }[] {
  const seen = new Set<string>();
  return f.arrived.flatMap((p) => {
    const key = `${p.from}${p.to}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ from: p.from, to: p.to }];
  });
}

// ---- geometry ----

export interface Geometry {
  width: number;
  height: number;
  node: Record<Peer, { x: number; y: number }>;
  /** Node radius, font size of a slip, width of one of its characters and its height, all in units of the view box (1 unit is 1 CSS px at full size). */
  radius: number;
  font: number;
  char: number;
  slipHeight: number;
  /** The distance of the lane of the packets from its edge, on the outer side of the triangle: for the two slanted edges and for the flat base edge. */
  lane: number;
  laneFlat: number;
  /** The distance between two slips in a column. */
  pitch: number;
  /** Where the column of arrived packets of each side begins and in which direction it grows (inside the triangle). */
  inbox: Record<Peer, { x: number; y: number; dy: number }>;
}

/** The stage below 26rem of width: every text keeps at least 10 px, so the triangle is drawn with fewer units. */
export const COMPACT: Geometry = {
  width: 264, height: 292, radius: 19, font: 10, char: 6.05, slipHeight: 15, lane: 30, laneFlat: 23, pitch: 17,
  node: { A: { x: 132, y: 30 }, B: { x: 64, y: 204 }, C: { x: 200, y: 204 } },
  inbox: { A: { x: 132, y: 82, dy: 17 }, B: { x: 110, y: 180, dy: -17 }, C: { x: 154, y: 180, dy: -17 } },
};

export const WIDE: Geometry = {
  width: 400, height: 352, radius: 23, font: 11.5, char: 6.95, slipHeight: 18, lane: 37, laneFlat: 28, pitch: 21,
  node: { A: { x: 200, y: 36 }, B: { x: 96, y: 246 }, C: { x: 304, y: 246 } },
  inbox: { A: { x: 200, y: 96, dy: 21 }, B: { x: 152, y: 214, dy: -21 }, C: { x: 248, y: 214, dy: -21 } },
};

/** The text on a slip: the name of the message and its number. */
export function slipText(p: Pick<SimPacket, 'kind' | 'n'>): string {
  return p.n === undefined ? p.kind.toUpperCase() : `${p.kind.toUpperCase()} ${p.n}`;
}

export const slipWidth = (g: Geometry, text: string): number => Math.round(text.length * g.char + 8);

export interface Placed {
  packet: SimPacket;
  x: number;
  y: number;
  where: 'flight' | 'arrived' | 'lost';
  fresh: boolean;
}

/** The unit vector from `from` to `to` and the outward normal of that edge (away from the third node). */
function axes(g: Geometry, from: Peer, to: Peer): { ux: number; uy: number; nx: number; ny: number; length: number } {
  const a = g.node[from];
  const b = g.node[to];
  const third = g.node[PEERS.find((p) => p !== from && p !== to)!];
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / length;
  const uy = (b.y - a.y) / length;
  let nx = -uy;
  let ny = ux;
  if ((third.x - a.x) * nx + (third.y - a.y) * ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  return { ux, uy, nx, ny, length };
}

/**
 * Where every packet of a frame stands. A packet on the way stands on the lane outside its edge, in the half of its sender, the oldest
 * furthest along; on the base edge the slips of one sender stack away from the edge, because they are wider than high. A packet that
 * arrived in this step stands in the column of its receiver inside the triangle. A lost packet stays where it was.
 */
export function placePackets(g: Geometry, f: Frame): Placed[] {
  const out: Placed[] = [];
  const fresh = new Set(f.fresh);
  const lost = new Set(f.lost.map((p) => p.id));
  // lanes: the packets that this frame draws on the way, the lost ones among them in their old order
  const onLane = [...f.state.flight, ...f.lost].sort((a, b) => a.id - b.id);
  const lanes = new Map<string, SimPacket[]>();
  for (const p of onLane) lanes.set(`${p.from}${p.to}`, [...(lanes.get(`${p.from}${p.to}`) ?? []), p]);
  for (const [key, list] of lanes) {
    const [from, to] = key.split('') as [Peer, Peer];
    const { ux, uy, nx, ny, length } = axes(g, from, to);
    const a = g.node[from];
    const flat = Math.abs(uy) < 0.2;
    list.forEach((p, j) => {
      // the oldest is the furthest along; a slanted lane holds a slip every `pitch` of height (four at most without overlap), the flat one stacks outward
      // the newest stands next to its sender (at a fifth of the edge), the older ones further along, up to 0.48 of the edge when four slips need the room
      const far = list.length > 3 ? 0.48 : 0.42;
      const step = flat || list.length < 2 ? 0 : Math.min((g.pitch + 2) / Math.abs(uy) / length, (far - 0.2) / (list.length - 1));
      const t = flat ? 0.28 : 0.2 + (list.length - 1 - j) * step;
      const off = flat ? g.laneFlat + j * g.pitch : g.lane;
      out.push({ packet: p, x: a.x + ux * length * t + nx * off, y: a.y + uy * length * t + ny * off, where: lost.has(p.id) ? 'lost' : 'flight', fresh: fresh.has(p.id) });
    });
  }
  const columns = new Map<Peer, number>();
  for (const p of [...f.arrived].sort((a, b) => a.id - b.id)) {
    const j = columns.get(p.to) ?? 0;
    columns.set(p.to, j + 1);
    const box = g.inbox[p.to];
    out.push({ packet: p, x: box.x, y: box.y + j * box.dy, where: 'arrived', fresh: false });
  }
  return out.sort((a, b) => a.packet.id - b.packet.id);
}

/** The two end points of an edge on the rims of its nodes, and its middle. */
export function edgeLine(g: Geometry, pair: Pair): { x1: number; y1: number; x2: number; y2: number; mx: number; my: number } {
  const [x, y] = pair.split('') as [Peer, Peer];
  const { ux, uy, length } = axes(g, x, y);
  const a = g.node[x];
  return { x1: a.x + ux * g.radius, y1: a.y + uy * g.radius, x2: a.x + ux * (length - g.radius), y2: a.y + uy * (length - g.radius), mx: a.x + (ux * length) / 2, my: a.y + (uy * length) / 2 };
}

/** The arrow of a delivery: along the edge, a little inside the triangle, from the rim of the sender to the rim of the receiver. */
export function arrowLine(g: Geometry, from: Peer, to: Peer): { x1: number; y1: number; x2: number; y2: number } {
  const { ux, uy, nx, ny, length } = axes(g, from, to);
  const a = g.node[from];
  const gap = g.radius + 5;
  const inset = -5;
  return { x1: a.x + ux * gap + nx * inset, y1: a.y + uy * gap + ny * inset, x2: a.x + ux * (length - gap) + nx * inset, y2: a.y + uy * (length - gap) + ny * inset };
}
