// Stateful model-based test of the Durable Object (skill `testing`, references/stateful-testing.md).
//
// The MODEL is written from the spec, never from the code:
//   docs/plans/2026-12-06-signal-worker.spec.md, sections "Presence, relay and the 200-token limit", "Connection ID",
//   "Invite mailbox" (the table of checks, "Lifetime, one rule", "Cost bound"), "TURN credentials", "Failure modes".
// Oracle for every expected value below: the model's own derivation from those sections (named per command).
//
// Operations: connect, close, replace (claim of an ID that another connection holds), second claim, subscribe,
// unsubscribe, relay, turn, mailbox write/get/delete, advance the clock, run the clean-up alarm, evict the object
// (hibernation), and a storage fault in the k-th SQL call of a mailbox write or delete.
// Invariants after every step (goal a, "Counter invariant"): the counter 'mailbox' equals the number of mailbox rows,
// the rows are exactly the mailboxes that the model stored (live and not yet cleaned up), and the TURN counter row
// equals the credentials issued on the latest UTC day.
//
// Idle timeout (spec "Connections", D1): an upgrade closes, with 4001, every connection that holds no token and has sent no frame for 60 s. The model
// records the simulated time at the end of each client command as that client's last frame. The DO reads the clock a few times per frame, so the true
// last frame lies a few seconds earlier; a command whose upgrade would meet a tokenless client between 30 s and 90 s of idleness is not run (precondition),
// so that the model never guesses the boundary. The boundary itself is tested in closed-and-idle.test.ts (criterion 48).
//
// Determinism: fixed fast-check seed (logged), simulated clock that advances 1,000 ms per read plus explicit jumps.
// The model keeps mailbox boundaries >= 15 minutes away from every instant it checks, because the drift per frame is a few seconds.
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rendezvous } from "../../src/rendezvous";
import {
  CAP_A,
  CAP_B,
  CAP_WRONG,
  closeAll,
  connect,
  freshB16,
  freshB32,
  freshIp,
  stub,
  VER_A,
  VER_B,
  VER_WRONG,
  type Client,
  type Frame,
} from "../support/client";
import { fc, params } from "../support/prop";
import { b64urlEncode } from "../../src/protocol";

const H = 3_600_000;
const MIN = 60_000;
const TTL = 172_800_000; // spec, "Lifetime, one rule"
const TICK = 1000;
/**
 * Start of the simulated clock: a fixed instant, mid-day UTC, far from midnight and from every boundary the model keeps away from. It lies far in the real future on purpose:
 * the object arms its clean-up alarm at the later of the simulated expiry and the REAL now plus 1 s (`Date.now()`), so a base in the real past would let the alarm fire on its
 * own between two commands, with the simulated clock, and purge mailboxes that the model keeps.
 */
const BASE = Date.UTC(2100, 0, 5, 12, 0, 0);
// Owner decision D9 (spec "TURN credentials"): at most 10 credentials in any window of 600 s, all users together. Written here from the spec, not imported from the code under test.
const WINDOW_MAX = 10;
const WINDOW_MS = 600_000;

// ---- the verifier of each capability: SHA-256 computed outside the code under test (see support/client.ts) ----
const VERIFIER_OF: Record<string, string> = { [CAP_A]: VER_A, [CAP_B]: VER_B, [CAP_WRONG]: VER_WRONG };
const CAPS = [CAP_A, CAP_B, CAP_WRONG] as const;
const VERIFIERS = [VER_A, VER_B, VER_WRONG] as const;
const SLOT_ORDER = ["offer", "answer", "confirm", "sasOkB", "sasOkA"] as const;
type SlotName = (typeof SLOT_ORDER)[number];

// ---- simulated clock of the Durable Object ----
interface Sim { base: number; jump: number; drift: number }
async function installClock(sim: Sim): Promise<void> {
  await runInDurableObject(stub(), (inst: Rendezvous) => {
    (inst as { now: () => number }).now = () => {
      sim.drift += TICK;
      return sim.base + sim.jump + sim.drift;
    };
  });
}
const simNow = (s: Sim) => s.base + s.jump + s.drift;

// ---- the model ----
interface MClient {
  connId: string;
  ip: string;
  /** Simulated time at the end of this client's last command (an upper bound of the time of its last frame). */
  lastAt: number;
  held: Set<string>;
  /** Push frames (no id) that this client must have received, in order. */
  expected: Frame[];
}
interface MBox { expiry: number; va: string; vb: string | null; slots: Record<SlotName, string | null> }

const SLOTS_N = 5;
const TOKENS_N = 2;
const IPS_N = 3;
const INVITES_N = 2;

