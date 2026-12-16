import { afterEach, describe, expect, it } from "vitest";
import { b64urlEncode } from "../../src/protocol";
import { blobOfSize, bytesB64, CAP_A, closeAll, connect, connectUnclaimed, freshB16, freshB32, freshIp, refuseInRounds, setClock, stub, tickingClock, VER_A, type Client } from "../support/client";

afterEach(async () => {
  closeAll();
  await setClock(null);
});

const tokens = (n: number) => Array.from({ length: n }, () => freshB16());
const pad = (n: number) => `{"t":"ping","x":"${"a".repeat(n - 19)}"}`; // 19 bytes of JSON around the padding

describe("criterion 1: hello comes first (ADR 0005)", () => {
  it("carries v 2, the STUN list from STUN_URLS and the three limits, before any other frame", async () => {
    const c = await connect();
    await c.sync();
    expect(c.frames[0]).toEqual({
      t: "hello",
      v: 2,
      stun: [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] }],
      limits: { tokens: 200, blob: 16384, frame: 32768 },
      relay: "both", // RELAY_MODE of the test configuration (spec, criterion 1)
      wait: expect.any(Number),
    });
    // spec, "Server to client", row hello: `wait` is an integer from 3,000 to 60,000 (milliseconds)
    const wait = c.frames[0]!.wait as number;
    expect(Number.isInteger(wait) && wait >= 3_000 && wait <= 60_000).toBe(true);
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
    const t = freshB16();
    expect((await c.request({ t: "subscribe", tokens: [t, t] })).t).toBe("ok");
  });
});

describe("criterion 3: field formats over the wire (ADR 0006: D10, 'Pair keys and presence tokens', 'Terms'; RFC 4648)", () => {
  const bad = { t: "error", code: "bad_request" };
  it("a token of 16 bytes is accepted; 15, 17, 32 bytes, padded and non-canonical give bad_request", async () => {
    const c = await connect();
    expect((await c.request({ t: "subscribe", tokens: [bytesB64(16, 7)] })).t).toBe("ok");
    for (const v of [bytesB64(15, 7), bytesB64(17, 7), bytesB64(32, 7), bytesB64(16, 7) + "==", "A".repeat(21) + "B"]) {
      expect(await c.request({ t: "subscribe", tokens: [v] }), v).toMatchObject(bad);
    }
  });
  it("a connection ID of 16 bytes is accepted; 15, 17, 32 bytes, padded and non-canonical give bad_request and leave the claim open", async () => {
    const c = await connectUnclaimed();
    for (const v of [bytesB64(15, 7), bytesB64(17, 7), bytesB64(32, 7), bytesB64(16, 7) + "==", "A".repeat(21) + "B"]) {
      expect(await c.request({ t: "claim", connId: v }), v).toMatchObject(bad);
    }
    expect((await c.request({ t: "claim", connId: bytesB64(16, 7) })).t).toBe("ok"); // the failed claims did not use up the claim
  });
  it("an invite ID, a capability and a verifier of 32 bytes are accepted; 31, 33 bytes, 16 bytes, padded and non-canonical give bad_request", async () => {
    await tickingClock(1000); // 22 frames follow: no bucket may refuse them
    const c = await connect();
    const invite = freshB32();
    const write = (o: Record<string, unknown>) => c.request({ t: "mailbox.write", slot: "offer", blob: blobOfSize(2), inviteId: invite, verifier: VER_A, ...o });
    expect((await write({})).t).toBe("ok");
    for (const v of [bytesB64(31, 7), bytesB64(33, 7), bytesB64(16, 7), bytesB64(32, 7) + "=", "A".repeat(42) + "B"]) {
      expect(await write({ inviteId: v }), `invite ${v}`).toMatchObject(bad);
      expect(await write({ verifier: v }), `verifier ${v}`).toMatchObject(bad);
      expect(await c.request({ t: "mailbox.delete", inviteId: invite, cap: v }), `cap ${v}`).toMatchObject(bad);
      expect(await c.request({ t: "mailbox.get", inviteId: v }), `get ${v}`).toMatchObject(bad);
    }
    expect((await c.request({ t: "mailbox.get", inviteId: invite })).t).toBe("mailbox"); // 32 bytes: accepted on get
    expect((await c.request({ t: "mailbox.delete", inviteId: invite, cap: CAP_A })).t).toBe("ok"); // and as a capability
  });
});

