// Privacy finding (retention in the signal Worker): the memory of the Durable Object had no clock that ends the retention the spec and ADR 0007 promise.
// Expected values come from the spec text and from the ADR text, quoted at each test, never from the output of the code under test.
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import { VER_A, closeAll, connect, freshB16, freshB32, patchEnv, setClock, socketOf, stub, type Client } from "../support/client";

const T0 = 1_800_000_000_000; // 2027-01-15T08:00:00Z, UTC day number 20,833
const DAY = 86_400_000;
const MIDNIGHT = (Math.floor(T0 / DAY) + 1) * DAY; // 2027-01-16T00:00:00Z: the first instant of the next UTC day
const ROOM_TTL = 7_200_000; // spec, "Open a room": expiry now + 7,200,000 ms
const CRED_TTL = 600_000; // spec, "TURN credentials", Lifetime: 600 s
const ICE = (user: string) => [{ urls: ["stun:stun.cloudflare.com:3478"] }, { urls: ["turn:localhost:3478?transport=udp"], username: user, credential: `cred-of-${user}` }];

let issued = 0;
beforeEach(async () => {
  issued = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
    if (String(url).endsWith("/revoke")) return new Response(null, { status: 204 });
    issued += 1;
    return new Response(JSON.stringify({ iceServers: ICE(`user-${issued}`) }), { status: 201 });
  }) as typeof fetch);
  await patchEnv({ RELAY_MODE: "both" });
  await runInDurableObject(stub(), async (_i: Rendezvous, state) => {
    state.storage.sql.exec("DELETE FROM turn_window");
    state.storage.sql.exec("DELETE FROM counters WHERE k LIKE 'daily/turn/%'");
    // Mailbox rows of other test files would arm the clean-up alarm at the first connection and falsify every alarm assertion here.
    state.storage.sql.exec("DELETE FROM mailbox");
    state.storage.sql.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'");
    await state.storage.deleteAlarm();
  });
});
afterEach(async () => {
  closeAll();
  await settle(120);
  await runInDurableObject(stub(), () => {}); // wakes the object if an eviction left it asleep
  await evictDurableObject(stub()); // a new object: no record is left for the next test
  vi.restoreAllMocks();
  await setClock(null);
  await patchEnv({});
  await runInDurableObject(stub(), async (_i: Rendezvous, state) => {
    state.storage.sql.exec("DELETE FROM turn_window");
    state.storage.sql.exec("DELETE FROM counters WHERE k LIKE 'daily/turn/%'");
    // Mailbox rows of other test files would arm the clean-up alarm at the first connection and falsify every alarm assertion here.
    state.storage.sql.exec("DELETE FROM mailbox");
    state.storage.sql.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'");
    await state.storage.deleteAlarm();
  });
});

const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
type Rec = { expiry: number | null; roomBytes: number; day: number; dayBytes: number; lastUse: number; opener?: string };
const record = (T: string) => runInDurableObject(stub(), (inst: Rendezvous) => (inst as unknown as { records: Map<string, Rec> }).records.get(T));
const alarm = () => runInDurableObject(stub(), (_i: Rendezvous, st) => st.storage.getAlarm());
async function pair(token?: string): Promise<{ A: Client; B: Client; T: string }> {
  const [A, B] = [await connect(), await connect()] as [Client, Client];
  const T = token ?? freshB16();
  await A.request({ t: "subscribe", tokens: [T] });
  await B.request({ t: "subscribe", tokens: [T] });
  return { A, B, T };
}
/** Counts the calls of `storage.setAlarm` of the live object until `stop()`; each is a written row (Cloudflare pricing, "Each `setAlarm()` is billed as a single row written"). */
async function countSetAlarm(): Promise<{ stop: () => Promise<number> }> {
  await runInDurableObject(stub(), (_i: Rendezvous, state) => {
    const s = state.storage as unknown as { setAlarm: (...a: unknown[]) => Promise<void>; orig?: (...a: unknown[]) => Promise<void>; calls?: number };
    s.orig = s.setAlarm.bind(s);
    s.calls = 0;
    s.setAlarm = (...a: unknown[]) => { s.calls! += 1; return s.orig!(...a); };
  });
  return {
    stop: () => runInDurableObject(stub(), (_i: Rendezvous, state) => {
      const s = state.storage as unknown as { setAlarm: (...a: unknown[]) => Promise<void>; orig: (...a: unknown[]) => Promise<void>; calls: number };
      s.setAlarm = s.orig;
      return s.calls;
    }),
  };
}
/** What the platform keeps of the credentials of one connection: its attachment, and the index of the object. */
async function credsOf(A: Client): Promise<{ attached: unknown; owners: number }> {
  return runInDurableObject(stub(), (inst: Rendezvous, state) => ({
    attached: (socketOf(state, A).deserializeAttachment() as { cr?: unknown } | null)?.cr,
    owners: (inst as unknown as { credOwners: Map<string, unknown> }).credOwners.size,
  }));
}

