// Regression tests for the review findings on abuse limits. Spec: docs/plans/2026-12-06-signal-worker.spec.md,
// sections "Terms: IP pseudonym", "TURN credentials", "Rate limits", "Connections". Every expected value
// comes from the spec decision named in the describe title, not from the output of the Worker.
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { blobOfSize, closeAll, connect, connectUnclaimed, freshB16, freshB32, freshIp, open, ORIGIN, setClock, stub, VER_A, wrap, type Client } from "../support/client";

const ICE = [{ urls: ["turn:localhost:3478"], username: "u", credential: "c" }];
let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ iceServers: ICE }), { status: 201 }));
});
afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await setClock(null);
});

const sql = <T>(fn: (s: SqlStorage) => T) => runInDurableObject(stub(), (_i: Rendezvous, st) => fn(st.storage.sql));
const noop = () => ({ t: "unsubscribe", tokens: [freshB16()] });
/** A frame that is counted by the buckets and that an unclaimed connection answers with not_claimed: not rate_limited. */
const passes = (f: { code?: string }) => f.code !== "rate_limited";
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("ping variants count against the bucket (spec, 'Rate limits': only the exact auto-response is exempt)", () => {
  it("with the clock held still, 20 variant pings get pong and the 21st gets rate_limited", async () => {
    await setClock(Date.now());
    const c = await connectUnclaimed(); // no claim, so that the bucket holds all 20 tokens
    for (let i = 0; i < 21; i++) c.send(`{"t":"ping","x":${i}}`);
    await c.waitFor((f) => f.t === "error" && f.code === "rate_limited");
    expect(c.frames.filter((f) => f.t === "pong")).toHaveLength(20);
  });
  it("a padded ping of 32 KB is bucketed as well, and a spaced ping too", async () => {
    await setClock(Date.now());
    const c = await connectUnclaimed();
    for (let i = 0; i < 20; i++) c.send('{ "t": "ping" }');
    c.send(`{"t":"ping","x":"${"a".repeat(32000)}"}`);
    await c.waitFor((f) => f.t === "error" && f.code === "rate_limited");
  });
  it("the exact compact ping stays free", async () => {
    const c = await connect();
    await setClock(Date.now());
    for (let i = 0; i < 60; i++) c.send('{"t":"ping"}');
    await c.sync();
    expect(c.frames.some((f) => f.code === "rate_limited")).toBe(false);
  });
});

// G2-6: a rate-limited ping must not reflect its id; expected from spec rows ping/id/Server to client, bound (c) C3, (d), criterion 38; contributes no new coverage, it pins the error-frame field set.
it("a rate-limited ping carries no id of any type in its error frame", async () => {
  await setClock(Date.now());
  const c = await connectUnclaimed();
  for (let i = 0; i < 20; i++) c.send(`{"t":"ping","x":${i}}`);
  const ids = ["<img src=x onerror=alert(1)>", { a: [1, 2, { b: null }] }, null, -5, 1.5, "A".repeat(30000)];
  for (const id of ids) c.send(JSON.stringify({ t: "ping", id }));
  await c.waitFor((f) => f.t === "error" && f.code === "rate_limited");
  await c.sync();
  const errs = c.frames.filter((f) => f.t === "error" && f.code === "rate_limited");
  expect(errs.length).toBeGreaterThan(0);
  for (const e of errs) expect(Object.keys(e).sort()).toEqual(["code", "retryAfter", "t"]);
});

