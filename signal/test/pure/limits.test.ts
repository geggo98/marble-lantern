import { describe, expect, it } from "vitest";
import {
  BUCKET_CAPACITY,
  BUCKET_REFILL_PER_SECOND,
  MAILBOX_CLEANUP_SLACK_MS,
  MAILBOX_MAX_LIVE,
  MAILBOX_TTL_MS,
  MAX_CONNECTIONS,
  MAX_CONNECTIONS_PER_PSEUDONYM,
  MAX_HOLDERS_PER_TOKEN,
  MAX_RATE_LIMITED_BURST,
  MAX_RATE_LIMITED_REPLIES,
  RATE_LIMITED_BURST_WINDOW_MS,
  TURN_DAILY_BUDGET,
  TURN_TIMEOUT_MS,
  PSEUDONYM_BUCKET_CAPACITY,
  PSEUDONYM_BUCKET_REFILL_PER_SECOND,
  TokenBucket,
} from "../../src/limits";

// Source: spec, section "Rate limits": token bucket, capacity 20, refill 5 per second, per connection.
describe("TokenBucket", () => {
  it("has the specified parameters", () => {
    expect([BUCKET_CAPACITY, BUCKET_REFILL_PER_SECOND]).toEqual([20, 5]);
  });

  it("with the clock held still: 20 frames pass, the 21st is refused", () => {
    const b = new TokenBucket(1_000);
    for (let i = 1; i <= 20; i++) expect(b.take(1_000), `frame ${i}`).toBe(true);
    expect(b.take(1_000), "frame 21").toBe(false);
  });

  it("after 1 s, exactly 5 more pass", () => {
    const b = new TokenBucket(1_000);
    for (let i = 0; i < 20; i++) b.take(1_000);
    for (let i = 1; i <= 5; i++) expect(b.take(2_000), `refill ${i}`).toBe(true);
    expect(b.take(2_000), "6th after refill").toBe(false);
  });

  it("refills in proportion: 200 ms give 1 token, 199 ms give none", () => {
    const b = new TokenBucket(0);
    for (let i = 0; i < 20; i++) b.take(0);
    expect(b.take(199)).toBe(false);
    expect(b.take(200)).toBe(true);
    expect(b.take(200)).toBe(false);
  });

  it("never holds more than the capacity, however long it idles", () => {
    const b = new TokenBucket(0);
    b.take(0);
    for (let i = 1; i <= 20; i++) expect(b.take(3_600_000), `frame ${i}`).toBe(true);
    expect(b.take(3_600_000)).toBe(false);
  });

  it("a clock that runs backwards neither refills nor breaks the bucket", () => {
    const b = new TokenBucket(10_000);
    for (let i = 0; i < 20; i++) b.take(10_000);
    expect(b.take(5_000)).toBe(false);
  });

  it("reports the wait until a frame passes, in whole seconds, at least 1", () => {
    const b = new TokenBucket(0);
    for (let i = 0; i < 20; i++) b.take(0);
    expect(b.retryAfterSeconds()).toBe(1); // 1 token = 200 ms, rounded up to 1 s
  });
});

// Source: spec, section "Rate limits", row "Messages per IP pseudonym" (finding "request quota"):
// one shared bucket per IP pseudonym, capacity 40, refill 2 per second.
// Contribution: covers the new constructor parameters of TokenBucket.
describe("TokenBucket with other parameters", () => {
  it("capacity 40 and refill 2 per second: 40 pass, the 41st not, 500 ms give 1 token", () => {
    const b = new TokenBucket(0, PSEUDONYM_BUCKET_CAPACITY, PSEUDONYM_BUCKET_REFILL_PER_SECOND);
    expect([PSEUDONYM_BUCKET_CAPACITY, PSEUDONYM_BUCKET_REFILL_PER_SECOND]).toEqual([40, 2]);
    for (let i = 1; i <= 40; i++) expect(b.take(0), `take ${i}`).toBe(true);
    expect(b.take(0)).toBe(false);
    expect(b.take(499)).toBe(false);
    expect(b.take(500)).toBe(true);
    expect(b.take(500)).toBe(false);
    expect(b.retryAfterSeconds()).toBe(1);
  });
});

// Source: spec, section "Invite mailbox": expired blobs are deleted at the latest 1 hour after
// their expiry. The alarm is set to the earliest expiry plus the slack, so the slack must stay
// within that hour.
describe("clean-up slack", () => {
  it("is positive and at most 1 hour", () => {
    expect(MAILBOX_CLEANUP_SLACK_MS).toBeGreaterThan(0);
    expect(MAILBOX_CLEANUP_SLACK_MS).toBeLessThanOrEqual(3_600_000);
  });
});

// Source: spec, section "Invite mailbox" ("Lifetime, one rule": 172,800,000 ms; "Capacity": 2,000 live
// mailboxes; clean-up alarm at the earliest remaining expiry plus 30 minutes), section "TURN credentials"
// (200 a day, owner's decision of 2026-12-07), section "Connections" (8 per pseudonym, 1,000 in total),
// section "Presence, relay and the 200-token limit" (4 holders per token), section "Failure modes" (5 s).
describe("constants that the spec states as numbers", () => {
  it("mailbox lifetime is 48 hours in milliseconds, the cap 2,000 live mailboxes, the clean-up slack 30 minutes", () => {
    expect(MAILBOX_TTL_MS).toBe(172_800_000);
    expect(MAILBOX_TTL_MS).toBe(48 * 3_600_000);
    expect(MAILBOX_MAX_LIVE).toBe(2000);
    expect(MAILBOX_CLEANUP_SLACK_MS).toBe(1_800_000);
    // expiry + slack is at most 1 hour after the expiry (spec: deleted from storage at the latest 1 hour after)
    expect(MAILBOX_CLEANUP_SLACK_MS).toBeLessThanOrEqual(3_600_000);
  });
  it("the daily TURN budget is 200", () => {
    expect(TURN_DAILY_BUDGET).toBe(200);
  });
  // The burst close is a proposal of this change (review finding on billed refusals): the owner decides the numbers.
  it("burst close: more than 10 rate_limited replies within 10,000 ms", () => {
    expect([MAX_RATE_LIMITED_BURST, RATE_LIMITED_BURST_WINDOW_MS]).toEqual([10, 10_000]);
  });
  it("caps: 4 holders per token, 8 connections per pseudonym, 1,000 in total, 100 rate_limited replies, 5 s TURN timeout", () => {
    expect([MAX_HOLDERS_PER_TOKEN, MAX_CONNECTIONS_PER_PSEUDONYM, MAX_CONNECTIONS, MAX_RATE_LIMITED_REPLIES, TURN_TIMEOUT_MS]).toEqual([4, 8, 1000, 100, 5000]);
  });
});
