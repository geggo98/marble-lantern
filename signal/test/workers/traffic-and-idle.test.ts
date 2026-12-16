// Owner's decision D11 of 2026-12-09 (spec "Connections": traffic limit and long idle timeout; "Close codes" 4003 and 4004; criteria 54 and 55).
// Expected values come from the spec text, never from the output of the code under test. Every bound is tested on both sides (ON and OFF point).
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { closeAll, connect, connectUnclaimed, freshB16, freshIp, open, ORIGIN, setClock, socketOf, stub, wrap, type Client } from "../support/client";

afterEach(async () => {
  closeAll();
  await setClock(null);
});

const T0 = 1_800_000_000_000;
const settle = () => new Promise((r) => setTimeout(r, 80));
async function upgradeAt(ms: number): Promise<number> {
  await setClock(ms);
  const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": freshIp() });
  if (res.webSocket) wrap(res.webSocket).close();
  return res.status;
}
/** A frame of exactly `n` UTF-8 bytes that is a ping in another form: billed, answered with pong. n >= 14. */
const pingOf = (n: number): string => `{"t":"ping"${" ".repeat(n - 12)}}`;

describe("criterion 54: long idle timeout, 30 minutes without a billed frame while a token is held (proposal)", () => {
  it("holds one token, last billed frame at t0: open at t0 + 1,799,999 ms, closed with 4004 at t0 + 1,800,000 ms", async () => {
    await setClock(T0);
    const A = await connect();
    await A.request({ t: "subscribe", tokens: [freshB16()] });
    expect(await upgradeAt(T0 + 1_799_999)).toBe(101);
    await settle();
    expect(A.closed).toBeNull();
    expect(await upgradeAt(T0 + 1_800_000)).toBe(101);
    const closed = await A.waitClosed();
    expect(closed.code).toBe(4004);
    expect(closed.reason).toMatch(/^[\x20-\x7e]{1,123}$/); // spec "Left to the builder": a fixed ASCII text of at most 123 bytes
  });
  it("the same across an eviction between the last frame and the upgrade", async () => {
    await setClock(T0);
    const A = await connect();
    await A.request({ t: "subscribe", tokens: [freshB16()] });
    await evictDurableObject(stub());
    expect(await upgradeAt(T0 + 1_799_999)).toBe(101);
    await settle();
    expect(A.closed).toBeNull();
    await evictDurableObject(stub());
    expect(await upgradeAt(T0 + 1_800_000)).toBe(101);
    expect((await A.waitClosed()).code).toBe(4004);
  });
  it("a billed frame that is no subscribe moves the time: a relay on a token not held at t0 + 1,000,000 ms moves the close to t0 + 2,800,000 ms, also across an eviction", async () => {
    await setClock(T0);
    const A = await connect();
    await A.request({ t: "subscribe", tokens: [freshB16()] });
    await setClock(T0 + 1_000_000);
    expect((await A.request({ t: "relay", token: freshB16(), blob: "AA" })).code).toBe("not_subscribed");
    await evictDurableObject(stub());
    expect(await upgradeAt(T0 + 2_799_999)).toBe(101);
    await settle();
    expect(A.closed).toBeNull();
    expect(await upgradeAt(T0 + 2_800_000)).toBe(101);
    expect((await A.waitClosed()).code).toBe(4004);
  });
  it("an exact ping does not move the time", async () => {
    await setClock(T0);
    const A = await connect();
    await A.request({ t: "subscribe", tokens: [freshB16()] });
    await setClock(T0 + 1_000_000);
    await A.sync();
    expect(await upgradeAt(T0 + 1_800_000)).toBe(101);
    expect((await A.waitClosed()).code).toBe(4004);
  });
  it("the check runs before the caps: 8 connections of one address that hold a token, the ninth upgrade of that address gets 429 and closes them", async () => {
    const ip = freshIp();
    await setClock(T0);
    const cs: Client[] = [];
    for (let i = 0; i < 8; i++) {
      const c = await connect(ip);
      await c.request({ t: "subscribe", tokens: [freshB16()] });
      cs.push(c);
    }
    await setClock(T0 + 1_799_999);
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": ip })).status).toBe(429);
    await settle();
    for (const c of cs) expect(c.closed).toBeNull();
    await setClock(T0 + 1_800_000);
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": ip })).status).toBe(429);
    for (const c of cs) expect((await c.waitClosed()).code).toBe(4004);
  });
  it("the 4004 close drops the connection: its tokens are released at once and its later frames are ignored", async () => {
    await setClock(T0);
    const T = freshB16();
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await setClock(T0 + 1_000);
    await B.request({ t: "relay", token: T, blob: "AA" }); // B's last frame at +1,000 ms
    const closeCodes: number[] = [];
    const ws = await runInDurableObject(stub(), (_i: Rendezvous, state) => {
      const w = socketOf(state, A);
      (w as unknown as { close: (code: number) => void }).close = (code) => { closeCodes.push(code); }; // a client that never answers the Close frame
      return w;
    });
    await upgradeAt(T0 + 1_800_000); // A is idle since T0 (its subscribe), B since T0 + 1,000
    await settle();
    expect((await B.waitFor((f) => f.t === "presence" && f.off.includes(T))).off).toEqual([T]);
    expect(B.closed).toBeNull();
    const sent = await runInDurableObject(stub(), async (inst: Rendezvous) => {
      const out: string[] = [];
      (ws as unknown as { send: (s: string) => void }).send = (s) => { out.push(s); };
      await inst.webSocketMessage(ws, JSON.stringify({ t: "subscribe", id: 1, tokens: [T] }));
      return out;
    });
    expect(sent).toEqual([]);
    expect(closeCodes).toEqual([4004]);
    expect(A.closed).toBeNull(); // the client has not answered the Close frame: the socket is open and its frames are ignored
  });
});

