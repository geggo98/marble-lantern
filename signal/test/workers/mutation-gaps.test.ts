// Tests added by the manual mutation check (skill `testing`): each kills mutants that the earlier suite let survive.
// Mutants are named in the "Contribution" lines. Expected values come from the named source, never from the code under test.
// Setup and inspection use the table names `mailbox` and `counters` (spec, "Left to the builder": the names are the builder's).
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  refuseInRounds,
  setClock,
  stub,
  VER_A,
  type Client,
} from "../support/client";

const EXPIRY = 172_800_000; // spec, "Lifetime, one rule"
const sql = <T>(fn: (s: SqlStorage) => T) => runInDurableObject(stub(), (_i: Rendezvous, st) => fn(st.storage.sql));
const alarm = () => runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.getAlarm());
const wipe = () =>
  runInDurableObject(stub(), async (_i: Rendezvous, st) => {
    await st.storage.deleteAlarm();
    st.storage.sql.exec("DELETE FROM mailbox");
    st.storage.sql.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'");
  });
const counter = () => sql((s) => s.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n as number);
const rows = () => sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n as number);
const offer = (c: Client, inviteId: string) => c.request({ t: "mailbox.write", inviteId, slot: "offer", blob: blobOfSize(2), verifier: VER_A });

beforeEach(async () => {
  await connect().then((c) => c.sync()); // makes sure the instance exists and its tables are created
  await wipe();
});
afterEach(async () => {
  closeAll();
  vi.restoreAllMocks();
  await setClock(null);
  await wipe();
});

describe("abuse counter: the 100th reply is saved before an eviction", () => {
  // Oracle: spec, section "Rate limits", row Abuse, and criterion 19: the 101st rate_limited reply on one connection closes it with 1008; the count survives a wake-up (criterion 24).
  // Contribution: kills the mutant `rateLimitedReplies < MAX_RATE_LIMITED_REPLIES` before saveAttachment in Rendezvous.error (the save of the 100th reply, ON point of the save).
  it("100 replies, an eviction, then one more refused frame: that is the 101st, followed by close 1008", async () => {
    await setClock(Date.now());
    const c = await connectUnclaimed(); // no claim: each counted frame is answered with not_claimed or rate_limited
    // rounds of 10 refusals, 10,001 ms apart, so that the burst close (more than 10 within 10,000 ms) does not end the connection before the lifetime count of 100
    const t = await refuseInRounds(c, 100, Date.now());
    expect(c.frames.filter((f) => f.code === "rate_limited")).toHaveLength(100);
    expect(c.closed).toBeNull();
    await evictDurableObject(stub());
    await setClock(t); // a new instance: its fresh bucket holds 20 tokens, the 21st frame is refused
    for (let i = 200; i < 221; i++) c.send({ t: "unsubscribe", id: i, tokens: [freshB16()] });
    expect((await c.waitClosed()).code).toBe(1008);
    expect(c.frames.filter((f) => f.code === "rate_limited")).toHaveLength(101);
  });
});

describe("mailbox.delete at the expiry boundary (spec, 'Lifetime, one rule': expired when now >= expiry)", () => {
  // Oracle: spec, "Lifetime, one rule": the mailbox is live until offer time + 172,800,000 ms and expired when now >= expiry; every request on an expired mailbox gets mailbox_gone.
  // Contribution: kills the mutant `this.now() >= expiry - 1` in mailboxDelete (OFF point; the ON point 'at expiry' is in criterion 10 for get and write).
  it("a delete 1 ms before the expiry succeeds; a delete at the expiry gets mailbox_gone", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const c = await connect();
    const early = freshB32();
    const late = freshB32();
    expect((await offer(c, early)).t).toBe("ok");
    expect((await offer(c, late)).t).toBe("ok");
    await setClock(t0 + EXPIRY - 1);
    expect(await c.request({ t: "mailbox.delete", inviteId: early, cap: CAP_A })).toMatchObject({ t: "ok" });
    await setClock(t0 + EXPIRY);
    expect(await c.request({ t: "mailbox.delete", inviteId: late, cap: CAP_A })).toMatchObject({ t: "error", code: "mailbox_gone" });
  });
});

