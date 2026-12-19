// Goals (a) no unnecessary costs, (b) availability and (e) reliable delivery: bounds that an outsider cannot get around.
// Spec: docs/plans/2026-12-06-signal-worker.spec.md, sections "TURN credentials", "Rate limits", "Connections",
// "Invite mailbox" (Cost bound), "Failure modes", "Security goals a to e". ADR 0005, "Requirements for P7".
// Every test names its oracle in a line that starts with "Oracle:". A test that closes a coverage gap or pins a bug
// also carries a line "Contribution:". Tests marked "characterised, not derived" pin what the code does today for want of a
// decision of the owner (skill `testing`, "Sharp Boundary Conditions"): they never count as a closed gap.
import { exports } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import {
  blobOfSize,
  breakStorage,
  closeAll,
  connect,
  connectUnclaimed,
  freshB16,
  freshB32,
  freshIp,
  open,
  ORIGIN,
  wrap,
  restoreStorage,
  rowCountsSince,
  setClock,
  startRowCounts,
  stub,
  tickingClock,
  CAP_A,
  VER_A,
  type Client,
  type Frame,
} from "../support/client";

const MIN = 60_000;
const H = 3_600_000;
const TTL = 172_800_000;
const ICE = [{ urls: ["turn:localhost:3478"], username: "u", credential: "c" }];
const okAnswer = () => new Response(JSON.stringify({ iceServers: ICE }), { status: 201 });

let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => okAnswer());
});
afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await setClock(null);
  await patchEnv({});
  await restoreStorage();
});

const sql = <T>(fn: (s: SqlStorage) => T) => runInDurableObject(stub(), (_i: Rendezvous, st) => fn(st.storage.sql));
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const wipe = () =>
  runInDurableObject(stub(), async (_i: Rendezvous, st) => {
    await st.storage.deleteAlarm();
    const s = st.storage.sql;
    s.exec("DELETE FROM mailbox");
    s.exec("DELETE FROM owner_keys"); // owner decision 2026-12-19: a key left by an earlier test would rotate (or not) at this test's clock
    s.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'");
    s.exec("DELETE FROM counters WHERE k LIKE 'daily/%'");
  });

/** Replaces bindings of the live Durable Object instance; `{}` restores the originals. */
const saved = new Map<string, unknown>();
async function patchEnv(patch: Record<string, unknown>): Promise<void> {
  await runInDurableObject(stub(), (inst: Rendezvous) => {
    const e = (inst as unknown as { env: Record<string, unknown> }).env;
    for (const [k, v] of saved) e[k] = v;
    saved.clear();
    for (const [k, v] of Object.entries(patch)) {
      saved.set(k, e[k]);
      e[k] = v;
    }
  });
}
const DENY = { limit: async () => ({ success: false }) };

/**
 * A provider call that the test answers by hand. The promise lives in the Durable Object's I/O context, so the test must not resolve it
 * from outside (workerd: "Promise will never complete"); the mock polls a flag with a timer of its own instead.
 */
function deferredProvider() {
  const released: (boolean | "fail")[] = [];
  const pending: number[] = [];
  fetchSpy.mockImplementation(() => {
    const idx = pending.length;
    pending.push(idx);
    return new Promise<Response>((resolve) => {
      const poll = () => (released[idx] === "fail" ? resolve(new Response("x", { status: 500 })) : released[idx] ? resolve(okAnswer()) : void setTimeout(poll, 5));
      poll();
    });
  });
  return { pending, answer: (i: number) => { released[i] = true; }, fail: (i: number) => { released[i] = "fail"; } };
}

/** `n` independent pairs: an asker and its peer on a token of their own (a token holds at most 4 connections); every connection has its own IP pseudonym. */
async function pairs(n: number): Promise<{ T: string; asker: Client; peer: Client }[]> {
  const out: { T: string; asker: Client; peer: Client }[] = [];
  for (let i = 0; i < n; i++) {
    const h = await holders(1);
    out.push({ T: h.T, asker: h.askers[0]!, peer: h.peer });
  }
  return out;
}

/** One token T held by a peer and by `n` askers (at most 3 askers); every connection has its own IP pseudonym. */
async function holders(n: number): Promise<{ T: string; askers: Client[]; peer: Client }> {
  const T = freshB16();
  const peer = await connect();
  await peer.request({ t: "subscribe", tokens: [T] });
  const askers: Client[] = [];
  for (let i = 0; i < n; i++) {
    const c = await connect();
    await c.request({ t: "subscribe", tokens: [T] });
    askers.push(c);
  }
  return { T, askers, peer };
}

