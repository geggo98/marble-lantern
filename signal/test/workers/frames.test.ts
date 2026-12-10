// Criteria 38, 39, 41 and 42. Spec: docs/plans/2026-12-06-signal-worker.spec.md, sections "Server to client",
// "Security goals a to e" (goals c, d, e), "Failure modes". Every expected value comes from the spec.
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { ALL_ERROR_CODES, frameProblems } from "../support/frames";
import {
  blobOfSize,
  breakStorage,
  CAP_A,
  CAP_B,
  CAP_WRONG,
  closeAll,
  connect,
  connectUnclaimed,
  fillMailboxes,
  freshB16,
  freshB32,
  freshIp,
  restoreStorage,
  setClock,
  stub,
  storageCalls,
  tickingClock,
  VER_A,
  VER_B,
  type Client,
  type Frame,
} from "../support/client";

const ICE = [{ urls: ["turn:localhost:3478"], username: "u", credential: "c" }];
let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ iceServers: ICE }), { status: 201 }));
});
afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await restoreStorage();
  await setClock(null);
  await runInDurableObject(stub(), async (_i: Rendezvous, state) => {
    await state.storage.deleteAlarm();
    state.storage.sql.exec("DELETE FROM mailbox");
    state.storage.sql.exec("DELETE FROM counters");
    state.storage.sql.exec("INSERT INTO counters (k, n) VALUES ('mailbox', 0)");
  });
});

