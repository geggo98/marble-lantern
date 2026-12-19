// The owner tag of a mailbox is a random handle, not derivable from the IP address by the operator.
// Oracle: owner decision of 2026-12-19 (task text of the change): tag = HMAC-SHA-256(K, pseudonym)[0..8]; K = 32 random bytes made inside the Durable Object
// with crypto.getRandomValues, stored only in its SQLite storage and never derived from RL_PEPPER or any secret; K rotates when it is at least 49 h old (a new key is
// made lazily at the next offer); the previous key stays only while a live mailbox row carries a tag made under it and goes when the last such row has expired
// or been deleted (the clean-up alarm checks, at most 1 h after the expiry); with no live mailbox row at all both keys go; the cap of 20 counts the sender's live
// rows by the tag under the current OR the previous key; key material is never logged, returned or part of an error; a database without the key table works.
// The numbers 49 h = 176,400,000 ms and 48 h = 172,800,000 ms (mailbox life, spec "Lifetime, one rule") and 20 (spec, "Capacity") are literals here, not read from the code.
// Table layout (the decision names none, this change chooses it): one row owner_keys(id 1, cur BLOB, cur_created INTEGER, prev BLOB or NULL).
// Contribution (per test): see the line above each test; together they cover the new key branches (create, rotate, retain, prune, retry) of src/rendezvous.ts.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normaliseIp } from "../../src/ip";
import { b64urlEncode } from "../../src/protocol";
import type { Rendezvous } from "../../src/rendezvous";
import { blobOfSize, CAP_A, closeAll, connect, freshB32, freshIp, patchEnv, rowCountsSince, setClock, startRowCounts, stub, tickingClock, VER_A, type Client } from "../support/client";
import { env } from "cloudflare:workers";

const H = 3_600_000;
const TTL = 172_800_000; // 48 h
const ROTATE = 176_400_000; // 49 h
const ALLOW = { limit: async () => ({ success: true }) };

const sql = <T>(fn: (s: SqlStorage) => T) => runInDurableObject(stub(), (_i: Rendezvous, st) => fn(st.storage.sql));
const wipe = () =>
  runInDurableObject(stub(), async (_i: Rendezvous, state) => {
    await state.storage.deleteAlarm();
    const s = state.storage.sql;
    s.exec("DELETE FROM mailbox");
    s.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'");
    s.exec("CREATE TABLE IF NOT EXISTS owner_keys (id INTEGER PRIMARY KEY CHECK (id = 1), cur BLOB NOT NULL, cur_created INTEGER NOT NULL, prev BLOB)");
    s.exec("DELETE FROM owner_keys");
  });

beforeEach(async () => {
  await wipe();
  await patchEnv({ RL_MAILBOX: ALLOW });
  await tickingClock(1_000);
});
afterEach(async () => {
  vi.restoreAllMocks();
  closeAll();
  await setClock(null);
  await patchEnv({});
  await wipe();
});

const hmac = async (key: Uint8Array, msg: string): Promise<Uint8Array> => {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
};
/** The pseudonym the Worker hands the DO for an address: base64url of HMAC-SHA-256(RL_PEPPER, normalised IP)[0..16] (spec, "Terms: IP pseudonym"). */
const pseudonymOf = async (ip: string): Promise<string> => b64urlEncode((await hmac(new TextEncoder().encode(env.RL_PEPPER!), normaliseIp(ip))).slice(0, 16));
/** The owner decision's formula. */
const expectedTag = async (key: Uint8Array, ip: string): Promise<number[]> => Array.from((await hmac(key, await pseudonymOf(ip))).slice(0, 8));
const sha256Tag = async (pseudonym: string): Promise<number[]> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`mailbox-owner:${pseudonym}`))).slice(0, 8));

interface KeyRow { key: Uint8Array; created?: number }
const keys = (): Promise<{ current?: KeyRow; previous?: KeyRow; count: number }> =>
  sql((s) => {
    const out: { current?: KeyRow; previous?: KeyRow; count: number } = { count: 0 };
    for (const r of s.exec("SELECT cur, cur_created, prev FROM owner_keys").toArray()) {
      out.current = { key: new Uint8Array(r.cur as ArrayBuffer), created: r.cur_created as number };
      out.count += 1;
      if (r.prev !== null) {
        out.previous = { key: new Uint8Array(r.prev as ArrayBuffer) };
        out.count += 1;
      }
    }
    return out;
  });