class Model {
  clients: (MClient | null)[] = Array.from({ length: SLOTS_N }, () => null);
  /** Rows stored (live or expired but not yet cleaned up), by invite ID. */
  boxes = new Map<string, MBox>();
  /** Model time: the explicit jumps only; real drift is a few seconds, smaller than every margin the model keeps. */
  t: number;
  turnDay = "";
  turnCount = 0;
  /** Credentials issued since the last `Advance`, all users together (spec "TURN credentials", owner decision D9: at most 10 in any 600 s). Every jump is at least 37 minutes, so a jump empties the window and, without a jump, all of them are in it (the drift of one run stays far below 600 s, asserted in `Turn`). */
  windowCount = 0;
  /** Limiter budgets are per IP pseudonym (spec "Rate limits"): RL_MAILBOX 10 and RL_TURN 5 a minute. Counted per address; the model stays below both. */
  mbOps = new Map<string, number>();
  turnOps = new Map<string, number>();
  /** The simulated clock of the Durable Object; set by the test before the first command. */
  sim: Sim | null = null;
  constructor(readonly baseMs: number, readonly tokens: string[], readonly invites: string[], readonly ips: string[]) {
    this.t = baseMs;
  }
  holders(tok: string): MClient[] {
    return this.clients.filter((c): c is MClient => c !== null && c.held.has(tok));
  }
  live(inv: string): MBox | undefined {
    const b = this.boxes.get(inv);
    return b !== undefined && this.t < b.expiry ? b : undefined;
  }
  /** Spec "Presence": the remaining sole holder of each token in `tokens` learns that it is alone, in one frame per holder. */
  notifyOff(tokens: string[]): void {
    const per = new Map<MClient, string[]>();
    for (const t of tokens) {
      const hs = this.holders(t);
      if (hs.length === 1) per.set(hs[0]!, [...(per.get(hs[0]!) ?? []), t]);
    }
    for (const [c, off] of per) c.expected.push({ t: "presence", on: [], off: off.sort() });
  }
  /** A closed connection leaves all its tokens. */
  remove(slot: number): MClient {
    const c = this.clients[slot]!;
    const tokens = [...c.held];
    c.held.clear();
    this.clients[slot] = null;
    this.notifyOff(tokens);
    return c;
  }
  /** No tokenless client is near the 60 s of the idle timeout, so that an upgrade closes exactly the ones that the model says. */
  upgradeUnambiguous(): boolean {
    if (this.sim === null) return true;
    const now = simNow(this.sim);
    // 60 s without a token (4001) and 30 minutes with one (4004; owner's decision D11): the model stays away from both boundaries
    return this.clients.every((c) => c === null || (c.held.size > 0 ? now - c.lastAt < 1_770_000 || now - c.lastAt > 1_830_000 : now - c.lastAt < 30_000 || now - c.lastAt > 90_000));
  }
  /** Spec "Connections", idle timeouts: the slots whose connection an upgrade now closes, with 4001 (no token, 60 s) or 4004 (a token, 30 minutes). */
  idleSlots(): number[] {
    return this.idleCloses().map((x) => x.slot);
  }
  idleCloses(): { slot: number; code: number }[] {
    if (this.sim === null) return [];
    const now = simNow(this.sim);
    return this.clients.flatMap((c, slot) => {
      if (c === null) return [];
      if (c.held.size === 0) return now - c.lastAt >= 60_000 ? [{ slot, code: 4001 }] : [];
      return now - c.lastAt >= 1_800_000 ? [{ slot, code: 4004 }] : [];
    });
  }
  // Time must stay >= 10 minutes away from every expiry the model will compare against.
  safeJump(j: number): boolean {
    const t = this.t + j;
    return [...this.boxes.values()].every((b) => Math.abs(t - b.expiry) > 15 * MIN) && !nearMidnight(t);
  }
}
const nearMidnight = (t: number) => {
  const d = t % (24 * H);
  return d < 10 * MIN || d > 24 * H - 10 * MIN;
};
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

interface Real {
  clients: (Client | null)[];
  sim: Sim;
  fetchSpy: ReturnType<typeof vi.spyOn>;
}

const norm = (f: Frame): Frame => (f.t === "presence" ? { ...f, on: [...f.on].sort(), off: [...f.off].sort() } : f);
const pushFrames = (c: Client): Frame[] => c.frames.filter((f) => f.t !== "hello" && f.id === undefined).map(norm);
const sqlOf = <T>(fn: (s: SqlStorage) => T) => runInDurableObject(stub(), (_i: Rendezvous, st) => fn(st.storage.sql));

async function waitForPush(m: MClient, c: Client): Promise<void> {
  await vi.waitFor(() => expect(pushFrames(c).length, `frames of ${m.connId}`).toBeGreaterThanOrEqual(m.expected.length), { timeout: 4000, interval: 5 });
}
async function settle(model: Model, real: Real): Promise<void> {
  for (let i = 0; i < SLOTS_N; i++) {
    const m = model.clients[i];
    const c = real.clients[i];
    if (m && c) await waitForPush(m, c);
  }
}

interface Cmd extends fc.AsyncCommand<Model, Real> {}

