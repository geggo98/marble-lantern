import { afterEach, describe, expect, it } from "vitest";
import { b64urlEncode } from "../../src/protocol";
import { blobOfSize, closeAll, connect, freshB32, setClock, type Client } from "../support/client";

afterEach(async () => {
  closeAll();
  await setClock(null);
});

const tokens = (n: number) => Array.from({ length: n }, () => freshB32());
const pad = (n: number) => `{"t":"ping","x":"${"a".repeat(n - 19)}"}`; // 19 bytes of JSON around the padding

describe("criterion 1: hello comes first (ADR 0005)", () => {
  it("carries v 1, the STUN list from STUN_URLS and the three limits, before any other frame", async () => {
    const c = await connect();
    await c.sync();
    expect(c.frames[0]).toEqual({
      t: "hello",
      v: 1,
      stun: [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] }],
      limits: { tokens: 200, blob: 16384, frame: 32768 },
    });
    expect(c.frames.filter((f) => f.t === "hello")).toHaveLength(1);
  });
});

describe("criterion 2: 200 tokens per connection (plan)", () => {
  it("200 distinct tokens succeed", async () => {
    const c = await connect();
    expect((await c.request({ t: "subscribe", tokens: tokens(200) })).t).toBe("ok");
  });
  it("201 fail with too_many_tokens and apply nothing: 200 other tokens still succeed", async () => {
    const c = await connect();
    const r = await c.request({ t: "subscribe", tokens: tokens(201) });
    expect(r).toMatchObject({ t: "error", code: "too_many_tokens" });
    expect((await c.request({ t: "subscribe", tokens: tokens(200) })).t).toBe("ok");
  });
  it("two messages of 150 distinct tokens: the second fails and applies nothing", async () => {
    const c = await connect();
    expect((await c.request({ t: "subscribe", tokens: tokens(150) })).t).toBe("ok");
    const second = tokens(150);
    expect(await c.request({ t: "subscribe", tokens: second })).toMatchObject({ t: "error", code: "too_many_tokens" });
    // nothing of `second` was applied: 50 new tokens still fit (150 + 50 = 200)
    expect((await c.request({ t: "subscribe", tokens: tokens(50) })).t).toBe("ok");
    expect(await c.request({ t: "subscribe", tokens: tokens(1) })).toMatchObject({ code: "too_many_tokens" });
  });
  it("duplicates count once: 150 + 150 with 100 shared make 200 and succeed", async () => {
    const c = await connect();
    const a = tokens(150);
    const b = [...a.slice(0, 100), ...tokens(50)];
    expect((await c.request({ t: "subscribe", tokens: a })).t).toBe("ok");
    expect((await c.request({ t: "subscribe", tokens: b })).t).toBe("ok");
    expect(await c.request({ t: "subscribe", tokens: [...tokens(1)] })).toMatchObject({ code: "too_many_tokens" });
  });
  it("the same token twice in one message counts once", async () => {
    const c = await connect();
    const t = freshB32();
    expect((await c.request({ t: "subscribe", tokens: [t, t] })).t).toBe("ok");
  });
});

describe("criterion 3: token format over the wire (RFC 4648)", () => {
  it("32 bytes are accepted; 31, 33, padded, non-canonical give bad_request", async () => {
    const c = await connect();
    const bytes = (n: number) => b64urlEncode(new Uint8Array(n).fill(7));
    expect((await c.request({ t: "subscribe", tokens: [bytes(32)] })).t).toBe("ok");
    for (const bad of [bytes(31), bytes(33), bytes(32) + "=", "A".repeat(42) + "B"]) {
      expect(await c.request({ t: "subscribe", tokens: [bad] }), bad).toMatchObject({ t: "error", code: "bad_request" });
    }
  });
});