describe("criterion 38: every server frame carries exactly the fields of its row (spec, 'Server to client'; goal d)", () => {
  it("a session that runs every request and provokes every error code that a test can provoke", async () => {
    const all: Client[] = [];
    const seen = new Set<string>();
    const note = () => { for (const c of all) for (const f of c.frames) if (f.t === "error") seen.add(f.code); };

    // not_claimed, bad_request, unknown_type
    const raw = await connectUnclaimed();
    all.push(raw);
    await raw.request({ t: "subscribe", tokens: [freshB16()] }); // not_claimed
    await raw.request({ t: "subscribe", tokens: ["x"] }); // bad_request
    await raw.request({ t: "nope" }); // unknown_type

    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const C = await connect();
    all.push(A, B, C);
    const T = freshB16();
    await A.request({ t: "claim", connId: freshB16() }); // bad_request: second claim
    expect((await A.request({ t: "subscribe", tokens: [T] })).t).toBe("ok");
    await B.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "unsubscribe", tokens: [freshB16()] });
    // too_many_tokens, token_full, not_subscribed, no_peer, too_large
    await C.request({ t: "subscribe", tokens: Array.from({ length: 201 }, () => freshB16()) });
    const full = [await connect(), await connect()] as Client[];
    all.push(...full);
    for (const c of full) await c.request({ t: "subscribe", tokens: [T] });
    await C.request({ t: "subscribe", tokens: [T] }); // 4 holders: A, B, two of full; C is the 5th
    await C.request({ t: "relay", token: freshB16(), blob: blobOfSize(2) }); // not_subscribed
    const lone = freshB16();
    await C.request({ t: "subscribe", tokens: [lone] });
    await C.request({ t: "relay", token: lone, blob: blobOfSize(2) }); // no_peer
    await A.request({ t: "relay", token: T, blob: blobOfSize(16385) }); // too_large
    expect((await A.request({ t: "relay", token: T, blob: blobOfSize(5) })).t).toBe("ok"); // relay frames to B and the others

    // mailbox: ok, mailbox, mailbox_gone, slot_taken, bad_capability, out_of_order
    const inv = freshB32();
    await A.request({ t: "mailbox.get", inviteId: inv }); // mailbox_gone
    expect((await A.request({ t: "mailbox.write", inviteId: inv, slot: "offer", blob: blobOfSize(3), verifier: VER_A })).t).toBe("ok");
    await A.request({ t: "mailbox.write", inviteId: inv, slot: "offer", blob: blobOfSize(3), verifier: VER_A }); // slot_taken
    await A.request({ t: "mailbox.write", inviteId: inv, slot: "confirm", blob: blobOfSize(3), cap: CAP_WRONG }); // bad_capability
    await A.request({ t: "mailbox.write", inviteId: inv, slot: "confirm", blob: blobOfSize(3), cap: CAP_A }); // out_of_order
    await A.request({ t: "mailbox.write", inviteId: inv, slot: "answer", blob: blobOfSize(3), verifier: VER_B });
    await A.request({ t: "mailbox.write", inviteId: inv, slot: "sasOkB", blob: blobOfSize(3), cap: CAP_B }); // out_of_order again, with the right cap
    expect((await A.request({ t: "mailbox.get", inviteId: inv })).t).toBe("mailbox");
    expect((await A.request({ t: "mailbox.delete", inviteId: inv, cap: CAP_A })).t).toBe("ok");

    // turn
    await A.request({ t: "turn", token: T });
    // room, app, no_room, room_unavailable (relay mode both: the test configuration); the clock moves on so that no bucket refuses
    await tickingClock(1000);
    const R = freshB16();
    await A.request({ t: "subscribe", tokens: [R] });
    await B.request({ t: "subscribe", tokens: [R] });
    A.send({ t: "app", token: R, blob: blobOfSize(2) }); // no_room
    await A.waitFor((f) => f.t === "error" && f.code === "no_room");
    expect((await A.request({ t: "room.open", token: R })).t).toBe("room");
    A.send({ t: "app", token: R, blob: blobOfSize(2) }); // forwarded to B and the others
    await B.waitFor((f) => f.t === "app");
    for (let i = 0; i < 3; i++) {
      const extra = freshB16();
      await A.request({ t: "subscribe", tokens: [extra] });
      await B.request({ t: "subscribe", tokens: [extra] });
      await A.request({ t: "room.open", token: extra }); // the 2nd and 3rd open rooms; the 4th room of A (R, and two of these three) gets room_unavailable
    }
    // turn_busy: the window already holds 10 credentials
    await runInDurableObject(stub(), (_i: Rendezvous, state) => { state.storage.sql.exec("INSERT INTO turn_window (id, issued) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET issued = excluded.issued", Array.from({ length: 10 }, () => Date.now()).join(",")); });
    await B.request({ t: "turn", token: T }); // turn_busy (B: the requests of A have used the 5 of RL_TURN)
    await runInDurableObject(stub(), (_i: Rendezvous, state) => { state.storage.sql.exec("DELETE FROM turn_window"); });
    await setClock(null);
    // turn_unavailable: the provider fails
    fetchSpy.mockImplementation(async () => new Response("x", { status: 500 }));
    await B.request({ t: "turn", token: T });
    // server_error and turn_unavailable: storage fails
    await breakStorage();
    await A.request({ t: "mailbox.get", inviteId: inv });
    await restoreStorage();

    // rate_limited with retryAfter: a bucket
    const flood = await connectUnclaimed();
    all.push(flood);
    await setClock(Date.now());
    for (let i = 0; i < 25; i++) flood.send({ t: "unsubscribe", id: i, tokens: [freshB16()] });
    await flood.waitFor((f) => f.code === "rate_limited");
    await flood.sync();

    // mailbox_full: 2,000 live mailboxes
    await setClock(null);
    await tickingClock(1, Date.now());
    await fillMailboxes(2000);
    await tickingClock(null);
    await A.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: blobOfSize(3), verifier: VER_A });

    for (const c of all) await c.sync();
    note();

    const problems = all.flatMap((c) => c.frames.flatMap((f: Frame) => frameProblems(f).map((p) => `${p}: ${JSON.stringify(f).slice(0, 120)}`)));
    expect(problems).toEqual([]);
    // the spec's code list, minus the one that the budget test provokes (see criterion 32)
    const missing = ALL_ERROR_CODES.filter((c) => !seen.has(c));
    expect(missing).toEqual(["turn_unavailable"].filter((c) => !seen.has(c)));
    for (const code of ["turn_busy", "room_unavailable", "no_room"]) expect(seen.has(code), code).toBe(true);
    const types = new Set(all.flatMap((c) => c.frames.map((f) => f.t)));
    expect([...types].sort()).toEqual(["app", "error", "hello", "mailbox", "ok", "pong", "presence", "relay", "room", "turn"]);
  }, 60000);
});

