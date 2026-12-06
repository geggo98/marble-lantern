import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { MAILBOX_CLEANUP_SLACK_MS } from "../../src/limits";
import { blobOfSize, closeAll, connect, freshB32, rowsReadSince, setClock, startRowsRead, stub } from "../support/client";

const DAY = 86_400_000;

async function sql<T>(fn: (sql: SqlStorage) => T): Promise<T> {
  return runInDurableObject(stub(), (_i: Rendezvous, state) => fn(state.storage.sql));
}
const wipe = () =>
  runInDurableObject(stub(), async (_i: Rendezvous, state) => {
    await state.storage.deleteAlarm();
    const s = state.storage.sql;
    s.exec("DELETE FROM mailbox");
    s.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'"); // the counter holds the number of rows in `mailbox`
  });

beforeEach(async () => {
  await connect().then((c) => c.sync()); // makes sure the instance exists and its table is created
  await wipe();
});
afterEach(async () => {
  closeAll();
  await setClock(null);
  await wipe();
});

describe("criterion 9: mailbox capacity per invite ID (spec)", () => {
  it("4 puts succeed, the 5th gives mailbox_full; get returns the 4 in put order, also on a second get", async () => {
    const c = await connect();
    const inviteId = freshB32();
    const blobs = [1, 2, 3, 4].map((n) => blobOfSize(n, 0x30 + n));
    for (const [i, blob] of blobs.entries()) expect((await c.request({ t: "mailbox.put", inviteId, blob })).t, `put ${i + 1}`).toBe("ok");
    expect(await c.request({ t: "mailbox.put", inviteId, blob: blobOfSize(5) })).toMatchObject({ t: "error", code: "mailbox_full" });
    for (let round = 0; round < 2; round++) {
      expect(await c.request({ t: "mailbox.get", inviteId })).toMatchObject({ t: "mailbox", inviteId, blobs });
    }
  });
  it("another invite ID has its own 4", async () => {
    const c = await connect();
    const [a, b] = [freshB32(), freshB32()];
    for (let i = 0; i < 4; i++) await c.request({ t: "mailbox.put", inviteId: a, blob: blobOfSize(2) });
    expect((await c.request({ t: "mailbox.put", inviteId: b, blob: blobOfSize(2) })).t).toBe("ok");
  });
  it("whoever knows the invite ID reads: a second connection gets the blobs; an unknown ID gives an empty list", async () => {
    const [w, r] = [await connect(), await connect()];
    const inviteId = freshB32();
    await w.request({ t: "mailbox.put", inviteId, blob: blobOfSize(7) });
    expect((await r.request({ t: "mailbox.get", inviteId })).blobs).toEqual([blobOfSize(7)]);
    expect((await r.request({ t: "mailbox.get", inviteId: freshB32() })).blobs).toEqual([]);
  });
  it("a blob of 16,384 bytes is stored, 16,385 is too_large", async () => {
    const c = await connect();
    const inviteId = freshB32();
    expect((await c.request({ t: "mailbox.put", inviteId, blob: blobOfSize(16384) })).t).toBe("ok");
    expect(await c.request({ t: "mailbox.put", inviteId, blob: blobOfSize(16385) })).toMatchObject({ code: "too_large" });
  });
});