describe("the clean-up alarm: armed when rows exist, not armed when none exist", () => {
  // Oracle: spec, "Lifetime, one rule": expired mailboxes are deleted at the latest 1 hour after their expiry, so an alarm must exist while a row is stored; goal a: no alarm without a row (no wake-up for nothing).
  // Contribution: kills the mutant `.toArray().length >= 0` in rearmCleanup.
  it("a mailbox.get on an empty table leaves no alarm", async () => {
    const c = await connect();
    expect(await c.request({ t: "mailbox.get", inviteId: freshB32() })).toMatchObject({ code: "mailbox_gone" });
    expect(await alarm()).toBeNull();
  });
  // Contribution: kills the mutants `;` in place of `await this.rearmCleanup()` in mailboxWrite and in mailboxDelete (the get is killed by an earlier test).
  it("a non-offer write re-arms a lost alarm while a row is stored", async () => {
    const c = await connect();
    const id = freshB32();
    expect((await offer(c, id)).t).toBe("ok");
    await runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.deleteAlarm());
    expect(await c.request({ t: "mailbox.write", inviteId: id, slot: "answer", blob: blobOfSize(2), verifier: VER_A })).toMatchObject({ t: "ok" });
    expect(await alarm()).not.toBeNull();
  });
  it("a delete re-arms a lost alarm while a row is stored, also when the delete itself fails", async () => {
    const c = await connect();
    expect((await offer(c, freshB32())).t).toBe("ok");
    await runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.deleteAlarm());
    expect(await c.request({ t: "mailbox.delete", inviteId: freshB32(), cap: CAP_A })).toMatchObject({ code: "mailbox_gone" });
    expect(await alarm()).not.toBeNull();
  });
});

describe("the clean-up alarm never fires again at once", () => {
  // Oracle: spec, "Cost bound" and goal a: at most 48 alarm runs a day; an alarm set to 'now' would run again at once. The code sets it at least 1 s after the real clock.
  // Contribution: kills the mutant `Date.now()` for `Date.now() + 1000` in alarm() (the floor). The floor is reachable only when now() is replaced, as the tests do.
  it("a run whose next expiry lies in the past of the real clock sets the next alarm at least 1000 ms ahead", async () => {
    await setClock(Date.now() - 10 * 86_400_000);
    const c = await connect();
    expect((await offer(c, freshB32())).t).toBe("ok");
    const before = Date.now();
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    const next = await alarm();
    expect(next).not.toBeNull();
    expect(next!).toBeGreaterThanOrEqual(before + 1000);
  });
});