describe("criterion 4: presence only for held tokens (plan, 'Presence and privacy')", () => {
  it("A and B on T see each other on, C on U sees nothing of T, B's close gives A off", async () => {
    const [A, B, C] = [await connect(), await connect(), await connect()] as [Client, Client, Client];
    const T = freshB32();
    const U = freshB32();
    expect(await A.request({ t: "subscribe", tokens: [T] })).toMatchObject({ t: "ok" });
    await A.waitFor((f) => f.t === "presence");
    expect(A.frames.find((f) => f.t === "presence")).toMatchObject({ on: [], off: [] });
    await B.request({ t: "subscribe", tokens: [T] });
    await C.request({ t: "subscribe", tokens: [U] });
    await B.waitFor((f) => f.t === "presence" && f.on.includes(T));
    await A.waitFor((f) => f.t === "presence" && f.on.includes(T));
    await C.sync();
    expect(JSON.stringify(C.frames)).not.toContain(T);
    B.close();
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
    await C.sync();
    expect(JSON.stringify(C.frames)).not.toContain(T);
  });
  it("a joiner is told about tokens that already have a peer, and only about those", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB32();
    const U = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T, U] });
    const p = await B.waitFor((f) => f.t === "presence");
    expect(p.on).toEqual([T]);
  });
  it("a third and fourth holder cause no further presence frames for the earlier two", async () => {
    const [A, B, C] = [await connect(), await connect(), await connect()] as [Client, Client, Client];
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await A.sync();
    const before = A.frames.filter((f) => f.t === "presence").length;
    await C.request({ t: "subscribe", tokens: [T] });
    await A.sync();
    expect(A.frames.filter((f) => f.t === "presence").length).toBe(before);
    C.close();
    B.close();
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
  });
  it("unsubscribe tells the remaining holder off; unsubscribing a token not held is a no-op", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    expect((await B.request({ t: "unsubscribe", tokens: [freshB32()] })).t).toBe("ok");
    await A.sync();
    expect(A.frames.filter((f) => f.t === "presence" && f.off.length > 0)).toHaveLength(0);
    expect((await B.request({ t: "unsubscribe", tokens: [T] })).t).toBe("ok");
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
  });
});

describe("criterion 5: at most 4 connections per token (spec)", () => {
  it("the 4th holder succeeds, the 5th gets token_full", async () => {
    const T = freshB32();
    const cs: Client[] = [];
    for (let i = 1; i <= 4; i++) {
      const c = await connect();
      cs.push(c);
      expect((await c.request({ t: "subscribe", tokens: [T] })).t, `holder ${i}`).toBe("ok");
    }
    const fifth = await connect();
    expect(await fifth.request({ t: "subscribe", tokens: [T] })).toMatchObject({ t: "error", code: "token_full" });
    // a freed place is usable again
    cs[0]!.close();
    await cs[1]!.waitFor((f) => f.t === "presence" && f.on.length === 0 && f.off.length === 0, 200).catch(() => undefined);
    for (let i = 0; i < 20; i++) {
      const r = await fifth.request({ t: "subscribe", tokens: [T] });
      if (r.t === "ok") return;
      await new Promise((res) => setTimeout(res, 25));
    }
    throw new Error("place was not freed");
  });
  it("a subscribe with one full token fails as a whole: its free token is not held", async () => {
    const T = freshB32();
    const free = freshB32();
    for (let i = 0; i < 4; i++) await (await connect()).request({ t: "subscribe", tokens: [T] });
    const c = await connect();
    expect(await c.request({ t: "subscribe", tokens: [free, T] })).toMatchObject({ code: "token_full" });
    expect(await c.request({ t: "relay", token: free, blob: blobOfSize(1) })).toMatchObject({ code: "not_subscribed" });
  });
  it("a holder that subscribes its own token again does not hit the cap", async () => {
    const T = freshB32();
    const first = await connect();
    await first.request({ t: "subscribe", tokens: [T] });
    for (let i = 0; i < 3; i++) await (await connect()).request({ t: "subscribe", tokens: [T] });
    expect((await first.request({ t: "subscribe", tokens: [T] })).t).toBe("ok");
  });
});

