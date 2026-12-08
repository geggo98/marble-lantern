// Property-based tests of the token bucket (src/limits.ts).
// Oracle: spec docs/plans/2026-12-06-signal-worker.spec.md, section "Rate limits": a bucket of capacity C refills R tokens
// per second, so in any window of T milliseconds it passes at most C + floor(R * T / 1000) frames, and a client that
// stays at or below R frames per second after a burst of at most C is never refused (goal e, honest pacing).
// Numbers are written as literals from the spec table (connection 20 and 5; pseudonym 40 and 2), not imported.
import { describe, expect, it } from "vitest";
import { TokenBucket } from "../../src/limits";
import { fc, params } from "../support/prop";

const BUCKETS = [
  { name: "connection", cap: 20, rate: 5 },
  { name: "pseudonym", cap: 40, rate: 2 },
] as const;
const bucketKind = fc.constantFrom(...BUCKETS);

describe("TokenBucket bounds (spec, 'Rate limits')", () => {
  // Oracle: spec "Rate limits": a bucket of capacity C and refill R per second holds at most C tokens at any time, so ANY window of takes (not only the first)
  // passes at most C + floor(R * window / 1000) frames. The step size is drawn first so that dense sequences (1 ms steps) and idle gaps both occur.
  it("in every window of a sequence of takes at most capacity + floor(rate * window length) frames pass, for dense and sparse clocks", () => {
    fc.assert(
      fc.property(
        bucketKind,
        fc.constantFrom(1, 10, 50, 200, 3000),
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 100, maxLength: 200 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        (b, maxStep, fractions, t0) => {
          const bucket = new TokenBucket(t0, b.cap, b.rate);
          const times: number[] = [];
          const passed: number[] = [];
          let t = t0;
          for (const f of fractions) {
            t += Math.floor(f * maxStep);
            times.push(t);
            passed.push(bucket.take(t) ? 1 : 0);
          }
          for (let i = 0; i < times.length; i++) {
            let n = 0;
            for (let j = i; j < times.length; j++) {
              n += passed[j]!;
              const bound = b.cap + Math.floor((b.rate * (times[j]! - times[i]!)) / 1000);
              if (n > bound) throw new Error(`${b.name}: window ${i}..${j} passed ${n} frames, the bound is ${bound}`);
            }
          }
        },
      ),
      params(400),
    );
  });

  it("a clock that jumps back mints no tokens: the bound holds against the latest time seen", () => {
    fc.assert(
      fc.property(bucketKind, fc.array(fc.integer({ min: -2000, max: 3000 }), { maxLength: 200 }), (b, deltas) => {
        const t0 = 10_000_000;
        const bucket = new TokenBucket(t0, b.cap, b.rate);
        let t = t0;
        let latest = t0;
        let passed = 0;
        for (const d of deltas) {
          t += d;
          latest = Math.max(latest, t);
          if (bucket.take(t)) passed++;
        }
        expect(passed).toBeLessThanOrEqual(b.cap + Math.floor((b.rate * (latest - t0)) / 1000));
      }),
      params(500),
    );
  });

  // Oracle: spec goal (b), availability: the Durable Object reads Date.now(), which can step back (clock adjustment). A step back must not take tokens away,
  // so every decision equals the decision of a bucket that is shown only the running maximum of the times.
  it("a clock that steps back changes no decision: the bucket behaves as if it saw the latest time seen so far", () => {
    fc.assert(
      fc.property(bucketKind, fc.array(fc.integer({ min: -1500, max: 600 }), { minLength: 60, maxLength: 150 }), (b, deltas) => {
        const t0 = 10_000_000;
        const real = new TokenBucket(t0, b.cap, b.rate);
        const envelope = new TokenBucket(t0, b.cap, b.rate);
        let t = t0;
        let latest = t0;
        deltas.forEach((d, i) => {
          t += d;
          latest = Math.max(latest, t);
          expect(real.take(t), `take ${i} at ${t} (latest ${latest})`).toBe(envelope.take(latest));
        });
      }),
      params(500),
    );
  });

  // Oracle: spec "Server to client", row error: retryAfter is "the time until the bucket that refused holds one token again ... rounded up to whole seconds, at least 1".
  // The production buckets (5 and 2 per second) never miss more than 1 s, so the rounding is shown with a slower bucket of the same class: 0.4 tokens a second needs 2,500 ms.
  it("retryAfter is the time to the next token rounded up to whole seconds: 2,500 ms give 3 s, and the token is there at 2,500 ms and not at 2,499 ms", () => {
    const b = new TokenBucket(0, 1, 0.4);
    expect(b.take(0)).toBe(true);
    expect(b.take(0)).toBe(false);
    expect(b.retryAfterSeconds()).toBe(3);
    expect(b.take(2499)).toBe(false);
    expect(b.take(2500)).toBe(true);
  });

  it("with the clock held still, exactly `capacity` frames pass and the next is refused (ON and OFF point)", () => {
    for (const b of BUCKETS) {
      const bucket = new TokenBucket(5_000, b.cap, b.rate);
      for (let i = 1; i <= b.cap; i++) expect(bucket.take(5_000), `${b.name} frame ${i}`).toBe(true);
      expect(bucket.take(5_000), `${b.name} frame ${b.cap + 1}`).toBe(false);
    }
  });

  it("honest pacing: a burst of at most `capacity`, then one frame every 1000 / rate ms for 10 minutes, is never refused", () => {
    fc.assert(
      fc.property(bucketKind, fc.integer({ min: 0, max: 40 }), (b, burstWanted) => {
        const burst = Math.min(burstWanted, b.cap);
        const bucket = new TokenBucket(0, b.cap, b.rate);
        for (let i = 0; i < burst; i++) expect(bucket.take(0), `burst ${i}`).toBe(true);
        const gap = 1000 / b.rate; // 200 ms and 500 ms: whole milliseconds
        for (let t = gap; t <= 600_000; t += gap) {
          if (!bucket.take(t)) throw new Error(`${b.name}: refused at ${t} ms after a burst of ${burst}`);
        }
      }),
      params(80),
    );
  });

  it("the 41st frame at once from a pseudonym is refused with retryAfter 1 (goal e)", () => {
    const bucket = new TokenBucket(0, 40, 2);
    for (let i = 0; i < 40; i++) bucket.take(0);
    expect(bucket.take(0)).toBe(false);
    expect(bucket.retryAfterSeconds()).toBe(1);
  });

  it("retryAfter is at least 1, and a client that waits that long after a refusal passes", () => {
    fc.assert(
      fc.property(bucketKind, fc.array(fc.integer({ min: 0, max: 400 }), { minLength: 30, maxLength: 120 }), (b, steps) => {
        const bucket = new TokenBucket(0, b.cap, b.rate);
        let t = 0;
        for (const s of steps) {
          t += s;
          if (!bucket.take(t)) {
            const wait = bucket.retryAfterSeconds();
            expect(Number.isInteger(wait) && wait >= 1).toBe(true);
            expect(bucket.take(t + wait * 1000), `${b.name}: still refused after ${wait} s`).toBe(true);
            return; // one refusal per run is enough; later steps start from a different state
          }
        }
      }),
      params(400),
    );
  });
});
