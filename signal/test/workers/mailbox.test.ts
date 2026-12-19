// Invite mailbox: criteria 9, 10, 11, 17, 33, 34 and 35. Spec: docs/plans/2026-12-06-signal-worker.spec.md,
// section "Invite mailbox" (the table of checks, "Lifetime, one rule", "Capacity", "Cap check", "Cost bound"),
// ADR 0006, "Pairing over the mailbox". Every expected value comes from the spec or the ADR.
// Setup and inspection use the table names `mailbox` and `counters` (spec, "Left to the builder": the names are the builder's).
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { MAILBOX_CLEANUP_SLACK_MS } from "../../src/limits";
import {
  blobOfSize,
  CAP_A,
  CAP_B,
  CAP_WRONG,
  closeAll,
  connect,
  breakStorage,
  fillMailboxes,
  freshB16,
  freshB32,
  rowCountsSince,
  restoreStorage,
  setClock,
  startRowCounts,
  stub,
  VER_A,
  VER_B,
  VER_WRONG,
  type Client,
  type Frame,
} from "../support/client";

const H = 3_600_000;
const EXPIRY = 172_800_000; // 48 hours, spec: "Lifetime, one rule"
const MAX = 2000; // spec: "Capacity"

async function sql<T>(fn: (sql: SqlStorage) => T): Promise<T> {
  return runInDurableObject(stub(), (_i: Rendezvous, state) => fn(state.storage.sql));
}
const wipe = () =>
  runInDurableObject(stub(), async (_i: Rendezvous, state) => {
    await state.storage.deleteAlarm();
    const s = state.storage.sql;
    s.exec("DELETE FROM mailbox");
    s.exec("DELETE FROM owner_keys"); // owner decision 2026-12-19: a key left by an earlier test would rotate (or not) at this test's clock
    s.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'");
  });
const rowsOf = (inviteId: string) => sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox WHERE invite_id = ?", inviteId).one().n as number);
const counter = () => sql((s) => s.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n as number);
const rowCount = () => sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n as number);
const alarm = () => runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.getAlarm());

beforeEach(async () => {
  await connect().then((c) => c.sync()); // makes sure the instance exists and its tables are created
  await wipe();
});
afterEach(async () => {
  closeAll();
  await setClock(null);
  await wipe();
});

/**
 * One invite ID and a pool of connections. RL_MAILBOX allows 10 writes or deletes per minute per IP, so
 * the pool opens a new connection from a new IP after 8 of them.
 */
class Box {
  readonly inviteId = freshB32();
  private client: Client | undefined;
  private used = 0;
  async req(r: Record<string, unknown>): Promise<Frame> {
    if (!this.client || this.used >= 8) {
      this.client = await connect();
      this.used = 0;
    }
    this.used += 1;
    return this.client.request(r);
  }
  write(slot: string, blob: string, auth: { verifier: string } | { cap: string }) {
    return this.req({ t: "mailbox.write", inviteId: this.inviteId, slot, blob, ...auth });
  }
  offer = (blob = blobOfSize(10, 0x31), v = VER_A) => this.write("offer", blob, { verifier: v });
  answer = (blob = blobOfSize(11, 0x32), v = VER_B) => this.write("answer", blob, { verifier: v });
  confirm = (blob = blobOfSize(12, 0x33), cap = CAP_A) => this.write("confirm", blob, { cap });
  sasOkB = (blob = blobOfSize(13, 0x34), cap = CAP_B) => this.write("sasOkB", blob, { cap });
  sasOkA = (blob = blobOfSize(14, 0x35), cap = CAP_A) => this.write("sasOkA", blob, { cap });
  get = () => this.req({ t: "mailbox.get", inviteId: this.inviteId });
  del = (cap = CAP_A) => this.req({ t: "mailbox.delete", inviteId: this.inviteId, cap });
  async upTo(slot: "offer" | "answer" | "confirm" | "sasOkB" | "sasOkA"): Promise<void> {
    const steps = [this.offer, this.answer, this.confirm, this.sasOkB, this.sasOkA];
    for (const step of steps.slice(0, ["offer", "answer", "confirm", "sasOkB", "sasOkA"].indexOf(slot) + 1)) {
      const r = await step();
      if (r.t !== "ok") throw new Error(`setup failed: ${JSON.stringify(r)}`);
    }
  }
}
const code = (code: string) => expect.objectContaining({ t: "error", code });
const EMPTY = { offer: null, answer: null, confirm: null, sasOkB: null, sasOkA: null };