describe("the day record of a token ends at 00:00 UTC once nobody holds the token", () => {
  // Oracle: spec, "Day budget": "The DO keeps the day record of a token in memory until 00:00 UTC, also after the token's last holder has gone"; "Privacy constraints": "a day record of a token stays in memory until 00:00 UTC".
  // ON point: the first instant of the next UTC day. OFF point: 1 ms before it (the smallest step of the millisecond clock).
  // Contribution: the day-record sweep of the clean-up alarm (`sweepRetention`) and its deadline (`nextRetention`).
  it("the record outlives its last holder up to 23:59:59.999 UTC and is gone at 00:00:00.000 UTC", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    closeAll();
    await settle();
    expect(await record(T), "after the last holder has gone").toBeDefined();
    const armed = await alarm();
    expect(armed, "an alarm must be set, or nothing ever deletes the record").not.toBeNull();
    expect(armed!, "the alarm is due before the end of the UTC day").toBeLessThanOrEqual(MIDNIGHT);

    await setClock(MIDNIGHT - 1);
    await runDurableObjectAlarm(stub());
    expect(await record(T), "OFF point: 1 ms before 00:00 UTC").toBeDefined();

    await setClock(MIDNIGHT);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await record(T), "ON point: 00:00 UTC").toBeUndefined();
    expect(await alarm(), "nothing left to retain: no alarm, so an idle object costs no run").toBeNull();
  });

  // Oracle: spec, "Day budget": the record is kept for a token "until 00:00 UTC"; the rule of the finding is "drop day records at 00:00 UTC once no socket holds the token".
  // A held token keeps its record (a holder still names the token in its attachment); the record goes when the last holder leaves on a later UTC day with a dead room.
  it("a held token keeps its record at midnight; when its last holder leaves on the next UTC day, the record goes at once", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    await setClock(MIDNIGHT + 1);
    await runDurableObjectAlarm(stub());
    expect(await record(T), "held at midnight").toBeDefined();
    closeAll();
    await settle();
    expect(await record(T), "last holder gone on the next UTC day, room over").toBeUndefined();
  });

  // Oracle: as the first test of this block. The holders stay while the alarm for the room's expiry runs, and leave afterwards: the record must still end at 00:00 UTC,
  // so that run has to set the alarm for midnight although the record is held then.
  it("holders that leave after the room's alarm has run do not keep the record past 00:00 UTC", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    await setClock(T0 + ROOM_TTL + 300_000);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    closeAll();
    await settle();
    expect(await record(T), "held until now, day not over").toBeDefined();
    expect(await alarm(), "the run of the room's alarm has set the one for 00:00 UTC").toBe(MIDNIGHT);
    await setClock(MIDNIGHT);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await record(T)).toBeUndefined();
  });

  // Oracle: spec criterion 63: "When both holders of T close and reconnect without an eviction, `room.open` on T gets the same room"; "UTC day rollover": a room "keeps its expiry and its room count across midnight".
  // The last holder leaving after midnight must not delete the record of a room that is still live.
  it("when both holders leave after midnight and return while the room still lives, room.open names the same room", async () => {
    const lateOpen = MIDNIGHT - 3_600_000; // the room lives until 01:00 UTC of the next day
    await setClock(lateOpen);
    const { A, T } = await pair();
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    await setClock(MIDNIGHT + 60_000);
    closeAll();
    await settle();
    expect(await record(T), "last holder gone at 00:01 UTC, room live").toBeDefined();
    const again = await pair(T);
    expect(await again.A.request({ t: "room.open", token: T })).toMatchObject({ t: "room", token: T, ms: lateOpen + ROOM_TTL - (MIDNIGHT + 60_000) });
  });

  // Oracle: `TokenRecord.expiry` is "null while the record holds only a day count": such a record has no room, so the room is over; the day rule of the first test of this block applies.
  // The record is made by the test (a seam): the protocol never produces one (a record starts with `room.open`, and an eviction keeps its expiry).
  it("a record that holds only a day count has no room: its opener is cleared and it goes with its day", async () => {
    await setClock(T0);
    const T = freshB16();
    const day = Math.floor(T0 / DAY);
    await runInDurableObject(stub(), (inst: Rendezvous) => {
      (inst as unknown as { records: Map<string, Rec> }).records.set(T, { expiry: null, roomBytes: 0, day, dayBytes: 5, lastUse: T0, opener: "pseudonym-x" });
    });
    await runInDurableObject(stub(), (inst: Rendezvous) => inst.alarm());
    const kept = await record(T);
    expect(kept, "same UTC day: kept").toBeDefined();
    expect(kept!.opener, "no room: no opener").toBeUndefined();
    await setClock(MIDNIGHT);
    await runInDurableObject(stub(), (inst: Rendezvous) => inst.alarm());
    expect(await record(T), "next UTC day, nobody holds it").toBeUndefined();
  });

  // Oracle: the finding: a deadline that has passed (an alarm that never ran) is swept by the next alarm. A request that arms a new deadline must not hide an overdue one:
  // the alarm is then due at the overdue deadline, which is the start of the record's last UTC day at the latest.
  it("an overdue record is not forgotten when the next room arms the alarm: the alarm is due at once", async () => {
    await setClock(T0);
    const stale = freshB16();
    const day = Math.floor(T0 / DAY) - 1;
    await runInDurableObject(stub(), (inst: Rendezvous) => {
      (inst as unknown as { records: Map<string, Rec> }).records.set(stale, { expiry: T0 - DAY, roomBytes: 0, day, dayBytes: 1, lastUse: T0 - DAY });
    });
    const { A, T } = await pair();
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    expect(await alarm(), "due no later than the end of the stale record's day").toBeLessThanOrEqual(MIDNIGHT - DAY);
    await runDurableObjectAlarm(stub());
    expect(await record(stale)).toBeUndefined();
    expect(await record(T), "the new room is untouched").toBeDefined();
  });

  // Oracle: spec, "UTC day rollover" and "Open a room": a room "keeps its expiry and its room count across midnight". A live room is not a day record that ended, so it stays.
  it("a record whose room still lives at midnight stays until the room has expired", async () => {
    const lateOpen = MIDNIGHT - 3_600_000; // 23:00 UTC; the room lives until 01:00 UTC of the next day
    await setClock(lateOpen);
    const { A, T } = await pair();
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    closeAll();
    await settle();
    await setClock(MIDNIGHT);
    await runDurableObjectAlarm(stub());
    expect(await record(T), "midnight, room live, nobody holds the token").toBeDefined();
    await setClock(lateOpen + ROOM_TTL);
    await runDurableObjectAlarm(stub());
    expect(await record(T), "room expired on the new day, nobody holds the token").toBeUndefined();
  });
});