describe("goal a, TURN budget under concurrency (spec 'TURN credentials': at most 200 credentials per UTC day; criterion 32)", () => {
  // Oracle: spec "TURN credentials", bullet 2 (at most 200 per UTC day, fail closed, no provider call above it).
  // Contribution: the `budget.used + this.turnInFlight >= TURN_DAILY_BUDGET` operand turnInFlight (in-flight accounting); pins the bound of goal b: at most 1 provider call and at most 200 counted.
  it("199 counted and 5 requests in flight from 5 pseudonyms: exactly 1 provider call, 4 turn_unavailable, 200 counted", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await wipe();
    await sql((s) => s.exec("INSERT INTO counters (k, n) VALUES (?, 199)", `daily/turn/${day(t0)}`));
    const ps = await pairs(5);
    const prov = deferredProvider();
    const replies = ps.map(({ asker, T }, i) => asker.request({ t: "turn", token: T }).then((r) => ({ i, r })));
    // 4 of the 5 are refused at once, without waiting for the provider.
    const early: { i: number; r: Frame }[] = [];
    for (const p of replies) p.then((x) => early.push(x));
    await vi.waitFor(() => expect(early).toHaveLength(4), { timeout: 4000 });
    for (const e of early) expect(e.r).toMatchObject({ t: "error", code: "turn_unavailable" });
    expect(prov.pending).toHaveLength(1);
    prov.answer(0);
    const all = await Promise.all(replies);
    expect(all.filter((x) => x.r.t === "turn")).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await sql((s) => s.exec("SELECT n FROM counters WHERE k = ?", `daily/turn/${day(t0)}`).one().n)).toBe(200);
  });

  // Oracle: spec "TURN credentials" bullet 2 ("The count restarts at 00:00 UTC"; at most 200 a day) and goal e, row "TURN day change".
  // A credential is counted on the day on which the provider answers (code: key taken in countTurnCredential). Setup: 198 counted on D+1;
  // one request of day D is in flight when D+1 begins, so 198 + 1 late + 1 new = 200 and the next request of D+1 must fail.
  // Contribution: the in-flight term across midnight of the budget check (the late credential takes a place of the new day).
  it("a request in flight over 00:00 UTC takes a place of the new day: with 198 counted, 1 late and 1 new make 200, the next gets turn_unavailable", async () => {
    const midnight = Date.parse("2026-12-07T00:00:00.000Z");
    await setClock(midnight - 100);
    await wipe();
    const late = await holders(1);
    const prov = deferredProvider();
    const slow = late.askers[0]!.request({ t: "turn", token: late.T });
    await vi.waitFor(() => expect(prov.pending).toHaveLength(1));
    await setClock(midnight + 100);
    await sql((s) => s.exec("INSERT INTO counters (k, n) VALUES (?, 198)", "daily/turn/2026-12-07"));
    const fresh = await holders(2);
    const first = fresh.askers[0]!.request({ t: "turn", token: fresh.T });
    await vi.waitFor(() => expect(prov.pending).toHaveLength(2));
    const refused = await fresh.askers[1]!.request({ t: "turn", token: fresh.T });
    expect(refused, "198 counted + 2 in flight leave no place").toMatchObject({ t: "error", code: "turn_unavailable" });
    prov.answer(0);
    prov.answer(1);
    expect((await slow).t).toBe("turn");
    expect((await first).t).toBe("turn");
    expect(await sql((s) => s.exec("SELECT k, n FROM counters WHERE k LIKE 'daily/turn/%'").toArray().map((r) => [r.k, r.n]))).toEqual([["daily/turn/2026-12-07", 200]]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  // Oracle: spec goal (e), row "TURN day change" (criterion 32): the counter of the new day is at least n after the late answer.
  it("n credentials issued on D+1 before the late answer of a request of D: the counter of D+1 stays at least n", async () => {
    const midnight = Date.parse("2026-12-07T00:00:00.000Z");
    await setClock(midnight - 100);
    await wipe();
    const late = await holders(1);
    const prov = deferredProvider();
    const slow = late.askers[0]!.request({ t: "turn", token: late.T });
    await vi.waitFor(() => expect(prov.pending).toHaveLength(1));
    await setClock(midnight + 100);
    const n = 3;
    for (let i = 0; i < n; i++) {
      const p = await holders(1);
      const r = p.askers[0]!.request({ t: "turn", token: p.T });
      await vi.waitFor(() => expect(prov.pending.length).toBeGreaterThan(i + 1));
      prov.answer(i + 1);
      expect((await r).t).toBe("turn");
    }
    prov.answer(0);
    expect((await slow).t).toBe("turn");
    const rows = await sql((s) => s.exec("SELECT k, n FROM counters WHERE k LIKE 'daily/turn/%'").toArray().map((r) => [r.k, r.n as number]));
    expect(rows).toHaveLength(1);
    expect(rows[0]![0]).toBe("daily/turn/2026-12-07");
    expect(rows[0]![1]).toBeGreaterThanOrEqual(n);
  });
});

describe("goal a, buckets and the object's memory (spec 'Rate limits', Limits: 'The token buckets reset when the DO is evicted from memory')", () => {
  // Oracle: characterised, not derived. The spec (section "Rate limits", Limits) states that the buckets reset on eviction, so 40 + 40 is what it describes;
  // goal a's table would allow 0 for the second round. OPEN QUESTION for the owner: accept the reset (this test stands) or persist the pseudonym bucket.
  it("characterised, not derived: after 40 accepted frames of one pseudonym and an eviction, the next 40 are accepted again", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const ip = freshIp();
    const [A, B] = [await connect(ip), await connect(ip)] as [Client, Client];
    const noop = () => ({ t: "unsubscribe", tokens: [freshB16()] });
    const accepted = async (c: Client, n: number) => {
      let ok = 0;
      for (let i = 0; i < n; i++) if ((await c.request(noop())).t === "ok") ok++;
      return ok;
    };
    // The claims took one token each; the shared bucket (40) has 38 left, the connection buckets 19 each.
    const before = (await accepted(A, 19)) + (await accepted(B, 19));
    expect(before).toBe(38);
    await evictDurableObject(stub());
    await setClock(t0);
    const after = (await accepted(A, 20)) + (await accepted(B, 20));
    expect(after).toBe(40);
  });
});

