// Goal (e): allowed information is passed on reliably and on time. Spec: docs/plans/2026-12-06-signal-worker.spec.md,
// section "Security goals a to e", (e) (relay within 1 s for 95 %, within 5 s for all, order per token), "Presence, relay and the 200-token limit",
// "Failure modes" (row "DO hibernates and wakes"). The bounds are the spec's; the local run measures only the part that workerd can show
// (no network, no edge): the figures for the edge are phase P7.
import { evictDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { blobOfSize, closeAll, connect, freshB16, setClock, stub, tickingClock, type Client } from "../support/client";

afterEach(async () => {
  closeAll();
  await setClock(null);
});

const subscribeBoth = async (A: Client, B: Client, T: string) => {
  expect((await A.request({ t: "subscribe", tokens: [T] })).t).toBe("ok");
  expect((await B.request({ t: "subscribe", tokens: [T] })).t).toBe("ok");
};
const relays = (c: Client, T?: string) => c.frames.filter((f) => f.t === "relay" && (T === undefined || f.token === T)).map((f) => f.blob as string);

describe("goal e: delivery to a present peer, in order, byte for byte", () => {
  // Oracle: spec goal (e), row relay ("order per token"); criterion 39 / P2: 18 relays in one burst while the first triggers the re-arm check arrive in the order sent.
  it("18 relays sent in one burst arrive at the peer exactly once, in the order sent, byte-identical", async () => {
    await tickingClock(1000);
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await subscribeBoth(A, B, T);
    const sent = Array.from({ length: 18 }, (_, i) => blobOfSize(3 + i, i + 1));
    for (const blob of sent) A.send({ t: "relay", token: T, blob });
    await B.waitFor(() => relays(B, T).length >= 18);
    await A.sync();
    expect(relays(B, T)).toEqual(sent);
    expect(relays(A, T), "the sender gets nothing back").toEqual([]);
  });

  // Oracle: spec "Presence, relay ...": relay reaches every other holder of the token only; per token the order of one sender is kept.
  it("two senders and two tokens interleaved: each receiver sees each sender's blobs of a token in order and nothing of the other token", async () => {
    await tickingClock(1000);
    const [A, B, C] = [await connect(), await connect(), await connect()] as [Client, Client, Client];
    const [T1, T2] = [freshB16(), freshB16()];
    await A.request({ t: "subscribe", tokens: [T1, T2] });
    await B.request({ t: "subscribe", tokens: [T1] });
    await C.request({ t: "subscribe", tokens: [T2] });
    const a1 = Array.from({ length: 6 }, (_, i) => blobOfSize(2 + i, 0x10 + i));
    const a2 = Array.from({ length: 6 }, (_, i) => blobOfSize(2 + i, 0x20 + i));
    for (let i = 0; i < 6; i++) {
      A.send({ t: "relay", token: T1, blob: a1[i] });
      A.send({ t: "relay", token: T2, blob: a2[i] });
    }
    await B.waitFor(() => relays(B, T1).length >= 6);
    await C.waitFor(() => relays(C, T2).length >= 6);
    await A.sync();
    expect(relays(B, T1)).toEqual(a1);
    expect(relays(C, T2)).toEqual(a2);
    expect(relays(B, T2)).toEqual([]);
    expect(relays(C, T1)).toEqual([]);
  });

  // Oracle: spec goal (e): "95 % of relays within 1 s and all within 5 s with both connections open". Local workerd has no network, so this bounds the code path only;
  // the edge figures and the wake-up latency are phase P7 (not measured here).
  it("100 relays one after another: 95 % arrive within 1 s and all within 5 s (local workerd)", async () => {
    await tickingClock(1000);
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await subscribeBoth(A, B, T);
    const times: number[] = [];
    for (let i = 0; i < 100; i++) {
      const blob = blobOfSize(4, i + 1);
      const t0 = performance.now();
      A.send({ t: "relay", token: T, blob });
      await B.waitFor((f) => f.t === "relay" && f.blob === blob, 5000);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[94]!, "95th percentile (ms)").toBeLessThan(1000);
    expect(times[99]!, "slowest (ms)").toBeLessThan(5000);
  }, 60000);
});

describe("goal e: an absent peer, a reconnect, hibernation", () => {
  // Oracle: spec "Presence, relay ...": relay with no other holder is no_peer; the server keeps no queue ("Tokens live in memory and in the WebSocket attachments only").
  it("a relay to an absent peer gets no_peer, and a peer that comes later receives nothing of it", async () => {
    await tickingClock(1000);
    const A = await connect();
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "relay", token: T, blob: "AA" })).toMatchObject({ t: "error", code: "no_peer" });
    const B = await connect();
    await B.request({ t: "subscribe", tokens: [T] });
    await A.waitFor((f) => f.t === "presence" && f.on.includes(T));
    await B.sync();
    expect(relays(B)).toEqual([]);
    expect((await A.request({ t: "relay", token: T, blob: "AQ" })).t).toBe("ok");
    await B.waitFor((f) => f.t === "relay" && f.blob === "AQ");
  });

  // Oracle: spec "Failure modes", row "DO hibernates and wakes" and criterion 24: after the eviction the relay, the off and a replacing claim still work.
  it("a peer that closes after an eviction gives off to the other, a reconnect and a new subscribe gives on, and relays flow again", async () => {
    await tickingClock(1000);
    const [A, B] = [await connect(), await connect()] as [Client, Client]; // tokens are held in attachments
    const T = freshB16();
    await subscribeBoth(A, B, T);
    await A.waitFor((f) => f.t === "presence" && f.on.includes(T));
    await evictDurableObject(stub());
    await tickingClock(1000);
    expect((await A.request({ t: "relay", token: T, blob: "AA" })).t).toBe("ok");
    B.close();
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
    const B2 = await connect();
    await B2.request({ t: "subscribe", tokens: [T] });
    await A.waitFor((f) => f.t === "presence" && f.on.includes(T) && A.frames.filter((g) => g.t === "presence" && g.on.includes(T)).length >= 2);
    expect((await B2.request({ t: "relay", token: T, blob: "AQ" })).t).toBe("ok");
    await A.waitFor((f) => f.t === "relay" && f.blob === "AQ");
  });
});

