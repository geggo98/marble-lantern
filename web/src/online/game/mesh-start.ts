/**
 * The start of a game of three people: when a side may start, when it sends LINKED, when the start deadline fires, and what a LINKED, a CANCEL
 * or an END of a co-player does to a side that has not started or has started.
 *
 * Origin: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Invitation with two guests", rule 9 (the LINKED rule, the deadline of
 * 300,000 ms for a side that has sent LINKED on no link, and a CANCEL that ends a started game: finding F4), on top of the P5 spec, "Rules of the
 * invitation", rule 8. The functions are the tables `CanStart`, `CanSendLinked`, `CanDeadline` and `OnRecv` of docs/verification/online-mesh/Start.dfy
 * with the rule set `FixedStart`; mesh-start.test.ts feeds them the 8,640 vectors of the model.
 * Rationale: one pure table without clock, store or session, so that the runner applies a verdict and decides nothing about the start itself.
 * Limits: one node, not a run. The arrays are indexed by the co-player's seat, as in the model, and the entry of the own seat is unused. The model has
 * no time: the 300,000 ms are the runner's.
 */
import type { Seat } from './types.ts';

export type StartPhase = 'starting' | 'started' | 'not-started' | 'over' | 'lost';

/** One side of a game of three people: its phase, and per link (indexed by the co-player's seat) whether the first HELLO passed, LINKED was sent, and a LINKED arrived. */
export interface StartNode {
  phase: StartPhase;
  hello: readonly boolean[];
  sent: readonly boolean[];
  got: readonly boolean[];
}

/** The two seats that are not `x`: the co-players of the side on seat `x`. */
export const coPlayers = (x: Seat): [Seat, Seat] => [((x + 1) % 3) as Seat, ((x + 2) % 3) as Seat];

export function freshNode(): StartNode {
  return { phase: 'starting', hello: [false, false, false], sent: [false, false, false], got: [false, false, false] };
}

const set = (bits: readonly boolean[], i: number): boolean[] => bits.map((b, k) => b || k === i);

/** The first HELLO of the link to co-player `y` passed. */
export const withHello = (n: StartNode, y: Seat): StartNode => ({ ...n, hello: set(n.hello, y) });
/** LINKED went out on the link to co-player `y`. */
export const withSent = (n: StartNode, y: Seat): StartNode => ({ ...n, sent: set(n.sent, y) });

const helloBoth = (n: StartNode, x: Seat): boolean => {
  const [a, b] = coPlayers(x);
  return n.hello[a]! && n.hello[b]!;
};

/** Rule 9: both links have passed a first HELLO and a LINKED has arrived on each; only a game that is `starting`. */
export function canStart(n: StartNode, x: Seat): boolean {
  const [a, b] = coPlayers(x);
  return n.phase === 'starting' && helloBoth(n, x) && n.got[a]! && n.got[b]!;
}

/** "When the first HELLO of each of its two links has passed, a side sends LINKED"; also after the start, on later sessions. */
export function canSendLinked(n: StartNode, x: Seat): boolean {
  return (n.phase === 'starting' || n.phase === 'started') && helloBoth(n, x);
}

/** The start deadline: only a side that has sent LINKED on no link gives up (finding F4), and only while `starting`. */
export function canDeadline(n: StartNode, x: Seat): boolean {
  const [a, b] = coPlayers(x);
  return n.phase === 'starting' && !n.sent[a]! && !n.sent[b]!;
}

/** A LINKED of co-player `from` arrived: it counts while the game is `starting` or `started`. */
export function onLinked(n: StartNode, from: Seat): StartNode {
  return n.phase === 'starting' || n.phase === 'started' ? { ...n, got: set(n.got, from) } : n;
}

/** A CANCEL of a co-player ends a game that is `starting` as `not-started` and a game that has started as `over` (finding F4). */
export function onCancel(n: StartNode): StartNode {
  if (n.phase === 'starting') return { ...n, phase: 'not-started' };
  if (n.phase === 'started') return { ...n, phase: 'over' };
  return n;
}

/** An END of a co-player: the same effect as a CANCEL. */
export function onEnd(n: StartNode): StartNode {
  return onCancel(n);
}
