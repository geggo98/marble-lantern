// Server-side limits (spec: sections "Presence, relay and the 200-token limit", "Invite mailbox", "Rate limits"). Pure code.

export const BUCKET_CAPACITY = 20;
export const BUCKET_REFILL_PER_SECOND = 5;

/** At most this many connections hold one token. */
export const MAX_HOLDERS_PER_TOKEN = 4;

/** At most this many live mailboxes (one row each); while they are stored, every offer write fails with `mailbox_full`. */
export const MAILBOX_MAX_LIVE = 2_000;
/** A mailbox lives 48 hours from its offer; all five slots share this expiry. */
export const MAILBOX_TTL_MS = 172_800_000;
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

/** Period of the three `ratelimit` bindings, reported as `retryAfter`. */
export const RATE_LIMIT_PERIOD_SECONDS = 60;

export const TURN_TIMEOUT_MS = 5_000;

/** A connection that holds no token and sent no frame for this long is closed with 4001 by the next upgrade (spec, "Connections", idle timeout; proposal). */
export const IDLE_TIMEOUT_MS = 60_000;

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