describe("criterion 39 on a fresh instance (spec 'Rate limits' / goal e: no SQL call on the frame path)", () => {
  // Oracle: spec criterion 39 and goal (e), row relay: claim, subscribe, unsubscribe, relay and a ping variant make no call of ctx.storage.sql.exec.
  // The spy goes on before the first frame handled by the new instance; the constructor's own calls (ensureSchema) run before any test code can spy: not measured.
  it("directly after an eviction, and again 5 minutes later, claim, subscribe, unsubscribe, relay and a ping variant make 0 SQL calls", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const unclaimed = await connectUnclaimed();
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await B.request({ t: "subscribe", tokens: [T] });
    await evictDurableObject(stub());
    await startRowCounts();
    const run = async (label: string) => {
      expect((await unclaimed.request({ t: "claim", connId: freshB16() })).t === "ok" || label !== "first", label).toBe(true);
      expect((await A.request({ t: "subscribe", tokens: [T] })).t, label).toBe("ok");
      expect((await A.request({ t: "relay", token: T, blob: blobOfSize(4) })).t, label).toBe("ok");
      A.send('{"t":"ping","x":1}'); // a ping variant: billed, answered by the handler
      await A.waitFor((f) => f.t === "pong");
      expect((await A.request({ t: "unsubscribe", tokens: [T] })).t, label).toBe("ok");
    };
    await run("first");
    await setClock(t0 + 5 * MIN + 1);
    A.frames.length = 0;
    await run("5 minutes later");
    expect((await rowCountsSince()).calls).toBe(0);
  });
});

describe("goal b, oversize frames (spec 'Transport', Close codes: 1009 for a frame above 32,768 bytes; goal a: no second copy of the frame)", () => {
  const pad = (bytes: number, ch: string, chBytes: number) => {
    // {"t":"unsubscribe","tokens":["<16 bytes>"],"p":"<pad>"} with the pad sized so that the whole frame has `bytes` UTF-8 bytes.
    const head = `{"t":"unsubscribe","tokens":["${freshB16()}"],"p":"`;
    const tail = `"}`;
    const rest = bytes - head.length - tail.length;
    const n = Math.floor(rest / chBytes);
    const filler = ch.repeat(n) + "a".repeat(rest - n * chBytes);
    return head + filler + tail;
  };

  // Oracle: spec "Transport" (frame limit 32,768 bytes, UTF-8) and limits.frame in `hello`; ON point 32,768, OFF point 32,769; also with 2-byte characters,
  // where the character count (16,385) stays far below the byte limit's character count.
  it("a frame of exactly 32,768 UTF-8 bytes gets its normal reply; 32,769 bytes closes with 1009; multi-byte characters count as bytes", async () => {
    await setClock(Date.now());
    const c = await connect();
    const ascii = pad(32768, "a", 1);
    expect(new TextEncoder().encode(ascii).length).toBe(32768);
    c.send(ascii);
    c.send(`{"t":"unsubscribe","id":4242,"tokens":["${freshB16()}"]}`);
    expect((await c.waitFor((f) => f.id === 4242)).t).toBe("ok");
    const twoByte = pad(32768, "ä", 2);
    expect(new TextEncoder().encode(twoByte).length).toBe(32768);
    expect(twoByte.length).toBeLessThan(32768);
    c.send(twoByte);
    c.send(`{"t":"unsubscribe","id":4243,"tokens":["${freshB16()}"]}`);
    expect((await c.waitFor((f) => f.id === 4243)).t).toBe("ok");
    expect(c.closed).toBeNull();
    const over = pad(32769, "ä", 2);
    expect(new TextEncoder().encode(over).length).toBe(32769);
    expect(over.length).toBeLessThan(32768); // a check on string length alone would let it pass
    c.send(over);
    expect((await c.waitClosed()).code).toBe(1009);
  });
});

