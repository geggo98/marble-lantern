// Owner's decision D9 of 2026-12-09 (spec "TURN credentials": credential window and revoke; criteria 56 and 57).
// Expected values come from the spec text and from the Cloudflare docs it cites ("Generate Credentials", read 2026-12-09), never from the output of the code under test.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { closeAll, connect, freshB16, freshIp, patchEnv, rowCountsSince, setClock, startRowCounts, stub, type Client } from "../support/client";

const API_TOKEN = "test-api-token-123"; // value of TURN_KEY_API_TOKEN in vitest.config.ts
const KEY_ID = "test-key-id";
const T0 = 1_800_000_000_000;

let fetchSpy: ReturnType<typeof vi.spyOn>;
let issued = 0;
let revokeAnswer: () => Promise<Response>;
const ICE = (user: string) => [{ urls: ["stun:stun.cloudflare.com:3478"] }, { urls: ["turn:localhost:3478?transport=udp"], username: user, credential: `cred-of-${user}` }];

beforeEach(async () => {
  issued = 0;
  revokeAnswer = async () => new Response(null, { status: 204 });
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
    if (String(url).endsWith("/revoke")) return revokeAnswer();
    issued += 1;
    return new Response(JSON.stringify({ iceServers: ICE(`user-${issued}`) }), { status: 201 });
  }) as typeof fetch);
  await runInDurableObject(stub(), (_i: Rendezvous, state) => {
    state.storage.sql.exec("DELETE FROM turn_window");
    state.storage.sql.exec("DELETE FROM counters WHERE k LIKE 'daily/turn/%'");
  });
});
afterEach(async () => {
  closeAll();
  await settle(120); // the close events of this test's connections must reach the object while this test's spy is still in place
  vi.restoreAllMocks();
  await setClock(null);
  await patchEnv({});
  // The credential window lives in storage and the tests use clocks of their own: leave no issue time behind for the other files.
  await runInDurableObject(stub(), (_i: Rendezvous, state) => {
    state.storage.sql.exec("DELETE FROM turn_window");
    state.storage.sql.exec("DELETE FROM counters WHERE k LIKE 'daily/turn/%'");
  });
});

const calls = (suffix: string) => fetchSpy.mock.calls.filter((c: unknown[]) => String(c[0]).endsWith(suffix)) as [string, RequestInit][];
const issueCalls = () => calls("/generate-ice-servers");
const revokeCalls = () => calls("/revoke");
const revokeUrl = (user: string) => `https://rtc.live.cloudflare.com/v1/turn/keys/${KEY_ID}/credentials/${user}/revoke`;
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

/** A holds T from its own address, B holds T from another one. */
async function pair(): Promise<{ A: Client; B: Client; T: string }> {
  const [A, B] = [await connect(), await connect()] as [Client, Client];
  const T = freshB16();
  await A.request({ t: "subscribe", tokens: [T] });
  await B.request({ t: "subscribe", tokens: [T] });
  return { A, B, T };
}

/** Issues `n` credentials, each by a requester of its own address, on tokens that one shared holder holds from another address. */
async function issueMany(n: number, onClient?: (i: number, requester: Client) => void): Promise<{ holder: Client; requesters: Client[]; tokens: string[] }> {
  const holder = await connect();
  const requesters: Client[] = [];
  const tokens: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await connect();
    const T = freshB16();
    await r.request({ t: "subscribe", tokens: [T] });
    await holder.request({ t: "subscribe", tokens: [T] });
    const reply = await r.request({ t: "turn", token: T });
    expect(reply.t, `credential ${i + 1}: ${JSON.stringify(reply)}`).toBe("turn");
    requesters.push(r);
    tokens.push(T);
    onClient?.(i, r);
  }
  return { holder, requesters, tokens };
}

