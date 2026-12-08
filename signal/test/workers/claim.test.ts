// Criteria 36 and 37. Spec: docs/plans/2026-12-06-signal-worker.spec.md, sections "Connection ID",
// "Transport" (row "Claim") and "Wire protocol, version 2". Every expected value comes from the spec.
import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import {
  blobOfSize,
  CAP_A,
  closeAll,
  connect,
  connectUnclaimed,
  freshB16,
  freshB32,
  freshIp,
  open,
  ORIGIN,
  setClock,
  stub,
  VER_A,
  wrap,
  type Client,
} from "../support/client";

afterEach(async () => {
  closeAll();
  await setClock(null);
});

const presenceFor = (c: Client, kind: "on" | "off", T: string) => c.frames.filter((f) => f.t === "presence" && f.on.length + f.off.length > 0 && f[kind].includes(T));

describe("criterion 36: a newer connection of the same installation replaces the older one (ADR 0006, 'One connection per installation'; spec, 'Connection ID')", () => {
  it("A closes with 4000, A2 gets ok, B gets off and then on again; a claim of another ID closes nothing", async () => {
    const X = freshB16();
    const T = freshB16();
    const [A, B] = [await connect(freshIp(), ORIGIN, X), await connect()] as [Client, Client];
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await B.waitFor((f) => f.t === "presence" && f.on.includes(T));

    const Y = await connect(freshIp(), ORIGIN, freshB16()); // another ID: closes nothing
    await Y.sync();
    expect(A.closed).toBeNull();

    const A2 = await connectUnclaimed(freshIp()); // another IP
    expect(await A2.request({ t: "claim", connId: X })).toMatchObject({ t: "ok" });
    const closed = await A.waitClosed();
    expect(closed.code).toBe(4000);
    expect(closed.reason).toMatch(/^[\x20-\x7e]{1,123}$/); // spec, "Left to the builder": ASCII, at most 123 bytes
    expect(await B.waitFor((f) => f.t === "presence" && f.off.includes(T))).toEqual({ t: "presence", on: [], off: [T] });

    await A2.request({ t: "subscribe", tokens: [T] });
    expect(await A2.waitFor((f) => f.t === "presence" && f.on.includes(T))).toEqual({ t: "presence", on: [T], off: [] });
    await vi.waitFor(() => expect(presenceFor(B, "on", T)).toHaveLength(2)); // the first on (before the replacement), now the second
    expect(B.frames.findIndex((f) => f.off?.includes?.(T))).toBeLessThan(B.frames.map((f) => f.on?.includes?.(T)).lastIndexOf(true));
  });

  it("the replacement holds whatever the IP pseudonyms: the same IP replaces, too", async () => {
    const X = freshB16();
    const ip = freshIp();
    const A = await connect(ip, ORIGIN, X);
    const A2 = await connectUnclaimed(ip);
    expect((await A2.request({ t: "claim", connId: X })).t).toBe("ok");
    expect((await A.waitClosed()).code).toBe(4000);
    expect(A2.closed).toBeNull();
  });

  it("A's slot under the cap per IP is free at once", async () => {
    const ip = "198.51.100.150";
    const X = freshB16();
    const cs: Client[] = [await connect(ip, ORIGIN, X)];
    for (let i = 1; i < 8; i++) cs.push(await connect(ip));
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": ip })).status).toBe(429); // 8 are open
    const A2 = await connectUnclaimed(freshIp());
    await A2.request({ t: "claim", connId: X });
    await cs[0]!.waitClosed();
    await vi.waitFor(async () => {
      const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
      expect(res.status).toBe(101);
      wrap(res.webSocket!).close();
    });
  });

  it("a chain: A3 replaces A2, which replaced A; only A3 is left", async () => {
    const X = freshB16();
    const A = await connect(freshIp(), ORIGIN, X);
    const A2 = await connect(freshIp(), ORIGIN, X);
    const A3 = await connect(freshIp(), ORIGIN, X);
    expect((await A.waitClosed()).code).toBe(4000);
    expect((await A2.waitClosed()).code).toBe(4000);
    expect(A3.closed).toBeNull();
    await A3.sync();
  });

  it("the server compares connection IDs as strings: a canonical ID of another value does not replace", async () => {
    const A = await connect(freshIp(), ORIGIN, "A".repeat(22));
    const B = await connect(freshIp(), ORIGIN, "A".repeat(21) + "Q"); // differs in the last character only
    await B.sync();
    expect(A.closed).toBeNull();
  });

  it("a connection ID that an older connection that closed on its own had claimed is free again", async () => {
    const X = freshB16();
    const A = await connect(freshIp(), ORIGIN, X);
    A.close();
    await A.waitClosed();
    const A2 = await connect(freshIp(), ORIGIN, X);
    await A2.sync();
    expect(A2.closed).toBeNull();
  });

  it("a closed connection gives its connection ID up: the map of claimed IDs does not grow (spec: the ID lives in memory 'until that connection closes')", async () => {
    const claimedIds = () => runInDurableObject(stub(), (i: Rendezvous) => [...(i as unknown as { claimed: Map<string, unknown> }).claimed.keys()]);
    const X = freshB16();
    const A = await connect(freshIp(), ORIGIN, X);
    expect(await claimedIds()).toContain(X); // the probe sees the map
    A.close();
    await A.waitClosed();
    await vi.waitFor(async () => expect(await claimedIds()).not.toContain(X));
    // a replaced connection leaves the map, too, and the map names the newer one
    const Y = freshB16();
    const [B, B2] = [await connect(freshIp(), ORIGIN, Y), await connect(freshIp(), ORIGIN, Y)];
    await B.waitClosed();
    await B2.sync();
    expect(await claimedIds()).toContain(Y);
    B2.close();
    await B2.waitClosed();
    await vi.waitFor(async () => expect(await claimedIds()).not.toContain(Y));
  });

  it("the connection ID appears in no frame that the server sends to anybody", async () => {
    const X = freshB16();
    const T = freshB16();
    const [A, B] = [await connect(freshIp(), ORIGIN, X), await connect()] as [Client, Client];
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    const A2 = await connect(freshIp(), ORIGIN, X);
    await A.waitClosed();
    await B.sync();
    await A2.sync();
    for (const c of [A, B]) expect(JSON.stringify(c.frames)).not.toContain(X);
    // the replying frame of A2's own claim carries only its request id
    expect(JSON.stringify(A2.frames)).not.toContain(X);
  });
});