describe("the IP pseudonym of the opener ends with the room", () => {
  // Oracle: ADR 0007 D3/D18 and the finding: the pseudonym of the opener is personal data and must not stay after its room is over. A room is over when `now >= expiry` (spec, "The check at every relayed message", item 3).
  // The cap of open rooms counts only live rooms (`roomLive`), so a live room keeps its opener: OFF point 1 ms before the expiry, ON point the expiry.
  // Contribution: the opener clearing of `sweepRetention`.
  it("the opener stays while the room lives (expiry - 1 ms) and is cleared at the expiry; the day count stays", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    expect((await record(T))!.opener, "set by the room.open").toBeDefined();
    const armed = await alarm();
    expect(armed, "an alarm is set for the room").not.toBeNull();
    expect(armed!, "due at most 300 s after the expiry").toBeLessThanOrEqual(T0 + ROOM_TTL + 300_000);
    expect(armed!, "never before the expiry").toBeGreaterThanOrEqual(T0 + ROOM_TTL);

    await setClock(T0 + ROOM_TTL - 1);
    await runDurableObjectAlarm(stub());
    expect((await record(T))!.opener, "OFF point: room still live").toBeDefined();

    await setClock(T0 + ROOM_TTL);
    await runDurableObjectAlarm(stub());
    const rec = await record(T);
    expect(rec, "the day record stays until 00:00 UTC").toBeDefined();
    expect(rec!.opener, "ON point: room over").toBeUndefined();
  });

  // Oracle: the cost rule of ADR 0008 ("Requests": a free quota of 100,000 DO requests a day, each alarm run is one request): rooms that expire close together share one run.
  // Three rooms opened a minute apart: one run at the first deadline clears all three, and the next alarm is the one of 00:00 UTC.
  it("rooms that expire within the slack of the first one are cleared by one alarm run", async () => {
    const toks: string[] = [];
    for (let i = 0; i < 3; i++) {
      await setClock(T0 + i * 60_000);
      const { A, T } = await pair();
      expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
      toks.push(T);
    }
    const first = (await alarm())!;
    expect(first, "a later room does not push the alarm back: it stays within 300 s of the first expiry").toBeLessThanOrEqual(T0 + ROOM_TTL + 300_000);
    await setClock(first);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    for (const T of toks) expect((await record(T))!.opener, "cleared by the one run").toBeUndefined();
    expect(await alarm(), "next: the day records at 00:00 UTC").toBe(MIDNIGHT);
  });
});

