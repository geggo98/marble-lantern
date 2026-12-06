// Regression tests for the review findings on abuse limits. Spec: docs/plans/2026-12-06-signal-worker.spec.md,
// sections "Terms: IP pseudonym", "TURN credentials", "Rate limits", "Connections". Every expected value
// comes from the spec decision named in the describe title, not from the output of the Worker.
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { blobOfSize, closeAll, connect, freshB32, freshIp, open, ORIGIN, setClock, stub, wrap, type Client } from "../support/client";

const ICE = [{ urls: ["turn:localhost:3478"], username: "u", credential: "c" }];
let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ iceServers: ICE }), { status: 201 }));
});
afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await setClock(null);
  await runInDurableObject(stub(), (i: Rendezvous) => {
    delete (i as unknown as { maxConnections?: number }).maxConnections;
  });
});

const sql = <T>(fn: (s: SqlStorage) => T) => runInDurableObject(stub(), (_i: Rendezvous, st) => fn(st.storage.sql));
const noop = () => ({ t: "unsubscribe", tokens: [freshB32()] });
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("ping variants count against the bucket (spec, 'Rate limits': only the exact auto-response is exempt)", () => {
  it("with the clock held still, 20 variant pings get pong and the 21st gets rate_limited", async () => {
    const c = await connect();
    await setClock(Date.now());
    for (let i = 0; i < 21; i++) c.send(`{"t":"ping","x":${i}}`);
    await c.waitFor((f) => f.t === "error" && f.code === "rate_limited");
    expect(c.frames.filter((f) => f.t === "pong")).toHaveLength(20);
  });
  it("a padded ping of 32 KB is bucketed as well, and a spaced ping too", async () => {
    const c = await connect();
    await setClock(Date.now());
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

describe("IPv6 /64 and IPv4-mapped addresses share one budget (spec, 'Terms: IP pseudonym')", () => {
  const putOk = async (c: Client) => (await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).t;
  it("5 puts from one address and 5 from another in the same /64 use up the 10; the 11th from a third address in that /64 is rate_limited", async () => {
    const [a, b, c] = [await connect("2001:db8:5e:1::a"), await connect("2001:db8:5e:1:1:2:3:4"), await connect("2001:db8:5e:1::ffff")] as [Client, Client, Client];
    for (let i = 0; i < 5; i++) expect(await putOk(a), `a ${i}`).toBe("ok");
    for (let i = 0; i < 5; i++) expect(await putOk(b), `b ${i}`).toBe("ok");
    expect(await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).toMatchObject({ code: "rate_limited" });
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
    expect(await a.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).toMatchObject({ code: "rate_limited" });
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
  it("a connection dropped by the server frees its slot, too", async () => {
    const ip = "198.51.100.121";
    const cs: Client[] = [];
    for (let i = 0; i < 8; i++) cs.push(await connect(ip));
    cs[0]!.ws.send(new Uint8Array([1])); // binary frame: the server closes with 1003
    await cs[0]!.waitClosed();
    await vi.waitFor(async () => {
      const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
      expect(res.status).toBe(101);
      wrap(res.webSocket!).close();
    });
  });
  it("the total number of connections is capped: at the cap the next upgrade gets 429", async () => {
    await connect();
    const open1 = await runInDurableObject(stub(), (i: Rendezvous, st) => {
      const n = st.getWebSockets().length;
      (i as unknown as { maxConnections: number }).maxConnections = n;
      return n;
    });
    expect(open1).toBeGreaterThan(0);
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": freshIp() })).status).toBe(429);
    await runInDurableObject(stub(), (i: Rendezvous) => {
      (i as unknown as { maxConnections: number }).maxConnections += 1;
    });
    const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": freshIp() });
    expect(res.status).toBe(101);
    wrap(res.webSocket!).close();
  });
});

describe("shared message bucket per IP pseudonym (spec, 'Rate limits': capacity 40, refill 2 per second)", () => {
  it("three connections of one IP: after 40 frames in total the third connection is rate_limited with a full own bucket", async () => {
    const ip = "198.51.100.130";
    const [A, B, C] = [await connect(ip), await connect(ip), await connect(ip)] as [Client, Client, Client];
    await setClock(Date.now());
    for (let i = 0; i < 20; i++) expect((await A.request(noop())).t, `A ${i}`).toBe("ok");
    for (let i = 0; i < 20; i++) expect((await B.request(noop())).t, `B ${i}`).toBe("ok");
    expect(await C.request(noop())).toMatchObject({ t: "error", code: "rate_limited" });
  });
  it("another IP has its own bucket", async () => {
    const [A, B] = [await connect("198.51.100.131"), await connect("198.51.100.132")] as [Client, Client];
    await setClock(Date.now());
    for (let i = 0; i < 20; i++) await A.request(noop());
    expect((await B.request(noop())).t).toBe("ok");
  });
  it("the bucket refills at 2 per second: 500 ms after it ran empty, one frame passes", async () => {
    const ip = "198.51.100.133";
    const [A, B, C] = [await connect(ip), await connect(ip), await connect(ip)] as [Client, Client, Client];
    const t0 = Date.now();
    await setClock(t0);
    for (let i = 0; i < 20; i++) await A.request(noop());
    for (let i = 0; i < 20; i++) await B.request(noop());
    await setClock(t0 + 499);
    expect(await C.request(noop())).toMatchObject({ code: "rate_limited" });
    await setClock(t0 + 500);
    expect((await C.request(noop())).t).toBe("ok");
  });
});

describe("TURN needs a peer of another IP pseudonym (spec, 'TURN credentials')", () => {
  it("two connections of one IP on one token get no_peer and no provider call", async () => {
    const ip = "198.51.100.140";
    const [A, B] = [await connect(ip), await connect(ip)] as [Client, Client];
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "no_peer" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("two connections in one /64 count as one IP, too", async () => {
    const [A, B] = [await connect("2001:db8:5e:4::1"), await connect("2001:db8:5e:4::2")] as [Client, Client];
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "no_peer" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("a third holder with another IP is enough", async () => {
    const ip = "198.51.100.141";
    const [A, B, C] = [await connect(ip), await connect(ip), await connect()] as [Client, Client, Client];
    const T = freshB32();
    for (const c of [A, B, C]) await c.request({ t: "subscribe", tokens: [T] });
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("TURN daily budget (spec, 'TURN credentials': 1,000 credentials per UTC day, fail closed)", () => {
  const pair = async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    return { A, T };
  };
  const setUsed = (d: string, n: number) =>
    sql((s) => {
      s.exec("DELETE FROM counters WHERE k LIKE 'daily/turn/%'");
      s.exec("INSERT INTO counters (k, n) VALUES (?, ?)", `daily/turn/${d}`, n);
    });

  it("credential number 1,000 of the day is issued, number 1,001 gets turn_unavailable and no provider call", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await setUsed(day(t0), 999);
    const { A, T } = await pair();
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "turn_unavailable" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
  it("the next UTC day starts with a fresh budget, and the old day's row is gone", async () => {
    const t0 = Date.parse("2026-12-06T23:59:59.999Z");
    await setClock(t0);
    await setUsed(day(t0), 1000);
    const { A, T } = await pair();
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "turn_unavailable" });
    await setClock(t0 + 1); // 2026-12-07T00:00:00.000Z
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect(await sql((s) => [...s.exec("SELECT k, n FROM counters WHERE k LIKE 'daily/turn/%'")].map((r) => [r.k, r.n]))).toEqual([["daily/turn/2026-12-07", 1]]);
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
    const T = freshB32();
    await A.request({ t: "subscribe", tokens: [T] });
    await A.request({ t: "turn", token: T });
    expect(await sql((s) => s.exec("SELECT n FROM counters WHERE k = ?", `daily/turn/${day(t0)}`).one().n)).toBe(5);
  });
});