describe("goal a/b, upgrades at the cap (spec 'Connections', 'Rate limits': RL_CONNECT 20 per 60 s per IP, 8 connections per pseudonym)", () => {
  // Oracle: spec "HTTP responses before the upgrade" (429 above the caps) and "Rate limits" (RL_CONNECT is checked in the Worker before the object is called).
  it("with 8 open connections of one pseudonym, further upgrades get 429, and once RL_CONNECT refuses (the 21st in 60 s) the Durable Object is not called any more", async () => {
    const ip = freshIp();
    const calls: number[] = [];
    await runInDurableObject(stub(), (inst: Rendezvous) => {
      const original = inst.fetch.bind(inst);
      (inst as unknown as { fetch: (r: Request) => Promise<Response> }).fetch = (r) => { calls.push(1); return original(r); };
      (inst as unknown as { unwrap: () => void }).unwrap = () => { (inst as unknown as { fetch: unknown }).fetch = original; };
    });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 24; i++) {
        const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
        statuses.push(res.status);
        if (res.webSocket) { const c = wrap(res.webSocket); await c.waitFor((f) => f.t === "hello"); }
      }
      expect(statuses.slice(0, 8), "the first 8 upgrades").toEqual(Array(8).fill(101));
      expect(statuses.slice(8), "every further upgrade").toEqual(Array(16).fill(429));
      // 20 upgrades per 60 s pass RL_CONNECT: 8 accepted + 12 refused by the object's cap. The 21st to 24th never reach the object.
      expect(calls, "calls of the Durable Object's fetch").toHaveLength(20);
    } finally {
      await runInDurableObject(stub(), (inst: Rendezvous) => (inst as unknown as { unwrap?: () => void }).unwrap?.());
    }
  });
});

