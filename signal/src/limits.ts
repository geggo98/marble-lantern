// Server-side limits (spec: sections "Presence, relay and the 200-token limit", "Invite mailbox", "Rate limits"). Pure code.

export const BUCKET_CAPACITY = 20;
export const BUCKET_REFILL_PER_SECOND = 5;

/** At most this many connections hold one token. */
export const MAX_HOLDERS_PER_TOKEN = 4;

/** At most this many live mailboxes (one row each); while they are stored, every offer write fails with `mailbox_full`. */
export const MAILBOX_MAX_LIVE = 2_000;
/**
 * At most this many live mailboxes were offered by one IP pseudonym; the next offer of that pseudonym fails with `mailbox_full` (review finding: the global cap had no share
 * per pseudonym, so one address could keep it full with about 0.7 offers a minute; proposal, the owner decides the number).
 */
export const MAILBOX_MAX_LIVE_PER_PSEUDONYM = 20;
/** A mailbox lives 48 hours from its offer; all five slots share this expiry. */
export const MAILBOX_TTL_MS = 172_800_000;
/**
 * The owner key of the mailbox tags (owner decision 2026-12-19) rotates once it is this old: 49 hours = the 48 hours of a mailbox plus the 1 hour
 * until the clean-up, so a row never outlives two keys.
 */
export const MAILBOX_OWNER_KEY_ROTATE_MS = 176_400_000;
/** The clean-up alarm runs this long after the earliest expiry, so that rows expiring in between go in one run. At most 1 hour (spec). */
export const MAILBOX_CLEANUP_SLACK_MS = 1_800_000;
/** A clean-up run that failed sets its retry this far ahead; at most the slack, so that the 1 hour bound holds. */
export const MAILBOX_CLEANUP_RETRY_MS = 300_000;

/** TURN credentials issued per UTC day, all users together; above it `turn` fails closed. */
export const TURN_DAILY_BUDGET = 200;

/** Open connections per IP pseudonym and in total (one DO shard, 128 MB). */
export const MAX_CONNECTIONS_PER_PSEUDONYM = 8;
export const MAX_CONNECTIONS = 1000;

/** The bucket that all connections of one IP pseudonym share. */
export const PSEUDONYM_BUCKET_CAPACITY = 40;
export const PSEUDONYM_BUCKET_REFILL_PER_SECOND = 2;

/** More `rate_limited` replies than this on one connection close it with 1008. */
export const MAX_RATE_LIMITED_REPLIES = 100;

/**
 * More `rate_limited` replies than this within RATE_LIMITED_BURST_WINDOW_MS on one connection close it with 1008 (review finding "refused frames are still billed"; proposal).
 * A refused frame is billed like an accepted one, so a client that floods and reconnects would otherwise cost 20 accepted and 101 refused frames per connection.
 * The window lives in memory only: an eviction starts it again, and the lifetime count above still holds.
 */
export const MAX_RATE_LIMITED_BURST = 10;
export const RATE_LIMITED_BURST_WINDOW_MS = 10_000;

/** Period of the three `ratelimit` bindings, reported as `retryAfter`. */
export const RATE_LIMIT_PERIOD_SECONDS = 60;

export const TURN_TIMEOUT_MS = 5_000;

/** A connection that holds no token and sent no frame for this long is closed with 4001 by the next upgrade (spec, "Connections", idle timeout; proposal). */
export const IDLE_TIMEOUT_MS = 60_000;

/** Credential window (spec, "TURN credentials"; owner decision D9): at most this many credentials in any window, all users together. */
export const TURN_WINDOW_MS = 600_000;
export const TURN_WINDOW_MAX = 10;

/** Connect delay (spec, "Connect delay"; D10): from 3,000 ms to 60,000 ms by the load, the upgrades of the 60,000 ms before. */
export const CONNECT_DELAY_MIN_MS = 3_000;
export const CONNECT_DELAY_MAX_MS = 60_000;
export const LOAD_WINDOW_MS = 60_000;
/** The delay stays at its minimum while the load is at most this; above it, +1,000 ms per started step of 20 upgrades. */
export const LOAD_FREE_UPGRADES = 60;
const LOAD_STEP_UPGRADES = 20;
const LOAD_STEP_MS = 1_000;

/** The connect delay in ms for a load of `n` accepted upgrades in the last 60,000 ms. */
export function connectDelayMs(n: number): number {
  if (n <= LOAD_FREE_UPGRADES) return CONNECT_DELAY_MIN_MS;
  return Math.min(CONNECT_DELAY_MAX_MS, CONNECT_DELAY_MIN_MS + LOAD_STEP_MS * Math.ceil((n - LOAD_FREE_UPGRADES) / LOAD_STEP_UPGRADES));
}

/** A connection that holds at least one token and sent no billed frame for this long is closed with 4004 by the next upgrade (spec, "Connections"; D11; proposal). */
export const LONG_IDLE_TIMEOUT_MS = 1_800_000;

/** Traffic limit (spec, "Connections"; D11; proposal): bytes of billed frames other than `app` frames per connection and window. */
export const TRAFFIC_LIMIT_BYTES = 1_000_000;
export const TRAFFIC_WINDOW_MS = 600_000;

/** WebSocket relay rooms (spec, "Relay mode and the WebSocket relay"; D12; proposals). */
export const ROOM_TTL_MS = 7_200_000;
export const ROOM_BYTES = 4_000_000;
export const DAY_BYTES_PER_TOKEN = 16_000_000;
export const MAX_OPEN_ROOMS_PER_PSEUDONYM = 3;
/** A live room with less time than this left is renewed by the next room.open (review finding P4). */
export const ROOM_RENEW_BELOW_MS = 1_800_000;
export const MAX_DAY_RECORDS = 10_000;
/**
 * The retention alarm clears the IP pseudonym of a room's opener this long after the room's expiry at the latest (privacy finding on retention).
 * Rooms that expire within this slack of the first one share one alarm run, so the runs of this kind are at least this far apart: at most 288 a day.
 */
export const RETENTION_SLACK_MS = 300_000;

const MILLI = 1000;

/**
 * Token bucket per connection. Integer arithmetic in thousandths of a token, so that the refill
 * is exact: at 5 tokens per second, 1 millisecond is 5 thousandths.
 */
export class TokenBucket {
  private level: number;
  private last: number;

  constructor(
    nowMs: number,
    private readonly capacity = BUCKET_CAPACITY,
    private readonly refillPerSecond = BUCKET_REFILL_PER_SECOND,
  ) {
    this.last = nowMs;
    this.level = capacity * MILLI;
  }

  private refill(nowMs: number): void {
    if (nowMs > this.last) {
      this.level = Math.min(this.capacity * MILLI, this.level + (nowMs - this.last) * this.refillPerSecond);
      this.last = nowMs;
    }
  }

  /** Takes one token; false when the bucket is empty. */
  take(nowMs: number): boolean {
    this.refill(nowMs);
    if (this.level < MILLI) return false;
    this.level -= MILLI;
    return true;
  }

  /** Seconds until one token is available, rounded up, at least 1. */
  retryAfterSeconds(): number {
    const missing = Math.max(0, MILLI - this.level);
    return Math.max(1, Math.ceil(missing / this.refillPerSecond / 1000));
  }
}