describe("criterion 4: presence only for held tokens (plan, 'Presence and privacy')", () => {
  it("A and B on T see each other on, C on U sees nothing of T, B's close gives A off", async () => {
    const [A, B, C] = [await connect(), await connect(), await connect()] as [Client, Client, Client];
    const T = freshB16();
    const U = freshB16();
    expect(await A.request({ t: "subscribe", tokens: [T] })).toMatchObject({ t: "ok" });
    await A.waitFor((f) => f.t === "presence");
    expect(A.frames.find((f) => f.t === "presence")).toEqual({ t: "presence", on: [], off: [] });
    await B.request({ t: "subscribe", tokens: [T] });
    await C.request({ t: "subscribe", tokens: [U] });
    expect(await B.waitFor((f) => f.t === "presence" && f.on.includes(T))).toEqual({ t: "presence", on: [T], off: [] });
    expect(await A.waitFor((f) => f.t === "presence" && f.on.includes(T))).toEqual({ t: "presence", on: [T], off: [] });
    await C.sync();
    expect(JSON.stringify(C.frames)).not.toContain(T);
    B.close();
    expect(await A.waitFor((f) => f.t === "presence" && f.off.includes(T))).toEqual({ t: "presence", on: [], off: [T] });
    await C.sync();
    expect(JSON.stringify(C.frames)).not.toContain(T);
  });
  it("a joiner is told about tokens that already have a peer, and only about those", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    const U = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T, U] });
    const p = await B.waitFor((f) => f.t === "presence");
    expect(p.on).toEqual([T]);
  });
  it("a third and fourth holder cause no further presence frames for the earlier two", async () => {
    const [A, B, C] = [await connect(), await connect(), await connect()] as [Client, Client, Client];
    const T = freshB16();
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
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    expect((await B.request({ t: "unsubscribe", tokens: [freshB16()] })).t).toBe("ok");
    await A.sync();
    expect(A.frames.filter((f) => f.t === "presence" && f.off.length > 0)).toHaveLength(0);
    expect((await B.request({ t: "unsubscribe", tokens: [T] })).t).toBe("ok");
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
  });
});

describe("criterion 5: at most 4 connections per token (spec)", () => {
  it("the 4th holder succeeds, the 5th gets token_full", async () => {
    const T = freshB16();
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
    const T = freshB16();
    const free = freshB16();
    for (let i = 0; i < 4; i++) await (await connect()).request({ t: "subscribe", tokens: [T] });
    const c = await connect();
    expect(await c.request({ t: "subscribe", tokens: [free, T] })).toMatchObject({ code: "token_full" });
    expect(await c.request({ t: "relay", token: free, blob: blobOfSize(1) })).toMatchObject({ code: "not_subscribed" });
  });
  it("a holder that subscribes its own token again does not hit the cap", async () => {
    const T = freshB16();
    const first = await connect();
    await first.request({ t: "subscribe", tokens: [T] });
    for (let i = 0; i < 3; i++) await (await connect()).request({ t: "subscribe", tokens: [T] });
    expect((await first.request({ t: "subscribe", tokens: [T] })).t).toBe("ok");
  });
});

