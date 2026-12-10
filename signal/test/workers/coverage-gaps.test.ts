// Tests that close the branch-coverage gaps of signal/src that no other test reaches (skill `coverage-closure`, step 3 of the test plan of 2026-12-08).
// Every test names the source of its expected value in an `Oracle:` line and its contribution to the coverage in a `Coverage:` line.
// Measured with Istanbul (`npm run test:coverage`); the Supercov runtime does not start inside workerd (see the report of the step).
import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "../../src/index";
import { Rendezvous } from "../../src/rendezvous";
import {
  blobOfSize,
  CAP_A,
  closeAll,
  connect,
  connectUnclaimed,
  fillMailboxes,
  freshB16,
  freshB32,
  open,
  ORIGIN,
  setClock,
  stub,
  VER_A,
  VER_B,
  wrap,
  type Client,
} from "../support/client";

afterEach(async () => {
  closeAll();
  await setClock(null);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Worker entry point: absent variables and an absent client address
// ---------------------------------------------------------------------------------------------------------------------------------

describe("index.ts: a variable that is absent holds no entry, a header that is absent is the shared key `unknown`", () => {
  // Oracle: docs/plans/2026-12-06-signal-worker.spec.md, section "Origin policy": "The Worker accepts an upgrade only if the request's Origin header equals one entry
  // of ALLOWED_ORIGINS ... An empty ALLOWED_ORIGINS refuses every upgrade." A variable that is not set has no entry, so no Origin equals one of them (derivation: nothing is equal to an entry of an empty list).
  // Coverage: index.allowedOrigins, operand `env.ALLOWED_ORIGINS ?? ""`: ALLOWED_ORIGINS undefined, right operand taken. Criterion: branch.
  it("ALLOWED_ORIGINS not set: an upgrade from the app's origin gets 403 and an empty body", async () => {
    const withoutOrigins = { ...env, ALLOWED_ORIGINS: undefined } as unknown as typeof env;
    const res = await worker.fetch(
      new Request("http://localhost/v2/ws", { headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": "2001:db8:0:ffff::1" } }),
      withoutOrigins,
    );
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("");
    // the same request with the variable set is accepted: the refusal comes from the absent variable alone (ON and OFF point of the decision)
    const ok = await exports.default.fetch("http://localhost/v2/ws", { headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": "2001:db8:0:ffff::2" } });
    expect(ok.status).toBe(101);
    wrap(ok.webSocket!).close();
  });

  // Oracle: spec, section "Terms", entry "Normalised IP": "Anything that is not an address becomes the shared key `unknown`", and section "Connections": at most 8 open connections per IP pseudonym
  // (limit MAX_CONNECTIONS_PER_PSEUDONYM, spec "Connections"). A request without CF-Connecting-IP has no address, so all of them share one key: the 9th upgrade gets 429.
  // Coverage: index.fetch, operand `request.headers.get("CF-Connecting-IP") ?? "unknown"`: header absent, right operand taken. Criterion: branch.
  it("upgrades without CF-Connecting-IP share one pseudonym: 8 get 101, the 9th gets 429", async () => {
    const sockets: Client[] = [];
    for (let i = 0; i < 8; i++) {
      const res = await open({ Origin: ORIGIN });
      expect(res.status, `upgrade ${i + 1}`).toBe(101);
      sockets.push(wrap(res.webSocket!));
    }
    const ninth = await open({ Origin: ORIGIN });
    expect(ninth.status).toBe(429);
    for (const s of sockets) s.close();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// hello with an empty or absent STUN_URLS
// ---------------------------------------------------------------------------------------------------------------------------------

describe("rendezvous.fetch: hello with no STUN URL", () => {
  /** A second instance of the real class over the real storage, built with another variable set. It accepts one upgrade; returns the first frame that the server sends (read inside the object: a socket cannot leave its context). */
  const helloWith = async (stunUrls: string | undefined): Promise<Record<string, unknown>> => {
    const vars = { ...env, STUN_URLS: stunUrls } as unknown as ConstructorParameters<typeof Rendezvous>[1];
    return runInDurableObject(stub(), async (_i: Rendezvous, state) => {
      const inst = new Rendezvous(state, vars);
      const res = await inst.fetch(new Request("http://localhost/v2/ws", { headers: { Upgrade: "websocket", "X-Ip-Pseudonym": "stun-test" } }));
      expect(res.status).toBe(101);
      const client = res.webSocket!;
      const first = new Promise<Record<string, unknown>>((resolve) => client.addEventListener("message", (e) => resolve(JSON.parse(e.data as string))));
      client.accept();
      const hello = await first;
      client.close(1000);
      return hello;
    });
  };
  const helloLimits = { tokens: 200, blob: 16384, frame: 32768 };

  // Oracle: spec, section "Decided" (variables), row `STUN_URLS`: "an empty value sends an empty `stun` list"; section "Server to client", row hello: `stun: RTCIceServer[]`.
  // Coverage: Rendezvous.fetch, decision `stun.length > 0 ? [{ urls: stun }] : []`: false outcome. Criterion: branch.
  it("STUN_URLS empty: hello carries an empty stun list", async () => {
    expect(await helloWith("")).toEqual({ t: "hello", v: 2, stun: [], limits: helloLimits, relay: "both", wait: expect.any(Number) });
  });

  // Oracle: spec, section "Decided", row `STUN_URLS` (list of STUN URLs; an empty value gives an empty list), derivation: a variable that is not set lists no URL, so its list is empty too.
  // Coverage: Rendezvous.fetch, operand `this.env.STUN_URLS ?? ""`: STUN_URLS undefined, right operand taken. Criterion: branch.
  it("STUN_URLS not set: hello carries an empty stun list", async () => {
    expect(await helloWith(undefined)).toEqual({ t: "hello", v: 2, stun: [], limits: helloLimits, relay: "both", wait: expect.any(Number) });
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// mailbox.get without id
// ---------------------------------------------------------------------------------------------------------------------------------

describe("mailbox.get: the reply has an id only if the request had one", () => {
  // Oracle: spec, section "Server to client", row mailbox: "`id` (if the request had one), `inviteId`, `slots` ..."; section "Client to server" gives the fields.
  // Coverage: Rendezvous.mailboxGet, decision `m.id === undefined`: true outcome (reply without id). Criterion: branch.
  it("a get without id gets a mailbox frame with exactly the keys t, inviteId and slots", async () => {
    const c = await connect();
    const inviteId = freshB32();
    const offer = blobOfSize(8, 0x11);
    expect((await c.request({ t: "mailbox.write", inviteId, slot: "offer", blob: offer, verifier: VER_A })).t).toBe("ok");
    const seen = c.frames.length;
    c.send({ t: "mailbox.get", inviteId });
    const reply = await c.waitAfter(seen, (f) => f.t === "mailbox");
    expect(reply).toEqual({ t: "mailbox", inviteId, slots: { offer, answer: null, confirm: null, sasOkB: null, sasOkA: null } });
    expect(Object.keys(reply!).sort()).toEqual(["inviteId", "slots", "t"]);
    expect((await c.request({ t: "mailbox.delete", inviteId, cap: CAP_A })).t).toBe("ok"); // leave no mailbox behind
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// A frame that fails the format check while the bucket refuses
// ---------------------------------------------------------------------------------------------------------------------------------

describe("webSocketMessage: the token bucket is checked before the format, and its reply still echoes the id of a frame that fails the format", () => {
  // Oracle: spec, section "Client to server": "A frame passes these checks in this order, and the first that fails gives the reply: the token buckets, the message format and the field formats, ...";
  // section "Server to client", row error: "`id` (if the request had one) ... `retryAfter` ... the time until the bucket that refused holds one token again, rounded up to whole seconds, at least 1"
  // (limits: capacity 20, refill 5 a second, spec "Rate limits"; with the clock held still the 21st frame finds 0 tokens, 0.2 s to the next one, rounded up: 1).
  // Coverage: Rendezvous.webSocketMessage, decision `parsed.ok ? ... : parsed.id` inside the refusal reply: false outcome (the frame failed the format check). Criterion: branch.
  it("the 21st frame at one instant fails the format check and carries id 7: the reply is rate_limited with id 7 and retryAfter 1", async () => {
    await setClock(Date.now());
    const c = await connectUnclaimed();
    for (let i = 0; i < 20; i++) c.send({ t: "unsubscribe", id: 100 + i, tokens: [freshB16()] });
    c.send({ t: "subscribe", id: 7, tokens: "not a list" });
    const reply = await c.waitFor((f) => f.t === "error" && f.id === 7);
    expect(reply).toEqual({ t: "error", id: 7, code: "rate_limited", retryAfter: 1 });
  });

  // Oracle: the same two spec sections. A frame that is not JSON has no id; the reply has none either (and still rate_limited, because the bucket comes before the format).
  // Coverage: same decision, false outcome with `parsed.id` undefined. Criterion: branch (second value of the operand).
  it("the 21st frame at one instant is not JSON: the reply is rate_limited without an id", async () => {
    await setClock(Date.now());
    const c = await connectUnclaimed();
    for (let i = 0; i < 20; i++) c.send({ t: "unsubscribe", id: 200 + i, tokens: [freshB16()] });
    await c.waitFor((f) => f.id === 219);
    const seen = c.frames.length;
    c.send("{ this is not json");
    const reply = await c.waitAfter(seen, (f) => f.t === "error");
    expect(reply).toEqual({ t: "error", code: "rate_limited", retryAfter: 1 });
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// webSocketError
// ---------------------------------------------------------------------------------------------------------------------------------

describe("webSocketError frees the connection like a close", () => {
  type Probe = { totalConnections: number; claimed: Map<string, WebSocket> };
  // Oracle: Cloudflare Durable Objects documentation, "WebSockets Hibernation API": the handler `webSocketError(ws, error)` runs "when the WebSocket errors"; spec, section "Connections":
  // the caps count open connections, so an errored connection frees its slot; section "Presence, relay and the 200-token limit": when a holder leaves, the sole remaining holder gets `off`;
  // section "Connection ID": the connection ID of a gone connection can be claimed again (the claim is not held by a dead socket).
  // Coverage: Rendezvous.webSocketError (function never entered before). Criterion: function, line.
  it("an error event gives the peer off, frees the slot and the claim", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    await A.waitFor((f) => f.t === "presence" && f.on.includes(T));
    const before = await runInDurableObject(stub(), async (inst: Rendezvous, state) => {
      const ws = state.getWebSockets().find((w) => (w.deserializeAttachment() as { c?: string } | null)?.c === A.connId)!;
      const p = inst as unknown as Probe;
      const total = p.totalConnections;
      await (inst as unknown as { webSocketError: (w: WebSocket, e: unknown) => Promise<void> }).webSocketError(ws, new Error("injected"));
      return { total, after: p.totalConnections, claimedByA: p.claimed.get(A.connId!) === ws };
    });
    expect(before.after).toBe(before.total - 1);
    expect(before.claimedByA).toBe(false);
    expect(await B.waitFor((f) => f.t === "presence" && f.off.includes(T))).toEqual({ t: "presence", on: [], off: [T] });
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// A socket that the platform did not list at the wake-up but that holds tokens in its attachment
// ---------------------------------------------------------------------------------------------------------------------------------

describe("a socket missing from the rebuilt token map (spec, 'Failure modes', row 'DO hibernates and wakes')", () => {
  type Att = { p: string; tokens: string[]; c?: string; d?: true };
  const fakeSocket = (att: Att) => {
    const sent: Record<string, unknown>[] = [];
    const ws = {
      readyState: 1,
      deserializeAttachment: () => att,
      serializeAttachment: (a: Att) => { att = a; },
      send: (s: string) => { sent.push(JSON.parse(s)); },
      close: () => {},
    };
    return { ws: ws as unknown as WebSocket, sent };
  };
  /** Builds a woken instance of the real class over the real storage; `sockets` is what the platform lists. */
  const wake = (sockets: WebSocket[]) =>
    runInDurableObject(stub(), async (_i: Rendezvous, state) => {
      const real = state.getWebSockets.bind(state);
      (state as { getWebSockets: unknown }).getWebSockets = () => sockets;
      try {
        return new Rendezvous(state, env);
      } finally {
        (state as { getWebSockets: unknown }).getWebSockets = real;
      }
    });
  const message = (r: Rendezvous, ws: WebSocket, m: Record<string, unknown>) => r.webSocketMessage(ws, JSON.stringify(m));

  // Oracle for the three tests: spec, section "Failure modes", row "DO hibernates and wakes" (the DO rebuilds the token map from the sockets that the platform lists) and the Cloudflare
  // documentation quoted in src/rendezvous.ts ("Disconnected WebSockets are not returned"): a socket that the platform did not list holds no entry in the map, so no other connection
  // is a holder of its token. Spec, section "Error codes": `no_peer` means that no other connection holds the token; section "Client to server", row unsubscribe: success reply `ok {id}`.
  // Coverage (relay): Rendezvous.relay, operand `this.holders.get(m.token) ?? []`: no entry for the token. Criterion: branch.
  it("relay on a token that the rebuilt map lacks gives no_peer and sends nothing to anyone", async () => {
    const T = freshB16();
    const ghost = fakeSocket({ p: "ghost", tokens: [T], c: freshB16() });
    const other = fakeSocket({ p: "other", tokens: [], c: freshB16() });
    const r = await wake([other.ws]);
    await message(r, ghost.ws, { t: "relay", id: 1, token: T, blob: blobOfSize(4) });
    expect(ghost.sent).toEqual([{ t: "error", id: 1, code: "no_peer" }]);
    expect(other.sent).toEqual([]);
  });

  // Coverage (turn): Rendezvous.turn, operand `this.holders.get(m.token) ?? []`: no entry for the token. Criterion: branch. The request ends at no_peer: no limiter call, no provider call.
  it("turn on a token that the rebuilt map lacks gives no_peer", async () => {
    const T = freshB16();
    const ghost = fakeSocket({ p: "ghost", tokens: [T], c: freshB16() });
    const r = await wake([]);
    await message(r, ghost.ws, { t: "turn", id: 2, token: T });
    expect(ghost.sent).toEqual([{ t: "error", id: 2, code: "no_peer" }]);
  });

  // Coverage (unsubscribe): Rendezvous.release, decision `!set` (continue): true outcome. Criterion: branch.
  it("unsubscribe of a token that the rebuilt map lacks succeeds and tells nobody", async () => {
    const T = freshB16();
    const ghost = fakeSocket({ p: "ghost", tokens: [T], c: freshB16() });
    const r = await wake([]);
    await message(r, ghost.ws, { t: "unsubscribe", id: 3, tokens: [T] });
    expect(ghost.sent).toEqual([{ t: "ok", id: 3 }]);
    // the token is gone from the connection: a relay now fails on the subscription, not on the peer
    await message(r, ghost.ws, { t: "relay", id: 4, token: T, blob: blobOfSize(4) });
    expect(ghost.sent[1]).toEqual({ t: "error", id: 4, code: "not_subscribed" });
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// An offer over an expired mailbox of the same invite ID, with the counter at the cap
// ---------------------------------------------------------------------------------------------------------------------------------

describe("mailbox cap: an offer over the expired mailbox of its own invite ID, with the counter at 2,000", () => {
  const sql = <T>(fn: (s: SqlStorage) => T) => runInDurableObject(stub(), (_i: Rendezvous, state) => fn(state.storage.sql));
  const wipe = () =>
    runInDurableObject(stub(), async (_i: Rendezvous, state) => {
      await state.storage.deleteAlarm();
      state.storage.sql.exec("DELETE FROM mailbox");
      state.storage.sql.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'");
    });
  beforeEach(async () => {
    await connect().then((c) => c.sync()); // creates the tables
    await wipe();
  });
  afterEach(async () => {
    await wipe();
  });

  // Oracle: spec, section "Invite mailbox", paragraph "Cap check": "When the counter has reached 2,000, the offer write first deletes the expired mailboxes and corrects the counter, then checks again";
  // and the table of criterion 33: "The counter equals the number of stored mailboxes after offers, deletes and the clean-up." After 2,000 mailboxes expired, the purge removes all 2,000 (counter 0),
  // the offer stores 1 row (counter 1). The expired row of the same invite ID is already gone by then, so a second deletion of it must not lower the counter again.
  // Coverage: Rendezvous.applyWrite, decision `replaced` inside `stored >= MAILBOX_MAX_LIVE` (the assignment `replaced = false`): true outcome. Criterion: branch.
  it("the new offer is stored, the counter is 1 and equals the row count, and the old capability no longer opens it", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const ids = await fillMailboxes(2000); // all expire at t0 + 48 h
    expect(await sql((s) => s.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n)).toBe(2000);
    await setClock(t0 + 172_800_000); // the instant of the expiry
    const c = await connect();
    const offer = blobOfSize(6, 0x22);
    // same invite ID as the first stored (expired) mailbox, another verifier
    expect((await c.request({ t: "mailbox.write", inviteId: ids[0], slot: "offer", blob: offer, verifier: VER_B })).t).toBe("ok");
    expect(await sql((s) => s.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n)).toBe(1);
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(1);
    expect((await c.request({ t: "mailbox.get", inviteId: ids[0] })).slots.offer).toBe(offer);
    // the verifier of the old mailbox (VER_A, capability CAP_A) is gone with it
    expect(await c.request({ t: "mailbox.delete", inviteId: ids[0], cap: CAP_A })).toMatchObject({ t: "error", code: "bad_capability" });
  }, 60000);
});
