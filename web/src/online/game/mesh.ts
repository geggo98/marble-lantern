/**
 * The mesh of a game of three people: which seat connects to which, who sends START and who sends RETRY, which START a side honours, the game phase
 * that follows from the link phases, and which broken link an automatic attempt serves next.
 *
 * Origin: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "The mesh: links, sessions and attempts" (the table of links, "START from the
 * co-guest", "Automatic attempts in a game of three people"), "Phases and the view for three" (the order of the items), "Seats and what the host decides"
 * and "The CHALLENGE" (the seat of the co-guest and the contact ID of a fingerprint).
 * Rationale: every rule is one function of seats and numbers, so that a test can walk every seating and every row without a session, a clock or a store.
 * Limits: the lead guest is the guest on the lower seat (open question 10, delegated: the recommendation). The cadences of 20,000 and 30,000 ms are
 * proposals of the spec (open question 14, attempt cadence).
 */
import { base64urlEncode } from '../../app/game-url';
import type { Bytes } from '../contract.ts';
import type { Seat, SeatChoice } from './types.ts';

/** The host starts at most one automatic attempt per this time over both its links (spec, "Automatic attempts in a game of three people"). */
export const MESH_HOST_AUTO_MS = 20_000;
/** The lead guest starts at most one automatic attempt per this time on the guest link. */
export const MESH_GUEST_AUTO_MS = 30_000;

/** One link of a side: the seat of the co-player at the other end, and whether this side starts its sessions (sends START and calls `connect`). */
export interface LinkPlan {
  seat: Seat;
  initiator: boolean;
}

/**
 * The two links of the side on `localSeat` in a game whose host sits on `hostSeat`. The host starts both of its links. A guest does not start the link
 * to the host; it starts the link to the co-guest only when its own seat is the lower of the two guests' (the lead guest, "The mesh" table).
 */
export function linkPlan(localSeat: Seat, hostSeat: Seat): [LinkPlan, LinkPlan] {
  const others = ([0, 1, 2] as const).filter((s) => s !== localSeat);
  const [a, b] = others as [Seat, Seat];
  const initiates = (seat: Seat): boolean => (localSeat === hostSeat ? true : seat === hostSeat ? false : localSeat < seat);
  return [{ seat: a, initiator: initiates(a) }, { seat: b, initiator: initiates(b) }];
}

/** The lead guest's seat: the lower seat of the two guests. */
export function leadGuestSeat(hostSeat: Seat): Seat {
  return ([0, 1, 2] as const).find((s) => s !== hostSeat)!;
}

/** The seat of the co-guest of the guest on `yourSeat`: the seat that is neither the host's nor the guest's. */
export function coGuestSeat(hostSeat: Seat, yourSeat: Seat): Seat {
  return (3 - hostSeat - yourSeat) as Seat;
}

/** Whether this side honours a START from the contact on `senderSeat`: only on a link whose sessions the sender starts. A START from a contact that is no co-player never reaches here. */
export function honoursStartFrom(localSeat: Seat, hostSeat: Seat, senderSeat: Seat): boolean {
  return linkPlan(localSeat, hostSeat).some((l) => l.seat === senderSeat && !l.initiator);
}

/** Whether this side honours a RETRY from the contact on `senderSeat`: only on a link that this side starts (the other side sends RETRY). */
export function honoursRetryFrom(localSeat: Seat, hostSeat: Seat, senderSeat: Seat): boolean {
  return linkPlan(localSeat, hostSeat).some((l) => l.seat === senderSeat && l.initiator);
}

/** The contact ID of a fingerprint: its base64url text (spec, "Who can play a three-player game"). */
export function contactIdOfFingerprint(fp: Bytes): string {
  return base64urlEncode(fp);
}

/** RESIGN and LEAVE are accepted when their ply is from L - 2 to L + 2: the two other sides can have moved while it was on its way (spec, "Ending a three-player game"). */
export const meshAcceptedPly = (ply: number, length: number): boolean => ply >= length - 2 && ply <= length + 2;

export type LinkStatus = 'down' | 'syncing' | 'playing';
export type MeshPhase = 'starting' | 'syncing' | 'waiting' | 'playing';

/**
 * The game phase from the link phases, by the first matching item of "Phases and the view for three": `starting` until the game has started; `syncing`
 * while any link is between this side's SYNC and the peer's ACK; `waiting` while at least one link waits (has no session); `playing` while every link plays.
 */
export function meshPhase(started: boolean, links: readonly LinkStatus[]): MeshPhase {
  if (!started) return 'starting';
  if (links.includes('syncing')) return 'syncing';
  if (links.includes('down')) return 'waiting';
  return 'playing';
}

/**
 * Which broken link an automatic attempt serves next: the one that had its last automatic attempt longest ago, one never attempted first, the lower seat on a tie
 * ("takes two broken links in turn"). `null` when no link is a candidate.
 */
export function pickAutoLink(candidates: readonly { seat: Seat; lastAutoAt: number | null }[]): Seat | null {
  let best: { seat: Seat; lastAutoAt: number | null } | null = null;
  for (const c of candidates) {
    if (best === null) best = c;
    else if ((c.lastAutoAt ?? -Infinity) < (best.lastAutoAt ?? -Infinity)) best = c;
    else if (c.lastAutoAt === best.lastAutoAt && c.seat < best.seat) best = c;
  }
  return best === null ? null : best.seat;
}

export interface MeshSeatPlan {
  hostSeat: Seat;
  /** The two guests, by seat order. */
  guests: [{ seat: Seat; contactId: string }, { seat: Seat; contactId: string }];
}

/**
 * The seats of an offer with two contacts: three seats, exactly one `me` and two distinct contacts. Any other shape is a call of the app that cannot be
 * right and throws (the shape with one contact is the runner's).
 */
export function planMeshSeats(seats: readonly SeatChoice[]): MeshSeatPlan {
  const me = seats.flatMap((s, i) => (s.kind === 'me' ? [i] : []));
  const contacts = seats.flatMap((s, i) => (s.kind === 'contact' ? [i] : []));
  if (seats.length !== 3 || me.length !== 1 || contacts.length !== 2) throw new RangeError('an offer of three people has three seats: `me` and two contacts');
  const [x, y] = contacts as [number, number];
  const idOf = (i: number): string => (seats[i] as Extract<SeatChoice, { kind: 'contact' }>).contactId;
  if (idOf(x) === idOf(y)) throw new RangeError('the two guests are two different contacts');
  return { hostSeat: me[0] as Seat, guests: [{ seat: x as Seat, contactId: idOf(x) }, { seat: y as Seat, contactId: idOf(y) }] };
}