describe("criterion 6: relay (plan, blob at most 16 KB)", () => {
  it("B receives the identical 16,384-byte blob, A does not get it back", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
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
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "relay", token: T, blob: blobOfSize(16385) })).toMatchObject({ t: "error", code: "too_large" });
    await B.sync();
    expect(B.frames.filter((f) => f.t === "relay")).toHaveLength(0);
  });
  it("without a peer: no_peer; on a token not held: not_subscribed", async () => {
    const A = await connect();
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "relay", token: T, blob: blobOfSize(10) })).toMatchObject({ code: "no_peer" });
    expect(await A.request({ t: "relay", token: freshB16(), blob: blobOfSize(10) })).toMatchObject({ code: "not_subscribed" });
  });
  it("reaches every other holder, without sender information", async () => {
    const [A, B, C] = [await connect(), await connect(), await connect()] as [Client, Client, Client];
    const T = freshB16();
    for (const c of [A, B, C]) await c.request({ t: "subscribe", tokens: [T] });
    await A.request({ t: "relay", token: T, blob: blobOfSize(3) });
    for (const c of [B, C]) expect(Object.keys(await c.waitFor((f) => f.t === "relay")).sort()).toEqual(["blob", "t", "token"]);
  });
  it("a peer that left is no peer any more", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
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
    expect((await c.request({ t: "subscribe", tokens: [freshB16()] })).t).toBe("ok");
  });
  it("malformed JSON gives bad_request without id, and the next valid request works", async () => {
    const c = await connect();
    c.send("{not json");
    const e = await c.waitFor((f) => f.t === "error");
    expect(e).toEqual({ t: "error", code: "bad_request" });
    expect((await c.request({ t: "subscribe", tokens: [freshB16()] })).t).toBe("ok");
  });
  it("a truncated valid frame gives bad_request", async () => {
    const c = await connect();
    const full = JSON.stringify({ t: "subscribe", id: 9, tokens: [freshB16()] });
    c.send(full.slice(0, full.length - 3));
    await c.waitFor((f) => f.t === "error" && f.code === "bad_request");
    expect(c.closed).toBeNull();
  });
  it("a wrong id type gives bad_request", async () => {
    const c = await connect();
    c.send({ t: "mailbox.get", id: "x", inviteId: freshB16() });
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
  // The claim is a client frame and takes a token, too: it is frame 1 of the 20.
  it("with the clock held still, 20 frames (the claim included) pass and the 21st is rate_limited; after 1 s 5 more pass", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const c = await connect();
    const noop = { t: "unsubscribe", tokens: [freshB16()] };
    for (let i = 2; i <= 20; i++) expect((await c.request(noop)).t, `frame ${i}`).toBe("ok");
    expect(await c.request(noop)).toMatchObject({ t: "error", code: "rate_limited", retryAfter: 1 });
    await setClock(t0 + 1000);
    for (let i = 1; i <= 5; i++) expect((await c.request(noop)).t, `refill ${i}`).toBe("ok");
    expect(await c.request(noop)).toMatchObject({ code: "rate_limited" });
  });
  it("one millisecond short of a token gives none", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const c = await connect();
    const noop = { t: "unsubscribe", tokens: [freshB16()] };
    for (let i = 2; i <= 20; i++) await c.request(noop);
    await setClock(t0 + 199);
    expect(await c.request(noop)).toMatchObject({ code: "rate_limited" });
    await setClock(t0 + 200);
    expect((await c.request(noop)).t).toBe("ok");
  });
  it("the exact ping is not counted", async () => {
    await setClock(Date.now());
    const c = await connect();
    for (let i = 0; i < 25; i++) c.send('{"t":"ping"}');
    await c.sync();
    expect((await c.request({ t: "unsubscribe", tokens: [freshB16()] })).t).toBe("ok");
  });
  it("the bucket is per connection", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    await setClock(Date.now());
    const noop = { t: "unsubscribe", tokens: [freshB16()] };
    for (let i = 0; i < 21; i++) await A.request(noop);
    expect((await B.request(noop)).t).toBe("ok");
  });
});

describe("criterion 19: abuse close (spec)", () => {
  // The lifetime rule of the spec ("the 101st rate_limited reply on one connection is followed by close 1008") is tested with rounds of at most 10 refusals,
  // 10,001 ms apart: the burst close (more than 10 refusals within 10,000 ms; tests/workers/burst-close.test.ts) is a second rule that a fast flood meets first.
  const unclaimed = async () => {
    await setClock(Date.now());
    return connectUnclaimed(); // no claim, so that the accepted frames are answered with not_claimed and only the refused ones with rate_limited
  };
  it("the 100th rate_limited reply leaves the connection open", async () => {
    const c = await unclaimed();
    await refuseInRounds(c, 100, Date.now());
    await c.sync();
    expect(c.frames.filter((f) => f.code === "rate_limited")).toHaveLength(100);
    expect(c.closed).toBeNull();
  });
  it("the 101st rate_limited reply is followed by close 1008", async () => {
    const c = await unclaimed();
    const t = await refuseInRounds(c, 100, Date.now());
    await setClock(t);
    for (let i = 0; i < 21; i++) c.send({ t: "unsubscribe", id: 9000 + i, tokens: [freshB16()] }); // 20 pass, the 21st is the 101st refusal
    expect((await c.waitClosed()).code).toBe(1008);
    expect(c.frames.filter((f) => f.code === "rate_limited")).toHaveLength(101);
  });
  // G2-2; expected value from spec, criterion 19 ("101st rate_limited reply ... close 1008") and Security goals a, b; contribution: the new branch of the restored counter in conn().
  it("the count of rate_limited replies survives eviction: 60 before and 41 after make the 101st, followed by close 1008", async () => {
    const { evictDurableObject } = await import("cloudflare:test");
    const c = await unclaimed();
    const t = await refuseInRounds(c, 60, Date.now());
    expect(c.frames.filter((f) => f.code === "rate_limited")).toHaveLength(60);
    await evictDurableObject(stub());
    const t2 = await refuseInRounds(c, 40, t); // a new instance: its fresh bucket and its fresh burst window; the lifetime count of 60 comes from the attachment
    expect(c.frames.filter((f) => f.code === "rate_limited")).toHaveLength(100);
    expect(c.closed).toBeNull();
    await setClock(t2);
    for (let i = 0; i < 21; i++) c.send({ t: "unsubscribe", id: 9000 + i, tokens: [freshB16()] });
    expect((await c.waitClosed()).code).toBe(1008);
    expect(c.frames.filter((f) => f.code === "rate_limited")).toHaveLength(101);
  });
});