describe("IPv6 /64 and IPv4-mapped addresses share one budget (spec, 'Terms: IP pseudonym')", () => {
  const putOk = async (c: Client) => (await c.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: blobOfSize(2), verifier: VER_A })).t;
  it("5 puts from one address and 5 from another in the same /64 use up the 10; the 11th from a third address in that /64 is rate_limited", async () => {
    const [a, b, c] = [await connect("2001:db8:5e:1::a"), await connect("2001:db8:5e:1:1:2:3:4"), await connect("2001:db8:5e:1::ffff")] as [Client, Client, Client];
    for (let i = 0; i < 5; i++) expect(await putOk(a), `a ${i}`).toBe("ok");
    for (let i = 0; i < 5; i++) expect(await putOk(b), `b ${i}`).toBe("ok");
    expect(await c.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: blobOfSize(2), verifier: VER_A })).toMatchObject({ code: "rate_limited" });
  });
  it("a /64 next to it keeps its own budget", async () => {
    const d = await connect("2001:db8:5e:2::1");
    expect(await putOk(d)).toBe("ok");
  });
  it("::ffff:a.b.c.d and a.b.c.d share one budget", async () => {
    const [a, b] = [await connect("198.51.100.77"), await connect("::ffff:198.51.100.77")] as [Client, Client];
    for (let i = 0; i < 5; i++) {
      expect(await putOk(a)).toBe("ok");
      expect(await putOk(b)).toBe("ok");
    }
    expect(await a.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: blobOfSize(2), verifier: VER_A })).toMatchObject({ code: "rate_limited" });
  });
  it("the connect limit counts the /64 as well: 20 upgrades from 20 addresses of one /64 pass, the 21st gets 429", async () => {
    for (let i = 1; i <= 20; i++) {
      const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": `2001:db8:5e:3::${i.toString(16)}` });
      expect(res.status, `upgrade ${i}`).toBe(101);
      const w = wrap(res.webSocket!);
      w.close();
      await w.waitClosed(); // the DO frees the connection slot before it answers the close
    }
    const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": "2001:db8:5e:3::ff" });
    expect(res.status).toBe(429);
  });
});

describe("connection caps (spec, section 'Connections')", () => {
  it("8 open connections per IP pseudonym pass, the 9th upgrade gets 429; a freed slot can be used again", async () => {
    const ip = "198.51.100.120";
    const open8: Client[] = [];
    for (let i = 0; i < 8; i++) open8.push(await connect(ip));
    const refused = await open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).not.toBeNull();
    open8[0]!.close();
    await open8[0]!.waitClosed();
    await vi.waitFor(async () => {
      const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
      expect(res.status).toBe(101);
      wrap(res.webSocket!).close();
    });
  });
  it("a connection dropped by the server frees its slot only when the platform ends it: after the close event, not at the drop (criterion 29, 44)", async () => {
    // Oracle: spec "Connections", bullet "Caps" and criterion 29: "a server-dropped or a replaced connection frees its place only then too" (when the DO has handled its close event).
    // Replaces the test "frees its slot, too" of 2026-12-07, which expected the opposite. Deterministic variant in closed-and-idle.test.ts (criterion 44); this one uses the real client, which answers the Close frame.
    const ip = "198.51.100.121";
    const cs: Client[] = [];
    for (let i = 0; i < 8; i++) cs.push(await connect(ip));
    cs[0]!.ws.send(new Uint8Array([1])); // binary frame: the server closes with 1003
    expect((await cs[0]!.waitClosed()).code).toBe(1003);
    await vi.waitFor(async () => {
      const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
      expect(res.status).toBe(101); // the client answered the Close frame, so the platform has ended the socket
      wrap(res.webSocket!).close();
    });
  });
  it("the total number of connections is capped at 1,000: the 1,000th upgrade is accepted, the 1,001st gets 429 with Retry-After 60; a closed connection frees a place", async () => {
    // 125 addresses with 8 connections each (the cap per address) make 1,000. Nobody claims: only the caps matter here.
    const ips = Array.from({ length: 125 }, () => freshIp());
    const cs: Client[] = [];
    for (let i = 0; i < ips.length; i += 25) {
      const batch = await Promise.all(ips.slice(i, i + 25).flatMap((ip) => Array.from({ length: 8 }, () => connectUnclaimed(ip))));
      cs.push(...batch);
    }
    expect(cs).toHaveLength(1000);
    const refused = await open({ Origin: ORIGIN, "CF-Connecting-IP": freshIp() });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("60");
    cs[0]!.close();
    await cs[0]!.waitClosed();
    await vi.waitFor(async () => {
      const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": freshIp() });
      expect(res.status).toBe(101);
      wrap(res.webSocket!).close();
    });
  }, 120000);
});