describe("a room is not opened for a pair that is gone when the rate limiter answers", () => {
  // Review nit: `roomOpen` checked the holders before `await checkLimit(...)` and never again. Oracle: spec, "Open a room", check 3: a room needs another holder of the token with another IP pseudonym; `turn()`
  // checks again after its own await (`hasTwoPseudonyms`) and answers `no_peer`. A room record that no peer can use would count against the opener's cap of 3 open rooms.
  it("the peer leaves while the limiter answers: the opener gets no_peer and no room record is made", async () => {
    await setClock(T0);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    await patchEnv({ RELAY_MODE: "both", RL_TURN: { limit: async () => { await gate; return { success: true }; } } });
    const { A, B, T } = await pair();
    A.send({ t: "room.open", id: 77, token: T });
    await settle(50);
    B.close();
    await A.waitFor((f) => f.t === "presence" && f.off.includes(T));
    release();
    expect(await A.waitFor((f) => f.id === 77)).toEqual({ t: "error", id: 77, code: "no_peer" });
    expect(await record(T), "no room for a pair that is gone").toBeUndefined();
  });
  it("the opener unsubscribes while the limiter answers: not_subscribed, and no room record", async () => {
    await setClock(T0);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    await patchEnv({ RELAY_MODE: "both", RL_TURN: { limit: async () => { await gate; return { success: true }; } } });
    const { A, T } = await pair();
    A.send({ t: "room.open", id: 78, token: T });
    await settle(50);
    expect((await A.request({ t: "unsubscribe", tokens: [T] })).t).toBe("ok");
    release();
    expect(await A.waitFor((f) => f.id === 78)).toEqual({ t: "error", id: 78, code: "not_subscribed" });
    expect(await record(T)).toBeUndefined();
  });
  it("the control: with the peer still there the same call opens the room", async () => {
    await setClock(T0);
    await patchEnv({ RELAY_MODE: "both", RL_TURN: { limit: async () => ({ success: true }) } });
    const { A, T } = await pair();
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    expect(await record(T)).toBeDefined();
  });
});