const tagOf = (inviteId: string): Promise<number[]> => sql((s) => Array.from(new Uint8Array(s.exec("SELECT owner FROM mailbox WHERE invite_id = ?", inviteId).one().owner as ArrayBuffer)));

const offerOn = (c: Client, inviteId = freshB32()) => c.request({ t: "mailbox.write", inviteId, slot: "offer", blob: blobOfSize(3), verifier: VER_A });
/** One offer of `ip` at the pinned clock `t`, on a fresh connection. */
const offerAt = async (ip: string, t: number, inviteId = freshB32()) => {
  await setClock(t);
  const c = await connect(ip);
  const r = await offerOn(c, inviteId);
  c.close();
  await c.waitClosed();
  return { r, inviteId };
};
/** `n` offers of one address on one connection at the pinned clock `t` (claim + n frames stay inside the 20-frame burst: n <= 15). */
const offersAt = async (ip: string, t: number, n: number) => {
  await setClock(t);
  const c = await connect(ip);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = freshB32();
    expect((await offerOn(c, id)).t, `offer ${i + 1} at ${t}`).toBe("ok");
    ids.push(id);
  }
  c.close();
  await c.waitClosed();
  return ids;
};
/** Runs the alarm of the object with the clock pinned at `t`. */
const alarmAt = async (t: number) => {
  await setClock(t);
  expect(await runDurableObjectAlarm(stub())).toBe(true);
};

const T0 = Math.floor(Date.now() / 1000) * 1000;
const KEY_BYTES = Uint8Array.from({ length: 32 }, (_, i) => 0xa0 + i);

/**
 * After `arm()`, the next 32-byte getRandomValues call returns KEY_BYTES; every other call passes through (the test helpers draw 32-byte invite IDs too,
 * so make them first and arm right before the request that makes the key). `served()` is how many calls got KEY_BYTES.
 */
const fixKey = (bytes: Uint8Array = KEY_BYTES) => {
  const orig = crypto.getRandomValues.bind(crypto);
  let armed = false;
  let n = 0;
  vi.spyOn(crypto, "getRandomValues").mockImplementation(((a: ArrayBufferView) => {
    if (armed && a instanceof Uint8Array && a.length === 32) { armed = false; n += 1; a.set(bytes); return a; }
    return orig(a as never);
  }) as never);
  return { arm: () => { armed = true; }, served: () => n };
};

describe("the tag is HMAC-SHA-256(K, pseudonym)[0..8] with a random K that lives only in the DO's storage", () => {
  // Contribution: key creation at the first offer; the HMAC branch of the tag.
  it("the first offer stores K as the 32 bytes that getRandomValues gave and the tag HMAC(K, pseudonym)[0..8], created at the clock of the offer", async () => {
    const fix = fixKey();
    const ip = freshIp();
    const id = freshB32();
    fix.arm();
    const { r, inviteId } = await offerAt(ip, T0, id);
    expect(r.t).toBe("ok");
    const k = await keys();
    expect(k.count).toBe(1);
    expect(Array.from(k.current!.key)).toEqual(Array.from(KEY_BYTES));
    expect(k.current!.created).toBe(T0);
    expect(await tagOf(inviteId)).toEqual(await expectedTag(KEY_BYTES, ip));
    expect(fix.served(), "32-byte key requests served").toBe(1);
    const again = freshB32();
    fix.arm();
    await offerAt(ip, T0 + H, again);
    expect(fix.served(), "a second offer makes no second key").toBe(1);
  });

  // Contribution: the old formula is gone (red against the old code, whose tag is SHA-256 of the prefix and the pseudonym).
  it("the tag is not the old SHA-256(\"mailbox-owner:\" + pseudonym)[0..8], which anyone with RL_PEPPER and a guessed address can compute", async () => {
    const ip = freshIp();
    const { inviteId } = await offerAt(ip, T0);
    expect(await tagOf(inviteId)).not.toEqual(await sha256Tag(await pseudonymOf(ip)));
  });

  // Contribution: K is made by getRandomValues, not derived (a key from RL_PEPPER would be the same in two stores).
  it("a store that lost its keys makes a different K: it is random, not a function of RL_PEPPER or the address", async () => {
    const ip = freshIp();
    await offerAt(ip, T0);
    const first = (await keys()).current!.key;
    expect(first.length).toBe(32);
    await wipe();
    await offerAt(ip, T0 + 1000);
    const second = (await keys()).current!.key;
    expect(Array.from(second)).not.toEqual(Array.from(first));
  });

  // Contribution: key reuse inside one generation; the one-key-per-generation branch.
  it("later offers use the same K: one address gets the same tag on every row, and no second key is made", async () => {
    const ip = freshIp();
    const a = await offerAt(ip, T0);
    const b = await offerAt(ip, T0 + 10 * H);
    expect(await tagOf(a.inviteId)).toEqual(await tagOf(b.inviteId));
    expect((await keys()).count).toBe(1);
  });

  // Contribution: isolation; no branch.
  it("two addresses never share a tag: 60 addresses give 60 different tags, each the formula's value", async () => {
    const fix = fixKey();
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const ip = freshIp();
      const id = freshB32();
      if (i === 0) fix.arm();
      const { inviteId } = await offerAt(ip, T0 + i, id);
      const tag = await tagOf(inviteId);
      expect(tag).toEqual(await expectedTag(KEY_BYTES, ip));
      seen.add(tag.join(","));
    }
    expect(seen.size).toBe(60);
  }, 60_000);
});