describe("criterion 9: five write-once slots (ADR 0006, 'Pairing over the mailbox')", () => {
  it("offer, answer, confirm, sasOkB and sasOkA succeed in this order; get returns each blob byte for byte, also a second time; no reply holds vA or vB", async () => {
    const box = new Box();
    const b = [blobOfSize(10, 0x31), blobOfSize(11, 0x32), blobOfSize(12, 0x33), blobOfSize(13, 0x34), blobOfSize(14, 0x35)];
    const replies: Frame[] = [];
    replies.push(await box.offer(b[0]), await box.answer(b[1]), await box.confirm(b[2]), await box.sasOkB(b[3]), await box.sasOkA(b[4]));
    for (const [i, r] of replies.entries()) expect(r.t, `write ${i + 1}`).toBe("ok");
    const expected = { offer: b[0], answer: b[1], confirm: b[2], sasOkB: b[3], sasOkA: b[4] };
    for (let round = 0; round < 2; round++) {
      const g = await box.get();
      expect(g, `get ${round + 1}`).toMatchObject({ t: "mailbox", inviteId: box.inviteId, slots: expected });
      replies.push(g);
    }
    const wire = JSON.stringify(replies);
    expect(wire).not.toContain(VER_A);
    expect(wire).not.toContain(VER_B);
  });

  it("a second write to each filled slot, with the same bytes or other bytes, and with the right verifier or capability, gives slot_taken; the slot keeps its first blob", async () => {
    const box = new Box();
    await box.upTo("sasOkA");
    const first = (await box.get()).slots;
    const other = blobOfSize(99, 0x7a);
    for (const [slot, auth] of [
      ["offer", { verifier: VER_A }],
      ["answer", { verifier: VER_B }],
      ["confirm", { cap: CAP_A }],
      ["sasOkB", { cap: CAP_B }],
      ["sasOkA", { cap: CAP_A }],
    ] as const) {
      expect(await box.write(slot, first[slot], auth), `${slot} same bytes`).toEqual(code("slot_taken"));
      expect(await box.write(slot, other, auth), `${slot} other bytes`).toEqual(code("slot_taken"));
    }
    expect((await box.get()).slots).toEqual(first);
  });

  it("an empty mailbox is an unknown mailbox: get on an invite ID without an offer gives mailbox_gone; another invite ID has its own slots", async () => {
    const [x, y] = [new Box(), new Box()];
    expect(await x.get()).toEqual(code("mailbox_gone"));
    await x.offer();
    await y.offer(blobOfSize(3, 0x41));
    expect((await x.get()).slots).toEqual({ ...EMPTY, offer: blobOfSize(10, 0x31) });
    expect((await y.get()).slots).toEqual({ ...EMPTY, offer: blobOfSize(3, 0x41) });
  });

  it("whoever knows the invite ID reads: a second connection gets the slots", async () => {
    const box = new Box();
    await box.offer();
    const reader = await connect();
    expect(await reader.request({ t: "mailbox.get", inviteId: box.inviteId })).toMatchObject({ t: "mailbox", slots: { offer: blobOfSize(10, 0x31) } });
  });

  it("a blob of 16,384 bytes is stored, 16,385 bytes are too_large and store nothing", async () => {
    const box = new Box();
    expect((await box.offer(blobOfSize(16385))).code).toBe("too_large");
    expect(await box.get()).toEqual(code("mailbox_gone"));
    expect((await box.offer(blobOfSize(16384))).t).toBe("ok");
    expect((await box.answer(blobOfSize(16385))).code).toBe("too_large");
    expect((await box.get()).slots.answer).toBeNull();
  });

  it("the storage holds the mailbox rows and the counters, no KV entry, and the counters hold numbers only", async () => {
    const box = new Box();
    await box.offer();
    const tables = await sql((s) => [...s.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'")].map((r) => r.name as string));
    // spec, "What the storage holds": the mailbox rows and a table of counters; the credential window is one more table of numbers (issue times), added 2026-12-09;
    // the keys of the owner tags are one more table (owner decision 2026-12-19: random keys that live only in the DO's storage)
    expect(tables.sort()).toEqual(["counters", "mailbox", "owner_keys", "turn_window"]);
    const window = await sql((s) => [...s.exec("SELECT issued FROM turn_window")].map((r) => r.issued as string));
    expect(window.every((v) => /^[0-9,]*$/.test(v))).toBe(true); // numbers only
    const keys = await sql((s) => [...s.exec("SELECT k FROM counters")].map((r) => r.k as string));
    expect(keys.every((k) => k === "mailbox" || /^daily\/turn\/\d{4}-\d{2}-\d{2}$/.test(k))).toBe(true);
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(1); // one row per mailbox
    expect(await runInDurableObject(stub(), async (_i: Rendezvous, st) => (await st.storage.list()).size)).toBe(0);
  });
});

describe("criterion 10: one lifetime of 48 hours from the offer (ADR 0006: 48 hours; 'Negative tests': readable at 48 h minus 1 ms, not at 48 h)", () => {
  const start = async () => {
    const t0 = Date.now();
    await setClock(t0);
    return t0;
  };

  it("1 ms before the expiry get returns both blobs and a confirm write succeeds; at the expiry get, every write except an offer, and a delete give mailbox_gone", async () => {
    const t0 = await start();
    const box = new Box();
    await box.offer();
    await setClock(t0 + H);
    await box.answer();
    await setClock(t0 + EXPIRY - 1);
    expect(await box.get()).toMatchObject({ t: "mailbox", slots: { offer: blobOfSize(10, 0x31), answer: blobOfSize(11, 0x32) } });
    expect((await box.confirm()).t).toBe("ok");
    await setClock(t0 + EXPIRY);
    expect(await box.get()).toEqual(code("mailbox_gone"));
    expect(await box.answer()).toEqual(code("mailbox_gone"));
    expect(await box.confirm()).toEqual(code("mailbox_gone"));
    expect(await box.sasOkB()).toEqual(code("mailbox_gone"));
    expect(await box.sasOkA()).toEqual(code("mailbox_gone"));
    expect(await box.del()).toEqual(code("mailbox_gone"));
  });

  it("the later writes do not move the expiry: an answer at 1 h and a confirm at 47 h do not keep the mailbox beyond 48 h from the offer", async () => {
    const t0 = await start();
    const box = new Box();
    await box.offer();
    await setClock(t0 + H);
    await box.answer();
    await setClock(t0 + 47 * H);
    expect((await box.confirm()).t).toBe("ok");
    await setClock(t0 + 48 * H);
    expect(await box.get()).toEqual(code("mailbox_gone"));
  });

  it("a refused request changes no expiry: a refused write at 47 h does not extend the mailbox", async () => {
    const t0 = await start();
    const box = new Box();
    await box.offer();
    await setClock(t0 + 47 * H);
    expect(await box.offer()).toEqual(code("slot_taken"));
    expect(await box.confirm(blobOfSize(2), CAP_WRONG)).toEqual(code("bad_capability"));
    await setClock(t0 + 48 * H);
    expect(await box.get()).toEqual(code("mailbox_gone"));
  });

  it("the row stays until the clean-up (it is deleted at the latest 1 hour after the expiry, the alarm runs 30 minutes after it); then the storage holds no row of the invite ID", async () => {
    const t0 = await start();
    const box = new Box();
    await box.offer();
    await setClock(t0 + EXPIRY);
    expect(await box.get()).toEqual(code("mailbox_gone"));
    expect(await rowsOf(box.inviteId)).toBe(1); // gone for every request, not yet deleted from storage
    expect(await alarm()).toBe(t0 + EXPIRY + MAILBOX_CLEANUP_SLACK_MS);
    expect(MAILBOX_CLEANUP_SLACK_MS).toBe(30 * 60_000);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await rowsOf(box.inviteId)).toBe(0);
    expect(await counter()).toBe(0);
  });

  it("an offer under the same invite ID then creates a new mailbox, with the old answer gone and a new lifetime", async () => {
    const t0 = await start();
    const box = new Box();
    await box.offer();
    await box.answer();
    await setClock(t0 + EXPIRY);
    await runDurableObjectAlarm(stub());
    expect((await box.offer(blobOfSize(5, 0x61))).t).toBe("ok");
    expect((await box.get()).slots).toEqual({ ...EMPTY, offer: blobOfSize(5, 0x61) });
    await setClock(t0 + EXPIRY + EXPIRY - 1); // the new mailbox lives 48 h from the new offer
    expect((await box.get()).t).toBe("mailbox");
    await setClock(t0 + 2 * EXPIRY);
    expect(await box.get()).toEqual(code("mailbox_gone"));
  });

  it("an offer after the expiry, before the clean-up, creates a new mailbox, too: one row, the counter unchanged", async () => {
    const t0 = await start();
    const box = new Box();
    await box.offer();
    await box.answer();
    await setClock(t0 + EXPIRY);
    expect((await box.offer(blobOfSize(5, 0x62))).t).toBe("ok");
    expect(await rowsOf(box.inviteId)).toBe(1);
    expect(await counter()).toBe(1);
    expect((await box.get()).slots).toEqual({ ...EMPTY, offer: blobOfSize(5, 0x62) });
    expect(await box.answer()).toMatchObject({ t: "ok" }); // the answer slot of the new mailbox is empty
  });

  it("the alarm before the expiry keeps the row and schedules the next one", async () => {
    const t0 = await start();
    const box = new Box();
    await box.offer();
    await setClock(t0 + EXPIRY - 1);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await rowCount()).toBe(1);
    expect(await alarm()).not.toBeNull();
  });
});