const pickSlot = fc.integer({ min: 0, max: SLOTS_N - 1 });
const pickTok = fc.integer({ min: 0, max: TOKENS_N - 1 });
const pickIp = fc.integer({ min: 0, max: IPS_N - 1 });
const pickInv = fc.integer({ min: 0, max: INVITES_N - 1 });
const blobOf = (seed: number, len: number) => b64urlEncode(new Uint8Array(len).fill(seed & 255));

function connected(m: Model, s: number): boolean {
  return m.clients[s] !== null;
}

/**
 * The upgrade of a new connection closes the idle ones (spec "Connections", idle timeout): the model removes them, and the real clients must see their close code.
 * The frames that each victim is owed before the sweep are recorded first (see `expectDroppedFrames`).
 */
function applyIdleSweep(m: Model, r: Real): () => Promise<void> {
  const closed = m.idleCloses().map(({ slot: i, code }) => ({ i, code, owed: m.clients[i]!.expected.length, old: m.remove(i), c: r.clients[i]! }));
  for (const { i } of closed) r.clients[i] = null;
  // Call after the upgrade: the close comes with it.
  return async () => {
    for (const { i, code, old, c, owed: before } of closed) {
      expect((await c.waitClosed()).code, `idle slot ${i}`).toBe(code);
      tally.set("IdleClose", (tally.get("IdleClose") ?? 0) + 1);
      expectDroppedFrames(pushFrames(c), old, before);
    }
  };
}

/**
 * Spec "Connections", Drop: a drop releases the tokens of the dropped connection, so that each remaining holder that is now alone on a token gets `off`. An upgrade
 * that closes several idle connections drops them one after the other, in an order that the spec does not fix (workerd lists the sockets in an order of its own: here,
 * the newest first). So which of the connections dropped in the same sweep is the lone holder of a token for a moment, and gets `off` for it before its own close, is
 * unspecified; the model removes them in slot order and cannot know. What the spec does fix: the frames owed before the sweep come first and unchanged, and anything
 * after them is an `off`-only presence frame. Connections that survive the sweep are checked exactly, as before.
 */
function expectDroppedFrames(real: Frame[], old: MClient, owed: number): void {
  const before = old.expected.slice(0, owed).map(norm);
  expect(real.slice(0, owed), `frames of ${old.connId} before the sweep`).toEqual(before);
  for (const f of real.slice(owed)) {
    expect(f.t, `frame of ${old.connId} during the sweep`).toBe("presence");
    if (f.t === "presence") expect({ on: f.on, offNotEmpty: f.off.length > 0 }, `frame of ${old.connId} during the sweep carries only off`).toEqual({ on: [], offNotEmpty: true });
  }
}

class Connect implements Cmd {
  constructor(readonly s: number, readonly ipIdx: number = 0) {}
  check = (m: Model) => !connected(m, this.s) && m.upgradeUnambiguous();
  async run(m: Model, r: Real) {
    const connId = freshB16();
    const ip = m.ips[this.ipIdx]!;
    const verifySweep = applyIdleSweep(m, r);
    const c = await connect(ip, undefined, connId);
    await verifySweep();
    r.clients[this.s] = c;
    m.clients[this.s] = { connId, ip, lastAt: simNow(r.sim), held: new Set(), expected: [] };
  }
  toString = () => `connect(${this.s}, ip ${this.ipIdx})`;
}

class Close implements Cmd {
  constructor(readonly s: number) {}
  check = (m: Model) => connected(m, this.s);
  async run(m: Model, r: Real) {
    const old = m.remove(this.s);
    const c = r.clients[this.s]!;
    r.clients[this.s] = null;
    c.close();
    await c.waitClosed();
    expect(pushFrames(c)).toEqual(old.expected.map(norm));
    await settle(m, r);
  }
  toString = () => `close(${this.s})`;
}

/** Spec "Connection ID": a newer connection that claims an ID closes the older one with 4000 (whatever the IP pseudonyms); the older leaves its tokens. */
class Replace implements Cmd {
  constructor(readonly s: number, readonly ipIdx: number) {}
  // The replaced connection must not be idle: an idle one is closed by the upgrade with 4001 before the claim, and nothing is left to replace.
  check = (m: Model) => connected(m, this.s) && m.upgradeUnambiguous() && !m.idleSlots().includes(this.s);
  async run(m: Model, r: Real) {
    const old = m.clients[this.s]!;
    const oldC = r.clients[this.s]!;
    // Order of the real object: the upgrade drops the idle connections first (spec "Connections", idle timeout), the claim that follows drops the old connection.
    // The old one is no sweep victim (the precondition), but it can be the lone holder that the sweep leaves, and then it gets `off` before its own close.
    const verifySweep = applyIdleSweep(m, r);
    m.remove(this.s);
    const ip = m.ips[this.ipIdx]!;
    const c = await connect(ip, undefined, old.connId);
    await verifySweep();
    expect((await oldC.waitClosed()).code).toBe(4000);
    expect(pushFrames(oldC)).toEqual(old.expected.map(norm));
    r.clients[this.s] = c;
    m.clients[this.s] = { connId: old.connId, ip, lastAt: simNow(r.sim), held: new Set(), expected: [] };
    await settle(m, r);
  }
  toString = () => `replace(${this.s}, ip ${this.ipIdx})`;
}

