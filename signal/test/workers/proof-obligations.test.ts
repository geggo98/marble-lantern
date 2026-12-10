// Obligations of the informal proofs, claim A: W-L1 (the only outbound request), W-L5 (200 credentials a day under 300 concurrent
// requests) and W-L5b (the day key at midnight). Spec: docs/plans/2026-12-06-signal-worker.spec.md, section "TURN credentials",
// and "Security goals a to e", bound (a). ADR 0005, "Switching the backend".
// Every test names its oracle in a line that starts with "Oracle:" and its contribution in a line "Contribution:".
// Determinism: the property test logs its fast-check seed (test/support/prop.ts); the clock of the Durable Object is injected.
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { closeAll, connect, freshB16, setClock, stub, tickingClock, type Client } from "../support/client";
import { fc, params } from "../support/prop";

const ICE = [{ urls: ["turn:localhost:3478"], username: "u", credential: "c" }];
const okAnswer = () => new Response(JSON.stringify({ iceServers: ICE }), { status: 201 });
const PROVIDER_URL = "https://rtc.live.cloudflare.com/v1/turn/keys/test-key-id/credentials/generate-ice-servers"; // TURN_KEY_ID of vitest.config.ts

let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => okAnswer());
});
afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await setClock(null);
  await patchEnv({});
});

const sql = <T>(fn: (s: SqlStorage) => T) => runInDurableObject(stub(), (_i: Rendezvous, st) => fn(st.storage.sql));
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const wipeCounters = () => sql((s) => { s.exec("DELETE FROM counters WHERE k LIKE 'daily/turn/%'"); s.exec("DELETE FROM turn_window"); });
const turnRows = () => sql((s) => s.exec("SELECT k, n FROM counters WHERE k LIKE 'daily/turn/%' ORDER BY k").toArray().map((r) => [r.k as string, r.n as number]));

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
const ALLOW = { limit: async () => ({ success: true }) };

/** An asker and a peer on one token; every connection has its own IP pseudonym (the peer rule needs two). */
async function pair(): Promise<{ T: string; asker: Client; peer: Client }> {
  const T = freshB16();
  const peer = await connect();
  await peer.request({ t: "subscribe", tokens: [T] });
  const asker = await connect();
  await asker.request({ t: "subscribe", tokens: [T] });
  return { T, asker, peer };
}

/** The provider answers by hand; the promise is settled by a timer inside the object's I/O context (workerd refuses a cross-context resolve). */
function deferredProvider() {
  const released: boolean[] = [];
  const pending: number[] = [];
  fetchSpy.mockImplementation(() => {
    const idx = pending.length;
    pending.push(idx);
    return new Promise<Response>((resolve) => {
      const poll = () => (released[idx] ? resolve(okAnswer()) : void setTimeout(poll, 5));
      poll();
    });
  });
  return { pending, answer: (i: number) => { released[i] = true; } };
}

