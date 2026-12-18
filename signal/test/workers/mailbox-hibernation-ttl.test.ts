// Owner answer of 2026-12-18 (2): "the server cleans up old mailboxes eventually; keep the existing sweep; state the real TTL".
// This file pins the real behaviour of the mailbox lifetime across hibernation (the platform evicts the object from memory; storage and alarm stay).
// It changes no code: every test here is a regression pin of behaviour that the spec and ADR 0006 already require.
// Oracle for all tests: spec docs/plans/2026-12-06-signal-worker.spec.md, section "Invite mailbox", "Lifetime, one rule":
//   "expiry, offer time + 172,800,000 ms (48 hours)"; "Every request on an expired or deleted mailbox gets mailbox_gone, also before the clean-up has run";
//   "Expired mailboxes are deleted from storage at the latest 1 hour after their expiry (the clean-up alarm below: at most 30 minutes after)";
//   section "Failure modes", row "DO hibernates and wakes": the alarm lives in storage, so it also wakes an evicted object.
// Contribution: no new branch. The tests add the combination "eviction between offer and clean-up", which the other mailbox tests run on a live object only.
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { MAILBOX_CLEANUP_SLACK_MS, MAILBOX_TTL_MS } from "../../src/limits";
import { blobOfSize, closeAll, connect, freshB32, setClock, stub, VER_A } from "../support/client";

const H = 3_600_000;
const EXPIRY = 172_800_000; // spec: 48 hours
const SLACK = 30 * 60_000; // spec: the alarm runs at most 30 minutes after the expiry

const sql = <T>(fn: (s: SqlStorage) => T): Promise<T> => runInDurableObject(stub(), (_i: Rendezvous, state) => fn(state.storage.sql));
const wipe = () =>
  runInDurableObject(stub(), async (_i: Rendezvous, state) => {
    await state.storage.deleteAlarm();
    state.storage.sql.exec("DELETE FROM mailbox");
    state.storage.sql.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'");
  });
const rowsOf = (id: string) => sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox WHERE invite_id = ?", id).one().n as number);
const counter = () => sql((s) => s.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n as number);
const alarm = () => runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.getAlarm());

/** Writes an offer as of the clock `at`, then drops the object from memory, as the platform does when it hibernates. Returns the invite ID. */
async function offerAt(at: number): Promise<string> {
  await setClock(at);
  const id = freshB32();
  const c = await connect();
  const r = await c.request({ t: "mailbox.write", inviteId: id, slot: "offer", blob: blobOfSize(10, 0x31), verifier: VER_A });
  expect(r.t, "setup: the offer is accepted").toBe("ok");
  c.close();
  await evictDurableObject(stub());
  return id;
}
const getOf = async (id: string) => (await connect()).request({ t: "mailbox.get", inviteId: id });

beforeEach(async () => {
  await connect().then((c) => c.sync());
  await wipe();
});
afterEach(async () => {
  closeAll();
  await setClock(null);
  await wipe();
});

describe("a mailbox offered more than 48 hours ago: gone for every request, deleted by the alarm, also after the object was evicted", () => {
  it("constants: the lifetime is 48 hours and the clean-up slack is 30 minutes, so storage keeps an expired row at most 48 h 30 min (plus one retry of 5 minutes after a failed run)", () => {
    expect(MAILBOX_TTL_MS).toBe(EXPIRY);
    expect(MAILBOX_CLEANUP_SLACK_MS).toBe(SLACK);
  });

  // Offer 48 h 1 h ago on the object's clock: its expiry lies 1 hour in the past of the real clock, which the evicted object uses (it has no clock override any more).
  it("after the eviction the expired row is still stored, every request gives mailbox_gone, and the alarm that the storage kept deletes the row and clears the counter", async () => {
    const id = await offerAt(Date.now() - EXPIRY - H);
    expect(await rowsOf(id), "the eviction deletes nothing").toBe(1);
    expect(await alarm(), "the alarm lives in storage and survived the eviction").not.toBeNull();
    expect((await getOf(id)).code, "expired and not yet deleted: gone").toBe("mailbox_gone");
    expect(await rowsOf(id), "a get deletes nothing").toBe(1);
    expect(await runDurableObjectAlarm(stub()), "the alarm wakes the evicted object").toBe(true);
    expect(await rowsOf(id), "deleted by the clean-up run").toBe(0);
    expect(await counter(), "the counter follows the rows").toBe(0);
    expect(await alarm(), "nothing left to clean: no further alarm").toBeNull();
  });

  // Offer 47 h 59 min ago: the expiry is 1 minute ahead of the real clock, so a run now keeps the row (OFF side of the expiry).
  it("a mailbox that is not yet expired survives the alarm run of an evicted object, stays readable, and the next alarm is its expiry plus 30 minutes", async () => {
    const offeredAt = Date.now() - EXPIRY + 60_000;
    const id = await offerAt(offeredAt);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await rowsOf(id), "live: kept").toBe(1);
    expect((await getOf(id)).t, "live: readable").toBe("mailbox");
    expect(await alarm(), "next run: the earliest remaining expiry plus the slack").toBe(offeredAt + EXPIRY + SLACK);
  });

  it("the alarm set at the offer is the offer time plus 48 hours plus 30 minutes, and it is still that after the eviction", async () => {
    const offeredAt = Date.now();
    await offerAt(offeredAt);
    expect(await alarm()).toBe(offeredAt + EXPIRY + SLACK);
  });

  it("one run after the eviction deletes every expired row and keeps the live one", async () => {
    const old1 = await offerAt(Date.now() - EXPIRY - H);
    const old2 = await offerAt(Date.now() - EXPIRY - 2 * H);
    const live = await offerAt(Date.now() - H);
    expect(await counter()).toBe(3);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect([await rowsOf(old1), await rowsOf(old2), await rowsOf(live)]).toEqual([0, 0, 1]);
    expect(await counter()).toBe(1);
  });
});