describe("criterion 39: relay semantics and no storage call (spec, goal e)", () => {
  it("50 relays arrive exactly once, in order, byte-identical, and do not come back", async () => {
    await tickingClock(1000);
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    const sent: string[] = [];
    for (let i = 0; i < 50; i++) {
      const blob = blobOfSize(100 + i, 0x30 + (i % 40));
      sent.push(blob);
      expect((await A.request({ t: "relay", token: T, blob })).t, `relay ${i}`).toBe("ok");
    }
    await B.sync();
    await A.sync();
    expect(B.frames.filter((f) => f.t === "relay").map((f) => f.blob)).toEqual(sent);
    expect(A.frames.filter((f) => f.t === "relay")).toHaveLength(0);
  });

  it("claim, subscribe, unsubscribe, relay and ping make no storage call", async () => {
    await tickingClock(1000);
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await B.request({ t: "subscribe", tokens: [T] });
    const calls = await storageCalls(async () => {
      const X = await connect(); // claim
      await X.request({ t: "subscribe", tokens: [freshB16()] });
      await A.request({ t: "subscribe", tokens: [T] });
      expect((await A.request({ t: "relay", token: T, blob: blobOfSize(4) })).t).toBe("ok");
      await A.request({ t: "unsubscribe", tokens: [T] });
      A.send('{"t":"ping"}');
      A.send('{"t":"ping","x":1}');
      await A.sync();
      await B.sync();
      X.close();
      await X.waitClosed();
    });
    expect(calls).toBe(0);
  });

  // F-A3; expected value from spec criterion 39 (line 556) and goal (e), row relay (no storage call); contributes to the first-frame-after-wake-up path of dispatch (rearmOnTraffic).
  it("the first relay after a wake-up makes no storage call, even with no earlier frame on the new instance", async () => {
    const { evictDurableObject } = await import("cloudflare:test");
    await tickingClock(1000);
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await evictDurableObject(stub());
    const calls = await storageCalls(async () => {
      expect((await A.request({ t: "relay", token: T, blob: blobOfSize(4) })).t).toBe("ok");
    });
    expect(calls).toBe(0);
  });

  it("the probe sees storage calls (a request that does use storage is counted)", async () => {
    await tickingClock(1000);
    const A = await connect();
    const calls = await storageCalls(async () => {
      await A.request({ t: "mailbox.get", inviteId: freshB32() });
    });
    expect(calls).toBeGreaterThan(0);
  });
});

describe("criterion 42: storage failure (spec, 'Failure modes')", () => {
  it("a mailbox request gets server_error and turn gets turn_unavailable without a provider call; the connection stays open and relay works", async () => {
    await tickingClock(1000);
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await breakStorage();
    const inv = freshB32();
    const blob = blobOfSize(3);
    for (const r of [
      { t: "mailbox.write", inviteId: inv, slot: "offer", blob, verifier: VER_A },
      { t: "mailbox.write", inviteId: inv, slot: "answer", blob, verifier: VER_B },
      { t: "mailbox.write", inviteId: inv, slot: "confirm", blob, cap: CAP_A },
      { t: "mailbox.get", inviteId: inv },
      { t: "mailbox.delete", inviteId: inv, cap: CAP_A },
    ]) {
      expect(await A.request(r), `${r.t} ${(r as { slot?: string }).slot ?? ""}`).toEqual({ t: "error", id: expect.any(Number), code: "server_error" });
    }
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "turn_unavailable" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(A.closed).toBeNull();
    expect((await A.request({ t: "relay", token: T, blob })).t).toBe("ok");
    expect(await B.waitFor((f) => f.t === "relay")).toMatchObject({ token: T });
    expect((await A.request({ t: "subscribe", tokens: [freshB16()] })).t).toBe("ok");
    await restoreStorage();
    // the failure left nothing behind: the mailbox does not exist and storage works again
    expect(await A.request({ t: "mailbox.get", inviteId: inv })).toMatchObject({ code: "mailbox_gone" });
  });

  it("a failing storage call when the credential is given back after a provider failure still gives turn_unavailable", async () => {
    await tickingClock(1000);
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    fetchSpy.mockImplementation(async () => {
      await breakStorage(); // the provider call fails, and storage is down when the credential goes back
      return new Response("x", { status: 500 });
    });
    expect(await A.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "turn_unavailable" });
    expect(A.closed).toBeNull();
    await restoreStorage();
    expect((await A.request({ t: "relay", token: T, blob: blobOfSize(2) })).t).toBe("ok");
  });
});

