// Owner's decision D10 of 2026-12-09 (spec "Connect delay", "Transport" row "Connect delay", criteria 52 and 53, rule C5).
// Expected values come from the spec text, never from the output of the code under test.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { closeAll, connectUnclaimed, freshB16, freshIp, open, ORIGIN, setClock, stub, wrap, type Client } from "../support/client";

// A new object per test: the load of the connect delay lives in memory, and every test counts upgrades at the same fixed clock.
beforeEach(async () => {
  await runInDurableObject(stub(), () => {}); // the object must run before it can be evicted
  await evictDurableObject(stub());
});
afterEach(async () => {
  closeAll();
  await setClock(null);
});

const T0 = 1_800_000_000_000; // a multiple of 1,000 ms, so that the per-second count has no rounding at its edge
const settle = () => new Promise((r) => setTimeout(r, 80));
type Bucket = { level: number };
const bucketOf = (inst: Rendezvous, pseudonym: string): Bucket | undefined => (inst as unknown as { pseudonyms: Map<string, { bucket: Bucket }> }).pseudonyms.get(pseudonym)?.bucket;

describe("criterion 52: the connect delay is enforced", () => {
  it("with a load of 0, hello carries wait 3000", async () => {
    await setClock(T0);
    const A = await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true });
    expect((await A.waitFor((f) => f.t === "hello")).wait).toBe(3000);
  });

  it("a claim at accept + 2,999 ms drops the connection with 4002, gets no reply and takes no token from a bucket", async () => {
    await setClock(T0);
    const ip = freshIp();
    await connectUnclaimed(ip); // keeps the pseudonym, and so its shared bucket, alive after A is gone
    const A = await connectUnclaimed(ip, ORIGIN, { keepDelay: true });
    await A.waitFor((f) => f.t === "hello");
    const p = await runInDurableObject(stub(), (_i: Rendezvous, state) => (state.getWebSockets()[0]!.deserializeAttachment() as { p: string }).p);
    const before = await runInDurableObject(stub(), (inst: Rendezvous) => bucketOf(inst, p)?.level);
    await setClock(T0 + 2_999);
    A.send({ t: "claim", id: 1, connId: freshB16() });
    const closed = await A.waitClosed();
    expect(closed.code).toBe(4002);
    expect(closed.reason).toMatch(/^[\x20-\x7e]{1,123}$/); // spec "Left to the builder": a fixed ASCII text of at most 123 bytes
    expect(A.frames.map((f) => f.t)).toEqual(["hello"]); // no reply
    const after = await runInDurableObject(stub(), (inst: Rendezvous) => bucketOf(inst, p)?.level);
    expect(before).toBe(40_000); // a full bucket of the pseudonym: 40 tokens in thousandths
    expect(after).toBe(before); // no token taken
  });

  it("a claim at accept + 3,000 ms gets ok", async () => {
    await setClock(T0);
    const A = await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true });
    await setClock(T0 + 3_000);
    expect(await A.request({ t: "claim", connId: freshB16() })).toMatchObject({ t: "ok" });
    expect(A.closed).toBeNull();
  });

  it("every billed frame counts, not only a claim: a binary frame, a subscribe and a ping in another form at accept + 2,999 ms give 4002 (the delay is the first check)", async () => {
    for (const frame of [new Uint8Array([1, 2, 3]).buffer, JSON.stringify({ t: "subscribe", tokens: [freshB16()] }), '{"t":"ping" }', "{not json", "x".repeat(40_000)]) {
      await setClock(T0);
      const A = await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true });
      await setClock(T0 + 2_999);
      A.ws.send(frame);
      expect((await A.waitClosed()).code, typeof frame === "string" ? frame.slice(0, 20) : "binary").toBe(4002);
    }
  });

  it("an exact ping at accept + 1,000 ms gets pong and closes nothing", async () => {
    await setClock(T0);
    const A = await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true });
    await setClock(T0 + 1_000);
    await A.sync();
    expect(A.closed).toBeNull();
  });

  it("the same holds when the DO is evicted between the accept and the frame", async () => {
    await setClock(T0);
    const [A, B] = [await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true }), await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true })] as [Client, Client];
    await evictDurableObject(stub());
    await setClock(T0 + 2_999);
    A.send({ t: "claim", id: 1, connId: freshB16() });
    expect((await A.waitClosed()).code).toBe(4002);
    await setClock(T0 + 3_000);
    expect(await B.request({ t: "claim", connId: freshB16() })).toMatchObject({ t: "ok" });
  });

  it("the end of the delay counts from the accept of each connection: a connection accepted 2,000 ms later waits until accept + 3,000 ms", async () => {
    await setClock(T0);
    await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true });
    await setClock(T0 + 2_000);
    const B = await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true });
    await setClock(T0 + 4_999);
    B.send({ t: "claim", id: 1, connId: freshB16() });
    expect((await B.waitClosed()).code).toBe(4002);
  });
});

