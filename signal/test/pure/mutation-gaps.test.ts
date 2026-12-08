// Tests added by the manual mutation check (skill `testing`): each kills a mutant that the earlier suite let survive.
// The mutant is named in the "Contribution" line. Expected values come from the named source, never from the code under test.
import { describe, expect, it } from "vitest";
import { normaliseIp } from "../../src/ip";
import { TokenBucket } from "../../src/limits";
import { requestIceServers, type FetchLike } from "../../src/turn";

describe("normaliseIp: the boundary of the groups next to '::'", () => {
  // Oracle: RFC 4291, section 2.2: "The use of '::' indicates one or more groups of 16 bits of zeros". So 7 explicit groups plus '::' are
  // legal (the '::' stands for the 8th group) and 8 explicit groups plus '::' are not.
  // Contribution: kills the mutant `head.length + tail.length >= 7` in src/ip.ts (parseIpv6). No coverage gain; both branches were covered.
  it("accepts 7 groups and '::' at the end and at the start (ON point)", () => {
    expect(normaliseIp("1:2:3:4:5:6:7::")).toBe("1:2:3:4::/64");
    expect(normaliseIp("::2:3:4:5:6:7:8")).toBe("0:2:3:4::/64");
  });
  it("refuses 8 groups and '::' (OFF point)", () => {
    expect(normaliseIp("1:2:3:4:5:6:7:8::")).toBe("unknown");
    expect(normaliseIp("::1:2:3:4:5:6:7:8")).toBe("unknown");
  });
});

describe("TokenBucket: refill after an idle period, and retryAfter on a bucket that holds a token", () => {
  // Oracle: the token bucket of spec, section "Rate limits": capacity c, refill r tokens per second, so one token needs exactly 1000 / r ms.
  // With capacity 2 and refill 1 per second: 1000 ms. A bucket that sat idle is full (2 tokens), never fuller.
  // Contribution: kills the mutant `Math.min(this.capacity * MILLI + 1, ...)` in TokenBucket.refill. No coverage gain.
  it("after idling, draining the 2 tokens and waiting 999 ms a frame is refused; at 1000 ms one passes (OFF and ON point)", () => {
    const b = new TokenBucket(0, 2, 1);
    expect(b.take(100_000)).toBe(true);
    expect(b.take(100_000)).toBe(true);
    expect(b.take(100_000)).toBe(false);
    expect(b.take(100_999)).toBe(false);
    expect(b.take(101_000)).toBe(true);
  });
  // Oracle: spec, section "Server to client", row `error`: retryAfter is "rounded up to whole seconds, at least 1".
  // Contribution: kills the mutant `Math.max(0, Math.ceil(...))` in TokenBucket.retryAfterSeconds (a bucket that holds a token has nothing missing: ceil(0) = 0).
  it("retryAfterSeconds is 1 for a bucket that is full", () => {
    expect(new TokenBucket(0).retryAfterSeconds()).toBe(1);
  });
});

describe("requestIceServers: every entry of an urls array must be a string", () => {
  // Oracle: W3C WebRTC, RTCIceServer: `urls` is a DOMString or a sequence of DOMString; spec, goal c, O9: a provider answer of another shape gives turn_unavailable.
  // Contribution: kills the mutant `urls.some(...)` in cleanIceServer (src/turn.ts). No coverage gain.
  it("an urls array with one string and one number gives null", async () => {
    const f: FetchLike = async () => ({ ok: true, status: 201, text: async () => JSON.stringify({ iceServers: [{ urls: ["stun:localhost:3478", 5] }] }) });
    expect(await requestIceServers({ TURN_KEY_ID: "k", TURN_KEY_API_TOKEN: "t" }, 600, 5000, f)).toBeNull();
  });
  it("an urls array of strings only passes", async () => {
    const f: FetchLike = async () => ({ ok: true, status: 201, text: async () => JSON.stringify({ iceServers: [{ urls: ["stun:localhost:3478", "stun:stun.cloudflare.com:3478"] }] }) });
    expect(await requestIceServers({ TURN_KEY_ID: "k", TURN_KEY_API_TOKEN: "t" }, 600, 5000, f)).toEqual([{ urls: ["stun:localhost:3478", "stun:stun.cloudflare.com:3478"] }]);
  });
});