describe("criterion 10: expiry after 24 h (plan; spec: expired when now >= put + 86,400,000 ms)", () => {
  it("returns the blob 1 ms before the expiry, none at the expiry; the clean-up leaves no row", async () => {
    const c = await connect();
    const inviteId = freshB32();
    const t0 = Date.now();
    await setClock(t0);
    await c.request({ t: "mailbox.put", inviteId, blob: blobOfSize(9) });
    await setClock(t0 + DAY - 1);
    expect((await c.request({ t: "mailbox.get", inviteId })).blobs).toEqual([blobOfSize(9)]);
    await setClock(t0 + DAY);
    expect((await c.request({ t: "mailbox.get", inviteId })).blobs).toEqual([]);
    // not yet cleaned up: the row is still there, get just does not return it
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox WHERE invite_id = ?", inviteId).one().n)).toBe(1);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox WHERE invite_id = ?", inviteId).one().n)).toBe(0);
  });
  it("the alarm before the expiry keeps the row and schedules the next one", async () => {
    const c = await connect();
    const inviteId = freshB32();
    const t0 = Date.now();
    await setClock(t0);
    await c.request({ t: "mailbox.put", inviteId, blob: blobOfSize(9) });
    await setClock(t0 + DAY - 1);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(1);
    expect(await runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.getAlarm())).not.toBeNull();
  });
  it("expired blobs do not count against the 4 per invite ID", async () => {
    const c = await connect();
    const inviteId = freshB32();
    const t0 = Date.now();
    await setClock(t0);
    for (let i = 0; i < 4; i++) await c.request({ t: "mailbox.put", inviteId, blob: blobOfSize(2) });
    await setClock(t0 + DAY);
    expect((await c.request({ t: "mailbox.put", inviteId, blob: blobOfSize(3) })).t).toBe("ok");
    expect((await c.request({ t: "mailbox.get", inviteId })).blobs).toEqual([blobOfSize(3)]);
  });
  it("the storage holds invite ID, blob and expiry, and nothing else", async () => {
    const c = await connect();
    await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) });
    const cols = await sql((s) => [...s.exec("PRAGMA table_info(mailbox)")].map((r) => r.name as string));
    expect(cols.filter((n) => n !== "seq")).toEqual(["invite_id", "blob", "expiry"]);
    const tables = await sql((s) => [...s.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'")].map((r) => r.name));
    expect(tables.sort()).toEqual(["counters", "mailbox"]);
    // the counters hold numbers only: the mailbox row count and the TURN credentials of the UTC day
    const keys = await sql((s) => [...s.exec("SELECT k FROM counters")].map((r) => r.k as string));
    expect(keys.every((k) => k === "mailbox" || /^daily\/turn\/\d{4}-\d{2}-\d{2}$/.test(k))).toBe(true);
    expect(await runInDurableObject(stub(), async (_i: Rendezvous, st) => (await st.storage.list()).size)).toBe(0);
  });
});

describe("criterion 11: global cap of 10,000 unexpired blobs (spec)", () => {
  const fill = (n: number, expiry: number) =>
    sql((s) => {
      for (let i = 0; i < n; i++) s.exec("INSERT INTO mailbox (invite_id, blob, expiry) VALUES (?, 'AA', ?)", `fill-${i}`, expiry);
      s.exec("UPDATE counters SET n = n + ? WHERE k = 'mailbox'", n); // keep the row counter true
    });
  it("with 9,999 unexpired blobs a put succeeds; with 10,000 it gives mailbox_full", async () => {
    const c = await connect();
    await fill(9999, Date.now() + 3_600_000);
    expect((await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).t).toBe("ok");
    expect(await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).toMatchObject({ code: "mailbox_full" });
  });
  it("a blob at exactly its expiry does not count, one millisecond before it does", async () => {
    const c = await connect();
    const t0 = Date.now();
    await setClock(t0);
    await fill(10000, t0); // expiry == now: expired (spec: expired when now >= expiry)
    expect((await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).t).toBe("ok");
    await wipe();
    await fill(10000, t0 + 1); // one millisecond left: still counts
    expect(await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).toMatchObject({ code: "mailbox_full" });
  });
  it("expired blobs do not count", async () => {
    const c = await connect();
    await fill(10000, Date.now() - 1000);
    expect((await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).t).toBe("ok");
  });
});

describe("criterion 17: mailbox limit 10 per 60 s per IP (spec)", () => {
  it("the 10th put from one IP succeeds, the 11th gets rate_limited with retryAfter", async () => {
    const ip = "198.51.100.250";
    const a = await connect(ip);
    const b = await connect(ip); // a second connection of the same IP shares the limit
    await setClock(Date.now());
    for (let i = 1; i <= 10; i++) {
      const c = i % 2 ? a : b;
      expect((await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).t, `put ${i}`).toBe("ok");
    }
    expect(await a.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).toMatchObject({ t: "error", code: "rate_limited", retryAfter: 60 });
  });
  it("get is not limited by the mailbox limit", async () => {
    const c = await connect();
    await setClock(Date.now());
    for (let i = 0; i < 12; i++) expect((await c.request({ t: "mailbox.get", inviteId: freshB32() })).t).toBe("mailbox");
  });
});