/** Spec "Connection ID": a second claim gets bad_request and changes nothing. */
class ClaimAgain implements Cmd {
  constructor(readonly s: number, readonly other: boolean) {}
  check = (m: Model) => connected(m, this.s);
  async run(m: Model, r: Real) {
    const c = r.clients[this.s]!;
    const reply = await c.request({ t: "claim", connId: this.other ? freshB16() : m.clients[this.s]!.connId });
    expect(reply).toMatchObject({ t: "error", code: "bad_request" });
  }
  toString = () => `claimAgain(${this.s}, other=${this.other})`;
}

class Subscribe implements Cmd {
  constructor(readonly s: number, readonly toks: number[]) {}
  check = (m: Model) => connected(m, this.s);
  async run(m: Model, r: Real) {
    const me = m.clients[this.s]!;
    const distinct = [...new Set(this.toks)].map((i) => m.tokens[i]!);
    const fresh = distinct.filter((t) => !me.held.has(t));
    const full = fresh.some((t) => m.holders(t).length >= 4);
    const reply = await r.clients[this.s]!.request({ t: "subscribe", tokens: this.toks.map((i) => m.tokens[i]!) });
    if (full) {
      // Spec: a subscribe that contains a full token fails as a whole with token_full and changes nothing.
      expect(reply).toMatchObject({ t: "error", code: "token_full" });
    } else {
      expect(reply.t).toBe("ok");
      const lone = new Map<MClient, string[]>();
      for (const t of fresh) {
        const hs = m.holders(t);
        if (hs.length === 1) lone.set(hs[0]!, [...(lone.get(hs[0]!) ?? []), t]);
        me.held.add(t);
      }
      // Spec "Server to client", row presence: `on` lists every distinct token of this subscribe that another connection holds.
      me.expected.push({ t: "presence", on: distinct.filter((t) => m.holders(t).length >= 2).sort(), off: [] });
      for (const [c, on] of lone) c.expected.push({ t: "presence", on: on.sort(), off: [] });
    }
    await settle(m, r);
  }
  toString = () => `subscribe(${this.s}, ${JSON.stringify(this.toks)})`;
}

/** Every open connection subscribes the same token in turn: the 5th holder meets the cap of 4 (spec: `token_full`). */
class SubscribeAll implements Cmd {
  constructor(readonly tok: number) {}
  check = (m: Model) => m.clients.some((c) => c !== null);
  async run(m: Model, r: Real) {
    for (let s = 0; s < SLOTS_N; s++) if (m.clients[s]) await new Subscribe(s, [this.tok]).run(m, r);
  }
  toString = () => `subscribeAll(tok ${this.tok})`;
}

class Unsubscribe implements Cmd {
  constructor(readonly s: number, readonly toks: number[]) {}
  check = (m: Model) => connected(m, this.s);
  async run(m: Model, r: Real) {
    const me = m.clients[this.s]!;
    const reply = await r.clients[this.s]!.request({ t: "unsubscribe", tokens: this.toks.map((i) => m.tokens[i]!) });
    expect(reply.t).toBe("ok");
    // Spec: unsubscribe of a token not held is a no-op.
    const released = [...new Set(this.toks.map((i) => m.tokens[i]!))].filter((t) => me.held.has(t));
    for (const t of released) me.held.delete(t);
    m.notifyOff(released);
    await settle(m, r);
  }
  toString = () => `unsubscribe(${this.s}, ${JSON.stringify(this.toks)})`;
}

class Relay implements Cmd {
  constructor(readonly s: number, readonly tok: number, readonly size: number, readonly seed: number) {}
  check = (m: Model) => connected(m, this.s);
  async run(m: Model, r: Real) {
    const me = m.clients[this.s]!;
    const token = m.tokens[this.tok]!;
    const blob = blobOf(this.seed, this.size);
    const reply = await r.clients[this.s]!.request({ t: "relay", token, blob });
    const others = m.holders(token).filter((c) => c !== me);
    if (!me.held.has(token)) expect(reply).toMatchObject({ t: "error", code: "not_subscribed" });
    else if (others.length === 0) expect(reply).toMatchObject({ t: "error", code: "no_peer" });
    else {
      expect(reply.t).toBe("ok");
      // Spec: relay reaches every other holder without sender information.
      for (const c of others) c.expected.push({ t: "relay", token, blob });
    }
    await settle(m, r);
  }
  toString = () => `relay(${this.s}, tok ${this.tok}, ${this.size} bytes)`;
}