describe("goal e: token rotation boundary (spec: 200 distinct tokens per connection; ADR 0006: tokens rotate at midnight UTC and the neighbouring day's tokens are held within 10 minutes)", () => {
  // Oracle: spec "Presence, relay and the 200-token limit", bullet 1: 200 tokens succeed, the 201st fails as a whole with too_many_tokens; a rotation that
  // unsubscribes before it subscribes stays at the limit. ON point 200, OFF point 201.
  it("with 200 tokens held, a rotation that unsubscribes first and then subscribes the same number succeeds; subscribing first fails with too_many_tokens and changes nothing", async () => {
    await tickingClock(1000);
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const old = Array.from({ length: 200 }, () => freshB16());
    expect((await A.request({ t: "subscribe", tokens: old })).t).toBe("ok");
    const fresh = Array.from({ length: 8 }, () => freshB16());
    // OFF point: the 201st token alone is refused (a check that allows 201 would pass the 8-token case below only by luck of its size).
    expect(await A.request({ t: "subscribe", tokens: [freshB16()] })).toMatchObject({ t: "error", code: "too_many_tokens" });
    expect(await A.request({ t: "subscribe", tokens: fresh })).toMatchObject({ t: "error", code: "too_many_tokens" });
    // nothing of the refused subscribe applies: a peer that subscribes a fresh token sees no presence for it
    await B.request({ t: "subscribe", tokens: [fresh[0]!] });
    await B.sync();
    expect(B.frames.filter((f) => f.t === "presence").every((f) => f.on.length === 0)).toBe(true);
    expect((await A.request({ t: "unsubscribe", tokens: old.slice(0, 8) })).t).toBe("ok");
    expect((await A.request({ t: "subscribe", tokens: fresh })).t).toBe("ok");
    await B.waitFor((f) => f.t === "presence" && f.on.includes(fresh[0]!));
  });
});