describe("clean-up alarm survives storage failures (G-4)", () => {
  const start = async () => {
    const t0 = Date.now();
    await setClock(t0);
    return t0;
  };

  // G-4; expected value from spec "Lifetime, one rule" (deleted at the latest 1 hour after expiry) and the Cloudflare alarms contract (catch exceptions in alarm(), set a new alarm); contributes to branch coverage of the catch in alarm().
  it("an alarm run that fails on storage does not throw and re-arms, so the next run deletes the expired row", async () => {
    const t0 = await start();
    const box = new Box();
    await box.offer();
    await setClock(t0 + EXPIRY + MAILBOX_CLEANUP_SLACK_MS + 1);
    await breakStorage();
    try {
      await expect(runDurableObjectAlarm(stub())).resolves.toBe(true);
    } finally {
      await restoreStorage();
    }
    const next = await alarm();
    expect(next, "alarm after the failed run").not.toBeNull();
    expect((next as number) - Date.now(), "retry within the 30 minute slack").toBeLessThanOrEqual(MAILBOX_CLEANUP_SLACK_MS);
    expect(await rowsOf(box.inviteId)).toBe(1);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await rowsOf(box.inviteId)).toBe(0);
  });

  // G2-5; expected value from spec "Lifetime, one rule" (deleted at the latest 1 hour after expiry) and "Failure modes" (a storage call throws) and the Cloudflare alarms contract (no re-run after 6 failed retries until the next setAlarm); contributes to the re-arm of the clean-up alarm on a later request.
  it("when the retry setAlarm fails too and the platform gave up, the next request re-arms the clean-up, which then deletes the expired row", async () => {
    const t0 = await start();
    const box = new Box();
    await box.offer();
    await setClock(t0 + EXPIRY + MAILBOX_CLEANUP_SLACK_MS + 1);
    await runInDurableObject(stub(), async (instance: Rendezvous, state) => {
      const sql = state.storage.sql as unknown as { exec: (...a: unknown[]) => unknown };
      const storage = state.storage as unknown as { setAlarm: (t: number) => Promise<void> };
      const origExec = sql.exec;
      const origSet = storage.setAlarm;
      sql.exec = () => { throw new Error("storage down"); };
      storage.setAlarm = () => { throw new Error("alarm down"); };
      try {
        await state.storage.deleteAlarm();
        for (let i = 0; i < 7; i++) await instance.alarm().catch(() => undefined); // first run plus the platform's 6 retries
      } finally {
        sql.exec = origExec;
        storage.setAlarm = origSet;
      }
    });
    expect(await rowsOf(box.inviteId)).toBe(1);
    expect(await box.get()).toEqual(code("mailbox_gone"));
    const next = await alarm();
    expect(next, "alarm after the next request").not.toBeNull();
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await rowsOf(box.inviteId)).toBe(0);
  });

  // G3-3; expected value from spec "Lifetime, one rule" (deleted at the latest 1 hour after expiry, i.e. at most 49 hours after the offer) and "Security goals" (b) (every function recovers by itself) and the Cloudflare alarms contract (no re-run after 6 failed retries until the next setAlarm); contributes to the re-arm of the clean-up alarm by traffic that is not a mailbox request.
  it("after the alarm and its 6 retries failed, a connection without any mailbox request re-arms the clean-up, which deletes the expired row", async () => {
    const t0 = await start();
    const box = new Box();
    await box.offer();
    await setClock(t0 + EXPIRY + MAILBOX_CLEANUP_SLACK_MS + 1);
    await runInDurableObject(stub(), async (instance: Rendezvous, state) => {
      const sql = state.storage.sql as unknown as { exec: (...a: unknown[]) => unknown };
      const storage = state.storage as unknown as { setAlarm: (t: number) => Promise<void> };
      const origExec = sql.exec;
      const origSet = storage.setAlarm;
      sql.exec = () => { throw new Error("storage down"); };
      storage.setAlarm = () => { throw new Error("alarm down"); };
      try {
        await state.storage.deleteAlarm();
        for (let i = 0; i < 7; i++) await instance.alarm().catch(() => undefined);
      } finally {
        sql.exec = origExec;
        storage.setAlarm = origSet;
      }
    });
    await setClock(t0 + EXPIRY + H + 1);
    const c = await connect();
    await c.request({ t: "subscribe", tokens: [freshB16()] });
    expect(await alarm(), "alarm after plain traffic").not.toBeNull();
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await rowsOf(box.inviteId)).toBe(0);
  });

  // G-4; expected value from spec "Lifetime, one rule" (at the latest 1 hour after expiry; the alarm is the earliest stored expiry plus the slack); contributes to the branch "no alarm, older row stored" of ensureCleanupAlarm.
  it("an offer with no alarm set arms it for the earliest stored expiry, not for its own", async () => {
    const t0 = await start();
    await new Box().offer();
    await runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.deleteAlarm());
    await setClock(t0 + 60 * H);
    await new Box().offer();
    expect(await alarm()).toBe(t0 + EXPIRY + MAILBOX_CLEANUP_SLACK_MS);
  });
});