describe("criterion 53: the delay grows with the load (the accepted upgrades of the 60,000 ms before)", () => {
  /** Opens `n` upgrades at the current clock and returns the `wait` of each hello, in order. */
  async function waits(n: number): Promise<number[]> {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const c = await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true });
      out.push((await c.waitFor((f) => f.t === "hello")).wait);
    }
    return out;
  }
  // Table of criterion 53: 3,000 ms for n = 0 and n = 60, 4,000 ms for n = 61 and n = 80, 5,000 ms for n = 81. The upgrade with index i has a load of i.
  it("the upgrades with a load of 0 to 100 get 3,000 (0 to 60), 4,000 (61 to 80) and 5,000 ms (81 to 100)", async () => {
    await setClock(T0);
    const got = await waits(101);
    const want = Array.from({ length: 101 }, (_, i) => (i <= 60 ? 3_000 : i <= 80 ? 4_000 : 5_000));
    expect(got).toEqual(want);
  });
  it("the count covers 60,000 ms: at +59,999 ms the old upgrades still count, at +60,000 ms they do not", async () => {
    await setClock(T0);
    await waits(62); // 62 upgrades: the next one has a load of 62
    await setClock(T0 + 59_999);
    expect((await waits(1))[0]).toBe(4_000);
    await setClock(T0 + 60_000);
    expect((await waits(1))[0]).toBe(3_000); // the 62 upgrades of T0 are 60,000 ms old; the one at +59,999 is the only one left
  });
  it("after 61,000 ms without an upgrade, the next wait is 3,000 ms", async () => {
    await setClock(T0);
    await waits(90);
    await setClock(T0 + 61_000);
    expect((await waits(1))[0]).toBe(3_000);
  });
  it("only accepted upgrades count: upgrades that the caps refuse do not raise the load", async () => {
    await setClock(T0);
    const ip = freshIp();
    for (let i = 0; i < 8; i++) await connectUnclaimed(ip, ORIGIN, { keepDelay: true });
    for (let i = 0; i < 12; i++) expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": ip })).status, `refused ${i}`).toBe(429);
    await waits(52); // 8 + 52 = 60 accepted upgrades; with the 12 refused ones the load would be 72
    expect((await waits(1))[0]).toBe(3_000);
  });
  it("the load is lost with the memory of the DO (spec: the count starts again at 0 after an eviction)", async () => {
    await setClock(T0);
    await waits(70);
    await evictDurableObject(stub());
    expect((await waits(1))[0]).toBe(3_000);
  });
});

describe("the idle time of a connection counts from the end of its delay (criterion 48)", () => {
  it("with wait 3,000 ms and the accept at t1, an upgrade at t1 + 62,999 ms leaves a connection without a frame open, and one at t1 + 63,000 ms closes it with 4001", async () => {
    await setClock(T0);
    const A = await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true });
    await setClock(T0 + 62_999);
    const r1 = await open({ Origin: ORIGIN, "CF-Connecting-IP": freshIp() });
    wrap(r1.webSocket!).close();
    await settle();
    expect(A.closed).toBeNull();
    await setClock(T0 + 63_000);
    const r2 = await open({ Origin: ORIGIN, "CF-Connecting-IP": freshIp() });
    wrap(r2.webSocket!).close();
    expect((await A.waitClosed()).code).toBe(4001);
  });
});