// Findings "free-plan row reads" (two reviews). Spec: section "Invite mailbox", bullets on cost:
// a put reads a bounded number of rows however many blobs are stored; the clean-up alarm runs at
// most once per MAILBOX_CLEANUP_SLACK_MS window. The bound 100 is far below the 2,000 and 10,000
// rows that a table scan reads, and far above the few rows an indexed access reads.
// Contribution: no test bounded rows read before; these close that gap for put, refused put and alarm.
describe("mailbox cost: rows read stay bounded (spec, 'Invite mailbox': free plan reads 5 million rows per day)", () => {
  const BOUND = 100;
  const fillRows = (n: number, expiry: number) =>
    sql((s) => {
      for (let i = 0; i < n; i++) s.exec("INSERT INTO mailbox (invite_id, blob, expiry) VALUES (?, 'AA', ?)", `fill-${i}`, expiry + i);
      s.exec("UPDATE counters SET n = n + ? WHERE k = 'mailbox'", n);
    });

  it("a put with 2,000 unexpired rows stored reads fewer than 100 rows", async () => {
    const c = await connect();
    await fillRows(2000, Date.now() + 3_600_000);
    await startRowsRead();
    expect((await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).t).toBe("ok");
    const read = await rowsReadSince();
    expect(read).toBeGreaterThan(0); // the probe sees the cursors; a probe that sees nothing would pass every bound
    expect(read).toBeLessThan(BOUND);
  });
  it("a put refused by the global cap reads fewer than 100 rows", async () => {
    const c = await connect();
    await fillRows(10_000, Date.now() + 3_600_000);
    await startRowsRead();
    expect(await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).toMatchObject({ code: "mailbox_full" });
    expect(await rowsReadSince()).toBeLessThan(BOUND);
  });
  it("an alarm run with 2,000 unexpired rows reads fewer than 100 rows", async () => {
    const c = await connect();
    const t0 = Date.now();
    await setClock(t0);
    await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) }); // sets the alarm
    await fillRows(2000, t0 + 3_600_000);
    await startRowsRead();
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await rowsReadSince()).toBeLessThan(BOUND);
  });
  it("the row counter equals the number of rows after puts and after a clean-up", async () => {
    const c = await connect();
    const t0 = Date.now();
    await setClock(t0);
    for (let i = 0; i < 3; i++) await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) });
    const counter = () => sql((s) => s.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n);
    expect(await counter()).toBe(3);
    await setClock(t0 + DAY);
    await runDurableObjectAlarm(stub());
    expect(await counter()).toBe(0);
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(0);
  });
  it("a put at the cap purges expired rows first: 10,000 expired rows do not block it, and the counter is true afterwards", async () => {
    const c = await connect();
    await fillRows(10_000, Date.now() - 20_000); // fillRows adds the row index (< 10,000 ms): all expired
    expect((await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) })).t).toBe("ok");
    expect(await sql((s) => s.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n)).toBe(1);
  });
});

describe("mailbox cost: one alarm per clean-up window (spec, 'Invite mailbox': deleted at the latest 1 hour after expiry)", () => {
  it("5 puts one minute apart share one alarm; it is set at the first expiry plus the slack and never earlier", async () => {
    const c = await connect();
    const t0 = Date.now();
    const alarm = () => runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.getAlarm());
    const seen: (number | null)[] = [];
    for (let i = 0; i < 5; i++) {
      await setClock(t0 + i * 60_000);
      await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) });
      seen.push(await alarm());
    }
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toBe(t0 + DAY + MAILBOX_CLEANUP_SLACK_MS);
  });
  it("after a run the next alarm is the earliest remaining expiry plus the slack: rows that expire within the slack go together", async () => {
    const c = await connect();
    const t0 = Date.now();
    for (let i = 0; i < 3; i++) {
      await setClock(t0 + i * 60_000);
      await c.request({ t: "mailbox.put", inviteId: freshB32(), blob: blobOfSize(2) });
    }
    await setClock(t0 + DAY + 30_000); // only the first row has expired
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(2);
    const next = await runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.getAlarm());
    expect(next).toBe(t0 + 60_000 + DAY + MAILBOX_CLEANUP_SLACK_MS);
    await setClock(t0 + 60_000 + DAY + MAILBOX_CLEANUP_SLACK_MS);
    await runDurableObjectAlarm(stub());
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(0); // all three gone, 1 hour bound kept
  });
});