/** Spec "TURN credentials": needs the token and a holder of another IP pseudonym; one credential per success. */
class Turn implements Cmd {
  constructor(readonly s: number, readonly tok: number) {}
  check = (m: Model) => connected(m, this.s) && (m.turnOps.get(m.clients[this.s]!.ip) ?? 0) < 5 && !nearMidnight(m.t);
  async run(m: Model, r: Real) {
    const me = m.clients[this.s]!;
    m.turnOps.set(me.ip, (m.turnOps.get(me.ip) ?? 0) + 1);
    const token = m.tokens[this.tok]!;
    const reply = await r.clients[this.s]!.request({ t: "turn", token });
    // Spec "TURN credentials": the peer must hold the token from ANOTHER IP pseudonym.
    const others = m.holders(token).filter((c) => c !== me && c.ip !== me.ip);
    if (!me.held.has(token)) expect(reply).toMatchObject({ t: "error", code: "not_subscribed" });
    else if (others.length === 0) expect(reply).toMatchObject({ t: "error", code: "no_peer" });
    else if (m.windowCount >= WINDOW_MAX) { tally.set("TurnBusy", (tally.get("TurnBusy") ?? 0) + 1); expect(reply).toMatchObject({ t: "error", code: "turn_busy" }); } // D9: the 11th credential in 600 s is refused and not counted
    else {
      // The window rows of every earlier command are in the 600 s only while the clock has not jumped: the drift of the run must stay below the window.
      expect(r.sim.drift, "drift of the simulated clock").toBeLessThan(WINDOW_MS / 2);
      expect(reply).toMatchObject({ t: "turn", ttl: 600 });
      m.windowCount++;
      const day = dayOf(m.t);
      if (day !== m.turnDay) { m.turnDay = day; m.turnCount = 0; }
      m.turnCount++;
    }
  }
  toString = () => `turn(${this.s}, tok ${this.tok})`;
}

/** Three rounds of `turn` requests from every connected slot, so that a run reaches the credential window of D9: 5 requests a minute per IP pseudonym and 3 pseudonyms allow 15 credentials in a row, 10 are allowed in 600 s. */
class TurnAll implements Cmd {
  constructor(readonly tok: number) {}
  check = (m: Model) => m.clients.some((c, s) => c !== null && new Turn(s, this.tok).check(m));
  async run(m: Model, r: Real) {
    for (let round = 0; round < 3; round++) {
      for (let s = 0; s < SLOTS_N; s++) {
        if (!new Turn(s, this.tok).check(m)) continue;
        await new Turn(s, this.tok).run(m, r);
        m.clients[s]!.lastAt = simNow(r.sim); // `Checked` does this for commands of one slot; this command sends from several
      }
    }
  }
  toString = () => `turnAll(tok ${this.tok})`;
}

class Advance implements Cmd {
  constructor(readonly jump: number) {}
  check = (m: Model) => m.safeJump(this.jump);
  async run(m: Model, r: Real) {
    m.t += this.jump;
    m.windowCount = 0; // a jump is at least 37 minutes: every credential issued so far is older than 600 s
    r.sim.jump += this.jump;
  }
  toString = () => `advance(${Math.round(this.jump / MIN)} min)`;
}

/** Spec "Cost bound" and "Lifetime": the alarm deletes expired mailboxes; live ones stay. */
class RunAlarm implements Cmd {
  check = () => true;
  async run(m: Model) {
    await runDurableObjectAlarm(stub());
    for (const [inv, b] of [...m.boxes]) if (m.t >= b.expiry) m.boxes.delete(inv);
  }
  toString = () => "runAlarm()";
}

/** Hibernation: all memory is lost, the attachments stay. Nothing observable may change (spec, "Failure modes", row 'DO hibernates and wakes'). */
class Evict implements Cmd {
  check = () => true;
  async run(_m: Model, r: Real) {
    await evictDurableObject(stub());
    await installClock(r.sim);
  }
  toString = () => "evict()";
}

/**
 * Storage fault: code 1 to 3 fails the n-th statement that writes (INSERT, UPDATE or DELETE), code 4 to 7 fails the (code - 3)-th SQL call of any kind.
 * Failing a write after an earlier write of the same request is what shows whether a request is atomic.
 */
function failNthExec(code: number): Promise<void> {
  return runInDurableObject(stub(), (inst: Rendezvous, st) => {
    const sql = st.storage.sql as unknown as { exec: (...a: unknown[]) => unknown };
    const original = sql.exec.bind(sql);
    let calls = 0;
    let writes = 0;
    sql.exec = (...a: unknown[]) => {
      const isWrite = /^\s*(INSERT|UPDATE|DELETE)\b/i.test(String(a[0]));
      calls++;
      if (isWrite) writes++;
      if (code <= 3 ? isWrite && writes === code : calls === code - 3) throw new Error("injected storage failure");
      return original(...a);
    };
    (inst as unknown as { unfail: () => void }).unfail = () => { sql.exec = original; };
  });
}
const unfail = () => runInDurableObject(stub(), (inst: Rendezvous) => (inst as unknown as { unfail?: () => void }).unfail?.());

