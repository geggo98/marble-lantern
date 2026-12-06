import { describe, expect, it } from "vitest";
import {
  BUCKET_CAPACITY,
  BUCKET_REFILL_PER_SECOND,
  MAILBOX_CLEANUP_SLACK_MS,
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