describe("goal a, refused frames cost no rows and no provider call (spec 'Security goals a', rows SQLite and TURN)", () => {
  // Oracle: spec goal (a), rows "SQLite rows read/written" and "TURN credentials": a frame refused before its handler works makes no SQL call and no provider call.
  // Each case builds a frame that would use storage or the provider if it were accepted.
  const cases: { name: string; run: () => Promise<Frame> }[] = [];
  it.each([
    ["token bucket", async () => {
      await setClock(Date.now());
      const c = await connect();
      for (let i = 0; i < 19; i++) await c.request({ t: "unsubscribe", tokens: [freshB16()] });
      return async () => c.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A });
    }, "rate_limited"],
    ["not_claimed", async () => {
      const c = await connectUnclaimed();
      return async () => c.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A });
    }, "not_claimed"],
    ["RL_MAILBOX", async () => {
      const c = await connect();
      await patchEnv({ RL_MAILBOX: DENY });
      return async () => c.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A });
    }, "rate_limited"],
    ["RL_TURN", async () => {
      const { T, askers } = await holders(1);
      await patchEnv({ RL_TURN: DENY });
      return async () => askers[0]!.request({ t: "turn", token: T });
    }, "rate_limited"],
  ] as const)("%s: the refusal makes 0 SQL calls and 0 provider calls", async (_name, arrange, code) => {
    void cases;
    const frame = await arrange();
    await startRowCounts();
    const r = await frame();
    const n = await rowCountsSince();
    expect(r).toMatchObject({ t: "error", code });
    expect(n.calls).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("goal a, mailbox rows for an offer over an expired mailbox of the same invite ID (spec 'Cost bound'; criterion 33)", () => {
  // Oracle: spec "Cost bound": each mailbox request reads at most 5 rows and writes at most 5 rows, apart from deleting expired mailboxes.
  // Counting rule (the spec's own): rows are the sums of rowsRead and rowsWritten over the cursors of sql.exec; a setAlarm is no cursor and counts as 0 rows here
  // (it is a storage call that the spy cannot see). OPEN QUESTION for the owner: whether the platform bills setAlarm as a written row; measure on the edge (phase P7).
  // Contribution: the `replaced` branch of applyWrite (an expired row of the same invite ID below the cap), with and without a pending alarm.
  it.each([
    ["with a pending alarm", true],
    ["without a pending alarm", false],
  ] as const)("%s: at most 5 rows read and 5 written, apart from the expired mailbox itself", async (_label, alarmPending) => {
    await wipe();
    const t0 = Date.now();
    await setClock(t0);
    const c = await connect();
    const inviteId = freshB32();
    const offer = () => c.request({ t: "mailbox.write", inviteId, slot: "offer", blob: blobOfSize(3), verifier: VER_A });
    expect((await offer()).t).toBe("ok");
    await setClock(t0 + TTL + 1);
    if (!alarmPending) await runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.deleteAlarm());
    await startRowCounts();
    expect((await offer()).t).toBe("ok");
    const n = await rowCountsSince();
    // The expired mailbox is read by the SELECT of the write and again by its DELETE: 2 rows are the deletion of the expired mailbox, not counted.
    // 5 + 1: the offer reads the one row of the owner keys (owner decision 2026-12-19: the tag is an HMAC under a key from the DO's storage).
    expect(n.read - 2, "rows read apart from the expired mailbox").toBeLessThanOrEqual(5 + 1);
    expect(n.written, "rows written").toBeLessThanOrEqual(5);
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(1);
    expect(await sql((s) => s.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n)).toBe(1);
  });
});

describe("goal a/b, the clean-up alarm: frequency and retry (spec 'Cost bound': at most 48 runs a day; 'Failure modes')", () => {
  // Oracle: spec "Cost bound": "The clean-up alarm is set to the earliest remaining expiry plus 30 minutes ... (at most 48 runs a day)".
  // One offer every minute for 24 h (1,440 mailboxes, below the cap of 2,000), then the alarms run as the object schedules them while the simulated
  // clock moves to each alarm time. In every sliding window of 24 h there are at most 48 runs, and all rows are gone at the end.
  it("with an offer every minute for a day, the alarm runs at most 48 times in any 24 hours and deletes every row in the end", async () => {
    await wipe();
    const t0 = Date.now();
    const perIp = 10;
    for (let i = 0; i < 1440; i += perIp) {
      const c = await connect();
      for (let j = 0; j < perIp; j++) {
        await setClock(t0 + (i + j) * MIN);
        const r = await c.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A });
        expect(r.t, `offer ${i + j}`).toBe("ok");
      }
      c.close();
    }
    const runs: number[] = [];
    for (let guard = 0; guard < 200; guard++) {
      const a = await runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.getAlarm());
      if (a === null) break;
      const at = Math.max(a, (runs.at(-1) ?? 0) + 1);
      await setClock(at);
      expect(await runDurableObjectAlarm(stub())).toBe(true);
      runs.push(at);
    }
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n), "rows left").toBe(0);
    expect(runs.length, "number of alarm runs").toBeGreaterThan(0);
    let worst = 0;
    for (let i = 0; i < runs.length; i++) worst = Math.max(worst, runs.filter((r) => r >= runs[i]! && r < runs[i]! + 24 * H).length);
    expect(worst, `runs in the busiest 24 h (runs: ${runs.length})`).toBeLessThanOrEqual(48);
  }, 120_000);

  // Oracle: spec "Cost bound" / "Failure modes" and src/limits.ts MAILBOX_CLEANUP_RETRY_MS: a failed run sets exactly one retry 300,000 ms ahead;
  // 24 h / 300,000 ms = 288 runs is the bound of goal (b). The test measures the delay, the 288 follows from it.
  it("a failing alarm run does not throw and sets exactly one retry 300,000 ms ahead of the real clock", async () => {
    await wipe();
    const c = await connect();
    await c.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A });
    await breakStorage();
    // The retry is set from the platform clock (Date.now); holding it still makes the delay exact: 300,000 ms, not "about".
    const F = Date.now();
    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(F);
    try {
      for (let i = 0; i < 3; i++) {
        expect(await runDurableObjectAlarm(stub()), `run ${i + 1}`).toBe(true);
        const a = await runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.getAlarm());
        expect(a, `retry after run ${i + 1}`).toBe(F + 300_000);
      }
    } finally {
      dateSpy.mockRestore();
    }
    expect(Math.floor((24 * H) / 300_000)).toBe(288);
  });
});