class MbWrite implements Cmd {
  constructor(readonly s: number, readonly inv: number, readonly slot: SlotName, readonly cap: number, readonly ver: number, readonly seed: number, readonly size: number, readonly fault: number) {}
  check = (m: Model) => connected(m, this.s) && (m.mbOps.get(m.clients[this.s]!.ip) ?? 0) < 9;
  async run(m: Model, r: Real) {
    const me = m.clients[this.s]!;
    m.mbOps.set(me.ip, (m.mbOps.get(me.ip) ?? 0) + 1);
    const inviteId = m.invites[this.inv]!;
    const blob = blobOf(this.seed, this.size);
    const msg: Record<string, unknown> = { t: "mailbox.write", inviteId, slot: this.slot, blob };
    if (this.slot === "offer" || this.slot === "answer") msg.verifier = VERIFIERS[this.ver];
    else msg.cap = CAPS[this.cap];
    if (this.fault > 0) await failNthExec(this.fault);
    const reply = await r.clients[this.s]!.request(msg);
    if (this.fault > 0) await unfail();

    // Expected reply from the spec table "Invite mailbox".
    const box = m.live(inviteId);
    const presented = this.slot === "offer" || this.slot === "answer" ? null : VERIFIER_OF[CAPS[this.cap]!]!;
    let code: string | null;
    switch (this.slot) {
      case "offer": code = box ? "slot_taken" : null; break;
      case "answer": code = !box ? "mailbox_gone" : box.slots.answer !== null ? "slot_taken" : null; break;
      case "confirm": code = !box ? "mailbox_gone" : presented !== box.va ? "bad_capability" : box.slots.confirm !== null ? "slot_taken" : box.slots.answer === null ? "out_of_order" : null; break;
      case "sasOkB": code = !box ? "mailbox_gone" : box.vb === null || presented !== box.vb ? "bad_capability" : box.slots.sasOkB !== null ? "slot_taken" : box.slots.confirm === null ? "out_of_order" : null; break;
      case "sasOkA": code = !box ? "mailbox_gone" : presented !== box.va ? "bad_capability" : box.slots.sasOkA !== null ? "slot_taken" : box.slots.sasOkB === null ? "out_of_order" : null; break;
    }
    if (reply.t === "error" && reply.code === "server_error") {
      // Spec "Failure modes": a failed storage call changes nothing (the state check below proves it).
      expect(this.fault, "server_error without an injected fault").toBeGreaterThan(0);
      return;
    }
    if (code !== null) {
      expect(reply, `${this.slot} on ${inviteId}`).toMatchObject({ t: "error", code });
      return;
    }
    expect(reply.t, JSON.stringify(reply)).toBe("ok");
    if (this.slot === "offer") {
      m.boxes.set(inviteId, { expiry: m.t + TTL, va: VERIFIERS[this.ver]!, vb: null, slots: { offer: blob, answer: null, confirm: null, sasOkB: null, sasOkA: null } });
    } else {
      box!.slots[this.slot] = blob;
      if (this.slot === "answer") box!.vb = VERIFIERS[this.ver]!;
    }
  }
  toString = () => `mailbox.write(${this.s}, inv ${this.inv}, ${this.slot}, cap ${this.cap}, ver ${this.ver}, fault ${this.fault})`;
}

class MbGet implements Cmd {
  constructor(readonly s: number, readonly inv: number) {}
  check = (m: Model) => connected(m, this.s);
  async run(m: Model, r: Real) {
    const inviteId = m.invites[this.inv]!;
    const reply = await r.clients[this.s]!.request({ t: "mailbox.get", inviteId });
    const box = m.live(inviteId);
    if (!box) expect(reply).toMatchObject({ t: "error", code: "mailbox_gone" });
    else {
      expect(reply).toMatchObject({ t: "mailbox", inviteId, slots: box.slots });
      // Spec: a read never returns vA or vB.
      expect(JSON.stringify(reply)).not.toContain(box.va);
    }
  }
  toString = () => `mailbox.get(${this.s}, inv ${this.inv})`;
}

class MbDelete implements Cmd {
  constructor(readonly s: number, readonly inv: number, readonly cap: number, readonly fault: number) {}
  check = (m: Model) => connected(m, this.s) && (m.mbOps.get(m.clients[this.s]!.ip) ?? 0) < 9;
  async run(m: Model, r: Real) {
    const ip = m.clients[this.s]!.ip;
    m.mbOps.set(ip, (m.mbOps.get(ip) ?? 0) + 1);
    const inviteId = m.invites[this.inv]!;
    if (this.fault > 0) await failNthExec(this.fault);
    const reply = await r.clients[this.s]!.request({ t: "mailbox.delete", inviteId, cap: CAPS[this.cap] });
    if (this.fault > 0) await unfail();
    const box = m.live(inviteId);
    const h = VERIFIER_OF[CAPS[this.cap]!]!;
    if (reply.t === "error" && reply.code === "server_error") {
      expect(this.fault).toBeGreaterThan(0);
      return;
    }
    if (!box) expect(reply).toMatchObject({ t: "error", code: "mailbox_gone" });
    else if (h !== box.va) expect(reply).toMatchObject({ t: "error", code: "bad_capability" });
    else {
      expect(reply.t).toBe("ok");
      m.boxes.delete(inviteId);
    }
  }
  toString = () => `mailbox.delete(${this.s}, inv ${this.inv}, cap ${this.cap}, fault ${this.fault})`;
}