describe("a TURN credential is forgotten at its expiry", () => {
  // Oracle: spec, "TURN credentials", Revoke: "It forgets every credential at its expiry." and "Privacy constraints": a user name lives "until the credential expires or is revoked";
  // ADR 0007 D17: "until the credential expires, at most 600 s, or is revoked". Expiry = issue time + 600,000 ms; a credential past its expiry is no credential (`r.e > now` keeps it).
  // ON point: issue + 600,000 ms. OFF point: 1 ms before. Contribution: the credential sweep of `sweepRetention` and its deadline.
  it("with no later frame, the credential and its index entry are gone at issue + 600,000 ms, not at issue + 599,999 ms", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect((await credsOf(A)).attached, "issued").toHaveLength(1);
    expect(await alarm(), "the alarm is due at the expiry of the credential").toBe(T0 + CRED_TTL);

    await setClock(T0 + CRED_TTL - 1);
    await runDurableObjectAlarm(stub());
    expect((await credsOf(A)).attached, "OFF point: 1 ms before the expiry").toHaveLength(1);

    await setClock(T0 + CRED_TTL);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await credsOf(A), "ON point: the expiry").toEqual({ attached: undefined, owners: 0 });
    expect(await alarm(), "nothing left to retain").toBeNull();
  });

  // Review nit: a connection with credentials on two tokens that expire in the same run left its owner entry on the second token. Oracle: as above ("It forgets every credential at its expiry"); the index
  // `credOwners` names a connection only while it holds a credential of that token (its comment), so no entry may stay once no credential is left.
  it("a connection with a credential on each of two tokens: both expire in one run, and no owner entry stays", async () => {
    await setClock(T0);
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const [T1, T2] = [freshB16(), freshB16()];
    for (const T of [T1, T2]) {
      await A.request({ t: "subscribe", tokens: [T] });
      await B.request({ t: "subscribe", tokens: [T] });
      expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    }
    expect((await credsOf(A)).owners, "issued on two tokens").toBe(2);
    await setClock(T0 + CRED_TTL);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await credsOf(A), "both credentials gone in one run").toEqual({ attached: undefined, owners: 0 });
  });

  it("the alarm follows the credentials one by one: a second credential issued 1,000 ms later is forgotten 1,000 ms later", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    await setClock(T0 + 1_000);
    const spy = await countSetAlarm();
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect(await spy.stop(), "the second credential expires later than the alarm: no second written row").toBe(0);
    expect((await credsOf(A)).attached).toHaveLength(2);
    expect(await alarm(), "the earlier expiry first").toBe(T0 + CRED_TTL);
    await setClock(T0 + CRED_TTL);
    await runDurableObjectAlarm(stub());
    expect((await credsOf(A)).attached, "only the second is left").toHaveLength(1);
    expect(await alarm()).toBe(T0 + 1_000 + CRED_TTL);
    await setClock(T0 + 1_000 + CRED_TTL);
    await runDurableObjectAlarm(stub());
    expect((await credsOf(A)).attached).toBeUndefined();
  });

  // Oracle: as the test above; the clock of the test goes back by 1 ms (the smallest step), so the second credential expires 1 ms before the alarm that the first one set.
  // The alarm must follow the earliest expiry: a credential may not outlive its 600 s by being later in the table.
  it("a credential that expires 1 ms before the armed alarm moves the alarm forward", async () => {
    await setClock(T0 + 1);
    const { A, T } = await pair();
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect(await alarm()).toBe(T0 + 1 + CRED_TTL);
    await setClock(T0);
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    expect(await alarm()).toBe(T0 + CRED_TTL);
  });

  // Oracle: spec, "Failure modes", row "DO hibernates and wakes": the records for the revoke are rebuilt from the attachments; the alarm lives in storage, so it also wakes an evicted object.
  it("an eviction between the issue and the expiry changes nothing: the woken object forgets the credential at the expiry", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    await evictDurableObject(stub());
    await setClock(T0 + CRED_TTL);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await credsOf(A)).toEqual({ attached: undefined, owners: 0 });
  });
});