describe("criterion 56: the credential window, at most 10 credentials in any 600,000 ms for the whole service", () => {
  it("with 9 credentials issued in the window a turn is issued; the next gets turn_busy and makes no provider call", async () => {
    await setClock(T0);
    const { holder } = await issueMany(10); // 9 + 1
    expect(issueCalls()).toHaveLength(10);
    const r = await connect();
    const T = freshB16();
    await r.request({ t: "subscribe", tokens: [T] });
    await holder.request({ t: "subscribe", tokens: [T] });
    expect(await r.request({ t: "turn", token: T })).toEqual(expect.objectContaining({ t: "error", code: "turn_busy" }));
    expect(issueCalls()).toHaveLength(10);
  });

  it("the window slides: with the clock at the issue time of the oldest plus 599,999 ms a turn gets turn_busy, plus 600,000 ms it is issued again", async () => {
    await setClock(T0);
    const holder = await connect();
    const mk = async (): Promise<{ r: Client; T: string }> => {
      const r = await connect();
      const T = freshB16();
      await r.request({ t: "subscribe", tokens: [T] });
      await holder.request({ t: "subscribe", tokens: [T] });
      return { r, T };
    };
    for (let i = 0; i < 10; i++) {
      await setClock(T0 + i * 1_000); // the oldest at T0, the others a second apart
      const { r, T } = await mk();
      expect((await r.request({ t: "turn", token: T })).t).toBe("turn");
    }
    const late = await mk();
    await setClock(T0 + 599_999);
    expect(await late.r.request({ t: "turn", token: late.T })).toMatchObject({ code: "turn_busy" });
    await setClock(T0 + 600_000);
    expect((await late.r.request({ t: "turn", token: late.T })).t).toBe("turn");
    // that made 10 again in the window (the oldest at +1,000 ms has not expired yet): the next one is busy
    const more = await mk();
    expect(await more.r.request({ t: "turn", token: more.T })).toMatchObject({ code: "turn_busy" });
  });

  it("the window holds after an eviction of the DO and after the in-memory state is gone", async () => {
    await setClock(T0);
    await issueMany(10);
    await evictDurableObject(stub());
    await setClock(T0 + 1_000);
    const r = await connect();
    const holder = await connect();
    const T = freshB16();
    await r.request({ t: "subscribe", tokens: [T] });
    await holder.request({ t: "subscribe", tokens: [T] });
    expect(await r.request({ t: "turn", token: T })).toMatchObject({ code: "turn_busy" });
  });

  it("with 200 credentials counted on the day and fewer than 10 in the window a turn gets turn_unavailable; with both limits reached the daily budget answers first", async () => {
    await setClock(T0);
    const day = new Date(T0).toISOString().slice(0, 10);
    await runInDurableObject(stub(), (_i: Rendezvous, state) => state.storage.sql.exec("INSERT INTO counters (k, n) VALUES (?, 200)", `daily/turn/${day}`));
    const { A, T } = await pair();
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "turn_unavailable" });
    expect(issueCalls()).toHaveLength(0);
    // spec "TURN credentials", checks 5 and 6: with the window full as well, the daily budget answers first (turn_unavailable, not turn_busy)
    await runInDurableObject(stub(), (_i: Rendezvous, state) => { state.storage.sql.exec("INSERT INTO turn_window (id, issued) VALUES (1, ?)", Array.from({ length: 10 }, () => T0).join(",")); });
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "turn_unavailable" });
    expect(issueCalls()).toHaveLength(0);
  });

  it("a request that gets no credential counts neither in the day nor in the window", async () => {
    await setClock(T0);
    fetchSpy.mockImplementation((async () => new Response("x", { status: 500 })) as typeof fetch);
    const { A, T } = await pair();
    for (let i = 0; i < 4; i++) expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "turn_unavailable" });
    fetchSpy.mockImplementation((async () => new Response(JSON.stringify({ iceServers: ICE("u") }), { status: 201 })) as typeof fetch);
    const { holder } = await issueMany(10); // all ten of the window are still free
    expect(holder).toBeDefined();
  });

  it("requests in flight count: 12 simultaneous requests get exactly 10 credentials and 2 turn_busy", async () => {
    await setClock(T0);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    fetchSpy.mockImplementation((async () => { await gate; issued += 1; return new Response(JSON.stringify({ iceServers: ICE(`user-${issued}`) }), { status: 201 }); }) as typeof fetch);
    const holder = await connect();
    const rs: { r: Client; id: number }[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await connect();
      const T = freshB16();
      await r.request({ t: "subscribe", tokens: [T] });
      await holder.request({ t: "subscribe", tokens: [T] });
      r.send({ t: "turn", id: 900 + i, token: T });
      rs.push({ r, id: 900 + i });
    }
    await vi.waitFor(() => expect(issueCalls().length).toBe(10));
    release();
    const answers = await Promise.all(rs.map(({ r, id }) => r.waitFor((f) => f.id === id)));
    expect(answers.filter((f) => f.t === "turn")).toHaveLength(10);
    expect(answers.filter((f) => f.code === "turn_busy")).toHaveLength(2);
  });

  it("cost bound: a turn request with a full window and one with a free window each read at most 15 rows and write at most 15 rows", async () => {
    await setClock(T0);
    const { holder } = await issueMany(9);
    const r = await connect();
    const T = freshB16();
    await r.request({ t: "subscribe", tokens: [T] });
    await holder.request({ t: "subscribe", tokens: [T] });
    await startRowCounts();
    expect((await r.request({ t: "turn", token: T })).t).toBe("turn"); // the tenth
    const issuedCost = await rowCountsSince();
    expect(issuedCost.read).toBeLessThanOrEqual(15);
    expect(issuedCost.written).toBeLessThanOrEqual(15);
    expect(issuedCost.written).toBeGreaterThan(0);
    const T2 = freshB16();
    await r.request({ t: "subscribe", tokens: [T2] });
    await holder.request({ t: "subscribe", tokens: [T2] });
    await startRowCounts();
    expect(await r.request({ t: "turn", token: T2 })).toMatchObject({ code: "turn_busy" });
    const busyCost = await rowCountsSince();
    expect(busyCost.read).toBeLessThanOrEqual(15);
    expect(busyCost.written).toBe(0);
  });

  it("the issue times are numbers only: the window table holds no token, address, connection ID or user name", async () => {
    await setClock(T0);
    await issueMany(3);
    const rows = await runInDurableObject(stub(), (_i: Rendezvous, state) => JSON.stringify([...state.storage.sql.exec("SELECT * FROM turn_window")]));
    expect(rows).not.toMatch(/user-|cred-of|[A-Za-z_-]{22}/);
    expect(rows).toMatch(/18000000/);
  });

  it("a storage failure while reading the window gives turn_unavailable and no provider call", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    await runInDurableObject(stub(), (_i: Rendezvous, state) => { state.storage.sql.exec("DROP TABLE turn_window"); });
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ code: "turn_unavailable" });
    expect(issueCalls()).toHaveLength(0);
    await runInDurableObject(stub(), (inst: Rendezvous) => { (inst as unknown as { schemaReady: boolean }).schemaReady = false; });
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn"); // the schema is rebuilt at the next storage use
  });
});