describe("rotation at 49 h", () => {
  // Contribution: the rotation comparison, both sides of the boundary (ON and OFF point), and the move current -> previous.
  it("1 ms before 49 h the key stays, at 49 h a new key is made and the old one becomes the previous key; the tag of the same address changes", async () => {
    const ip = freshIp();
    const first = await offerAt(ip, T0);
    const k1 = (await keys()).current!.key;
    const off = await offerAt(ip, T0 + ROTATE - 1);
    expect(await tagOf(off.inviteId)).toEqual(await tagOf(first.inviteId));
    let k = await keys();
    expect(k.count).toBe(1);
    expect(k.current!.created).toBe(T0);

    const on = await offerAt(ip, T0 + ROTATE);
    expect(on.r.t).toBe("ok");
    k = await keys();
    expect(k.count).toBe(2);
    expect(k.current!.created).toBe(T0 + ROTATE);
    expect(Array.from(k.current!.key)).not.toEqual(Array.from(k1));
    expect(Array.from(k.previous!.key)).toEqual(Array.from(k1));
    expect(await tagOf(on.inviteId)).toEqual(await expectedTag(k.current!.key, ip));
    expect(await tagOf(on.inviteId)).not.toEqual(await tagOf(first.inviteId));
  });

  // Contribution: the previous key is replaced at the next rotation (at most two keys).
  it("after the second rotation the first key is gone: at most two keys exist, the previous one is the old current one", async () => {
    const ip = freshIp();
    await offerAt(ip, T0);
    await offerAt(ip, T0 + ROTATE);
    const k2 = (await keys()).current!.key;
    await offerAt(ip, T0 + 2 * ROTATE);
    const k = await keys();
    expect(k.count).toBe(2);
    expect(Array.from(k.previous!.key)).toEqual(Array.from(k2));
    expect(k.current!.created).toBe(T0 + 2 * ROTATE);
  });
});