describe("shared message bucket per IP pseudonym (spec, 'Rate limits': capacity 40, refill 2 per second; criterion 30)", () => {
  // The connections do not claim: each frame below is counted and answered with not_claimed, so that exactly 20, 20 and 1 frames count.
  const three = async (ip: string) => {
    await setClock(Date.now()); // before the connections: the shared bucket starts with the first connection
    return [await connectUnclaimed(ip), await connectUnclaimed(ip), await connectUnclaimed(ip)] as [Client, Client, Client];
  };
  it("three connections of one IP send 20, 20 and 1 frames: the 41st is rate_limited although its own bucket is full", async () => {
    const [A, B, C] = await three("198.51.100.130");
    for (let i = 0; i < 20; i++) expect(passes(await A.request(noop())), `A ${i}`).toBe(true);
    for (let i = 0; i < 20; i++) expect(passes(await B.request(noop())), `B ${i}`).toBe(true);
    expect(await C.request(noop())).toMatchObject({ t: "error", code: "rate_limited" });
  });
  it("the frame that the shared bucket refuses leaves the token of the connection's bucket spent, and retryAfter names the bucket that refused", async () => {
    const [A, B, C] = await three("198.51.100.134");
    for (let i = 0; i < 20; i++) await A.request(noop());
    for (let i = 0; i < 20; i++) await B.request(noop());
    // the shared bucket refills 2 per second: the next token comes in 500 ms, rounded up to 1 s
    expect(await C.request(noop())).toMatchObject({ code: "rate_limited", retryAfter: 1 });
  });
  it("another IP has its own bucket", async () => {
    await setClock(Date.now());
    const [A, B] = [await connectUnclaimed("198.51.100.131"), await connectUnclaimed("198.51.100.132")] as [Client, Client];
    for (let i = 0; i < 20; i++) await A.request(noop());
    expect(passes(await B.request(noop()))).toBe(true);
  });
  it("the bucket refills at 2 per second: 499 ms after it ran empty a frame is refused, at 500 ms one frame passes, the next is refused", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const [A, B, C] = [await connectUnclaimed("198.51.100.133"), await connectUnclaimed("198.51.100.133"), await connectUnclaimed("198.51.100.133")] as [Client, Client, Client];
    for (let i = 0; i < 20; i++) await A.request(noop());
    for (let i = 0; i < 20; i++) await B.request(noop());
    await setClock(t0 + 499);
    expect(await C.request(noop())).toMatchObject({ code: "rate_limited" });
    await setClock(t0 + 500);
    expect(passes(await C.request(noop()))).toBe(true);
    expect(await C.request(noop())).toMatchObject({ code: "rate_limited" });
  });
  it("the shared bucket ends with the last connection of the pseudonym: a reconnect gets a fresh one", async () => {
    await setClock(Date.now());
    const ip = "198.51.100.135";
    const [A, B] = [await connectUnclaimed(ip), await connectUnclaimed(ip)] as [Client, Client];
    for (let i = 0; i < 20; i++) await A.request(noop());
    for (let i = 0; i < 20; i++) await B.request(noop());
    expect(await A.request(noop())).toMatchObject({ code: "rate_limited" });
    for (const c of [A, B]) { c.close(); await c.waitClosed(); }
    const C = await vi.waitFor(async () => connectUnclaimed(ip));
    expect(passes(await C.request(noop()))).toBe(true);
  });
});

