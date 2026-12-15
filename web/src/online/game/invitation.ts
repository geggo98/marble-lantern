/**
 * The pure rules of the invitation: the answer window, glare and the rate stamps.
 *
 * Origin: docs/plans/2026-12-10-online-game.spec.md, "Rules of the invitation" (rules 2, 3, 5 and 9) and "Bounds and timeouts"; owner decision R3 of 2026-12-10.
 * Rationale: the numbers sit in one place with their rule, and the stamp table is bounded by contact and kind, as the abuse
 * argument (lemma B-L11) demands for every table that a peer's value keys.
 * Limits: the clock and the sending belong to the runner.
 */
/** The guest's player has 120,000 ms from the ARRIVAL of the CHALLENGE (owner decision R3). */
export const ANSWER_WINDOW_MS = 120_000;
/** The host counts an ACCEPT or DECLINE that arrives less than 130,000 ms after `sendAppSignal` resolved `sent`: the guest's window plus 10,000 ms for the two ways. */
export const HOST_ANSWER_WAIT_MS = 130_000;
export const START_WINDOW_MS = 300_000;
export const SYNC_WINDOW_MS = 15_000;
export const UNCONFIRMED_MS = 10_000;
export const AUTO_ATTEMPT_MS = 15_000;
export const AUTO_WINDOW_MS = 600_000;
export const DEMAND_ATTEMPT_MS = 2_000;
export const RETRY_MS = 10_000;
export const START_HONOUR_MS = 2_000;
export const RATE_MS = 10_000;
export const LEAVE_WAIT_MS = 1_000;
export const CLOSE_AFTER_OVER_MS = 5_000;
export const MAX_QUEUED_MESSAGES = 8;
export const MAX_INCOMING = 96;

/** An ACCEPT or DECLINE counts only when it arrives less than 130,000 ms after the CHALLENGE was handed to the service (`sentAt`). */
export function answerCounts(sentAt: number, now: number): boolean {
  return now >= sentAt && now - sentAt < HOST_ANSWER_WAIT_MS;
}

/** Glare: the side whose fingerprint is smaller, compared byte by byte, keeps its own challenge. */
export function keepsOwnChallenge(ownFp: Uint8Array, peerFp: Uint8Array): boolean {
  for (let i = 0; i < Math.min(ownFp.length, peerFp.length); i++) if (ownFp[i] !== peerFp[i]) return ownFp[i]! < peerFp[i]!;
  return ownFp.length < peerFp.length;
}

/** At most one event per contact and kind in `intervalMs`: one stamp per pair, so a peer cannot grow the table. */
export class RateStamps {
  #stamps = new Map<string, number>();
  constructor(private readonly intervalMs: number) {}
  get size(): number {
    return this.#stamps.size;
  }
  /** True, and the stamp moves, when the last event of this contact and kind is at least `intervalMs` old; false otherwise. */
  take(contactId: string, kind: string, now: number): boolean {
    const key = `${contactId}|${kind}`;
    const last = this.#stamps.get(key);
    if (last !== undefined && now - last < this.intervalMs) return false;
    this.#stamps.set(key, now);
    return true;
  }
  forget(contactId: string): void {
    for (const k of [...this.#stamps.keys()]) if (k.startsWith(`${contactId}|`)) this.#stamps.delete(k);
  }
}

// ---- the bounds of part F (retries) and of the help messages ----
// Origin: docs/plans/2026-12-14-online-help-and-three-players.spec.md, "When HELP and the levels travel", "Rate limits for retries" and Part D;
// all of these numbers are proposals of that spec (open question 14), except the grace (open question 17, decided by delegation: the second fix,
// 5,000 ms, to be revisited after the tests).
/** A side sends at most one HELP per link in this time; a change within it waits, and only the latest level goes out. */
export const HELP_SEND_MS = 1_000;
/** More than this many HELP, or copies of game messages, arriving on one session within `FLOOD_WINDOW_MS` end the game with `desync`. */
export const FLOOD_MAX = 10;
export const FLOOD_WINDOW_MS = 5_000;
/** Arrivals are not counted for this long after an interruption of the session ends: an ICE restart delivers what it held in one burst. */
export const FLOOD_GRACE_MS = 5_000;
/** A side sends at most one copy of a message per link per this time. Nothing in step 1 sends a copy by itself (a rebuild sends no old message), so the runner does not use it yet. */
export const COPY_SEND_MS = 2_000;
/** A side spends at most this many `room.open` per window, over all its links: attempts, attempts on demand and rebuilds. */
export const ROOM_OPEN_MAX = 4;
export const ROOM_OPEN_WINDOW_MS = 60_000;

/** The arrivals of one kind on one session: `arrive` says whether more than `max` have come within `windowMs`. It holds at most `max + 1` stamps. */
export class ArrivalWindow {
  #stamps: number[] = [];
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}
  get size(): number {
    return this.#stamps.length;
  }
  /** Records an arrival at `now` and returns true when it is over the bound. With `skip` the arrival does not count and is not recorded. */
  arrive(now: number, skip = false): boolean {
    if (skip) return false;
    this.#stamps = this.#stamps.filter((t) => now - t < this.windowMs);
    this.#stamps.push(now);
    if (this.#stamps.length > this.max + 1) this.#stamps.shift();
    return this.#stamps.length > this.max;
  }
}

/** The `room.open` budget of a side: a spend counts for `windowMs`; `slotAt` is the first time at or after `now` when a spend fits. */
export class RoomBudget {
  #stamps: number[] = [];
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}
  get size(): number {
    return this.#stamps.length;
  }
  slotAt(now: number): number {
    const live = this.#stamps.filter((t) => now - t < this.windowMs);
    return live.length < this.max ? now : live[live.length - this.max]! + this.windowMs;
  }
  spend(now: number): void {
    this.#stamps = this.#stamps.filter((t) => now - t < this.windowMs);
    this.#stamps.push(now);
  }
  /** Gives back a slot that `spend(now)` took for a `room.open` that did not follow. */
  refund(now: number): void {
    const i = this.#stamps.lastIndexOf(now);
    if (i >= 0) this.#stamps.splice(i, 1);
  }
}