describe("the cap of 20 counts the sender's live rows under the current OR the previous key", () => {
  // Contribution: the count over both tags; killed by a count of only the current tag (accepts) and by a count of only the previous tag (accepts).
  it("10 rows under the previous key and 10 under the current key make 20: the 21st offer is refused, the 20th was accepted", async () => {
    const ip = freshIp();
    await offerAt(freshIp(), T0); // another address makes the key at T0
    await offersAt(ip, T0 + 48.5 * H, 10); // under K1: live until T0 + 96.5 h
    await offersAt(ip, T0 + ROTATE, 9); // K1 is 49 h old: rotation; these 9 are under K2
    const k = await keys();
    expect(k.previous, "rotation happened").toBeDefined();
    const twentieth = await offerAt(ip, T0 + ROTATE);
    expect(twentieth.r.t).toBe("ok");
    expect(await offerAt(ip, T0 + ROTATE)).toMatchObject({ r: { t: "error", code: "mailbox_full" } });
  }, 60_000);

  // Contribution: rows only under the previous key still count (the previous-tag arm alone).
  it("20 rows under the previous key: the first offer after the rotation is refused, another address is accepted", async () => {
    const ip = freshIp();
    await offerAt(freshIp(), T0);
    await tickingClock(1_000, T0 + 48.5 * H);
    const c = await connect(ip);
    for (let i = 0; i < 20; i++) expect((await offerOn(c)).t, `offer ${i + 1}`).toBe("ok");
    c.close();
    const before = await keys();
    expect(before.previous).toBeUndefined();
    expect(before.current!.created).toBe(T0);
    expect(await offerAt(ip, T0 + ROTATE)).toMatchObject({ r: { t: "error", code: "mailbox_full" } });
    expect((await keys()).previous, "the previous key still holds the 20 rows").toBeDefined();
    expect((await offerAt(freshIp(), T0 + ROTATE)).r.t).toBe("ok");
  }, 60_000);

  // Contribution: expired rows under the previous key stop counting; the count keeps its expiry condition across keys.
  it("a row under the previous key counts until its expiry: 1 ms before it the cap holds, at the expiry a place is free", async () => {
    const ip = freshIp();
    await offerAt(freshIp(), T0);
    const ids = await offersAt(ip, T0 + 48.5 * H, 15);
    await offersAt(ip, T0 + 48.5 * H + 1, 5);
    // rotation by an offer of another address, then the cap of ip is read across keys
    await offerAt(freshIp(), T0 + ROTATE);
    const oldest = await sql((s) => s.exec("SELECT MIN(expiry) AS e FROM mailbox WHERE invite_id = ?", ids[0]!).one().e as number);
    expect(oldest).toBe(T0 + 48.5 * H + TTL);
    expect(await offerAt(ip, oldest - 1)).toMatchObject({ r: { t: "error", code: "mailbox_full" } });
    expect((await offerAt(ip, oldest)).r.t).toBe("ok");
  }, 60_000);
});