describe("criterion 6: relay (plan, blob at most 16 KB)", () => {
  it("B receives the identical 16,384-byte blob, A does not get it back", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    const blob = blobOfSize(16384, 0xa5);
    expect((await A.request({ t: "relay", token: T, blob })).t).toBe("ok");
    const got = await B.waitFor((f) => f.t === "relay");
    expect(got).toEqual({ t: "relay", token: T, blob });
    await A.sync();
    expect(A.frames.filter((f) => f.t === "relay")).toHaveLength(0);
  });
  it("16,385 bytes give too_large and reach nobody", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "relay", token: T, blob: blobOfSize(16385) })).toMatchObject({ t: "error", code: "too_large" });
    await B.sync();
    expect(B.frames.filter((f) => f.t === "relay")).toHaveLength(0);
  });
  it("without a peer: no_peer; on a token not held: not_subscribed", async () => {
    const A = await connect();
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "relay", token: T, blob: blobOfSize(10) })).toMatchObject({ code: "no_peer" });
    expect(await A.request({ t: "relay", token: freshB32(), blob: blobOfSize(10) })).toMatchObject({ code: "not_subscribed" });
  });
  it("reaches every other holder, without sender information", async () => {
    const [A, B, C] = [await connect(), await connect(), await connect()] as [Client, Client, Client];
    const T = freshB32();
    for (const c of [A, B, C]) await c.request({ t: "subscribe", tokens: [T] });
    await A.request({ t: "relay", token: T, blob: blobOfSize(3) });
    for (const c of [B, C]) expect(Object.keys(await c.waitFor((f) => f.t === "relay")).sort()).toEqual(["blob", "t", "token"]);
  });
  it("a peer that left is no peer any more", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    B.close();
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
    expect(await A.request({ t: "relay", token: T, blob: blobOfSize(3) })).toMatchObject({ code: "no_peer" });
  });
});

describe("criterion 7: frame size and frame type (RFC 6455, section 7.4.1)", () => {
  it("a frame of 32,768 bytes is processed", async () => {
    const c = await connect();
    c.send(pad(32768));
    await c.sync();
    expect(c.closed).toBeNull();
  });
  it("a frame of 32,769 bytes closes with 1009", async () => {
    const c = await connect();
    c.send(pad(32769));
    expect((await c.waitClosed()).code).toBe(1009);
  });
  it("the limit counts bytes, not characters: 10,923 euro signs (32,769 bytes) close with 1009", async () => {
    const c = await connect();
    c.send("€".repeat(10923));
    expect((await c.waitClosed()).code).toBe(1009);
  });
  it("10,922 euro signs (32,766 bytes) are not too big (they are bad_request)", async () => {
    const c = await connect();
    c.send("€".repeat(10922));
    await c.waitFor((f) => f.t === "error" && f.code === "bad_request");
    expect(c.closed).toBeNull();
  });
  it("a binary frame closes with 1003", async () => {
    const c = await connect();
    c.ws.send(new Uint8Array([1, 2, 3]).buffer);
    expect((await c.waitClosed()).code).toBe(1003);
  });
});

describe("criterion 8: bad input leaves the connection open (spec)", () => {
  it("unknown t gives unknown_type and the next valid request works", async () => {
    const c = await connect();
    expect(await c.request({ t: "nope" })).toMatchObject({ t: "error", code: "unknown_type" });
    expect((await c.request({ t: "subscribe", tokens: [freshB32()] })).t).toBe("ok");
  });
  it("malformed JSON gives bad_request without id, and the next valid request works", async () => {
    const c = await connect();
    c.send("{not json");
    const e = await c.waitFor((f) => f.t === "error");
    expect(e).toEqual({ t: "error", code: "bad_request" });
    expect((await c.request({ t: "subscribe", tokens: [freshB32()] })).t).toBe("ok");
  });
  it("a truncated valid frame gives bad_request", async () => {
    const c = await connect();
    const full = JSON.stringify({ t: "subscribe", id: 9, tokens: [freshB32()] });
    c.send(full.slice(0, full.length - 3));
    await c.waitFor((f) => f.t === "error" && f.code === "bad_request");
    expect(c.closed).toBeNull();
  });
  it("a wrong id type gives bad_request", async () => {
    const c = await connect();
    c.send({ t: "mailbox.get", id: "x", inviteId: freshB32() });
    await c.waitFor((f) => f.t === "error" && f.code === "bad_request");
  });
  it("ping gets pong, in the compact form and in a spaced form", async () => {
    const c = await connect();
    c.send('{"t":"ping"}');
    c.send('{ "t": "ping" }');
    const pongs = () => c.frames.filter((f) => f.t === "pong").length;
    await c.waitFor(() => pongs() >= 2);
    await c.sync();
    expect(pongs()).toBe(3);
  });
});

