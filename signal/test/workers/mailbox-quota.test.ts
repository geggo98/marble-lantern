// Offers per IP pseudonym. Review finding (security, medium): "the global mailbox cap of 2,000 has no share per IP pseudonym", so one address
// could keep every new invite failing with `mailbox_full` by writing about 0.7 offers a minute.
// Oracle: the finding's fix, "cap live offers per IP pseudonym, for example at 20", and the lead's instruction "suggested 20; the cap must
// survive DO hibernation". The number 20 is a proposal of this change (the owner decides it); the expected values below are literals, not read
// from the code. A mailbox is live until offer time + 172,800,000 ms and expired when now >= expiry (spec, "Lifetime, one rule").
// The refusal reuses the code `mailbox_full` (no new wire code): [[TEXT NEEDED: spec row, Invite mailbox table, check 3, and the Limits paragraph]].
// Contribution: the new check and the owner column of applyWrite (both outcomes), the owner count over live rows only, and the delete that frees a place.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { blobOfSize, CAP_A, CAP_B, closeAll, connect, fillMailboxes, freshB32, freshIp, patchEnv, setClock, rowCountsSince, startRowCounts, stub, tickingClock, VER_A, VER_B, type Client } from "../support/client";

const ALLOW = { limit: async () => ({ success: true }) };
const sql = <T>(fn: (s: SqlStorage) => T) => runInDurableObject(stub(), (_i: Rendezvous, st) => fn(st.storage.sql));
const wipe = () =>
  runInDurableObject(stub(), async (_i: Rendezvous, state) => {
    await state.storage.deleteAlarm();
    const s = state.storage.sql;
    s.exec("DELETE FROM mailbox");
    s.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'");
  });

beforeEach(async () => {
  await wipe();
  await patchEnv({ RL_MAILBOX: ALLOW }); // RL_MAILBOX (10 a minute per address) is not under test here
  await tickingClock(1_000); // the token buckets (20 and 40 frames) are not under test either: the clock moves 1 s on every read, so no bucket refuses
});
afterEach(async () => {
  closeAll();
  await setClock(null);
  await patchEnv({});
  await wipe();
});

const offer = (c: Client, inviteId = freshB32()) => c.request({ t: "mailbox.write", inviteId, slot: "offer", blob: blobOfSize(3), verifier: VER_A });
const offers = async (c: Client, n: number) => {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = freshB32();
    const r = await offer(c, id);
    expect(r.t, `offer ${i + 1}`).toBe("ok");
    ids.push(id);
  }
  return ids;
};