const slotName = fc.constantFrom(...SLOT_ORDER);
// Jumps (ms) that never sum to exactly 48 h together with each other: odd minutes keep the model away from boundaries; `safeJump` refuses the rest.
const jump = fc.constantFrom(37 * MIN, 3 * H + 7 * MIN, 11 * H + 13 * MIN, 23 * H + 51 * MIN, 47 * H + 11 * MIN, 49 * H + 3 * MIN);

const cap = fc.constantFrom(0, 0, 1, 2); // the right capability is more likely than the wrong one
const fault = fc.oneof({ weight: 5, arbitrary: fc.constant(0) }, { weight: 2, arbitrary: fc.integer({ min: 1, max: 7 }) });
const toks = (max: number) => fc.array(pickTok, { minLength: 1, maxLength: max });

/** Weighted choice of operations: presence, relay and mailbox traffic dominate, the rare operations (evict, replace, alarm) still occur in every run. */
const rawArbs: { weight: number; arbitrary: fc.Arbitrary<Cmd> }[] = [
  { weight: 1, arbitrary: fc.tuple(pickSlot, pickIp).map(([s, i]) => new Connect(s, i)) },
  { weight: 1, arbitrary: pickSlot.map((s) => new Close(s)) },
  { weight: 1, arbitrary: fc.tuple(pickSlot, pickIp).map(([s, i]) => new Replace(s, i)) },
  { weight: 1, arbitrary: fc.tuple(pickSlot, fc.boolean()).map(([s, o]) => new ClaimAgain(s, o)) },
  { weight: 4, arbitrary: fc.tuple(pickSlot, toks(4)).map(([s, t]) => new Subscribe(s, t)) },
  { weight: 2, arbitrary: fc.tuple(pickSlot, toks(3)).map(([s, t]) => new Unsubscribe(s, t)) },
  { weight: 2, arbitrary: pickTok.map((t) => new SubscribeAll(t)) },
  { weight: 4, arbitrary: fc.tuple(pickSlot, pickTok, fc.integer({ min: 1, max: 40 }), fc.nat(255)).map(([s, t, n, seed]) => new Relay(s, t, n, seed)) },
  { weight: 2, arbitrary: fc.tuple(pickSlot, pickTok).map(([s, t]) => new Turn(s, t)) },
  { weight: 2, arbitrary: pickTok.map((t) => new TurnAll(t)) },
  { weight: 2, arbitrary: jump.map((j) => new Advance(j)) },
  { weight: 1, arbitrary: fc.constant(new RunAlarm()) },
  { weight: 1, arbitrary: fc.constant(new Evict()) },
  { weight: 6, arbitrary: fc.tuple(pickSlot, pickInv, slotName, cap, fc.integer({ min: 0, max: 2 }), fc.nat(255), fc.integer({ min: 1, max: 30 }), fault).map(([s, i, sl, c, v, seed, n, f]) => new MbWrite(s, i, sl, c, v, seed, n, f)) },
  { weight: 6, arbitrary: fc.tuple(pickSlot, pickInv, fc.constantFrom<SlotName>("offer", "offer", "answer"), cap, fc.integer({ min: 0, max: 1 }), fc.nat(255), fc.integer({ min: 1, max: 30 })).map(([s, i, sl, c, v, seed, n]) => new MbWrite(s, i, sl, c, v, seed, n, 0)) },
  // An offer with a failing write (the 1st to 3rd write statement): the request must be atomic, so rows, counter and model stay equal.
  { weight: 3, arbitrary: fc.tuple(pickSlot, pickInv, fc.integer({ min: 0, max: 2 }), fc.nat(255), fc.integer({ min: 1, max: 3 })).map(([s, i, v, seed, f]) => new MbWrite(s, i, "offer", 0, v, seed, 5, f)) },
  { weight: 2, arbitrary: fc.tuple(pickSlot, pickInv).map(([s, i]) => new MbGet(s, i)) },
  { weight: 4, arbitrary: fc.tuple(pickSlot, pickInv, cap, fault).map(([s, i, c, f]) => new MbDelete(s, i, c, f)) },
];