describe("criterion 57: revoke when a token loses its second holder of another IP pseudonym", () => {
  const expectOneRevoke = (user: string) => {
    const [url, init] = revokeCalls()[0]!;
    expect(revokeCalls()).toHaveLength(1);
    expect(url).toBe(revokeUrl(user));
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_TOKEN}`);
    expect(init.body).toBeUndefined();
    expect(init.redirect).toBe("manual");
  };

  it("B closes: exactly one POST .../credentials/<user name>/revoke, with the user name of the provider's answer, the API token and no body", async () => {
    const { A, B, T } = await pair();
    expect((await A.request({ t: "turn", token: T })).iceServers[1].username).toBe("user-1");
    expect(revokeCalls()).toHaveLength(0);
    B.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    await settle();
    expectOneRevoke("user-1");
    const sent = JSON.stringify(revokeCalls()[0]);
    for (const clientValue of [T, A.connId!, B.connId!, "2001:db8"]) expect(sent, clientValue).not.toContain(clientValue);
  });

  it("B unsubscribes T: revoked", async () => {
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    await B.request({ t: "unsubscribe", tokens: [T] });
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    expectOneRevoke("user-1");
  });

  it("the server drops B (a binary frame, code 1003): revoked", async () => {
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    B.ws.send(new Uint8Array([1]).buffer);
    expect((await B.waitClosed()).code).toBe(1003);
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    expectOneRevoke("user-1");
  });

  it("a claim replaces B (code 4000): revoked", async () => {
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    await connect(freshIp(), undefined, B.connId);
    expect((await B.waitClosed()).code).toBe(4000);
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    expectOneRevoke("user-1");
  });

  it("the requester closes: its credential is revoked too, and the one remaining holder is not asked", async () => {
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    A.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    expectOneRevoke("user-1");
    expect(B.closed).toBeNull();
  });

  it("while a third holder of another pseudonym stays on T nothing is revoked; when it leaves too, the credential is revoked once", async () => {
    const { A, B, T } = await pair();
    const C = await connect();
    await C.request({ t: "subscribe", tokens: [T] });
    await A.request({ t: "turn", token: T });
    B.close();
    await settle();
    expect(revokeCalls()).toHaveLength(0);
    C.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    await settle();
    expectOneRevoke("user-1");
    A.close();
    await settle();
    expect(revokeCalls()).toHaveLength(1); // forgotten after the revoke
  });

  it("two holders of one pseudonym are not two holders: A, B and a second connection of A's address hold T, B closes, the credential is revoked", async () => {
    const ipA = freshIp();
    const A = await connect(ipA);
    const A2 = await connect(ipA);
    const B = await connect();
    const T = freshB16();
    for (const c of [A, A2, B]) await c.request({ t: "subscribe", tokens: [T] });
    await A.request({ t: "turn", token: T });
    B.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    expectOneRevoke("user-1");
    expect(A2.closed).toBeNull();
  });

  it("every credential of the token is revoked, one request each, and none twice", async () => {
    const { A, B, T } = await pair();
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    B.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(2));
    await settle();
    expect(revokeCalls().map((c) => c[0]).sort()).toEqual([revokeUrl("user-1"), revokeUrl("user-2")]);
  });

  it("a credential of another token is left alone", async () => {
    const { A, B, T } = await pair();
    const U = freshB16();
    const C = await connect();
    await A.request({ t: "subscribe", tokens: [U] });
    await C.request({ t: "subscribe", tokens: [U] });
    await A.request({ t: "turn", token: U }); // user-1 belongs to U
    await A.request({ t: "turn", token: T }); // user-2 belongs to T
    B.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    await settle();
    expectOneRevoke("user-2");
  });

  it("a credential past its expiry is not revoked: at issue + 599,999 ms it is, at issue + 600,000 ms it is not", async () => {
    for (const [offset, expected] of [[599_999, 1], [600_000, 0]] as const) {
      fetchSpy.mockClear();
      await runInDurableObject(stub(), (_i: Rendezvous, state) => { state.storage.sql.exec("DELETE FROM turn_window"); });
      await setClock(T0);
      const { A, B, T } = await pair();
      await A.request({ t: "turn", token: T });
      await setClock(T0 + offset);
      B.close();
      await B.waitClosed();
      await settle(250);
      expect(revokeCalls().length, `offset ${offset}`).toBe(expected);
      closeAll();
      await settle(100);
    }
  });

  it("after an eviction between the issue and B's close the revoke still goes out", async () => {
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    await evictDurableObject(stub());
    B.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    expectOneRevoke("user-1");
  });

  it("a credential is revoked once only, also across an eviction after its revoke: the record is forgotten, not just unindexed", async () => {
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    B.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    await evictDurableObject(stub());
    A.close();
    await settle(300);
    expect(revokeCalls()).toHaveLength(1);
  });

  it("the requester closes while the object was evicted: its credential is revoked although the platform no longer lists the closing socket", async () => {
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    await evictDurableObject(stub());
    A.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    expectOneRevoke("user-1");
    expect(B.closed).toBeNull();
  });

  it("the attachment forgets a credential at its expiry: present at issue + 599,999 ms, gone at issue + 600,000 ms", async () => {
    await setClock(T0);
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    const creds = (c: Client) => runInDurableObject(stub(), (_i: Rendezvous, state) => {
      const ws = state.getWebSockets().find((w) => (w.deserializeAttachment() as { c?: string } | null)?.c === c.connId)!;
      return (ws.deserializeAttachment() as { cr?: unknown[] }).cr?.length ?? 0;
    });
    expect(await creds(A)).toBe(1);
    await setClock(T0 + 599_999);
    await A.request({ t: "unsubscribe", tokens: [freshB16()] }); // a frame saves the attachment
    expect(await creds(A)).toBe(1);
    await setClock(T0 + 600_000);
    await A.request({ t: "unsubscribe", tokens: [freshB16()] });
    expect(await creds(A)).toBe(0);
    expect(B.closed).toBeNull();
  });

  it("the window row keeps only the issue times of the last 600,000 ms: older ones go when the next credential is counted", async () => {
    await setClock(T0);
    await issueMany(3);
    await setClock(T0 + 600_000); // all three are out of the window
    await issueMany(1);
    const row = await runInDurableObject(stub(), (_i: Rendezvous, state) => state.storage.sql.exec("SELECT issued FROM turn_window").one().issued as string);
    expect(row).toBe(String(T0 + 600_000));
  });

  it("a provider that answers 500, or does not answer, changes nothing else: no retry, the other connections work on", async () => {
    revokeAnswer = async () => new Response("nope", { status: 500 });
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    B.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    await settle(300);
    expect(revokeCalls()).toHaveLength(1);
    expect((await A.request({ t: "unsubscribe", tokens: [T] })).t).toBe("ok");

    revokeAnswer = () => new Promise<Response>(() => {});
    const second = await pair();
    await second.A.request({ t: "turn", token: second.T });
    second.B.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(2));
    expect((await second.A.request({ t: "subscribe", tokens: [freshB16()] })).t).toBe("ok");
    revokeAnswer = async () => { throw new Error("NET-DOWN"); };
    const third = await pair();
    await third.A.request({ t: "turn", token: third.T });
    third.B.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(3));
    expect((await third.A.request({ t: "subscribe", tokens: [freshB16()] })).t).toBe("ok");
  });

  it("a missing API token makes no revoke request and nothing breaks", async () => {
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    await runInDurableObject(stub(), (inst: Rendezvous) => { delete (inst as unknown as { env: Record<string, unknown> }).env.TURN_KEY_API_TOKEN; });
    B.close();
    await settle(300);
    expect(revokeCalls()).toHaveLength(0);
    expect((await A.request({ t: "unsubscribe", tokens: [T] })).t).toBe("ok");
    await runInDurableObject(stub(), (inst: Rendezvous) => { (inst as unknown as { env: Record<string, unknown> }).env.TURN_KEY_API_TOKEN = API_TOKEN; });
  });

  it("privacy: the user name reaches nobody but the requester, and the revoke is the only outbound request besides the issue", async () => {
    const { A, B, T } = await pair();
    await A.request({ t: "turn", token: T });
    await B.sync();
    expect(JSON.stringify(B.frames)).not.toContain("user-1");
    B.close();
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    expect(fetchSpy.mock.calls.every((c: unknown[]) => String(c[0]).startsWith("https://rtc.live.cloudflare.com/"))).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("when the pair is gone while the provider answers, the credential is revoked at once and handed to nobody: the requester gets no_peer, and it still counts in the window", async () => {
    await setClock(T0);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    fetchSpy.mockImplementation((async (url: string) => {
      if (String(url).endsWith("/revoke")) return new Response(null, { status: 204 });
      await gate;
      issued += 1;
      return new Response(JSON.stringify({ iceServers: ICE(`user-${issued}`) }), { status: 201 });
    }) as typeof fetch);
    const { A, B, T } = await pair();
    A.send({ t: "turn", id: 321, token: T });
    await vi.waitFor(() => expect(issueCalls()).toHaveLength(1));
    B.close();
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
    release();
    expect(await A.waitFor((f) => f.id === 321)).toEqual({ t: "error", id: 321, code: "no_peer" });
    await vi.waitFor(() => expect(revokeCalls()).toHaveLength(1));
    expectOneRevoke("user-1");
    const times = await runInDurableObject(stub(), (_i: Rendezvous, state) => state.storage.sql.exec("SELECT issued FROM turn_window").one().issued as string);
    expect(times).toBe(String(T0));
  });

  it("the records stay inside the bound of an attachment: 10 credentials and 3 rooms of one connection fit in 16,384 bytes together with 200 tokens", async () => {
    await setClock(T0);
    // RL_TURN allows 5 requests a minute for one address: the bound is for the 10 credentials of one 600 s window, so the test lifts that limit
    await patchEnv({ RL_TURN: { limit: async () => ({ success: true }) } });
    const holder = await connect();
    const A = await connect();
    const tokens = Array.from({ length: 200 }, () => freshB16());
    expect((await A.request({ t: "subscribe", tokens })).t).toBe("ok");
    await holder.request({ t: "subscribe", tokens: tokens.slice(0, 10) });
    for (let i = 0; i < 10; i++) {
      // the 96-character user name of Cloudflare's example answer
      fetchSpy.mockImplementationOnce((async () => new Response(JSON.stringify({ iceServers: ICE(`${"u".repeat(95)}${i}`) }), { status: 201 })) as typeof fetch);
      expect((await A.request({ t: "turn", token: tokens[i]! })).t, `turn ${i}`).toBe("turn");
    }
    // spec "Connections", attachment: at most 3 room records beside the 10 revoke records
    for (let i = 0; i < 3; i++) expect((await A.request({ t: "room.open", token: tokens[i]! })).t, `room ${i}`).toBe("room");
    const size = await runInDurableObject(stub(), (_i: Rendezvous, state) => {
      const ws = state.getWebSockets().find((w) => (w.deserializeAttachment() as { c?: string } | null)?.c === A.connId)!;
      return JSON.stringify(ws.deserializeAttachment()).length;
    });
    expect(size).toBeLessThan(16_384);
  });
});