describe("goal c, outbound requests (spec 'TURN credentials': nothing of a client reaches the provider; O7)", () => {
  // Oracle: spec "TURN credentials" bullet 4 and ADR 0005 "Switching the backend": the provider request is the constant URL with the key ID, POST, the headers
  // Authorization and Content-Type, the body {"ttl":600}, redirect "manual". Hostile client fields must change nothing.
  it("a turn frame with the extra fields ttl, url, keyId, headers, redirect and method causes exactly one provider call, with the constant request", async () => {
    const { T, askers } = await holders(1);
    const SCHEME = "https";
    const hostile = {
      ttl: 99999,
      url: `${SCHEME}://attacker.invalid/steal`,
      keyId: "../../evil",
      headers: { Authorization: "Bearer stolen" },
      redirect: "follow",
      method: "GET",
      __proto__: { ttl: 1 },
    };
    const r = await askers[0]!.request({ t: "turn", token: T, ...hostile } as Record<string, unknown>);
    expect(r.t).toBe("turn");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/test-key-id/credentials/generate-ice-servers");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(Object.keys(init.headers as object).sort()).toEqual(["Authorization", "Content-Type"]);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-api-token-123");
    expect(init.body).toBe('{"ttl":600}');
  });

  it("a session that sends every message type with hostile field values makes no outbound request except the TURN API call", async () => {
    await tickingClock(1000); // no bucket refuses: every frame of the session reaches its handler
    const { T, askers, peer } = await holders(1);
    const A = askers[0]!;
    const bad = ["__proto__", "constructor", "../x", "a".repeat(1500), "<script>", "\r\nX: y", { a: 1 }, [1], 1e400, -1, null];
    for (const v of bad) {
      for (const t of ["claim", "subscribe", "unsubscribe", "relay", "mailbox.write", "mailbox.get", "mailbox.delete", "turn", "ping", "nope"]) {
        A.send({ t, id: v, connId: v, tokens: v, token: v, blob: v, inviteId: v, slot: v, cap: v, verifier: v });
      }
    }
    A.send({ t: "turn", token: T });
    await vi.waitFor(() => expect(A.frames.some((f) => f.t === "turn")).toBe(true), { timeout: 8000 });
    void peer;
    for (const call of fetchSpy.mock.calls as [string, RequestInit][]) {
      expect(call[0]).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/test-key-id/credentials/generate-ice-servers");
      expect(call[1].redirect).toBe("manual");
      expect(call[1].body).toBe('{"ttl":600}');
    }
    expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
  });
});

describe("goal b/e, TURN with failing storage or a failing request in flight (characterised, not derived: the owner decides)", () => {
  // Oracle: spec "TURN credentials" bullet 2 ("A credential that the provider failed to issue is given back") and "Failure modes" (storage failure gives turn_unavailable).
  // CHARACTERISED, NOT DERIVED, for the provider call: with INSERT, UPDATE and DELETE failing and SELECT working, the reply is turn_unavailable (derived, spec),
  // but the code has already called the provider, so a credential is created and thrown away. OPEN QUESTION for the owner: may the Worker call the provider when it
  // cannot count the credential? Until then the test pins 1 provider call per request (RL_TURN keeps it at 5 per minute per pseudonym).
  it("with writes failing, a turn request gets turn_unavailable (derived) and today still makes 1 provider call (characterised)", async () => {
    const { T, askers } = await holders(1);
    await runInDurableObject(stub(), (inst: Rendezvous, st) => {
      const sql = st.storage.sql as unknown as { exec: (...a: unknown[]) => unknown };
      const original = sql.exec.bind(sql);
      sql.exec = (...a: unknown[]) => {
        if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(String(a[0]))) throw new Error("writes down");
        return original(...a);
      };
      (inst as unknown as { unwrite: () => void }).unwrite = () => { sql.exec = original; };
    });
    try {
      expect(await askers[0]!.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "turn_unavailable" });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      await runInDurableObject(stub(), (inst: Rendezvous) => (inst as unknown as { unwrite?: () => void }).unwrite?.());
    }
  });

  // Oracle: characterised, not derived. Spec goal (e) asks that the test "pins whichever the owner decides": a qualifying request that arrives while the 200th place is
  // held by a request in flight gets credentials OR is told to retry. Today it gets turn_unavailable (the code counts in-flight requests against the budget),
  // and the place is free again after the failure. OPEN QUESTION for the owner: is `turn_unavailable` the right answer here, or should the client be told to retry?
  it("with 199 counted and one request in flight that ends in a provider failure, a qualifying request meanwhile gets turn_unavailable, and the place is free afterwards", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await wipe();
    await sql((s) => s.exec("INSERT INTO counters (k, n) VALUES (?, 199)", `daily/turn/${day(t0)}`));
    const [p1, p2] = await pairs(2);
    const prov = deferredProvider();
    const first = p1!.asker.request({ t: "turn", token: p1!.T });
    await vi.waitFor(() => expect(prov.pending).toHaveLength(1));
    expect(await p2!.asker.request({ t: "turn", token: p2!.T })).toMatchObject({ t: "error", code: "turn_unavailable" });
    prov.fail(0);
    expect(await first).toMatchObject({ t: "error", code: "turn_unavailable" });
    expect(await sql((s) => s.exec("SELECT n FROM counters WHERE k = ?", `daily/turn/${day(t0)}`).one().n)).toBe(199);
    prov.pending.length = 0;
    fetchSpy.mockImplementation(async () => okAnswer());
    expect((await p2!.asker.request({ t: "turn", token: p2!.T })).t).toBe("turn");
  });
});