describe("criterion 11: at most 2,000 live mailboxes (spec, 'Capacity' and 'Cap check')", () => {
  it("with 1,999 stored an offer succeeds, with 2,000 an offer under a new invite ID gives mailbox_full while an answer write into a stored mailbox succeeds; after a delete an offer succeeds", async () => {
    await setClock(Date.now());
    const ids = await fillMailboxes(MAX - 1);
    expect(await counter()).toBe(MAX - 1);
    const box = new Box();
    expect((await box.offer()).t).toBe("ok"); // the 2,000th
    expect(await new Box().offer()).toEqual(code("mailbox_full"));
    const c = await connect();
    expect((await c.request({ t: "mailbox.write", inviteId: ids[0], slot: "answer", blob: blobOfSize(2), verifier: VER_B })).t).toBe("ok");
    expect((await box.del()).t).toBe("ok");
    expect((await new Box().offer()).t).toBe("ok");
    expect(await new Box().offer()).toEqual(code("mailbox_full"));
  }, 60000);

  it("the cap counts live mailboxes: at the instant of the expiry 2,000 stored mailboxes no longer count, 1 ms before they do", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await fillMailboxes(MAX); // all expire at t0 + 48 h
    await setClock(t0 + EXPIRY - 1);
    expect(await new Box().offer()).toEqual(code("mailbox_full"));
    await setClock(t0 + EXPIRY);
    expect((await new Box().offer()).t).toBe("ok");
    expect(await counter()).toBe(1); // the expired mailboxes are deleted and the counter is true
    expect(await rowCount()).toBe(1);
  }, 60000);

  it("a mailbox that is still live at the cap stays: 1,999 expired and 1 live leave room, and the live one is kept", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await fillMailboxes(MAX - 1); // expire at t0 + 48 h
    await setClock(t0 + 1);
    const live = new Box();
    await live.offer(); // the 2,000th, expires at t0 + 1 + 48 h
    await setClock(t0 + EXPIRY);
    expect((await new Box().offer()).t).toBe("ok"); // 1,999 expired are purged, 1 live remains
    expect(await counter()).toBe(2);
    // the upgrade of the new connection closed the idle connection of `live` (spec "Connections", idle timeout, 48 h without a frame): read through a new one
    const reader = await connect();
    expect((await reader.request({ t: "mailbox.get", inviteId: live.inviteId })).t).toBe("mailbox");
  }, 60000);
});