// ---------------------------------------------------------------------------------------------------------------------------------
describe("W-L1: the only outbound request is the TURN API call, whatever the client sends", () => {
  const PLACEHOLDER_TOKEN = "$TOKEN";
  const HOSTILE_URL = ["https", "://hostile.invalid/steal"].join(""); // built in two pieces: test/pure/static.test.ts scans the sources for host names
  const ANY_SCALAR = fc.oneof(
    fc.constantFrom(PLACEHOLDER_TOKEN, "__proto__", "constructor", "../x", HOSTILE_URL, "\r\nX: y", "<script>"),
    fc.string({ maxLength: 40 }),
    fc.integer(),
    fc.double({ noNaN: false }),
    fc.constant(null),
    fc.boolean(),
  );
  const ANY_VALUE = fc.oneof(ANY_SCALAR, fc.array(ANY_SCALAR, { maxLength: 4 }), fc.dictionary(fc.string({ maxLength: 8 }), ANY_SCALAR, { maxKeys: 4 }));
  const TYPES = ["claim", "subscribe", "unsubscribe", "relay", "mailbox.write", "mailbox.get", "mailbox.delete", "turn", "ping", "hello", "nope", "__proto__"];
  const FIELDS = ["id", "connId", "tokens", "token", "blob", "inviteId", "slot", "cap", "verifier", "ttl", "url", "keyId", "headers", "redirect", "method", "host"];
  /** One frame: a valid turn, a typed object with hostile fields, a non-object JSON value, or text that is no JSON. */
  const frame = fc.oneof(
    { weight: 3, arbitrary: fc.constant<unknown>({ t: "turn", token: PLACEHOLDER_TOKEN }) },
    {
      weight: 5,
      arbitrary: fc.tuple(fc.constantFrom(...TYPES), fc.dictionary(fc.constantFrom(...FIELDS), ANY_VALUE, { maxKeys: 8 })).map(([t, f]) => ({ ...f, t }) as unknown),
    },
    { weight: 1, arbitrary: fc.oneof(ANY_VALUE, fc.array(ANY_VALUE, { maxLength: 3 })) as fc.Arbitrary<unknown> },
    { weight: 1, arbitrary: fc.string({ maxLength: 60 }).map((s) => `raw:${s}`) },
  );

  function wireOf(f: unknown, T: string): string {
    if (typeof f === "string" && f.startsWith("raw:")) return f.slice(4);
    return JSON.stringify(f, (_k, v) => (v === PLACEHOLDER_TOKEN ? T : v));
  }
  const REVOKE_URL = /^https:\/\/rtc\.live\.cloudflare\.com\/v1\/turn\/keys\/test-key-id\/credentials\/u\/revoke$/; // the user name "u" is the one of this test's provider answer
  function expectOnlyTheConstantCall(calls: unknown[][], context: string): void {
    for (const [url, init] of calls as [string, RequestInit][]) {
      if (REVOKE_URL.test(url)) {
        // spec "TURN credentials", Secrets: a revoke request has the API token in `Authorization`, no body, and `redirect: "manual"`
        expect(init.method, context).toBe("POST");
        expect(init.redirect, context).toBe("manual");
        expect(init.body, context).toBeUndefined();
        expect(init.headers, context).toEqual({ Authorization: "Bearer test-api-token-123" });
        continue;
      }
      expect(url, context).toBe(PROVIDER_URL);
      expect(init.method, context).toBe("POST");
      expect(init.redirect, context).toBe("manual");
      expect(init.body, context).toBe('{"ttl":600}');
      expect(Object.keys(init.headers as object).sort(), context).toEqual(["Authorization", "Content-Type"]);
      expect((init.headers as Record<string, string>).Authorization, context).toBe("Bearer test-api-token-123");
    }
  }

  // Oracle: spec "TURN credentials" bullet "Secrets" ("A request to the provider carries the key ID in its URL, the API token in its Authorization header ...
  // The request that issues a credential has the body {"ttl":600}; a revoke request ... has no body") and "Security goals" bound (a) ("the Worker makes no outbound
  // request other than the issue and the revoke of TURN credentials at the TURN provider").
  // Contribution: regression guard of claim A W-L1 over random valid and invalid frames; the example tests of cost-bounds.test.ts ("goal c, outbound requests") cover
  // fixed inputs only. Limit: the spy sees calls to globalThis.fetch, not other sockets the platform might open.
  it("over random sequences of valid and hostile frames every call that reaches the fetch spy is the constant provider request", async () => {
    await tickingClock(1000); // the buckets refill with every clock read: no frame is refused for its rate, every frame reaches its handler
    // positive control: a valid turn makes exactly one call, so a spy that never counts cannot pass
    const control = await pair();
    expect((await control.asker.request({ t: "turn", token: control.T })).t).toBe("turn");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockClear();

    let run = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(frame, { minLength: 1, maxLength: 25 }), async (frames) => {
        const { T, asker, peer } = await pair();
        const seen: string[] = [];
        for (const f of frames) {
          const wire = wireOf(f, T);
          seen.push(wire.slice(0, 80));
          try {
            asker.ws.send(wire);
          } catch {
            break; // the server closed the connection on an earlier frame; later frames cannot be sent
          }
        }
        // barrier: a request with a fresh id gets a reply, or the connection closes; either way the earlier frames have been handled
        const barrier = 900_000 + ++run; // a counter, not a random value: the run is replayable
        try {
          asker.ws.send(JSON.stringify({ t: "unsubscribe", tokens: [], id: barrier }));
          await asker.waitAfter(0, (f) => f.id === barrier, 2000);
        } catch {
          /* closed or refused: nothing more to wait for */
        }
        await new Promise((r) => setTimeout(r, 20)); // a turn handler that started earlier may still be about to call the provider
        expectOnlyTheConstantCall(fetchSpy.mock.calls, `after frames ${JSON.stringify(seen)}`);
        asker.close();
        peer.close();
      }),
      { ...params(25), endOnFailure: true },
    );
    expectOnlyTheConstantCall(fetchSpy.mock.calls, "whole run");
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe("W-L5: 300 concurrent turn requests from 60 pseudonym pairs", () => {
  // Oracle: spec "TURN credentials" bullet 2 ("at most 200 credentials per UTC day, all users together. The count is a number in DO storage. Above it the reply is
  // turn_unavailable and the TURN API is not called") and "Security goals" bound (a) ("no UTC day sees more than 200 TURN credentials, whatever the attacker budget").
  // Since the credential window (owner's decision D9, 10 credentials in any 600 s) also binds, the day is preset to 195 credentials: 5 places are left and the
  // window has 10, so the day budget decides. The test makes RL_TURN always allow, so that only the budgets are under test. Contribution: regression guard of claim A W-L5; kills a removal of
  // `turnInFlight` from the budget check (the 5-request test of cost-bounds.test.ts has 1 free place, this one has 5 places and 300 askers).
  it("with 195 credentials counted on the day: at most 5 turn replies, at most 5 provider calls, and the counter of the day equals 195 plus the granted replies", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await patchEnv({ RL_TURN: ALLOW });
    await wipeCounters();
    await sql((s) => s.exec("INSERT INTO counters (k, n) VALUES (?, 195)", `daily/turn/${day(t0)}`));
    // the provider answers after 30 ms of real time: many requests are in flight together
    fetchSpy.mockImplementation(() => new Promise<Response>((resolve) => setTimeout(() => resolve(okAnswer()), 30)));
    const pairs: { T: string; asker: Client }[] = [];
    for (let i = 0; i < 60; i++) {
      const p = await pair();
      pairs.push({ T: p.T, asker: p.asker });
    }
    const replies = await Promise.all(pairs.flatMap(({ T, asker }) => Array.from({ length: 5 }, () => asker.request({ t: "turn", token: T }))));
    expect(replies).toHaveLength(300);
    const granted = replies.filter((r) => r.t === "turn").length;
    const refused = replies.filter((r) => r.t === "error" && r.code === "turn_unavailable").length;
    expect(granted, "positive control: credentials are issued").toBeGreaterThan(0);
    expect(granted, "exactly the 5 places that the day has left").toBe(5);
    expect(granted + refused, "every other reply is turn_unavailable: " + JSON.stringify(replies.filter((r) => r.t !== "turn").slice(0, 3))).toBe(300);
    expect(fetchSpy.mock.calls.filter((c: unknown[]) => String(c[0]).endsWith("/generate-ice-servers")).length, "one provider call per granted reply (no failure injected)").toBe(granted);
    expect(await turnRows()).toEqual([[`daily/turn/${day(t0)}`, 195 + granted]]);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe("W-L5b: the day key at midnight UTC", () => {
  const MIDNIGHT = Date.parse("2026-12-07T00:00:00.000Z");

  // Oracle: spec "TURN credentials" bullet 2 ("The count restarts at 00:00 UTC") and the comment of countTurnCredential's contract in the spec, goal (e) row
  // "TURN day change": a credential handed out after 00:00 UTC counts for the new day. Contribution: the millisecond boundary 23:59:59.999 / 00:00:00.000 of the day key
  // (the earlier tests of cost-bounds.test.ts and abuse.test.ts use 100 ms and 900 ms either side of midnight).
  it("a request checked at 23:59:59.999 whose provider answer comes at 00:00:00.000 is counted on the new day, and the old day's count never exceeds 200", async () => {
    await setClock(MIDNIGHT - 1);
    await wipeCounters();
    await sql((s) => s.exec("INSERT INTO counters (k, n) VALUES (?, 199)", `daily/turn/${day(MIDNIGHT - 1)}`));
    const { T, asker } = await pair();
    const prov = deferredProvider();
    const slow = asker.request({ t: "turn", token: T });
    await vi.waitFor(() => expect(prov.pending).toHaveLength(1)); // checked against 199 + 0 < 200 on the old day
    await setClock(MIDNIGHT);
    prov.answer(0);
    expect((await slow).t).toBe("turn");
    const rows = await turnRows();
    expect(rows, "the credential belongs to 2026-12-07; the row of 2026-12-06 is gone").toEqual([["daily/turn/2026-12-07", 1]]);
    for (const [, n] of rows) expect(n).toBeLessThanOrEqual(200);
  });

  it("at 00:00:00.000 a day that had 200 credentials has a fresh budget; at 23:59:59.999 it has none (OFF point)", async () => {
    await setClock(MIDNIGHT - 1);
    await wipeCounters();
    await sql((s) => s.exec("INSERT INTO counters (k, n) VALUES (?, 200)", "daily/turn/2026-12-06"));
    const { T, asker } = await pair();
    expect(await asker.request({ t: "turn", token: T })).toMatchObject({ t: "error", code: "turn_unavailable" });
    expect(fetchSpy).not.toHaveBeenCalled();
    await setClock(MIDNIGHT);
    expect((await asker.request({ t: "turn", token: T })).t).toBe("turn");
    expect(await turnRows()).toEqual([["daily/turn/2026-12-07", 1]]);
  });

  // Oracle: spec "TURN credentials" bullet 2 ("The count restarts at 00:00 UTC": every instant before it belongs to the old day). ON point of the old day: 23:59:59.999.
  // Contribution: the day key of countTurnCredential from the other side (a key that runs ahead of the clock by a second would count the last second of a day on the next day).
  it("a credential that is answered at 23:59:59.999 is counted on the old day", async () => {
    await setClock(MIDNIGHT - 1);
    await wipeCounters();
    const { T, asker } = await pair();
    expect((await asker.request({ t: "turn", token: T })).t).toBe("turn");
    expect(await turnRows()).toEqual([["daily/turn/2026-12-06", 1]]);
  });
});