describe("the mailbox counter never goes below 0", () => {
  // Oracle: spec, "Cap check": the counter counts stored mailboxes, so it is a number of rows and never negative. A drift (counter 0 with one row) can come from a failed run; the delete must not make it -1.
  // Contribution: defensive branch (Math.max(n, 0) in setMailboxCounter), reachable only after a drift that the test sets up in storage; kills the mutant that drops the clamp.
  it("a delete with the counter at 0 and one row leaves the counter at 0", async () => {
    const c = await connect();
    const id = freshB32();
    expect((await offer(c, id)).t).toBe("ok");
    await sql((s) => s.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'"));
    expect(await c.request({ t: "mailbox.delete", inviteId: id, cap: CAP_A })).toMatchObject({ t: "ok" });
    expect(await counter()).toBe(0);
  });
});

describe("cap check: an offer purges only when the counter has reached 2,000", () => {
  // Oracle: spec, "Cap check": "While the counter is below 2,000, an offer write checks the cap against the counter and scans no table. When the counter has reached 2,000, the offer write first deletes the expired mailboxes".
  // Contribution: kills the mutant `stored >= MAILBOX_MAX_LIVE - 1` (the purge trigger, OFF point 1,999). The counter is set to 1,999 in storage, next to one expired row.
  it("with the counter at 1,999 and one expired row, an offer deletes nothing and the counter becomes 2,000", async () => {
    const c = await connect();
    const expired = freshB32();
    expect((await offer(c, expired)).t).toBe("ok");
    await sql((s) => {
      s.exec("UPDATE mailbox SET expiry = ?", Date.now() - 1000);
      s.exec("UPDATE counters SET n = 1999 WHERE k = 'mailbox'");
    });
    expect((await offer(c, freshB32())).t).toBe("ok");
    expect(await rows()).toBe(2);
    expect(await counter()).toBe(2000);
  });
});

describe("rate_limited reply of a mailbox write (spec, 'Server to client', row error)", () => {
  // Oracle: spec, 'Server to client', row `error`: retryAfter is 60 seconds after a refusal by a `ratelimit` binding (RL_MAILBOX: 10 per 60 s per IP, criterion 17).
  // Contribution: kills the mutant `rate_limited, 1` in mailboxWrite.
  it("the 11th offer from one IP gets rate_limited with retryAfter 60", async () => {
    const c = await connect(freshIp());
    for (let i = 0; i < 10; i++) expect((await offer(c, freshB32())).t, `offer ${i}`).toBe("ok");
    expect(await offer(c, freshB32())).toMatchObject({ t: "error", code: "rate_limited", retryAfter: 60 });
  });
});

describe("two token buckets: the connection's bucket first (spec, 'Rate limits')", () => {
  // Oracle: spec, 'Rate limits': "A frame that counts takes a token from the connection's bucket first. If that bucket is empty, the frame is refused and the bucket per IP pseudonym is not touched."
  // Contribution: kills the mutant that charges the shared bucket first (Rendezvous.webSocketMessage, the order of the two take calls).
  // The 10 refused frames (not 20): more than 10 refusals within 10,000 ms close the connection (burst close), and then A could not be asked again.
  it("10 frames refused by the connection's own bucket leave the shared bucket untouched: a neighbour of the same IP still gets 20 frames", async () => {
    await setClock(Date.now());
    const ip = freshIp();
    const A = await connectUnclaimed(ip);
    const B = await connectUnclaimed(ip);
    const noop = () => ({ t: "unsubscribe", tokens: [freshB16()] });
    for (let i = 0; i < 20; i++) expect((await A.request(noop())).code, `A ${i}`).not.toBe("rate_limited");
    for (let i = 0; i < 10; i++) expect((await A.request(noop())).code, `A refused ${i}`).toBe("rate_limited");
    for (let i = 0; i < 20; i++) expect((await B.request(noop())).code, `B ${i}`).not.toBe("rate_limited");
    expect((await B.request(noop())).code).toBe("rate_limited");
  });
});

describe("RL_TURN counts per IP pseudonym, not per token (spec, criterion 16)", () => {
  // Oracle: spec, criterion 16: with a peer of another IP pseudonym on the token, the 5th turn from one IP within 60 s succeeds, the 6th gets rate_limited with retryAfter (60). The limit is per IP, so six different tokens do not help.
  // Contribution: kills the mutant `checkLimit(this.env.RL_TURN, m.token)` in Rendezvous.turn.
  it("six turn requests on six different tokens from one IP: the 6th gets rate_limited", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(JSON.stringify({ iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }] }), { status: 201 }),
    );
    const A = await connect(freshIp());
    const tokens = Array.from({ length: 6 }, () => freshB16());
    await A.request({ t: "subscribe", tokens });
    for (const t of tokens) {
      const peer = await connect();
      await peer.request({ t: "subscribe", tokens: [t] });
    }
    for (let i = 0; i < 5; i++) expect((await A.request({ t: "turn", token: tokens[i] })).t, `turn ${i}`).toBe("turn");
    expect(await A.request({ t: "turn", token: tokens[5] })).toMatchObject({ t: "error", code: "rate_limited", retryAfter: 60 });
  });
});