describe("criterion 55: traffic limit, 1,000,000 bytes of frames other than app frames per connection and window of 600,000 ms (proposal)", () => {
  /** Sends `count` pings of `size` bytes, one second apart on the test clock, so that no bucket refuses; waits for each pong. */
  async function burst(c: Client, from: number, count: number, size: number): Promise<number> {
    let t = from;
    for (let i = 0; i < count; i++) {
      await setClock((t += 1_000));
      const before = c.frames.length;
      c.ws.send(pingOf(size));
      await c.waitAfter(before, (f) => f.t === "pong", 3000);
    }
    return t;
  }

  it("50 frames of 20,000 bytes (1,000,000 in all) get their normal replies; the next frame of 14 bytes drops the connection with 4003 and gets no reply", async () => {
    await setClock(T0);
    const A = await connectUnclaimed();
    const t = await burst(A, T0, 50, 20_000);
    expect(A.closed).toBeNull();
    const frames = A.frames.length;
    await setClock(t + 1_000);
    A.ws.send(pingOf(14));
    const closed = await A.waitClosed();
    expect(closed.code).toBe(4003);
    expect(closed.reason).toMatch(/^[\x20-\x7e]{1,123}$/); // spec "Left to the builder": a fixed ASCII text of at most 123 bytes
    expect(A.frames.length).toBe(frames); // no reply
  });
  it("exactly 1,000,000 bytes pass (980,000 + 19,986 + 14), and the next frame drops the connection", async () => {
    await setClock(T0);
    const A = await connectUnclaimed();
    let t = await burst(A, T0, 49, 20_000); // 980,000
    t = await burst(A, t, 1, 19_986); // 999,986
    t = await burst(A, t, 1, 14); // 1,000,000 exactly
    expect(A.closed).toBeNull();
    await setClock(t + 1_000);
    A.ws.send(pingOf(14));
    expect((await A.waitClosed()).code).toBe(4003);
  });
  it("one byte above the limit drops: 999,987 bytes counted, then a frame of 14 bytes makes 1,000,001", async () => {
    await setClock(T0);
    const A = await connectUnclaimed();
    let t = await burst(A, T0, 49, 20_000); // 980,000
    t = await burst(A, t, 1, 19_987); // 999,987
    await setClock(t + 1_000);
    A.ws.send(pingOf(14)); // 1,000,001
    expect((await A.waitClosed()).code).toBe(4003);
  });
  it("a frame that would raise the count above the limit is not handled: no pong, no bucket token, even when it is small", async () => {
    await setClock(T0);
    const A = await connectUnclaimed();
    let t = await burst(A, T0, 49, 20_000); // 980,000
    t = await burst(A, t, 1, 19_990); // 999,990
    await setClock(t + 1_000);
    A.ws.send(pingOf(13)); // 13 bytes would make 1,000,003; a ping in another form, and billed
    expect((await A.waitClosed()).code).toBe(4003);
    expect(A.frames.filter((f) => f.t === "error")).toEqual([]);
  });
  it("the count starts again 600,000 ms after the start of the window: at +599,999 ms the full count still stands, at +600,000 ms it is 0", async () => {
    await setClock(T0);
    const [A, B] = [await connectUnclaimed(), await connectUnclaimed()] as [Client, Client]; // both: window start T0
    await burst(A, T0, 50, 20_000);
    await burst(B, T0, 50, 20_000);
    await setClock(T0 + 599_999);
    A.ws.send(pingOf(14));
    expect((await A.waitClosed()).code).toBe(4003);
    await setClock(T0 + 600_000);
    const before = B.frames.length;
    B.ws.send(pingOf(14));
    await B.waitAfter(before, (f) => f.t === "pong");
    expect(B.closed).toBeNull();
  });
  it("the first window starts at the end of the connect delay: accept at t1, wait 3,000 ms, 1,000,000 bytes counted, a frame at t1 + 602,999 ms drops the connection, one at t1 + 603,000 ms does not", async () => {
    await setClock(T0);
    const [A, B] = [await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true }), await connectUnclaimed(freshIp(), ORIGIN, { keepDelay: true })] as [Client, Client];
    await burst(A, T0 + 2_000, 50, 20_000); // the clock moves a second per frame, the first frame at t1 + 3,000 ms
    await burst(B, T0 + 2_000, 50, 20_000);
    await setClock(T0 + 602_999);
    A.ws.send(pingOf(14));
    expect((await A.waitClosed()).code).toBe(4003);
    await setClock(T0 + 603_000);
    const before = B.frames.length;
    B.ws.send(pingOf(14));
    await B.waitAfter(before, (f) => f.t === "pong");
    expect(B.closed).toBeNull();
  });
  it("the windows follow each other every 600,000 ms from the first start, also after a long silence: a frame at start + 650,000 ms belongs to the window of start + 600,000 ms, which ends at start + 1,200,000 ms", async () => {
    await setClock(T0);
    const [A, B] = [await connectUnclaimed(), await connectUnclaimed()] as [Client, Client]; // both: window start T0
    for (const c of [A, B]) {
      let t = await burst(c, T0 + 649_000, 50, 19_999); // 999,950 bytes, the first frame at T0 + 650,000 ms: the count of the first window is gone
      await setClock(t + 1_000);
      const before = c.frames.length;
      c.ws.send(pingOf(50)); // 1,000,000 bytes exactly
      await c.waitAfter(before, (f) => f.t === "pong");
      expect(c.closed).toBeNull();
    }
    await setClock(T0 + 1_199_999);
    A.ws.send(pingOf(14));
    expect((await A.waitClosed()).code).toBe(4003);
    await setClock(T0 + 1_200_000);
    const before = B.frames.length;
    B.ws.send(pingOf(14));
    await B.waitAfter(before, (f) => f.t === "pong");
    expect(B.closed).toBeNull();
  });
  it("the window start and the count survive a wake-up", async () => {
    await setClock(T0);
    const A = await connectUnclaimed();
    const t = await burst(A, T0, 50, 20_000);
    await evictDurableObject(stub());
    await setClock(t + 1_000);
    A.ws.send(pingOf(14));
    expect((await A.waitClosed()).code).toBe(4003);
  });
  it("mailbox and relay frames count by their UTF-8 bytes, not by their characters", async () => {
    await setClock(T0);
    const A = await connectUnclaimed();
    // 'ä' is 2 bytes in UTF-8, 1 UTF-16 code unit: 15,000 of them in a ping field are 30,000 bytes; 33 such frames are 990,000+ bytes, 34 exceed 1,000,000
    const frame = (n: number) => `{"t":"ping","x":"${"ä".repeat(n)}"}`;
    const bytes = (s: string) => new TextEncoder().encode(s).length;
    expect(bytes(frame(15_000))).toBe(30_019);
    let t = T0;
    for (let i = 0; i < 33; i++) { // 33 x 30,019 = 990,627
      await setClock((t += 1_000));
      const before = A.frames.length;
      A.ws.send(frame(15_000));
      await A.waitAfter(before, (f) => f.t === "pong");
    }
    await setClock((t += 1_000));
    A.ws.send(frame(15_000)); // 1,020,646 > 1,000,000
    expect((await A.waitClosed()).code).toBe(4003);
  });
  it("a frame that a bucket refuses still counts its bytes: the traffic check comes before the buckets (spec, order of checks)", async () => {
    await setClock(T0); // clock held still: the bucket of 20 frames runs empty
    const A = await connectUnclaimed();
    for (let i = 0; i < 30; i++) A.ws.send(pingOf(32_700)); // 981,000 bytes: 20 get pong, 10 get rate_limited (an 11th refusal within 10,000 ms would close with 1008, the burst close)
    await A.waitFor((f) => f.t === "error" && f.code === "rate_limited" && A.frames.filter((g) => g.t === "error").length === 10);
    expect(A.closed).toBeNull();
    A.ws.send(pingOf(32_700)); // 1,013,700: the bucket would refuse it too, but the traffic limit comes first
    expect((await A.waitClosed()).code).toBe(4003);
    expect(A.frames.filter((f) => f.t === "error").length).toBe(10); // no 11th error: dropped, not refused
  });
});