describe("criterion 24: hibernation (Cloudflare docs; spec, 'Connection ID', 'Failure modes')", () => {
  it("after the Durable Object is evicted: relay and off still work with 200 tokens in the attachment, a claim still replaces, get still returns the slots", async () => {
    const { evictDurableObject } = await import("cloudflare:test");
    const { stub } = await import("../support/client");
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T, ...tokens(199)] });
    await B.request({ t: "subscribe", tokens: [T] });
    await A.waitFor((f) => f.t === "presence" && f.on.includes(T));
    const invite = freshB32();
    const offer = blobOfSize(40, 0x41);
    expect((await A.request({ t: "mailbox.write", inviteId: invite, slot: "offer", blob: offer, verifier: VER_A })).t).toBe("ok");

    await evictDurableObject(stub());

    const blob = blobOfSize(100);
    expect((await A.request({ t: "relay", token: T, blob })).t).toBe("ok");
    expect(await B.waitFor((f) => f.t === "relay")).toEqual({ t: "relay", token: T, blob });
    expect(await B.request({ t: "mailbox.get", inviteId: invite })).toMatchObject({ t: "mailbox", slots: { offer, answer: null, confirm: null, sasOkB: null, sasOkA: null } });
    // the map of claimed connection IDs came back from the attachments: a newer connection with A's ID closes A
    const A2 = await connect(freshIp(), undefined, A.connId!);
    expect((await A.waitClosed()).code).toBe(4000);
    expect(A2.closed).toBeNull();
    // A left its tokens: B is alone on T again
    await B.waitFor((f) => f.t === "presence" && f.off.includes(T));
    await A2.request({ t: "subscribe", tokens: [T] });
    await A2.waitFor((f) => f.t === "presence" && f.on.includes(T));
    B.close(); // B's close still gives the remaining holder off, after hibernation
    await A2.waitFor((f) => f.t === "presence" && f.off.includes(T));
    expect(A2.closed).toBeNull();
  });
});

// G2-3; expected value from spec "Presence, relay and the 200-token limit", criterion 24 and the platform docs (getWebSockets omits disconnected sockets); contribution: the release() branch for a closing socket missing from the rebuilt holders.
describe("G2-3: a close that wakes the hibernated Durable Object still gives the remaining holder off", () => {
  it("B closes as the first event after the eviction: A receives presence on [] off [T]", async () => {
    const { evictDurableObject } = await import("cloudflare:test");
    const { stub } = await import("../support/client");
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await A.waitFor((f) => f.t === "presence" && f.on.includes(T));
    await evictDurableObject(stub());
    B.close();
    expect(await A.waitFor((f) => f.t === "presence" && f.off.includes(T))).toEqual({ t: "presence", on: [], off: [T] });
  });
});