describe("the Durable Object stores nothing of a request but the pseudonym it is given (spec, 'Privacy constraints')", () => {
  // Oracle: spec, 'Privacy constraints': "No raw client IP is ever written to DO storage, an attachment, an alarm, a frame, an HTTP response or a log. The attachment may hold the pseudonym."
  // Contribution: kills the mutant that adds the CF-Connecting-IP header to the attachment in Rendezvous.fetch. The Worker strips that header; this test reaches the object directly (defence in depth).
  it("a request that carries CF-Connecting-IP leaves an attachment with exactly p, tokens, f, w and ts", async () => {
    const res = await stub().fetch("http://localhost/v2/ws", {
      headers: { Upgrade: "websocket", "X-Ip-Pseudonym": "pseudonym-for-this-test", "CF-Connecting-IP": "198.51.100.77" },
    });
    expect(res.status).toBe(101);
    const client = res.webSocket!;
    client.accept();
    try {
      const attachments = await runInDurableObject(stub(), (_i: Rendezvous, st) => st.getWebSockets().map((w) => w.deserializeAttachment()));
      const mine = attachments.find((a) => (a as { p?: string } | null)?.p === "pseudonym-for-this-test");
      // Spec "Connections", attachment: the pseudonym, the tokens and the time of the last frame (a number); no IP.
      // and the end of the connect delay `w` and the start of the traffic window `ts` (spec "Connect delay", "Connections"): numbers, no IP.
      expect(mine).toEqual({ p: "pseudonym-for-this-test", tokens: [], f: expect.any(Number), w: expect.any(Number), ts: expect.any(Number) });
      expect(JSON.stringify(attachments)).not.toContain("198.51.100.77");
    } finally {
      client.close(1000);
    }
  });
});

describe("the re-arm check on an upgrade runs once per 5 minutes (spec, criterion 39; 'Failure modes' row 'alarm lost')", () => {
  // Oracle: spec, criterion 39 and 'Cost bound': the re-arm check of a lost alarm runs at most once every 5 minutes (REARM interval 300,000 ms); a clock that went back checks again (comment of rearmOnTraffic, ADR 0005 'Requirements for P7').
  // Contribution: kills the mutants `since <= INTERVAL`, `since < INTERVAL - 1`, `since >= 0 &&` removed, and the unrecorded `lastRearmCheck` in Rendezvous.rearmOnTraffic (ON and OFF point of the interval, and the backwards clock).
  const lostAlarmAfterUpgradeAt = async (ms: number): Promise<number | null> => {
    await setClock(ms);
    await connectUnclaimed(freshIp());
    return alarm();
  };
  it("at +299,999 ms the check does not run; at +300,000 ms it runs; a clock that went back runs it", async () => {
    const t0 = Date.now() + 3_600_000; // far from the stamps of earlier tests, so that the first upgrade below runs the check and stamps t0
    await setClock(t0);
    const c = await connectUnclaimed(freshIp()); // first check: nothing stored yet
    const cc = await connect(freshIp());
    expect((await offer(cc, freshB32())).t).toBe("ok");
    void c;
    const lose = () => runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.deleteAlarm());
    // the check of the first upgrade stamped t0 (the stamp of `connect(freshIp())` just above is t0 too: same held clock)
    await lose();
    expect(await lostAlarmAfterUpgradeAt(t0 + 299_999), "OFF point: no check").toBeNull();
    expect(await lostAlarmAfterUpgradeAt(t0 + 300_000), "ON point: check").not.toBeNull();
    await lose();
    expect(await lostAlarmAfterUpgradeAt(t0 + 300_000 + 299_999), "stamp was set at the check: no check").toBeNull();
    await lose();
    expect(await lostAlarmAfterUpgradeAt(t0 + 1000), "clock went back: check").not.toBeNull();
  });
});

describe("a close without a status code (spec, 'Close codes'; RFC 6455 7.4.1)", () => {
  // Oracle: RFC 6455, section 7.4.1: 1005 must not be sent in a Close frame; the server answers a Close without code with 1000 (comment of webSocketClose).
  // Contribution: kills the mutant `ws.close(code)` for the 1005 mapping in webSocketClose.
  it("the client's close without a code is answered with 1000", async () => {
    const c = await connect();
    c.ws.close();
    expect((await c.waitClosed()).code).toBe(1000);
  });
});