describe("the previous key goes when its last row is gone; with no live row both keys go", () => {
  /** K1 made at T0 by one address; one row under K1 at T0 + 48.5 h (expiry E1 = T0 + 96.5 h); the rotation at T0 + 49 h; returns E1 and the invite ID of that row. */
  const withPreviousRow = async () => {
    await offerAt(freshIp(), T0);
    const held = await offerAt(freshIp(), T0 + 48.5 * H);
    await offerAt(freshIp(), T0 + ROTATE); // rotation: the row of `held` is the only live row under K1
    const k = await keys();
    expect(k.previous, "setup: previous key exists").toBeDefined();
    return { E1: T0 + 48.5 * H + TTL, held };
  };

  // Contribution: the retain condition of the sweep, both sides (ON and OFF point at the expiry of the last row).
  it("1 ms before the last row under the previous key expires the alarm keeps the key, at the expiry it deletes it and keeps the current key", async () => {
    const { E1 } = await withPreviousRow();
    await alarmAt(E1 - 1);
    expect((await keys()).previous, "OFF: row still live").toBeDefined();
    await alarmAt(E1);
    const k = await keys();
    expect(k.previous, "ON: last row expired").toBeUndefined();
    expect(k.current).toBeDefined();
    expect(k.count).toBe(1);
  });

  // Contribution: the delete path of the sweep (a deleted row counts as gone).
  it("a delete of the last row under the previous key frees the key at the next alarm run", async () => {
    const { E1, held } = await withPreviousRow();
    await setClock(E1 - 5 * H);
    const c = await connect(freshIp());
    expect((await c.request({ t: "mailbox.delete", inviteId: held.inviteId, cap: CAP_A })).t).toBe("ok");
    await alarmAt(E1 - 5 * H);
    expect((await keys()).previous).toBeUndefined();
  });

  // Contribution: the alarm already scheduled by the mailbox clean-up reaches the key: no extra alarm is needed, and the key is gone at most 1 h after the expiry.
  it("the scheduled alarm runs delete the previous key within 1 h after the expiry of its last row", async () => {
    const { E1 } = await withPreviousRow();
    let goneAt: number | null = null;
    let last = 0;
    for (let guard = 0; guard < 20 && goneAt === null; guard++) {
      const a = await runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.getAlarm());
      expect(a, "an alarm is set while a row is stored").not.toBeNull();
      last = Math.max(a!, last + 1);
      await alarmAt(last);
      if ((await keys()).previous === undefined) goneAt = last;
    }
    expect(goneAt, "the previous key was deleted").not.toBeNull();
    expect(goneAt!).toBeGreaterThanOrEqual(E1);
    expect(goneAt! - E1).toBeLessThanOrEqual(H);
  });

  // Contribution: the "no live row at all" branch, both sides.
  it("1 ms before the last row of all expires the alarm keeps the key, at the expiry both keys are deleted", async () => {
    const ip = freshIp();
    const a = await offerAt(ip, T0);
    const E = T0 + TTL;
    expect(await sql((s) => s.exec("SELECT expiry FROM mailbox WHERE invite_id = ?", a.inviteId).one().expiry)).toBe(E);
    await alarmAt(E - 1);
    expect((await keys()).count, "OFF: one live row").toBe(1);
    await alarmAt(E);
    expect((await keys()).count, "ON: nothing live").toBe(0);
  });

  it("with a previous and a current key and no live row, one alarm run deletes both", async () => {
    await offerAt(freshIp(), T0);
    await offerAt(freshIp(), T0 + 48.5 * H);
    await offerAt(freshIp(), T0 + ROTATE);
    expect((await keys()).count).toBe(2);
    await alarmAt(T0 + ROTATE + TTL);
    expect((await keys()).count).toBe(0);
  });

  // Contribution: key made again after deletion, the tag of the same address differs across keys.
  it("after both keys are gone the next offer makes a new key: the same address gets another tag", async () => {
    const ip = freshIp();
    const a = await offerAt(ip, T0);
    const tagA = await tagOf(a.inviteId);
    await alarmAt(T0 + TTL);
    expect((await keys()).count).toBe(0);
    const b = await offerAt(ip, T0 + TTL + 1);
    expect(await tagOf(b.inviteId)).not.toEqual(tagA);
    expect((await keys()).count).toBe(1);
  });

  // Contribution: the upper end of the retain window (ON and OFF point): a row written 1 ms before the rotation is under the previous key and expires 1 ms before the
  // earliest expiry of a row under the new key.
  it("a row written 1 ms before the rotation holds the previous key until its own expiry, which is 1 ms before the first expiry of a row under the new key", async () => {
    await offerAt(freshIp(), T0);
    await offerAt(freshIp(), T0 + ROTATE - 1); // under K1; expires at T0 + 49 h + 48 h - 1
    await offerAt(freshIp(), T0 + ROTATE); // rotation; expires at T0 + 49 h + 48 h
    expect((await keys()).previous, "setup").toBeDefined();
    const E = T0 + ROTATE - 1 + TTL;
    await alarmAt(E - 1);
    expect((await keys()).previous, "OFF: the row under the previous key is live").toBeDefined();
    await alarmAt(E);
    expect((await keys()).previous, "ON: it expired; the row under the new key does not hold the previous key").toBeUndefined();
    expect((await keys()).current).toBeDefined();
  });

  // Contribution: the retry when the key table changed during the HMAC await (epoch mismatch branch).
  it("an offer whose HMAC is still pending while the alarm deletes the keys is written under a key that exists afterwards", async () => {
    const ip = freshIp();
    await offerAt(ip, T0);
    const k1 = (await keys()).current!.key;
    await setClock(T0 + 48.5 * H); // the row expired at T0 + 48 h; the key is 48.5 h old
    const c = await connect(ip);
    const realSign = crypto.subtle.sign.bind(crypto.subtle);
    let entered!: () => void;
    const enteredP = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    vi.spyOn(crypto.subtle, "sign").mockImplementation((async (...a: Parameters<typeof realSign>) => {
      if (first) { first = false; entered(); await gate; }
      return realSign(...a);
    }) as never);
    const id = freshB32();
    const pending = offerOn(c, id);
    await enteredP;
    await runInDurableObject(stub(), (i: Rendezvous) => i.alarm()); // purges the expired row; no live row: both keys deleted
    expect((await keys()).count).toBe(0);
    release();
    expect((await pending).t).toBe("ok");
    const k = await keys();
    expect(k.current, "a key exists for the row that was written").toBeDefined();
    expect(Array.from(k.current!.key)).not.toEqual(Array.from(k1));
    expect(await tagOf(id)).toEqual(await expectedTag(k.current!.key, ip));
  });

  /** Holds the first `stalls` HMAC signatures of the object until `step(i)` has run for each; every later call passes through. */
  const stallSigns = (stalls: number) => {
    const realSign = crypto.subtle.sign.bind(crypto.subtle);
    const entered: (() => void)[] = [];
    const enteredP = Array.from({ length: stalls }, () => new Promise<void>((r) => entered.push(r)));
    const release: (() => void)[] = [];
    const gates = Array.from({ length: stalls }, () => new Promise<void>((r) => release.push(r)));
    let n = 0;
    vi.spyOn(crypto.subtle, "sign").mockImplementation((async (...a: Parameters<typeof realSign>) => {
      const i = n++;
      if (i < stalls) { entered[i]!(); await gates[i]; }
      return realSign(...a);
    }) as never);
    return { entered: enteredP, release };
  };

  // Contribution: the rotation changes the keys while an offer waits (the epoch of a rotation); without it the row is written under a tag of the key that is now the previous one.
  it("an offer whose HMAC is pending while another offer rotates the key is written under the new key", async () => {
    const ipA = freshIp();
    await offerAt(freshIp(), T0);
    const k1 = (await keys()).current!.key;
    await setClock(T0 + ROTATE - 1); // K1 is 1 ms short of 49 h: A holds a tag under K1
    const a = await connect(ipA);
    const stall = stallSigns(1);
    const idA = freshB32();
    const pendingA = offerOn(a, idA);
    await stall.entered[0];
    await offerAt(freshIp(), T0 + ROTATE); // B: rotation, K1 becomes the previous key
    expect(Array.from((await keys()).previous!.key)).toEqual(Array.from(k1));
    stall.release[0]!();
    expect((await pendingA).t).toBe("ok");
    expect(await tagOf(idA)).toEqual(await expectedTag((await keys()).current!.key, ipA));
  });

  /** An offer at T0 + 48.5 h (its row of T0 expired, the key is not 49 h old yet) whose first `stalls` HMACs each wait for an alarm run that deletes all keys. */
  const staleOffer = async (stalls: number) => {
    const ip = freshIp();
    await offerAt(ip, T0);
    await setClock(T0 + 48.5 * H);
    const c = await connect(ip);
    const stall = stallSigns(stalls);
    const id = freshB32();
    const pending = offerOn(c, id);
    for (let i = 0; i < stalls; i++) {
      await stall.entered[i];
      await runInDurableObject(stub(), (inst: Rendezvous) => inst.alarm()); // no live row: both keys go
      expect((await keys()).count, `keys after stall ${i + 1}`).toBe(0);
      stall.release[i]!();
    }
    return { ip, id, reply: await pending };
  };

  // Contribution: the bound of the retry loop, both sides: two changes in a row are survived, a third gives server_error.
  it("an offer that finds the keys changed twice in a row still succeeds under the key that exists at last", async () => {
    const { ip, id, reply } = await staleOffer(2);
    expect(reply.t).toBe("ok");
    expect(await tagOf(id)).toEqual(await expectedTag((await keys()).current!.key, ip));
  });

  it("an offer that finds the keys changed three times in a row gets server_error and writes no row", async () => {
    const { id, reply } = await staleOffer(3);
    expect(reply).toMatchObject({ t: "error", code: "server_error" });
    expect(await sql((s) => s.exec("SELECT COUNT(*) AS n FROM mailbox WHERE invite_id = ?", id).one().n)).toBe(0);
  });
});