describe("criterion 17: mailbox limit 10 per 60 s per IP (spec, 'Rate limits')", () => {
  const ip = (n: number) => `198.51.100.${n}`;
  it("10 offers from one IP, over two connections, succeed; the 11th request, a delete with the right capability, gets rate_limited with retryAfter 60", async () => {
    const [a, b] = [await connect(ip(250)), await connect(ip(250))];
    const owned = new Box();
    for (let i = 1; i <= 10; i++) {
      const c = i % 2 ? a : b;
      const r = await c.request({ t: "mailbox.write", inviteId: i === 1 ? owned.inviteId : freshB32(), slot: "offer", blob: blobOfSize(2), verifier: VER_A });
      expect(r.t, `offer ${i}`).toBe("ok");
    }
    expect(await a.request({ t: "mailbox.delete", inviteId: owned.inviteId, cap: CAP_A })).toMatchObject({ t: "error", code: "rate_limited", retryAfter: 60 });
    expect((await owned.get()).t).toBe("mailbox"); // the refused delete did nothing
  });
  it("a write that the mailbox rules refuse counts: 10 refused writes, then the 11th gets rate_limited", async () => {
    const owner = new Box();
    await owner.offer();
    const c = await connect(ip(251));
    for (let i = 1; i <= 10; i++) {
      expect(await c.request({ t: "mailbox.write", inviteId: owner.inviteId, slot: "confirm", blob: blobOfSize(2), cap: CAP_WRONG }), `refused ${i}`).toEqual(code("bad_capability"));
    }
    expect(await c.request({ t: "mailbox.write", inviteId: owner.inviteId, slot: "confirm", blob: blobOfSize(2), cap: CAP_WRONG })).toEqual(code("rate_limited"));
  });
  it("requests that fail the field formats do not count; get is not limited", async () => {
    const c = await connect(ip(252));
    for (let i = 0; i < 6; i++) expect(await c.request({ t: "mailbox.write", inviteId: "x", slot: "offer", blob: "AA", verifier: VER_A })).toEqual(code("bad_request"));
    for (let i = 0; i < 12; i++) expect((await c.request({ t: "mailbox.get", inviteId: freshB32() })).code).toBe("mailbox_gone");
    // the 6 bad_request frames and 12 gets used the frames of the first connection: the offers go over a second connection of the IP
    const d = await connect(ip(252));
    for (let i = 1; i <= 10; i++) expect((await d.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A })).t, `offer ${i}`).toBe("ok");
  });
  it("another IP has its own budget", async () => {
    const [a, b] = [await connect(ip(253)), await connect(ip(254))];
    for (let i = 1; i <= 10; i++) await a.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A });
    expect((await b.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A })).t).toBe("ok");
  });
});

// Criterion 33. Spec, "Cost bound": each mailbox request reads at most 5 rows and writes at most 5 rows (the sums of
// `rowsRead` and `rowsWritten` over the cursors of ctx.storage.sql.exec), whatever the number of stored mailboxes.
describe("criterion 33: cost bound of 5 rows read and 5 rows written per request (spec, 'Cost bound')", () => {
  const BOUND = 5;
  const measure = async (label: string, run: () => Promise<Frame>, expected: string) => {
    await startRowCounts();
    const r = await run();
    const n = await rowCountsSince();
    expect(r.t === "error" ? r.code : r.t, `${label}: reply`).toBe(expected);
    expect(n.calls, `${label}: the probe saw SQL cursors`).toBeGreaterThan(0);
    expect(n.read, `${label}: rows read`).toBeLessThanOrEqual(BOUND);
    expect(n.written, `${label}: rows written`).toBeLessThanOrEqual(BOUND);
    return n;
  };

  it("with 1,999 stored mailboxes: an offer, every other slot, every refused write, a get and a delete", async () => {
    await setClock(Date.now());
    await fillMailboxes(MAX - 1);
    const box = new Box();
    await measure("offer at 1,999", () => box.offer(), "ok");
    await measure("offer refused by slot_taken", () => box.offer(), "slot_taken");
    await measure("confirm out_of_order", () => box.confirm(), "out_of_order");
    await measure("sasOkB: bad_capability without vB", () => box.sasOkB(), "bad_capability");
    await measure("answer", () => box.answer(), "ok");
    await measure("answer again: slot_taken", () => box.answer(), "slot_taken");
    await measure("confirm with a wrong capability", () => box.confirm(undefined, CAP_WRONG), "bad_capability");
    await measure("sasOkB out_of_order", () => box.sasOkB(), "out_of_order");
    await measure("confirm", () => box.confirm(), "ok");
    await measure("confirm again: slot_taken", () => box.confirm(), "slot_taken");
    await measure("sasOkA out_of_order", () => box.sasOkA(), "out_of_order");
    await measure("sasOkB", () => box.sasOkB(), "ok");
    await measure("sasOkB again: slot_taken", () => box.sasOkB(), "slot_taken");
    await measure("sasOkA with capB: bad_capability", () => box.sasOkA(undefined, CAP_B), "bad_capability");
    await measure("sasOkA", () => box.sasOkA(), "ok");
    await measure("sasOkA again: slot_taken", () => box.sasOkA(), "slot_taken");
    await measure("get", () => box.get(), "mailbox");
    await measure("delete with a wrong capability", () => box.del(CAP_WRONG), "bad_capability");
    await measure("delete", () => box.del(), "ok");
    await measure("write after the delete: mailbox_gone", () => box.confirm(), "mailbox_gone");
    await measure("get after the delete: mailbox_gone", () => box.get(), "mailbox_gone");
    await measure("delete after the delete: mailbox_gone", () => box.del(), "mailbox_gone");
    expect(await counter()).toBe(MAX - 1);
    expect(await rowCount()).toBe(MAX - 1);
  }, 90000);

  it("with 2,000 live mailboxes and none expired: an offer refused by the cap, an answer write and an alarm run", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const ids = await fillMailboxes(MAX);
    await measure("offer refused by the cap", () => new Box().offer(), "mailbox_full");
    const c = await connect();
    await measure("answer into a stored mailbox", () => c.request({ t: "mailbox.write", inviteId: ids[0], slot: "answer", blob: blobOfSize(2), verifier: VER_B }), "ok");
    await startRowCounts();
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    const n = await rowCountsSince();
    expect(n.calls).toBeGreaterThan(0);
    expect(n.read, "alarm: rows read").toBeLessThanOrEqual(BOUND);
    expect(n.written, "alarm: rows written").toBeLessThanOrEqual(BOUND);
    expect(await counter()).toBe(MAX);
  }, 90000);

  it("an offer at the cap that has to delete expired mailboxes reads each expired row once and nothing else of the table", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await fillMailboxes(MAX);
    await setClock(t0 + EXPIRY);
    await startRowCounts();
    expect((await new Box().offer()).t).toBe("ok");
    const n = await rowCountsSince();
    // spec: "reads each expired row once"; the bound is one read per expired row plus a few for the counter and the new row,
    // plus 1 for the count of the sender's live mailboxes (the cap per IP pseudonym; the sender has none live here; review finding)
    // plus 1 for the one row of the owner keys (owner decision 2026-12-19)
    expect(n.read).toBeLessThanOrEqual(MAX + BOUND + 1 + 1);
    expect(await counter()).toBe(1);
  }, 90000);

  it("the counter equals the number of stored mailboxes after offers, deletes and the clean-up", async () => {
    const t0 = Date.now();
    await setClock(t0);
    const boxes = [new Box(), new Box(), new Box()];
    for (const b of boxes) await b.offer();
    expect(await counter()).toBe(3);
    expect(await rowCount()).toBe(3);
    await boxes[0]!.del();
    expect(await counter()).toBe(2);
    expect(await rowCount()).toBe(2);
    await setClock(t0 + EXPIRY);
    await runDurableObjectAlarm(stub());
    expect(await counter()).toBe(0);
    expect(await rowCount()).toBe(0);
  });

  it("5 offers a minute apart share one alarm, set at the first expiry plus 30 minutes; after a run the alarm is the earliest remaining expiry plus 30 minutes", async () => {
    const t0 = Date.now();
    const seen: (number | null)[] = [];
    for (let i = 0; i < 5; i++) {
      await setClock(t0 + i * 60_000);
      await new Box().offer();
      seen.push(await alarm());
    }
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toBe(t0 + EXPIRY + 30 * 60_000);
    // the first mailbox expired, the second expires 1 minute later
    await setClock(t0 + EXPIRY + 30_000);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await rowCount()).toBe(4);
    expect(await alarm()).toBe(t0 + 60_000 + EXPIRY + 30 * 60_000);
    // at the alarm time all five are past their expiry and the run deletes them together (the 1-hour bound holds)
    await setClock(t0 + 60_000 + EXPIRY + 30 * 60_000);
    await runDurableObjectAlarm(stub());
    expect(await rowCount()).toBe(0);
  });
});