describe("criterion 37: the claim comes first (spec, 'Transport', row 'Claim'; 'Connection ID')", () => {
  const T = freshB16();
  const requests = (): Record<string, unknown>[] => [
    { t: "subscribe", tokens: [T] },
    { t: "unsubscribe", tokens: [T] },
    { t: "relay", token: T, blob: blobOfSize(3) },
    { t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: blobOfSize(3), verifier: VER_A },
    { t: "mailbox.get", inviteId: freshB32() },
    { t: "mailbox.delete", inviteId: freshB32(), cap: CAP_A },
    { t: "turn", token: T },
  ];

  it("each of the seven requests gets not_claimed with its id, and a ping gets pong", async () => {
    const c = await connectUnclaimed();
    for (const r of requests()) expect(await c.request(r), r.t as string).toEqual({ t: "error", id: expect.any(Number), code: "not_claimed" });
    c.send('{ "t": "ping" }');
    await c.waitFor((f) => f.t === "pong");
    await c.sync();
    expect(c.closed).toBeNull();
  });

  it("not_claimed changes nothing: no token held, no mailbox written", async () => {
    const c = await connectUnclaimed();
    const reqs = requests();
    for (const r of reqs) await c.request(r);
    expect((await c.request({ t: "claim", connId: freshB16() })).t).toBe("ok");
    expect(await c.request({ t: "relay", token: T, blob: blobOfSize(3) })).toMatchObject({ code: "not_subscribed" });
    expect(await c.request({ t: "mailbox.get", inviteId: (reqs[3] as { inviteId: string }).inviteId })).toMatchObject({ code: "mailbox_gone" });
  });

  it("a request with a malformed field gets bad_request before the claim check (spec: formats, then claim)", async () => {
    const c = await connectUnclaimed();
    expect(await c.request({ t: "subscribe", tokens: ["x"] })).toMatchObject({ code: "bad_request" });
    expect(await c.request({ t: "nope" })).toMatchObject({ code: "unknown_type" });
  });

  it("the claim is the first request: it works after a ping, and a second claim gets bad_request and changes nothing", async () => {
    const X = freshB16();
    const c = await connectUnclaimed();
    c.send('{"t":"ping"}');
    await c.sync();
    expect((await c.request({ t: "claim", connId: X })).t).toBe("ok");
    expect(await c.request({ t: "claim", connId: freshB16() })).toMatchObject({ t: "error", code: "bad_request" });
    expect(await c.request({ t: "claim", connId: X })).toMatchObject({ t: "error", code: "bad_request" }); // the same ID again, too
    // the claimed ID is still X: a newer connection with X replaces this one, a connection with the refused ID does not
    const other = await connect(); // fresh ID, unrelated
    await other.sync();
    expect(c.closed).toBeNull();
    const c2 = await connect(freshIp(), ORIGIN, X);
    expect((await c.waitClosed()).code).toBe(4000);
    await c2.sync();
  });

  it("the refused second claim ID was not recorded: a new connection with it closes nothing", async () => {
    const X = freshB16();
    const Z = freshB16();
    const c = await connect(freshIp(), ORIGIN, X);
    await c.request({ t: "claim", connId: Z });
    const c2 = await connect(freshIp(), ORIGIN, Z);
    await c2.sync();
    await c.sync();
    expect(c.closed).toBeNull();
  });
});