describe("criterion 18: token bucket, 20 and 5 per second (plan; spike P0a)", () => {
  it("with the clock held still, 20 frames pass and the 21st is rate_limited; after 1 s 5 more pass", async () => {
    const c = await connect();
    const t0 = Date.now();
    await setClock(t0);
    const noop = { t: "unsubscribe", tokens: [freshB32()] };
    for (let i = 1; i <= 20; i++) expect((await c.request(noop)).t, `frame ${i}`).toBe("ok");
    expect(await c.request(noop)).toMatchObject({ t: "error", code: "rate_limited", retryAfter: 1 });
    await setClock(t0 + 1000);
    for (let i = 1; i <= 5; i++) expect((await c.request(noop)).t, `refill ${i}`).toBe("ok");
    expect(await c.request(noop)).toMatchObject({ code: "rate_limited" });
  });
  it("one millisecond short of a token gives none", async () => {
    const c = await connect();
    const t0 = Date.now();
    await setClock(t0);
    const noop = { t: "unsubscribe", tokens: [freshB32()] };
    for (let i = 0; i < 20; i++) await c.request(noop);
    await setClock(t0 + 199);
    expect(await c.request(noop)).toMatchObject({ code: "rate_limited" });
    await setClock(t0 + 200);
    expect((await c.request(noop)).t).toBe("ok");
  });
  it("ping is not counted", async () => {
    const c = await connect();
    await setClock(Date.now());
    for (let i = 0; i < 25; i++) c.send('{"t":"ping"}');
    await c.sync();
    expect((await c.request({ t: "unsubscribe", tokens: [freshB32()] })).t).toBe("ok");
  });
  it("the bucket is per connection", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    await setClock(Date.now());
    const noop = { t: "unsubscribe", tokens: [freshB32()] };
    for (let i = 0; i < 21; i++) await A.request(noop);
    expect((await B.request(noop)).t).toBe("ok");
  });
});

describe("criterion 19: abuse close (spec)", () => {
  const flood = async (n: number) => {
    const c = await connect();
    await setClock(Date.now());
    for (let i = 0; i < 20 + n; i++) c.send({ t: "unsubscribe", id: i, tokens: [freshB32()] });
    return c;
  };
  it("the 100th rate_limited reply leaves the connection open", async () => {
    const c = await flood(100);
    await c.waitFor((f) => f.t === "error" && f.id === 119);
    await c.sync();
    expect(c.frames.filter((f) => f.code === "rate_limited")).toHaveLength(100);
    expect(c.closed).toBeNull();
  });
  it("the 101st rate_limited reply is followed by close 1008", async () => {
    const c = await flood(101);
    expect((await c.waitClosed()).code).toBe(1008);
    expect(c.frames.filter((f) => f.code === "rate_limited")).toHaveLength(101);
  });
});

describe("criterion 24: hibernation (Cloudflare docs)", () => {
  it("after the Durable Object is evicted, relay and off still work, with 200 tokens in the attachment", async () => {
    const { evictDurableObject } = await import("cloudflare:test");
    const { stub } = await import("../support/client");
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T, ...tokens(199)] });
    await B.request({ t: "subscribe", tokens: [T] });
    await A.waitFor((f) => f.t === "presence" && f.on.includes(T));
    await evictDurableObject(stub());
    const blob = blobOfSize(100);
    expect((await A.request({ t: "relay", token: T, blob })).t).toBe("ok");
    expect(await B.waitFor((f) => f.t === "relay")).toEqual({ t: "relay", token: T, blob });
    B.close();
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
    expect(A.closed).toBeNull();
  });
});