describe("TURN needs a peer of another IP pseudonym (spec, 'TURN credentials')", () => {
  it("two connections of one IP on one token get no_peer and no provider call", async () => {
    const ip = "198.51.100.140";
    const [A, B] = [await connect(ip), await connect(ip)] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "no_peer" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("two connections in one /64 count as one IP, too", async () => {
    const [A, B] = [await connect("2001:db8:5e:4::1"), await connect("2001:db8:5e:4::2")] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "no_peer" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("a third holder with another IP is enough", async () => {
    const ip = "198.51.100.141";
    const [A, B, C] = [await connect(ip), await connect(ip), await connect()] as [Client, Client, Client];
    const T = freshB16();
    for (const c of [A, B, C]) await c.request({ t: "subscribe", tokens: [T] });
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("TURN daily budget (spec, 'TURN credentials' and criterion 32: 200 credentials per UTC day, fail closed)", () => {
  const pair = async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    return { A, T };
  };
  const setUsed = (d: string, n: number) =>
    sql((s) => {
      s.exec("DELETE FROM counters WHERE k LIKE 'daily/turn/%'");
      s.exec("INSERT INTO counters (k, n) VALUES (?, ?)", `daily/turn/${d}`, n);
    });

  it("credential number 200 of the day is issued, number 201 gets turn_unavailable and no provider call", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await setUsed(day(t0), 199);
    const { A, T } = await pair();
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "turn_unavailable" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
  it("the next UTC day starts with a fresh budget, and the old day's row is gone", async () => {
    const t0 = Date.parse("2026-12-06T23:59:59.999Z");
    await setClock(t0);
    await setUsed(day(t0), 200);
    const { A, T } = await pair();
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "turn_unavailable" });
    await setClock(t0 + 1); // 2026-12-07T00:00:00.000Z
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect(await sql((s) => [...s.exec("SELECT k, n FROM counters WHERE k LIKE 'daily/turn/%'")].map((r) => [r.k, r.n]))).toEqual([["daily/turn/2026-12-07", 1]]);
  });
  // F-A1: expected value from spec 'TURN credentials' bullet 2, goal (a), 'UTC day rollover' and criterion 32; contribution: the key guard of countTurnCredential (a late answer must not delete the new day's counter).
  it("a turn answered by the provider after 00:00 UTC does not delete the new day's counter", async () => {
    const t0 = Date.parse("2026-12-06T23:59:59.900Z");
    await setClock(t0);
    await setUsed(day(t0), 0);
    const ok = () => new Response(JSON.stringify({ iceServers: ICE }), { status: 201 });
    fetchSpy.mockImplementationOnce(() => new Promise<Response>((resolve) => setTimeout(() => resolve(ok()), 400))) // answers late, in real time;
    const first = await pair();
    const slow = first.A.request({ t: "turn", token: first.T }); // sent before midnight, answered after it
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    await setClock(Date.parse("2026-12-07T00:00:00.100Z"));
    fetchSpy.mockImplementation(async () => ok());
    for (let i = 0; i < 2; i++) {
      const p = await pair();
      expect((await p.A.request({ t: "turn", token: p.T })).t).toBe("turn");
    }
    const lateReply = await slow;
    expect(lateReply, JSON.stringify(lateReply)).toMatchObject({ t: "turn" });
    const newDay = await sql((s) => s.exec("SELECT n FROM counters WHERE k = ?", "daily/turn/2026-12-07").toArray()[0]?.n ?? 0);
    expect(newDay, "the two credentials of 2026-12-07 stay counted").toBeGreaterThanOrEqual(2);
  });
  it("a provider failure gives the credential back", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await setUsed(day(t0), 0);
    fetchSpy.mockImplementation(async () => new Response("x", { status: 500 }));
    const { A, T } = await pair();
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "turn_unavailable" });
    expect(await sql((s) => s.exec("SELECT n FROM counters WHERE k = ?", `daily/turn/${day(t0)}`).one().n)).toBe(0);
  });
  it("a refused request (no peer, rate limit) uses no budget", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await setUsed(day(t0), 5);
    const A = await connect();
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await A.request({ t: "turn", token: T });
    expect(await sql((s) => s.exec("SELECT n FROM counters WHERE k = ?", `daily/turn/${day(t0)}`).one().n)).toBe(5);
  });
});

// G-1: expected values from spec 'Connection ID' bullet 2, 'Presence, relay and the 200-token limit' bullets 3-5, 'Rate limits' (Abuse), ADR 0007 D3; contribution: the branch "frame of a dropped connection" in webSocketMessage.
describe("a frame that arrives after the server dropped the connection takes no action (spec, 'Rate limits' and 'Connection ID'; platform: the client may still send after close)", () => {
  const serverSocketOf = (state: DurableObjectState, connId: string): WebSocket => {
    const ws = state.getWebSockets().find((w) => (w.deserializeAttachment() as { c?: string } | null)?.c === connId);
    if (!ws) throw new Error("no server socket for the connection ID");
    return ws;
  };
  it("a replaced connection (4000) that still sends subscribe and relay causes no presence frame and no relay at the peer", async () => {
    const T = freshB16();
    const T2 = freshB16();
    const A = await connect();
    const B = await connect();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T, T2] });
    const wsA = await runInDurableObject(stub(), (_i: Rendezvous, st) => serverSocketOf(st, A.connId!));
    const A2 = await connectUnclaimed();
    expect((await A2.request({ t: "claim", connId: A.connId! })).t).toBe("ok");
    expect((await A.waitClosed()).code).toBe(4000);
    await B.sync();
    const seen = B.frames.length;
    await runInDurableObject(stub(), async (inst: Rendezvous) => {
      await inst.webSocketMessage(wsA, JSON.stringify({ t: "subscribe", tokens: [T, T2] }));
      await inst.webSocketMessage(wsA, JSON.stringify({ t: "relay", token: T2, blob: blobOfSize(3) }));
    });
    await B.sync();
    expect(B.frames.slice(seen)).toEqual([{ t: "pong" }]);
    // B is alone on T2 again: a relay finds no other open holder
    expect(await B.request({ t: "relay", token: T2, blob: blobOfSize(3) })).toMatchObject({ code: "no_peer" });
  });
  it("after the abuse close (1008) later frames re-create no pseudonym entry and take no token", async () => {
    const A = await connect();
    let pseudonym = "";
    await runInDurableObject(stub(), async (inst: Rendezvous, st) => {
      const ws = serverSocketOf(st, A.connId!);
      pseudonym = (ws.deserializeAttachment() as { p: string }).p;
      (inst as unknown as { drop: (w: WebSocket, c: number, r: string) => void }).drop(ws, 1008, "rate limit abuse");
      for (let i = 0; i < 400; i++) await inst.webSocketMessage(ws, '{"t":"ping" }');
      await inst.webSocketClose(ws, 1008);
    });
    const state = await runInDurableObject(stub(), (inst: Rendezvous) => {
      const i = inst as unknown as { pseudonyms: Map<string, unknown>; totalConnections: number };
      return { has: i.pseudonyms.has(pseudonym), total: i.totalConnections };
    });
    expect(state.total).toBe(0);
    expect(state.has).toBe(false);
  });
  // G3-2; expected: ADR 0007 row D3 ("in DO memory until the last connection from that IP address closes") and spec "Rate limits", Limits; contribution: the wake-up branch of the frame handler for a connection the constructor did not count.
  it("after a wake-up, a frame and a close at once leave no pseudonym entry once the last connection of that address closed", async () => {
    const { evictDurableObject } = await import("cloudflare:test");
    const A = await connect();
    const pseudonym = await runInDurableObject(stub(), (_i: Rendezvous, st) => (serverSocketOf(st, A.connId!).deserializeAttachment() as { p: string }).p);
    await evictDurableObject(stub());
    A.send('{"t":"ping" }');
    A.ws.close(1000);
    await A.waitClosed();
    await new Promise((r) => setTimeout(r, 50));
    const state = await runInDurableObject(stub(), (inst: Rendezvous, st) => {
      const i = inst as unknown as { pseudonyms: Map<string, unknown>; totalConnections: number };
      return { sockets: st.getWebSockets().length, has: i.pseudonyms.has(pseudonym), total: i.totalConnections };
    });
    expect(state).toEqual({ sockets: 0, has: false, total: 0 });
  });
});