/** Runs the invariants after every command (goal a: counter equals rows; rows equal the model). */
const tally = new Map<string, number>();
class Checked implements Cmd {
  constructor(readonly inner: Cmd) {}
  check = (m: Model) => this.inner.check(m);
  async run(m: Model, r: Real) {
    tally.set(this.inner.constructor.name, (tally.get(this.inner.constructor.name) ?? 0) + 1);
    await this.inner.run(m, r);
    // Every command with a slot `s` sent frames from that slot's connection; SubscribeAll sent them from all. Advance, RunAlarm and Evict sent none.
    const s = (this.inner as { s?: number }).s;
    const touched = this.inner instanceof SubscribeAll ? m.clients : typeof s === "number" ? [m.clients[s]] : [];
    for (const c of touched) if (c) c.lastAt = simNow(r.sim);
    await checkInvariantsLater(m);
  }
  toString = () => this.inner.toString();
}
const weightedCommand = fc.oneof(...rawArbs.map(({ weight, arbitrary }) => ({ weight, arbitrary: arbitrary.map((c): Cmd => new Checked(c)) })));

async function resetStore(): Promise<void> {
  await runInDurableObject(stub(), async (_i: Rendezvous, st) => {
    await st.storage.deleteAlarm();
    const s = st.storage.sql;
    s.exec("DELETE FROM mailbox");
    s.exec("UPDATE counters SET n = 0 WHERE k = 'mailbox'");
    s.exec("DELETE FROM counters WHERE k LIKE 'daily/%'");
    // The credential window (D9) lives in the Durable Object's storage and counts all users together: a credential of an earlier run, issued at an earlier simulated time, would count in this run.
    s.exec("CREATE TABLE IF NOT EXISTS turn_window (id INTEGER PRIMARY KEY, issued TEXT NOT NULL)");
    s.exec("DELETE FROM turn_window");
  });
}

const checkInvariantsLater = (m: Model) => checkInvariants(m);
async function checkInvariants(m: Model): Promise<void> {
  const { rows, counter, turn } = await sqlOf((s) => ({
    rows: s.exec("SELECT invite_id FROM mailbox").toArray().map((r) => r.invite_id as string).sort(),
    counter: s.exec("SELECT n FROM counters WHERE k = 'mailbox'").one().n as number,
    turn: s.exec("SELECT k, n FROM counters WHERE k LIKE 'daily/turn/%'").toArray().map((r) => [r.k, r.n]),
  }));
  // Goal a: the counter equals the number of rows, and the rows are exactly the mailboxes that the model stored.
  expect(counter, "counter 'mailbox' against the number of rows").toBe(rows.length);
  expect(rows, "stored mailboxes").toEqual([...m.boxes.keys()].sort());
  // Spec "TURN credentials": one counted credential per issued one, counter of the latest UTC day only.
  expect(turn).toEqual(m.turnCount > 0 ? [[`daily/turn/${m.turnDay}`, m.turnCount]] : []);
}

describe("stateful model of the Durable Object (spec: presence, relay, claim, mailbox, TURN, hibernation, storage faults)", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ iceServers: [{ urls: ["turn:localhost:3478"], username: "u", credential: "c" }] }), { status: 201 }));
  });
  afterEach(() => {
    closeAll();
    vi.restoreAllMocks();
  });

  it("command sequences agree with the model after every step, and the final frame logs match exactly", async () => {
    await connect().then((c) => c.sync()); // the instance exists and its tables are created
    await fc.assert(
      fc.asyncProperty(fc.commands([weightedCommand], { maxCommands: 40, size: "max" }), async (cmds) => {
        await resetStore();
        const base = BASE; // never the real clock: the time of day decides which jumps `safeJump` allows, so a real base made the sequence of one seed differ from hour to hour
        const sim: Sim = { base, jump: 0, drift: 0 };
        await installClock(sim);
        const model = new Model(base, [freshB16(), freshB16()], [freshB32(), freshB32()], [freshIp(), freshIp(), freshIp()]);
        model.sim = sim;
        const real: Real = { clients: Array(SLOTS_N).fill(null), sim, fetchSpy };
        // Start with all 5 connections open, so that most generated commands have their precondition.
        for (let s = 0; s < SLOTS_N; s++) await new Connect(s, s % IPS_N).run(model, real);
        await fc.asyncModelRun(() => ({ model, real }), cmds);
        await checkInvariants(model);
        await new Promise((r) => setTimeout(r, 25));
        for (let i = 0; i < SLOTS_N; i++) {
          const m = model.clients[i];
          const c = real.clients[i];
          if (m && c) expect(pushFrames(c), `final frames of slot ${i}`).toEqual(m.expected.map(norm));
        }
        closeAll();
        await Promise.all(real.clients.filter((c): c is Client => c !== null).map((c) => c.waitClosed().catch(() => undefined)));
      }),
      { ...params(250), interruptAfterTimeLimit: 110_000 },
    );
    // The generator must have driven the operations that carry the spec rules (filter validation: count before trusting a pass).
    console.info("[model] commands run:", JSON.stringify(Object.fromEntries(tally)));
    for (const name of ["Connect", "Subscribe", "Relay", "MbWrite", "MbGet", "MbDelete", "Evict", "Advance", "RunAlarm", "Turn", "TurnAll", "TurnBusy", "Replace", "IdleClose"]) expect(tally.get(name) ?? 0, name).toBeGreaterThan(0);
  }, 120_000);
});