// ---- criterion 41: robustness (proposal) ----

/** mulberry32: a small seeded generator, so that a failing frame can be reproduced from its index. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TYPES = ["claim", "subscribe", "unsubscribe", "relay", "mailbox.write", "mailbox.get", "mailbox.delete", "turn", "ping", "nope", "", "constructor", "__proto__", "toString"];
const FIELDS = ["t", "id", "connId", "tokens", "token", "blob", "inviteId", "slot", "verifier", "cap", "__proto__", "constructor", "prototype", "toString"];

function generator(seed: number) {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const int = (n: number) => Math.floor(r() * n);
  const b64 = (bytes: number) => Buffer.from(Uint8Array.from({ length: bytes }, () => int(256))).toString("base64url");
  const str = (): string => {
    const k = int(14);
    if (k === 0) return "";
    if (k === 1) return "x".repeat(int(40000)); // up to beyond the frame limit: the frame is cut below
    if (k === 2) return "\u0000\ud800€😀\\\"";
    if (k <= 6) return b64(pick([15, 16, 17, 31, 32, 33]));
    if (k <= 8) return b64(int(60));
    if (k === 9) return b64(16) + "==";
    return pick(["offer", "answer", "confirm", "sasOkB", "sasOkA", "offer ", "OFFER", "__proto__", "constructor"]);
  };
  const deep = (n: number): unknown => { let v: unknown = int(2) ? [] : {}; for (let i = 0; i < n; i++) v = int(2) ? [v] : { a: v }; return v; };
  const value = (depth = 0): unknown => {
    const k = int(depth > 1 ? 6 : 10);
    if (k === 0) return null;
    if (k === 1) return int(3) - 1 + r();
    if (k === 2) return pick([true, false, 0, -1, 2147483647, 2147483648, 1e308, 1.5]);
    if (k <= 5) return str();
    if (k === 6) return Array.from({ length: pick([0, 1, 2, 199, 200, 201, 400]) }, () => (int(4) ? b64(16) : value(depth + 1)));
    if (k === 7) return deep(pick([10, 100, 1000]));
    return Object.fromEntries(Array.from({ length: int(4) }, () => [pick(FIELDS), value(depth + 1)]));
  };
  /** One generated text frame of at most 32,768 bytes. */
  return (): string => {
    const k = int(10);
    let text: string;
    if (k === 0) {
      text = pick(["", "{", "[", "null", "42", '"str"', "[]", '{"t":', '{"t":"ping"', '{"t":1}', '{"__proto__":{"t":"ping"}}', '{"t":"ping","__proto__":{"t":"x"}}']);
    } else if (k === 1) {
      text = JSON.stringify(deep(pick([5, 100, 2000])));
    } else {
      const o: Record<string, unknown> = { t: int(8) ? pick(TYPES) : value() };
      if (int(2)) o.id = int(3) ? int(100) : value();
      for (let i = int(7); i > 0; i--) o[pick(FIELDS)] = value();
      // a message of a real type with plausible fields, then one field spoiled
      if (int(2)) Object.assign(o, { connId: b64(16), tokens: [b64(16)], token: b64(16), blob: b64(int(50) + 1), inviteId: b64(32), slot: pick(["offer", "answer", "confirm", "sasOkB", "sasOkA"]), verifier: b64(32), cap: b64(32) });
      text = JSON.stringify(o);
      if (int(8) === 0) text = text.replace('"__proto__"', '"__proto__"'); // keeps keys named like Object.prototype members
    }
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > 32768) text = text.slice(0, 32000); // a cut frame is usually malformed JSON
    return text;
  };
}