describe("criterion 34: capabilities and order (ADR 0006, 'Pairing over the mailbox' and 'Negative tests', item 'Mailbox server (P3)'; spec, table of checks)", () => {
  const unchanged = async (box: Box, before: Frame) => expect((await box.get()).slots, "slots after the refusal").toEqual(before.slots);

  it("a confirm write that carries verifier instead of cap gives bad_request", async () => {
    const box = new Box();
    await box.upTo("answer");
    const before = await box.get();
    expect(await box.req({ t: "mailbox.write", inviteId: box.inviteId, slot: "confirm", blob: blobOfSize(2), verifier: VER_A })).toEqual(code("bad_request"));
    await unchanged(box, before);
  });

  it("a confirm write with a wrong capability gives bad_capability, also when the confirm slot is filled; the verifier is no capability", async () => {
    const box = new Box();
    await box.upTo("answer");
    let before = await box.get();
    expect(await box.confirm(undefined, CAP_WRONG)).toEqual(code("bad_capability"));
    expect(await box.confirm(undefined, VER_A)).toEqual(code("bad_capability")); // SHA-256(VER_A) is not vA
    expect(await box.confirm(undefined, CAP_B)).toEqual(code("bad_capability")); // capB is not capA
    await unchanged(box, before);
    await box.confirm();
    before = await box.get();
    expect(await box.confirm(undefined, CAP_WRONG)).toEqual(code("bad_capability")); // the capability check comes before the slot check
    await unchanged(box, before);
  });

  it("confirm: a wrong capability is checked before the order, the right capability and no answer gives out_of_order", async () => {
    const box = new Box();
    await box.offer();
    expect(await box.confirm()).toEqual(code("out_of_order"));
    expect(await box.confirm(undefined, CAP_WRONG)).toEqual(code("bad_capability"));
    expect((await box.get()).slots).toEqual({ ...EMPTY, offer: blobOfSize(10, 0x31) });
  });

  it("an answer write under an invite ID without a mailbox gives mailbox_gone; so does every later slot", async () => {
    const box = new Box();
    expect(await box.answer()).toEqual(code("mailbox_gone"));
    expect(await box.confirm()).toEqual(code("mailbox_gone"));
    expect(await box.sasOkB()).toEqual(code("mailbox_gone"));
    expect(await box.sasOkA()).toEqual(code("mailbox_gone"));
    expect(await box.get()).toEqual(code("mailbox_gone"));
  });

  it("sasOkB before the confirmation gives out_of_order, and with capA bad_capability", async () => {
    const box = new Box();
    await box.upTo("answer");
    const before = await box.get();
    expect(await box.sasOkB()).toEqual(code("out_of_order"));
    expect(await box.sasOkB(undefined, CAP_A)).toEqual(code("bad_capability"));
    await unchanged(box, before);
  });

  it("sasOkB with capB and no answer, so no vB stored, gives bad_capability", async () => {
    const box = new Box();
    await box.offer();
    expect(await box.sasOkB()).toEqual(code("bad_capability"));
  });

  it("sasOkA before sasOkB gives out_of_order, and with capB bad_capability", async () => {
    const box = new Box();
    await box.upTo("confirm");
    const before = await box.get();
    expect(await box.sasOkA()).toEqual(code("out_of_order"));
    expect(await box.sasOkA(undefined, CAP_B)).toEqual(code("bad_capability"));
    await unchanged(box, before);
  });

  it("another verifier on a filled offer or answer slot gives slot_taken, and the first answer verifier stays (vB decides sasOkB)", async () => {
    const box = new Box();
    await box.upTo("answer");
    expect(await box.offer(undefined, VER_WRONG)).toEqual(code("slot_taken"));
    expect(await box.answer(undefined, VER_WRONG)).toEqual(code("slot_taken")); // a second verifier does not replace vB
    await box.confirm();
    expect((await box.sasOkB(undefined, CAP_WRONG)).code).toBe("bad_capability");
    expect((await box.sasOkB()).t).toBe("ok");
  });

  it("whoever knows the invite ID can answer first, but cannot confirm or delete without a matching capability", async () => {
    const box = new Box();
    await box.offer();
    // The leaked-invite holder answers before the invitee, with the verifier of a capability of its own (CAP_WRONG).
    expect((await box.answer(undefined, VER_WRONG)).t).toBe("ok");
    expect(await box.confirm(undefined, CAP_WRONG)).toEqual(code("bad_capability")); // confirm needs capA
    expect(await box.confirm(undefined, CAP_B)).toEqual(code("bad_capability"));
    expect(await box.del(CAP_B)).toEqual(code("bad_capability")); // the invitee's real capB matches neither verifier now
    expect((await box.get()).t).toBe("mailbox");
    // ... and ADR 0006's inviter still holds capA: the inviter can delete and so end the pairing
    expect((await box.del(CAP_A)).t).toBe("ok");
  });
});