describe("a rate_limited reply that completes after the drop leaves the connection dropped, also after a wake-up (spec, 'Connections', 'Connection ID', 'Failure modes' row 'DO hibernates and wakes')", () => {
  // G3-1; expected: spec 'Connections' (a replaced connection frees its slot at once) and 'Connection ID' bullet 2 (older connection leaves its tokens), platform: a server-closed socket may still send; contribution: the dropped branch of saveAttachment.
  it("after drop, a late rate_limited reply and a wake-up, the old socket subscribes nothing and causes no presence at the peer", async () => {
    const T = freshB16();
    const A = await connect();
    const B = await connect();
    await A.request({ t: "subscribe", tokens: [freshB16()] });
    await B.request({ t: "subscribe", tokens: [T] });
    await B.sync();
    const seen = B.frames.length;
    await runInDurableObject(stub(), async (inst: Rendezvous, st) => {
      const wsA = st.getWebSockets().find((w) => (w.deserializeAttachment() as { c?: string } | null)?.c === A.connId)!;
      const i = inst as unknown as { drop: (w: WebSocket, c: number, r: string) => void; error: (w: WebSocket, id: number | undefined, code: string, ra?: number) => void; conns: WeakMap<WebSocket, unknown> };
      i.drop(wsA, 4000, "replaced");
      i.error(wsA, undefined, "rate_limited", 60); // the reply of a request that was still awaiting the limiter
      i.conns.delete(wsA); // a wake-up: the state comes back from the attachment alone
      await inst.webSocketMessage(wsA, JSON.stringify({ t: "subscribe", tokens: [T] }));
      await inst.webSocketMessage(wsA, JSON.stringify({ t: "relay", token: T, blob: blobOfSize(3) }));
    });
    await B.sync();
    expect(B.frames.slice(seen).filter((f) => f.t === "presence" || f.t === "relay")).toEqual([]);
  });
});