describe("goal b, a neighbour on the same IP pseudonym that keeps the shared bucket empty (characterised, not derived)", () => {
  // Oracle: characterised, not derived. Spec "Rate limits" (shared bucket 40, refill 2 a second; the 101st rate_limited reply closes a connection with 1008) gives
  // no rule for a connection whose refusals come only from the neighbour's traffic. OPEN QUESTION for the owner: may the honest connection be closed (today it is)
  // or only slowed? The test pins today's behaviour. Since the burst close (more than 10 refusals within 10,000 ms; burst-close.test.ts) the 11th refusal closes it, not the 101st.
  it("an honest connection whose frames the shared bucket refuses 11 times within 10,000 ms is closed with 1008", async () => {
    await setClock(Date.now());
    const ip = freshIp();
    const honest = await connect(ip);
    const n1 = await connect(ip);
    const n2 = await connect(ip);
    const noop = () => ({ t: "unsubscribe", tokens: [freshB16()] });
    for (const n of [n1, n2]) for (let i = 0; i < 19; i++) await n.request(noop()); // each neighbour: claim + 19 frames = its own 20 tokens; shared: 1 + 20 + 20 = 41 > 40
    for (let i = 0; i < 11; i++) honest.send({ ...noop(), id: 1000 + i });
    expect((await honest.waitClosed()).code).toBe(1008);
    expect(honest.frames.filter((f) => f.code === "rate_limited")).toHaveLength(11);
    expect(n1.closed).toBeNull();
  });
});

describe("goal b, caps after an eviction (spec 'Connections': 8 per pseudonym)", () => {
  // Oracle: spec "Connections" and "HTTP responses before the upgrade" (429 above the caps); goal (b): after evictDurableObject the cap still holds.
  it("8 open connections of one address survive an eviction, and the ninth upgrade answers 429", async () => {
    const ip = freshIp();
    const opened: Client[] = [];
    for (let i = 0; i < 8; i++) {
      const res = await open({ Origin: ORIGIN, "CF-Connecting-IP": ip });
      expect(res.status).toBe(101);
      opened.push(wrap(res.webSocket!));
    }
    await Promise.all(opened.map((c) => c.waitFor((f) => f.t === "hello")));
    await evictDurableObject(stub());
    expect((await open({ Origin: ORIGIN, "CF-Connecting-IP": ip })).status).toBe(429);
    for (const c of opened) c.close();
  });
});

describe("goal c, O4: an invite ID made of '_' or '-' matches only itself (SQL LIKE wildcards are not in play)", () => {
  // Oracle: spec goal (c), O4, and "Invite mailbox": the invite ID is a key. '_' is a single-character wildcard in SQL LIKE; '-' is a plain character of the base64url alphabet.
  // Contribution: none to coverage (the statements use `=`); guards against a later switch to LIKE.
  it("a mailbox under 42 underscores and an A is not found, written or deleted through 42 hyphens and an A or through a name that differs in one character, and vice versa", async () => {
    await wipe();
    await tickingClock(1000);
    const c = await connect();
    // the last character is "A": the 43rd character of a canonical B32 carries 2 padding bits that must be zero
    const ids = ["_".repeat(42) + "A", "-".repeat(42) + "A", "_".repeat(41) + "-A", "A".repeat(43)];
    // Store the hyphen name; probe with the underscore name (as a LIKE pattern '_' would match any character, '-' included) and the others.
    expect((await c.request({ t: "mailbox.write", inviteId: ids[1], slot: "offer", blob: "AA", verifier: VER_A })).t).toBe("ok");
    for (const other of [ids[0]!, ids[2]!, ids[3]!]) {
      expect(await c.request({ t: "mailbox.get", inviteId: other }), `get ${other}`).toMatchObject({ t: "error", code: "mailbox_gone" });
      expect(await c.request({ t: "mailbox.write", inviteId: other, slot: "answer", blob: "AA", verifier: VER_A }), `answer ${other}`).toMatchObject({ code: "mailbox_gone" });
      expect(await c.request({ t: "mailbox.delete", inviteId: other, cap: CAP_A }), `delete ${other}`).toMatchObject({ code: "mailbox_gone" });
    }
    expect((await c.request({ t: "mailbox.get", inviteId: ids[1] })).t).toBe("mailbox");
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(1);
    // and the underscore name gets a mailbox of its own, separate from the first
    expect((await c.request({ t: "mailbox.write", inviteId: ids[0], slot: "offer", blob: "AA", verifier: VER_A })).t).toBe("ok");
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(2);
  });
});