describe("criterion 35: delete (ADR 0006, 'Pairing over the mailbox'; spec, table of checks)", () => {
  it("a delete with capA before the answer succeeds; after it get, every write except an offer and a second delete give mailbox_gone, no row of the invite ID is left and the counter is 1 lower", async () => {
    const keep = new Box();
    await keep.offer(); // another mailbox, so that the counter is 2 before the delete
    const box = new Box();
    await box.offer();
    expect(await counter()).toBe(2);
    expect((await box.del(CAP_A)).t).toBe("ok");
    expect(await box.get()).toEqual(code("mailbox_gone"));
    expect(await box.answer()).toEqual(code("mailbox_gone"));
    expect(await box.confirm()).toEqual(code("mailbox_gone"));
    expect(await box.sasOkB()).toEqual(code("mailbox_gone"));
    expect(await box.sasOkA()).toEqual(code("mailbox_gone"));
    expect(await box.del(CAP_A)).toEqual(code("mailbox_gone"));
    expect(await rowsOf(box.inviteId)).toBe(0);
    expect(await counter()).toBe(1);
    expect((await keep.get()).t).toBe("mailbox"); // the other mailbox is untouched
  });

  it("in a second mailbox, after the answer, a delete with capB gives bad_capability and changes nothing; a delete with capA then succeeds", async () => {
    // Oracle: spec, table of checks, row `mailbox.delete`: "SHA-256(cap) != vA: bad_capability, also when SHA-256(cap) equals the stored vB"; owner's decision of 2026-12-08, D2 (ADR 0006: a holder of a leaked invite link cannot delete).
    // Contribution: the `presented !== va` branch of mailboxDelete without the vB alternative (kills the mutant that also accepts vB).
    const box = new Box();
    await box.upTo("answer");
    const before = await box.get();
    expect(await box.del(CAP_B)).toEqual(code("bad_capability"));
    expect((await box.get()).slots).toEqual(before.slots);
    expect(await rowsOf(box.inviteId)).toBe(1);
    expect((await box.del(CAP_A)).t).toBe("ok");
    expect(await box.get()).toEqual(code("mailbox_gone"));
    expect(await rowsOf(box.inviteId)).toBe(0);
  });

  it("a holder of a leaked invite link that answered first with a verifier of its own cannot delete with the capability of that verifier; only capA deletes", async () => {
    // Oracle: spec "Invite mailbox", Rationale: "A delete with capB would therefore let such a holder delete the mailbox; only capA deletes."
    const box = new Box();
    await box.offer();
    expect((await box.answer(undefined, VER_WRONG)).t).toBe("ok");
    expect(await box.del(CAP_WRONG)).toEqual(code("bad_capability"));
    expect(await rowsOf(box.inviteId)).toBe(1);
    expect((await box.del(CAP_A)).t).toBe("ok");
  });

  it("a delete with a wrong capability gives bad_capability and changes nothing; capB before the answer has no verifier to match; the verifier is no capability", async () => {
    const box = new Box();
    await box.offer();
    const before = await box.get();
    expect(await box.del(CAP_WRONG)).toEqual(code("bad_capability"));
    expect(await box.del(CAP_B)).toEqual(code("bad_capability")); // no vB stored yet
    expect(await box.del(VER_A)).toEqual(code("bad_capability"));
    expect((await box.get()).slots).toEqual(before.slots);
    expect(await rowsOf(box.inviteId)).toBe(1);
    expect(await counter()).toBe(1);
  });

  it("after a delete an offer under the same invite ID creates a new mailbox", async () => {
    const box = new Box();
    await box.upTo("answer");
    await box.del();
    expect((await box.offer(blobOfSize(4, 0x71))).t).toBe("ok");
    expect((await box.get()).slots).toEqual({ ...EMPTY, offer: blobOfSize(4, 0x71) });
  });
});