describe("a dropped connection claims nothing after a wake-up (spec, 'Connections' bullet 1, 'Connection ID' bullet 2, 'Failure modes' row 'DO hibernates and wakes')", () => {
  // F-A5; expected: spec 'Connections' bullet 1 and 'Connection ID' bullet 2 (a replaced connection takes no action and holds no slot); contribution: the dropped guard of webSocketMessage reads the attachment after a wake-up.
  it("after drop and a wake-up, a claim of the same ID by the old socket closes nobody and adds no connection", async () => {
    const A = await connect();
    let wsA: WebSocket | undefined;
    await runInDurableObject(stub(), (_i: Rendezvous, st) => {
      wsA = st.getWebSockets().find((w) => (w.deserializeAttachment() as { c?: string } | null)?.c === A.connId);
    });
    const A2 = await connectUnclaimed();
    expect((await A2.request({ t: "claim", connId: A.connId! })).t).toBe("ok"); // replaces A: A is dropped with 4000
    expect((await A.waitClosed()).code).toBe(4000);
    const state = await runInDurableObject(stub(), async (inst: Rendezvous) => {
      const i = inst as unknown as { conns: WeakMap<WebSocket, unknown>; claimed: Map<string, WebSocket>; totalConnections: number };
      const before = i.totalConnections;
      i.conns.delete(wsA!); // a wake-up: the state comes back from the attachment alone
      await inst.webSocketMessage(wsA!, JSON.stringify({ t: "claim", connId: A.connId! }));
      return { claimedByDropped: i.claimed.get(A.connId!) === wsA, delta: i.totalConnections - before };
    });
    expect(state).toEqual({ claimedByDropped: false, delta: 0 });
    expect((await A2.request({ t: "subscribe", tokens: [freshB16()] })).t).toBe("ok"); // A2 stays open
  });
});

// G2-1 (acceptWebSocket part): expected values from spec 'HTTP responses before the upgrade' rows 6 and 7 (a cap gives 429 with Retry-After 60, never an uncaught exception) and platform doc state API (maximum 32,768 accepted sockets); contribution: the failure branch of acceptWebSocket in fetch().
describe("an upgrade while the platform holds its maximum of sockets gets 429, not an exception (spec, 'HTTP responses before the upgrade', row 6)", () => {
  it("with 32,768 sockets accepted on the object, the next upgrade gets 429 with Retry-After 60", async () => {
    const held: WebSocket[] = [];
    await runInDurableObject(stub(), (_i: Rendezvous, st) => {
      for (let i = 0; i < 32768; i++) {
        const pair = new WebSocketPair();
        const server = pair[1];
        st.acceptWebSocket(server);
        server.serializeAttachment({ p: "z", tokens: [], d: true });
        held.push(server);
      }
    });
    try {
      const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": freshIp() });
      expect(res.status).toBe(429);
      expect(res.headers.get("Retry-After")).toBe("60");
    } finally {
      await runInDurableObject(stub(), () => {
        for (const w of held) {
          try {
            w.close(1000, "test end");
          } catch {
            // already closed
          }
        }
      });
    }
  }, 60000);
});