// Oracle: spec "Cost bound" (an offer reads 5 rows plus 1 plus one per live mailbox of its pseudonym, writes at most 5) plus the owner decision's storage of the keys: the one
// key row is read by every offer (+1), a rotation reads that row again for its UPDATE (+1) and counts the live rows under two tags (a second probe of the index, +1).
// Writes stay at 5: the key row is one row written (creation or rotation), in the place of nothing.
// Contribution: the cost of the key branches (creation, steady, rotation); no new branch.
describe("cost of the key", () => {
  it("the offer that makes the key and the offer that rotates it write at most 5 rows; a steady offer reads at most 5 + 1 + live rows, a rotating one 3 more", async () => {
    const ip = freshIp();
    await setClock(T0);
    const first = await connect(freshIp());
    await startRowCounts();
    expect((await offerOn(first)).t).toBe("ok");
    const created = await rowCountsSince();
    expect(created.written, "rows written by the offer that makes the key").toBeLessThanOrEqual(5);
    // 5 + 1 for the read of the empty key table + 1 that SQLite counts for the insert of the key row (measured: 7)
    expect(created.read, "rows read by the offer that makes the key").toBeLessThanOrEqual(5 + 1 + 1);
    first.close();
    await first.waitClosed();
    await offersAt(ip, T0 + 48.5 * H, 15); // 19 live rows of `ip` in all, once the next 4 are in
    await offersAt(ip, T0 + 48.5 * H + 1, 4);

    await setClock(T0 + ROTATE - 1);
    const d = await connect(ip);
    await startRowCounts();
    expect((await offerOn(d)).t).toBe("ok"); // the 20th live row, under the key that is 1 ms short of 49 h
    const steady = await rowCountsSince();
    expect(steady.written, "rows written by a steady offer").toBeLessThanOrEqual(5);
    expect(steady.read, "rows read by a steady offer with 19 live rows").toBeLessThanOrEqual(5 + 19 + 1 + 1);
    d.close();
    await d.waitClosed();

    await setClock(T0 + ROTATE);
    const e = await connect(freshIp());
    await startRowCounts();
    expect((await offerOn(e)).t).toBe("ok"); // another address: its offer rotates the key; the 20 rows of `ip` are under the previous key
    const rotated = await rowCountsSince();
    expect(rotated.written, "rows written by the rotating offer").toBeLessThanOrEqual(5);
    expect(rotated.read, "rows read by the rotating offer").toBeLessThanOrEqual(5 + 1 + 3);
    e.close();
    await e.waitClosed();

    const f = await connect(ip);
    await startRowCounts();
    expect(await offerOn(f)).toMatchObject({ code: "mailbox_full" });
    const refused = await rowCountsSince();
    expect(refused.written, "rows written by a refused offer").toBe(0);
    expect(refused.read, "rows read by the refused 21st offer across two keys").toBeLessThanOrEqual(5 + 20 + 1 + 1 + 1);
  }, 60_000);
});

