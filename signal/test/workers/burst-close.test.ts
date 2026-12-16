import { afterEach, describe, expect, it } from "vitest";
import { closeAll, connectUnclaimed, freshB16, setClock, stub, type Client } from "../support/client";

afterEach(async () => {
  closeAll();
  await setClock(null);
});

// Review finding "refused frames are still billed as DO requests while the buckets bound only accepted frames" (security, important):
// every frame that reaches the DO is billed, also a refused one, so the 100-reply lifetime rule alone lets a client that reconnects
// 20 times in 60 s send 20 accepted and 101 refused frames on each connection. Mitigation (proposal, owner decides the numbers):
// more than MAX_RATE_LIMITED_BURST (10) rate_limited replies within RATE_LIMITED_BURST_WINDOW_MS (10,000 ms) close the connection with 1008.
// Oracle: the finding's fix ("close the socket after N refused frames within a window") with N = 10 and a window of 10,000 ms; the numbers are
// the proposal of this change, written as literals here and not read from the code. A reply is in the window while its age is below 10,000 ms.
// Contribution: the new branch `refusedAt.length > MAX_RATE_LIMITED_BURST` in Rendezvous.error (both outcomes) and the pruning of old replies.
describe("burst close: more than 10 rate_limited replies within 10,000 ms close the connection with 1008 (review finding, proposal)", () => {
  /** Sends `n` frames with the clock held at `t`; unclaimed, so that accepted frames get not_claimed. */
  let nextFrameId = 1000;
  const sendFrames = async (c: Client, n: number) => {
    let last = 0;
    for (let i = 0; i < n; i++) {
      last = nextFrameId++;
      c.send({ t: "unsubscribe", id: last, tokens: [freshB16()] });
    }
    await c.waitFor((f) => f.id === last);
  };
  const refused = (c: Client) => c.frames.filter((f) => f.code === "rate_limited");

  it("the 10th refusal in the window leaves the connection open, the 11th is followed by close 1008", async () => {
    await setClock(Date.now());
    const c = await connectUnclaimed();
    await sendFrames(c, 30); // 20 pass, 10 are refused
    await c.sync();
    expect(refused(c)).toHaveLength(10);
    expect(c.closed).toBeNull();
    c.send({ t: "unsubscribe", id: nextFrameId++, tokens: [freshB16()] });
    expect((await c.waitClosed()).code).toBe(1008);
    expect(refused(c)).toHaveLength(11);
  });

  it("10 refusals, then the clock at 9,999 ms later: the 11th refusal is within the window and closes", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const c = await connectUnclaimed();
    await sendFrames(c, 30);
    expect(refused(c)).toHaveLength(10);
    await setClock(t0 + 9_999); // the bucket of the connection is full again: 20 pass, the 21st is refused
    await sendFrames(c, 21);
    expect((await c.waitClosed()).code).toBe(1008);
    expect(refused(c)).toHaveLength(11);
  });

  it("10 refusals, then the clock exactly 10,000 ms later: the old refusals are out of the window, 10 more are allowed and the 11th closes", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const c = await connectUnclaimed();
    await sendFrames(c, 30);
    expect(refused(c)).toHaveLength(10);
    await setClock(t0 + 10_000);
    await sendFrames(c, 30); // 20 pass, 10 refused
    await c.sync();
    expect(refused(c)).toHaveLength(20);
    expect(c.closed).toBeNull();
    c.send({ t: "unsubscribe", id: nextFrameId++, tokens: [freshB16()] });
    expect((await c.waitClosed()).code).toBe(1008);
    expect(refused(c)).toHaveLength(21);
  });

  it("a connection that is evicted between refusals starts the window again, and the lifetime count of 100 still holds", async () => {
    const { evictDurableObject } = await import("cloudflare:test");
    const t0 = Date.now();
    await setClock(t0);
    const c = await connectUnclaimed();
    await sendFrames(c, 30);
    expect(refused(c)).toHaveLength(10);
    await evictDurableObject(stub());
    await setClock(t0);
    await sendFrames(c, 30); // a new instance: a full bucket again, 20 pass and 10 are refused, and the count of the window starts at 0
    await c.sync();
    expect(refused(c)).toHaveLength(20);
    expect(c.closed).toBeNull();
  });
});