describe("goal c, O13: HTTP paths that are not exactly /v2/ws answer 404 with an empty body and no header; a query is echoed nowhere", () => {
  // Oracle: spec "HTTP responses before the upgrade", row 1: every other path or method gives 404 with an empty body; goal (d) L1: no header other than Retry-After.
  it.each(["/v2/ws/", "/V2/WS", "//v2/ws", "/v2/ws%2F", "/v2/%77s", "/v2/ws;a=b", "/v2", "/", "/v1/ws"])("path %s", async (path) => {
    const res = await exports.default.fetch(`http://localhost${path}`, { headers: { Upgrade: "websocket", Origin: ORIGIN, "CF-Connecting-IP": freshIp() } });
    // `%77` is `w`: the Worker compares the path as the platform gives it; a request for /v2/%77s must not reach the object. The URL parser keeps it encoded.
    expect(res.status, path).toBe(404);
    expect(await res.text()).toBe("");
    expect([...res.headers.keys()]).toEqual([]);
  });
  it("a query with script text or an encoded CR LF is echoed in no response header or body", async () => {
    const marker = "MARK<script>alert(1)</script>%0d%0aX-Evil:1";
    for (const upgrade of ["websocket", "none"]) {
      const res = await exports.default.fetch(`http://localhost/v2/ws?q=${marker}`, { headers: { Upgrade: upgrade, Origin: "http://localhost:9999", "CF-Connecting-IP": freshIp(), "X-Marker": marker } });
      const wire = JSON.stringify([...res.headers.entries()]) + (await res.text());
      expect(wire).not.toContain("MARK");
      expect(wire).not.toContain("script");
      expect([...res.headers.keys()].filter((k) => k !== "retry-after")).toEqual([]);
    }
  });
});

describe("goal e, a connection the server dropped whose in-memory state was lost has no effect (spec 'Connection ID', 'Failure modes' row 'DO hibernates and wakes')", () => {
  // Oracle: spec "Connections" and "Connection ID": after the server dropped a connection (4000), later frames of it take no action, also after hibernation (attachment d:true only).
  // Contribution: the `dropped` branch of webSocketMessage after a wake-up, for the types that the existing G-1 tests do not send (claim, mailbox.write, mailbox.delete, turn).
  it("after a 4000 drop and an eviction, claim, subscribe, relay, mailbox.write, mailbox.delete and turn of the old socket change nothing; the newer holder stays open", async () => {
    await tickingClock(1000);
    const T = freshB16();
    const A = await connect();
    const B = await connect();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    const wsA = await runInDurableObject(stub(), (_i: Rendezvous, st) => {
      const w = st.getWebSockets().find((x) => (x.deserializeAttachment() as { c?: string } | null)?.c === A.connId);
      if (!w) throw new Error("no server socket");
      return w;
    });
    const A2 = await connectUnclaimed();
    expect((await A2.request({ t: "claim", connId: A.connId! })).t).toBe("ok");
    expect((await A.waitClosed()).code).toBe(4000);
    await B.sync();
    await evictDurableObject(stub());
    await tickingClock(1000);
    const seenB = B.frames.length;
    const seenA2 = A2.frames.length;
    const rowsBefore = await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n);
    const inv = freshB32();
    const frames = [
      { t: "claim", connId: A.connId },
      { t: "subscribe", tokens: [T] },
      { t: "relay", token: T, blob: "AA" },
      { t: "mailbox.write", inviteId: inv, slot: "offer", blob: "AA", verifier: VER_A },
      { t: "mailbox.delete", inviteId: inv, cap: "A".repeat(43) },
      { t: "turn", token: T },
    ];
    await runInDurableObject(stub(), async (inst: Rendezvous) => {
      for (const f of frames) await inst.webSocketMessage(wsA, JSON.stringify(f));
    });
    await B.sync();
    expect(B.frames.slice(seenB)).toEqual([{ t: "pong" }]);
    expect(A2.frames.slice(seenA2)).toEqual([]);
    expect(A2.closed).toBeNull();
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(rowsBefore);
    expect(fetchSpy).not.toHaveBeenCalled();
    // the newer holder of the connection ID still holds it: a third connection that claims the ID closes A2 with 4000
    const A3 = await connectUnclaimed();
    expect((await A3.request({ t: "claim", connId: A.connId! })).t).toBe("ok");
    expect((await A2.waitClosed()).code).toBe(4000);
  });
});