describe("at most 20 live offers per IP pseudonym (review finding, proposal)", () => {
  it("the 20th offer of one address is accepted, the 21st gets mailbox_full", async () => {
    const c = await connect(freshIp());
    await offers(c, 20);
    expect(await offer(c)).toMatchObject({ t: "error", code: "mailbox_full" });
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox").one().n)).toBe(20);
  });

  it("another address still gets its offer while the first sits at its cap", async () => {
    const ip = freshIp();
    const a = await connect(ip);
    await offers(a, 20);
    const b = await connect(freshIp());
    expect((await offer(b)).t).toBe("ok");
  });

  it("a second connection of the same address shares the cap", async () => {
    const ip = freshIp();
    const a = await connect(ip);
    const a2 = await connect(ip);
    await offers(a, 12);
    await offers(a2, 8);
    expect(await offer(a)).toMatchObject({ code: "mailbox_full" });
    expect(await offer(a2)).toMatchObject({ code: "mailbox_full" });
  });

  it("a delete with the capability frees one place: the 21st offer is accepted after it, the 22nd is not", async () => {
    const c = await connect(freshIp());
    const ids = await offers(c, 20);
    expect(await offer(c)).toMatchObject({ code: "mailbox_full" });
    expect((await c.request({ t: "mailbox.delete", inviteId: ids[7]!, cap: CAP_A })).t).toBe("ok");
    expect((await offer(c)).t).toBe("ok");
    expect(await offer(c)).toMatchObject({ code: "mailbox_full" });
  });

  it("an offer that expired frees its place: 1 ms before the oldest expiry the 21st offer is refused, at that expiry it is accepted", async () => {
    const c = await connect(freshIp());
    await offers(c, 20);
    const oldest = await sql((s) => s.exec("SELECT MIN(expiry) AS e FROM mailbox").one().e as number);
    await setClock(oldest - 1); // 20 mailboxes are live
    expect(await offer(c)).toMatchObject({ code: "mailbox_full" });
    await setClock(oldest); // the oldest is expired (now >= expiry): 19 are live
    expect((await offer(c)).t).toBe("ok");
    expect(await offer(c)).toMatchObject({ code: "mailbox_full" });
  });

  it("the cap survives an eviction of the object and a new connection of the same address", async () => {
    const ip = freshIp();
    const c = await connect(ip);
    await offers(c, 20);
    await evictDurableObject(stub());
    const again = await connect(ip);
    expect(await offer(again)).toMatchObject({ code: "mailbox_full" });
  });

  it("writes into an existing mailbox are not offers: at the cap the address can still answer", async () => {
    const a = await connect(freshIp());
    await offers(a, 20);
    const other = await connect(freshIp());
    const id = freshB32();
    expect((await offer(other, id)).t).toBe("ok");
    expect((await a.request({ t: "mailbox.write", inviteId: id, slot: "answer", blob: blobOfSize(3), verifier: VER_B })).t).toBe("ok");
    expect((await other.request({ t: "mailbox.write", inviteId: id, slot: "confirm", blob: blobOfSize(3), cap: CAP_A })).t).toBe("ok");
    expect(CAP_B).not.toBe(CAP_A);
  });

  it("an offer under an invite ID that is already live gets slot_taken even at the cap (check 1 comes before the cap)", async () => {
    const c = await connect(freshIp());
    const ids = await offers(c, 20);
    expect(await offer(c, ids[0]!)).toMatchObject({ code: "slot_taken" });
  });

  it("the stored owner tag is 8 bytes, differs between addresses and is not the IP address", async () => {
    const ip = freshIp();
    const a = await connect(ip);
    const b = await connect(freshIp());
    const [ia] = await offers(a, 1);
    const [ib] = await offers(b, 1);
    const tag = (id: string) => sql((s) => new Uint8Array(s.exec("SELECT owner FROM mailbox WHERE invite_id = ?", id).one().owner as ArrayBuffer));
    const [ta, tb] = [await tag(ia!), await tag(ib!)];
    expect(ta.length).toBe(8);
    expect(Array.from(ta)).not.toEqual(Array.from(tb));
    expect(new TextDecoder().decode(ta)).not.toContain(ip);
  });

  // Oracle: spec "Cost bound": a mailbox request reads at most 5 rows and writes at most 5 rows. The new check adds the sender's own live mailboxes to the rows read
  // (at most 20: the count reads one index entry per live mailbox of the sender, plus one); the number is the proposal's own, derived from the cap of 20.
  it("the 20th offer (19 live) and the refused 21st read at most 5 rows plus the live mailboxes of the sender plus 1, and write at most 5 rows", async () => {
    const c = await connect(freshIp());
    await offers(c, 19);
    await startRowCounts();
    expect((await offer(c)).t).toBe("ok");
    const accepted = await rowCountsSince();
    expect(accepted.read, "rows read by the 20th offer").toBeLessThanOrEqual(5 + 19 + 1);
    expect(accepted.written, "rows written by the 20th offer").toBeLessThanOrEqual(5);
    await startRowCounts();
    expect(await offer(c)).toMatchObject({ code: "mailbox_full" });
    const refused = await rowCountsSince();
    expect(refused.read, "rows read by the refused 21st").toBeLessThanOrEqual(5 + 20 + 1);
    expect(refused.written, "rows written by the refused 21st").toBe(0);
  });

  // Oracle: spec "Cost bound": each mailbox request reads at most 5 rows (the new check adds one read for a sender without live mailboxes). The count must use the index
  // on the owner: without it the query would read every stored mailbox of every other address.
  // Contribution: the index `mailbox_owner`; no branch.
  it("the count reads only the sender's own rows: with 300 mailboxes of other addresses stored, the first offer of a new address reads at most 5 + 1 rows", async () => {
    await fillMailboxes(300);
    const c = await connect(freshIp());
    await startRowCounts();
    expect((await offer(c)).t).toBe("ok");
    expect((await rowCountsSince()).read).toBeLessThanOrEqual(5 + 1);
  }, 60_000);
});