describe("the retention alarm and the mailbox clean-up share the one alarm", () => {
  // Oracle: spec, "Invite mailbox", Lifetime: a mailbox lives 48 hours from its offer and the clean-up alarm is "set to the earliest remaining expiry plus 30 minutes"
  // (172,800,000 ms + 1,800,000 ms). A retention deadline that comes earlier moves the alarm forward; the run at that deadline must set the mailbox deadline again.
  it("a room that opens after a mailbox offer moves the alarm forward, and the runs end with the alarm at the mailbox deadline", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    expect((await A.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A })).t).toBe("ok");
    const mailboxDeadline = T0 + 172_800_000 + 1_800_000;
    expect(await alarm(), "the offer sets the clean-up alarm").toBe(mailboxDeadline);
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    const moved = await alarm();
    expect(moved, "the room's deadline is earlier").toBeLessThanOrEqual(T0 + ROOM_TTL + 300_000);
    await setClock(moved!);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await alarm(), "next: the day record at 00:00 UTC, still before the mailbox deadline").toBe(MIDNIGHT);
    closeAll();
    await settle();
    await setClock(MIDNIGHT);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await record(T)).toBeUndefined();
    expect(await alarm(), "only the mailbox is left").toBe(mailboxDeadline);
  });
});

describe("a retention deadline later than the mailbox deadline leaves the alarm alone", () => {
  // Oracle: spec, "Invite mailbox", Lifetime: rows are deleted at the latest 1 hour after their expiry; the alarm is "set to the earliest remaining expiry plus 30 minutes".
  // A mailbox that expires 60,000 ms after the clock of the test is due at +1,860,000 ms; a room opened now has its deadline at +7,500,000 ms and must not postpone it.
  it("an offer that expires in 60 s keeps its alarm when a room opens", async () => {
    await setClock(T0 - 172_800_000 + 60_000);
    const { A, T } = await pair();
    expect((await A.request({ t: "mailbox.write", inviteId: freshB32(), slot: "offer", blob: "AA", verifier: VER_A })).t).toBe("ok");
    expect(await alarm()).toBe(T0 + 60_000 + 1_800_000);
    await setClock(T0);
    expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
    expect(await alarm(), "the mailbox deadline is earlier and stays").toBe(T0 + 60_000 + 1_800_000);
  });
});

describe("no alarm where nothing is retained, and no failure where the alarm cannot be set", () => {
  // Oracle: spec criterion 39 and goal e ("claim, subscribe, unsubscribe, relay and ping make no storage call") and ADR 0008 (free quota of rows and requests): an alarm costs a written row and a run, so it is set only when there is something to end.
  it("claim, subscribe and relay leave the object without an alarm", async () => {
    const { A, B, T } = await pair();
    expect((await A.request({ t: "relay", token: T, blob: "AA" })).t).toBe("ok");
    await B.sync();
    expect(await alarm()).toBeNull();
  });

  // Oracle: spec, "Failure modes", row on the spending limit: "`room.open` ... use no storage ... still opens rooms"; a storage call that throws must not stop the room.
  it("room.open and turn still answer when the alarm cannot be read or set", async () => {
    await setClock(T0);
    const { A, T } = await pair();
    await runInDurableObject(stub(), (_i: Rendezvous, state) => {
      const s = state.storage as unknown as { getAlarm: () => unknown; setAlarm: () => unknown };
      s.getAlarm = () => { throw new Error("alarm down"); };
      s.setAlarm = () => { throw new Error("alarm down"); };
    });
    try {
      expect((await A.request({ t: "room.open", token: T })).t).toBe("room");
      expect((await A.request({ t: "turn", token: T })).t).toBe("turn");
    } finally {
      await evictDurableObject(stub()); // drops the patched storage object with the instance
    }
  });
});