describe("the mailbox counter and the rows stay together when the counter update fails (G-5)", () => {
  /** Makes only `UPDATE counters SET n = ? WHERE k = 'mailbox'` throw: a storage failure between the row statement and the counter update. */
  const breakCounterUpdate = () =>
    runInDurableObject(stub(), (instance: Rendezvous, state) => {
      const sql = state.storage.sql as unknown as { exec: (q: string, ...a: unknown[]) => unknown };
      const original = sql.exec;
      sql.exec = function (this: unknown, q: string, ...a: unknown[]) {
        if (q.includes("UPDATE counters SET n = ? WHERE k = 'mailbox'")) throw new Error("storage down");
        return original.call(this, q, ...a);
      };
      (instance as unknown as { unbreak: () => void }).unbreak = () => { sql.exec = original; };
    });

  // G-5; expected value from spec "Cap check" (the counter is never below the live mailboxes, the cap applies to live ones) and "Security goals (b) Bound"; contributes to the transaction around DELETE and counter update in purgeExpired.
  it("an alarm run whose counter update throws leaves rows and counter together, so after the retry new offers succeed", async () => {
    const t0 = Date.now();
    await setClock(t0);
    await fillMailboxes(MAX);
    await setClock(t0 + EXPIRY + 30 * 60_000);
    await breakCounterUpdate();
    try {
      await expect(runDurableObjectAlarm(stub())).resolves.toBe(true);
    } finally {
      await restoreStorage();
    }
    expect(await counter(), "counter equals the stored rows after the failed run").toBe(await rowCount());
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await rowCount()).toBe(0);
    expect(await counter()).toBe(0);
    await setClock(t0 + EXPIRY + H);
    expect((await new Box().offer()).t, "an offer after the flood has expired").toBe("ok");
  }, 90000);

  // G-5; expected value from spec "Failure modes", row "A storage call throws" (server_error) and "Cap check" (the counter counts the stored mailboxes); contributes to the transaction around INSERT and counter update in applyWrite.
  it("an offer whose counter update throws gives server_error and stores nothing: rows and counter agree", async () => {
    await setClock(Date.now());
    const box = new Box();
    await breakCounterUpdate();
    let reply: Frame;
    try {
      reply = await box.offer();
    } finally {
      await restoreStorage();
    }
    expect(reply).toEqual(code("server_error"));
    expect(await rowCount()).toBe(0);
    expect(await counter()).toBe(0);
    expect(await box.get()).toEqual(code("mailbox_gone"));
  });

  // G-5; expected value from spec "Cap check" (an accepted delete lowers the counter by 1) and "Failure modes" (server_error for a failed storage call); contributes to the transaction around DELETE and counter update in mailboxDelete.
  it("a delete whose counter update throws gives server_error and removes nothing: rows and counter agree", async () => {
    await setClock(Date.now());
    const [a, b] = [new Box(), new Box()];
    await a.offer();
    await b.offer();
    await breakCounterUpdate();
    let replies: Frame[];
    try {
      replies = [await a.del(), await b.del()];
    } finally {
      await restoreStorage();
    }
    expect(replies).toEqual([code("server_error"), code("server_error")]);
    expect(await rowCount()).toBe(2);
    expect(await counter()).toBe(2);
    expect((await a.get()).t).toBe("mailbox");
  });
});

describe("a full mailbox stays within the stored-data bound (G-7)", () => {
  // G-7; expected value from spec "Capacity" (5 x 16,384 bytes of blobs plus 64 bytes of verifiers per mailbox) and "Security goals" (a), row "Stored data"; contributes to the storage format of the slots and verifiers in applyWrite.
  it("five maximum blobs and two verifiers take 5 x 16,384 + 64 bytes in the row, and mailbox.get still returns the blobs as base64url", async () => {
    await setClock(Date.now());
    const box = new Box();
    const blob = blobOfSize(16_384);
    const writes: Record<string, unknown>[] = [
      { slot: "offer", verifier: VER_A },
      { slot: "answer", verifier: VER_B },
      { slot: "confirm", cap: CAP_A },
      { slot: "sasOkB", cap: CAP_B },
      { slot: "sasOkA", cap: CAP_A },
    ];
    for (const w of writes) expect((await box.req({ t: "mailbox.write", inviteId: box.inviteId, blob, ...w })).t).toBe("ok");
    const stored = await sql(
      (s) =>
        s.exec(
          `SELECT length(CAST(offer AS BLOB)) + length(CAST(answer AS BLOB)) + length(CAST(confirm AS BLOB)) + length(CAST(sas_ok_b AS BLOB)) + length(CAST(sas_ok_a AS BLOB)) + length(CAST(va AS BLOB)) + length(CAST(vb AS BLOB)) AS n FROM mailbox`,
        ).one().n as number,
    );
    expect(stored).toBe(5 * 16_384 + 64);
    expect(await box.get()).toMatchObject({ t: "mailbox", slots: { offer: blob, answer: blob, confirm: blob, sasOkB: blob, sasOkA: blob } });
  });
});