describe("criterion 41 (proposal): robustness against generated frames (spec, 'Security goals', goal c, C5)", () => {
  it("the generator produces what the test says it does (self-check of the filter)", () => {
    const next = generator(1);
    const frames = Array.from({ length: 2000 }, next);
    const parsed = frames.map((f) => { try { return JSON.parse(f) as unknown; } catch { return undefined; } });
    expect(parsed.filter((p) => p === undefined).length).toBeGreaterThan(50); // malformed JSON is there
    expect(parsed.filter((p) => typeof p === "object" && p !== null && !Array.isArray(p) && "t" in p).length).toBeGreaterThan(1000);
    const types = new Set(parsed.map((p) => (p as { t?: unknown } | null)?.t).filter((t) => typeof t === "string"));
    for (const t of ["claim", "subscribe", "relay", "mailbox.write", "mailbox.get", "mailbox.delete", "turn", "ping", "__proto__"]) expect(types.has(t), t).toBe(true);
    expect(frames.some((f) => f.includes('"__proto__"'))).toBe(true);
    expect(Math.max(...frames.map((f) => new TextEncoder().encode(f).length))).toBeGreaterThan(20000); // long strings
    expect(Math.max(...frames.map((f) => new TextEncoder().encode(f).length))).toBeLessThanOrEqual(32768 + 1); // never beyond the frame limit by more than the UTF-8 rounding of the cut
    expect(frames.some((f) => f.startsWith("[[[[") || f.startsWith('{"a":{"a"'))).toBe(true); // deep nesting
  });

  it("10,000 generated frames: only replies of the table, one error frame or a close with 1008, 1009, 4003 or 4005; no server_error; a ping afterwards gets pong", async () => {
    await tickingClock(1000); // no bucket refuses: every refill per frame is at least 5 tokens
    const next = generator(20261207);
    const allowed = new Set([...ALL_ERROR_CODES].filter((c) => c !== "server_error"));
    let client = await connect();
    const clients: Client[] = [client];
    let closes = 0;
    let sentinels = 0;
    const problems: string[] = [];
    for (let i = 0; i < 10_000; i++) {
      const text = next();
      const from = client.frames.length;
      client.send(text);
      client.send(`{"t":"ping","probe":${i}}`); // a ping in another form than the exact string: handled by the DO, takes a token
      sentinels += 1;
      try {
        await client.waitAfter(from, (f) => f.t === "pong");
      } catch (e) {
        problems.push(`frame ${i}: no pong (${(e as Error).message.slice(0, 80)}) for ${JSON.stringify(text.slice(0, 100))}`);
        break;
      }
      const closedNow = (client as Client).closed; // the socket may have closed while we waited
      if (closedNow) {
        // the only closes that the spec allows (goal c, C5): 1008 (more than 100 rate_limited replies), 1009 (frame too big), and the codes 4003 (traffic limit) and 4005 (relay budget)
        if (![1008, 1009, 4003, 4005].includes(closedNow.code)) problems.push(`frame ${i}: closed with ${closedNow.code} for ${JSON.stringify(text.slice(0, 100))}`);
        closes += 1;
        client = await connect(freshIp());
        clients.push(client);
        continue;
      }
    }
    expect(problems).toEqual([]);
    await client.sync();
    const frames = clients.flatMap((c) => c.frames);
    // every ping in the other form that reached the object was answered (a frame that closed the connection may have lost its ping)
    expect(frames.filter((f) => f.t === "pong").length).toBeGreaterThanOrEqual(sentinels - closes);
    const bad = frames.flatMap((f) => frameProblems(f).map((p) => `${p}: ${JSON.stringify(f).slice(0, 100)}`));
    expect(bad).toEqual([]);
    const codes = frames.filter((f) => f.t === "error").map((f) => f.code);
    expect(codes.filter((c) => !allowed.has(c))).toEqual([]); // in particular: no server_error, which is what an exception in the handler would give
    expect(frames.length).toBeGreaterThan(10_000);
    // the run reached the code behind the format checks: more than one kind of reply
    expect(new Set(frames.map((f) => f.t)).size).toBeGreaterThanOrEqual(4);
    // with the fixed seed the frames reach the checks behind the parser: subscribe, relay and the mailbox handlers
    for (const reached of ["bad_request", "unknown_type", "not_subscribed", "mailbox_gone"]) expect(codes, reached).toContain(reached);
    expect(frames.some((f) => f.t === "presence")).toBe(true);
    expect(closes).toBeLessThan(20);
  }, 300000);
});