// G-2; expected from spec 'Failure modes' row 'DO hibernates and wakes', 'Connection ID' bullets 2 and 4 and the platform note that getWebSockets may list a closed socket; closes no coverage gap, guards the hibernation rebuild.
describe("G-2: sockets that the platform still lists after the server dropped them count for nothing after a wake-up", () => {
  type Att = { p: string; tokens: string[]; c?: string; d?: true };
  /** A stand-in for a server-side socket as the platform hands it to the constructor: state, attachment, recorded sends and closes. */
  const fakeSocket = (readyState: number, att: Att) => {
    const sent: Record<string, unknown>[] = [];
    const closes: number[] = [];
    const ws = {
      readyState,
      deserializeAttachment: () => att,
      serializeAttachment: (a: Att) => { att = a; },
      send: (s: string) => { sent.push(JSON.parse(s)); },
      close: (code?: number) => { closes.push(code ?? 1005); },
    };
    return { ws: ws as unknown as WebSocket, sent, closes };
  };
  /** Builds a woken instance of the real class over the real storage; only the socket list is replaced. */
  const wake = async (sockets: WebSocket[]) => {
    const { runInDurableObject } = await import("cloudflare:test");
    const { Rendezvous } = await import("../../src/rendezvous");
    const { env } = await import("cloudflare:workers");
    const { stub } = await import("../support/client");
    return runInDurableObject(stub(), async (_i, state) => {
      const real = state.getWebSockets.bind(state);
      (state as { getWebSockets: unknown }).getWebSockets = () => sockets;
      try {
        return new Rendezvous(state, env);
      } finally {
        (state as { getWebSockets: unknown }).getWebSockets = real;
      }
    });
  };
  const relay = async (r: Awaited<ReturnType<typeof wake>>, ws: WebSocket, token: string) => {
    await r.webSocketMessage(ws, JSON.stringify({ t: "relay", id: 1, token, blob: blobOfSize(10) }));
  };

  for (const [name, zombie] of [
    ["a socket in state CLOSING", () => fakeSocket(2, { p: "z", tokens: [], c: "" })],
    ["an OPEN socket whose attachment says dropped", () => fakeSocket(1, { p: "z", tokens: [], c: "", d: true })],
  ] as const) {
    it(`${name} holds no token: a relay by the live holder finds no peer`, async () => {
      const T = freshB16();
      const z = zombie();
      z.ws.serializeAttachment({ p: "z", tokens: [T], c: freshB16(), ...(z.ws.readyState === 1 ? { d: true as const } : {}) });
      const live = fakeSocket(1, { p: "b", tokens: [T], c: freshB16() });
      const r = await wake([z.ws, live.ws]);
      await relay(r, live.ws, T);
      expect(live.sent).toEqual([{ t: "error", id: 1, code: "no_peer" }]);
    });
  }

  it("a CLOSING socket with the same claim does not hide the live holder: a newer claim closes the live one with 4000", async () => {
    const X = freshB16();
    const live = fakeSocket(1, { p: "b", tokens: [], c: X });
    const zombie = fakeSocket(2, { p: "z", tokens: [], c: X }); // listed after the live one: the last socket wins in a naive rebuild
    const newer = fakeSocket(1, { p: "n", tokens: [] });
    const r = await wake([live.ws, zombie.ws, newer.ws]);
    await r.webSocketMessage(newer.ws, JSON.stringify({ t: "claim", id: 1, connId: X }));
    expect(live.closes).toEqual([4000]);
    expect(zombie.closes).toEqual([]);
  });

  it("CLOSING sockets take no slot under the caps: 1000 of them leave an honest upgrade a place", async () => {
    const zombies = Array.from({ length: 1000 }, () => fakeSocket(2, { p: "z", tokens: [] }).ws);
    const r = await wake(zombies);
    const res = await r.fetch(new Request("http://localhost/", { headers: { Upgrade: "websocket", "X-Ip-Pseudonym": "honest" } }));
    expect(res.status).toBe(101);
  });
});


// G-6; expected from spec 'Failure modes' row 'A storage call throws' and Security goals (b) rows 'Pairing and TURN (SQLite rows written)' and '(SQLite rows read)'; closes the constructor branch of the storage setup (new behaviour on a wake-up with failing storage).
describe("G-6: a wake-up while every storage call throws keeps presence and relay alive", () => {
  it("after eviction relay still works, mailbox.get gives server_error and turn gives turn_unavailable, on the same open connections", async () => {
    const { evictDurableObject, runInDurableObject } = await import("cloudflare:test");
    const { stub } = await import("../support/client");
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await A.waitFor((f) => f.t === "presence" && f.on.includes(T));

    // Make every SqlStorage.exec throw, also for the instance that the wake-up builds (as after a used-up daily quota).
    let restore = () => {};
    await runInDurableObject(stub(), (_i, state) => {
      const proto = Object.getPrototypeOf(state.storage.sql) as { exec: unknown };
      const original = proto.exec;
      proto.exec = () => { throw new Error("quota exceeded (injected)"); };
      restore = () => { proto.exec = original; };
    });
    try {
      await evictDurableObject(stub());
      const blob = blobOfSize(100);
      expect((await A.request({ t: "relay", token: T, blob })).t).toBe("ok");
      expect(await B.waitFor((f) => f.t === "relay")).toEqual({ t: "relay", token: T, blob });
      expect(await B.request({ t: "mailbox.get", inviteId: freshB32() })).toMatchObject({ t: "error", code: "server_error" });
      expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "turn_unavailable" });
      expect(A.closed).toBeNull();
      expect(B.closed).toBeNull();
    } finally {
      restore();
    }
  });
});