describe("a database without the key table works", () => {
  // Contribution: the lazy creation of the key table in ensureSchema.
  it("after the key table was dropped and the schema check ran again (what a restart does), an offer is accepted and stores its key", async () => {
    const ip = freshIp();
    await sql((s) => s.exec("DROP TABLE IF EXISTS owner_keys"));
    await runInDurableObject(stub(), (i: Rendezvous) => { (i as unknown as { schemaReady: boolean }).schemaReady = false; });
    const { r, inviteId } = await offerAt(ip, T0);
    expect(r.t).toBe("ok");
    const k = await keys();
    expect(k.count).toBe(1);
    expect(await tagOf(inviteId)).toEqual(await expectedTag(k.current!.key, ip));
  });
});

describe("key material never leaves the object", () => {
  // Contribution: no branch; the frames of accepted, refused, read, deleted and failing requests carry no key bytes, and nothing is logged.
  it("no frame to a client and no console line contains the key (raw, hex, base64, base64url, or as a number list), also in a server_error", async () => {
    const fix = fixKey();
    const logs: string[] = [];
    for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); });
    const ip = freshIp();
    await setClock(T0);
    const c = await connect(ip);
    const id = freshB32();
    const spare = freshB32();
    fix.arm();
    expect((await offerOn(c, id)).t).toBe("ok");
    expect(fix.served()).toBe(1);
    await c.request({ t: "mailbox.get", inviteId: id });
    expect((await offerOn(c, id)).code).toBe("slot_taken");
    expect((await c.request({ t: "mailbox.delete", inviteId: id, cap: CAP_A })).t).toBe("ok");
    // a failing request: the HMAC throws an error that names the key bytes; the answer must not
    const hex = Array.from(KEY_BYTES, (b) => b.toString(16).padStart(2, "0")).join("");
    vi.spyOn(crypto.subtle, "sign").mockRejectedValue(new Error(`boom ${hex}`));
    const failing = await offerOn(c, spare);
    expect(failing).toMatchObject({ t: "error", code: "server_error" });
    vi.mocked(crypto.subtle.sign).mockRestore();
    const wire = JSON.stringify(c.frames);
    const forms = [
      String.fromCharCode(...KEY_BYTES),
      hex,
      btoa(String.fromCharCode(...KEY_BYTES)),
      b64urlEncode(KEY_BYTES),
      JSON.stringify(Array.from(KEY_BYTES)),
      Array.from(KEY_BYTES).join(","),
    ];
    for (const f of forms) {
      expect(wire.includes(f), `frames contain the key as ${f.slice(0, 12)}...`).toBe(false);
      expect(logs.some((l) => l.includes(f)), `a log line contains the key as ${f.slice(0, 12)}...`).toBe(false);
    }
    expect(wire.includes("boom"), "an internal error text reaches the client").toBe(false);
    expect(logs.some((l) => l.includes("boom") && l.includes(hex)), "the key in a log line").toBe(false);
  });
});
