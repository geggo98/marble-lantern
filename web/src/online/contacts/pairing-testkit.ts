/**
 * Test doubles for the pairing tests (not production code; no production file imports it).
 *
 * - `FakeServer`: the mailbox table of the P3 spec ("Invite mailbox": five write-once slots; verifier with the offer and the answer, capability with
 *   the later slots; only capA deletes) behind the `MailboxPort` of the shared contract with rule K2 (a refused write that finds the same bytes in the
 *   slot is `accepted`) and K4 (no connection: `retry` or `unknown`, no side effect).
 * - `FakeClock`: manual time and timers.
 * - `Device`: one installation (its own fake IndexedDB, store, clock, port and runner). Two devices share one process, so the global `indexedDB` is a
 *   router that picks the factory of the device whose code is running (AsyncLocalStorage); every callback that a device registers runs in its context.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import type { Bytes, Clock, DeleteOutcome, MailboxPort, ReadOutcome, Slot, WriteAuth, WriteOutcome } from '../contract.ts';
import { createPairing, type LockPort, type Pairing } from './pairing-runner.ts';
import { openStore, optIn, type ContactsStore } from './store.ts';
import { b64url } from './records.ts';

const als = new AsyncLocalStorage<IDBFactory>();
const fallback = new IDBFactory();
let installed = false;
/** Installs the router once per test file. */
export function installRouter(): void {
  if (installed) return;
  installed = true;
  (globalThis as unknown as { indexedDB: unknown }).indexedDB = new Proxy({} as object, {
    get(_t, p) {
      const f = (als.getStore() ?? fallback) as unknown as Record<string | symbol, unknown>;
      const v = f[p];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(f) : v;
    },
  });
}

const sha = (b: Bytes): string => createHash('sha256').update(b).digest('hex');
const hexOf = (b: Bytes): string => Buffer.from(b).toString('hex');
const same = (a: Bytes | null, b: Bytes): boolean => a !== null && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

interface Box {
  vA: string;
  vB: string | null;
  expiry: number;
  slots: Record<Slot, Bytes | null>;
}
export interface Call {
  fn: 'write' | 'read' | 'delete';
  slot?: Slot;
  blob?: Bytes;
  mailboxId: Bytes;
}

export class FakeServer {
  boxes = new Map<string, Box>();
  /** Called before the server handles a write: a test can change the mailbox here, as another client would. */
  beforeWrite: ((slot: Slot, mailboxId: Bytes) => void) | null = null;
  clockNow = () => 0;
  box(mbx: Bytes): Box | undefined {
    const b = this.boxes.get(hexOf(mbx));
    return b && this.clockNow() < b.expiry ? b : undefined;
  }
  write(mbx: Bytes, slot: Slot, blob: Bytes, auth: WriteAuth): 'ok' | 'slot_taken' | 'mailbox_gone' | 'bad_capability' | 'out_of_order' {
    this.beforeWrite?.(slot, mbx);
    const hasV = 'verifier' in auth;
    if (slot === 'offer') {
      if (this.box(mbx)) return 'slot_taken';
      if (!hasV) throw new Error('offer needs a verifier');
      this.boxes.set(hexOf(mbx), { vA: hexOf(auth.verifier), vB: null, expiry: this.clockNow() + 172_800_000, slots: { offer: blob, answer: null, confirm: null, sasOkB: null, sasOkA: null } });
      return 'ok';
    }
    const b = this.box(mbx);
    if (!b) return 'mailbox_gone';
    if (slot === 'answer') {
      if (b.slots.answer) return 'slot_taken';
      if (!hasV) throw new Error('answer needs a verifier');
      b.vB = hexOf(auth.verifier);
      b.slots.answer = blob;
      return 'ok';
    }
    if (hasV) throw new Error('later slots need a capability');
    const h = sha((auth as { cap: Bytes }).cap);
    if (slot === 'confirm' || slot === 'sasOkA') {
      if (h !== b.vA) return 'bad_capability';
    } else if (b.vB === null || h !== b.vB) return 'bad_capability';
    if (b.slots[slot]) return 'slot_taken';
    if (slot === 'confirm' && !b.slots.answer) return 'out_of_order';
    if (slot === 'sasOkB' && !b.slots.confirm) return 'out_of_order';
    if (slot === 'sasOkA' && !b.slots.sasOkB) return 'out_of_order';
    b.slots[slot] = blob;
    return 'ok';
  }
}

export class FakeClock implements Clock {
  t: number;
  private timers: { at: number; run: () => void; id: number }[] = [];
  private next = 1;
  constructor(start: number, private readonly wrap: (f: () => void) => void = (f) => f()) {
    this.t = start;
  }
  now = () => this.t;
  setTimer = (ms: number, run: () => void) => {
    const id = this.next++;
    this.timers.push({ at: this.t + ms, run, id });
    return () => {
      this.timers = this.timers.filter((x) => x.id !== id);
    };
  };
  pending = () => this.timers.length;
  /** Moves time forward and runs every timer that falls due, earliest first. */
  advance(ms: number): void {
    const to = this.t + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const due = this.timers[0];
      if (!due || due.at > to) break;
      this.timers.shift();
      this.t = Math.max(this.t, due.at);
      this.wrap(due.run);
    }
    this.t = to;
  }
  set(to: number): void {
    this.t = to;
  }
}

export interface Port extends MailboxPort {
  calls: Call[];
  connected: boolean;
  needs: number;
  setConnected(v: boolean): void;
  /** The next write of this slot takes effect on the server but its reply is lost. */
  loseAck(slot: Slot): void;
  /** The next write of this slot is refused with rate_limited. */
  rateLimit(slot: Slot, retryAfterS: number): void;
  /** The next write of this slot is refused with mailbox_full (the server's storage for invites is full): a retry that says so (UI spec, gap G8). */
  mailboxFull(slot: Slot): void;
  deleteResult: DeleteOutcome | 'hang';
}

export function fakePort(server: FakeServer, now: () => number, wrap: (f: () => void) => void): Port {
  const lost = new Set<Slot>();
  const limited = new Map<Slot, number>();
  const full = new Set<Slot>();
  const listeners = new Set<() => void>();
  const port: Port = {
    calls: [],
    connected: true,
    needs: 0,
    deleteResult: { kind: 'deleted' },
    setConnected(v) {
      const was = port.connected;
      port.connected = v;
      if (v && !was) for (const l of [...listeners]) wrap(l);
    },
    loseAck: (s) => void lost.add(s),
    rateLimit: (s, n) => void limited.set(s, n),
    mailboxFull: (s) => void full.add(s),
    async write(mailboxId, slot, blob, auth): Promise<WriteOutcome> {
      port.calls.push({ fn: 'write', slot, blob, mailboxId });
      if (!port.connected) return { kind: 'retry', notBefore: now() };
      if (full.delete(slot)) return { kind: 'retry', notBefore: now(), full: true };
      if (limited.has(slot)) {
        const s = limited.get(slot)!;
        limited.delete(slot);
        return { kind: 'retry', notBefore: now() + s * 1000 };
      }
      const r = server.write(mailboxId, slot, blob, auth);
      if (lost.delete(slot)) return { kind: 'retry', notBefore: now() };
      if (r === 'ok') return { kind: 'accepted' };
      if (r === 'slot_taken') {
        const held = server.box(mailboxId)!.slots[slot];
        return same(held, blob) ? { kind: 'accepted' } : { kind: 'final', reason: 'taken' }; // rule K2
      }
      if (r === 'mailbox_gone') return { kind: 'final', reason: 'gone' };
      if (r === 'bad_capability') return { kind: 'final', reason: 'bad-capability' };
      return { kind: 'retry', notBefore: now() }; // out_of_order
    },
    async read(mailboxId): Promise<ReadOutcome> {
      port.calls.push({ fn: 'read', mailboxId });
      if (!port.connected) return { kind: 'retry', notBefore: now() };
      const b = server.box(mailboxId);
      return b ? { kind: 'slots', slots: { ...b.slots } } : { kind: 'gone' };
    },
    async deleteOnce(mailboxId, capA): Promise<DeleteOutcome> {
      port.calls.push({ fn: 'delete', mailboxId });
      if (!port.connected) return { kind: 'unknown' };
      if (port.deleteResult === 'hang') return new Promise(() => undefined);
      const b = server.box(mailboxId);
      if (!b) return { kind: 'gone' };
      if (sha(capA) !== b.vA) return { kind: 'refused' };
      server.boxes.delete(hexOf(mailboxId));
      return port.deleteResult;
    },
    needPairing() {
      port.needs++;
      let done = false;
      return () => {
        if (!done) {
          done = true;
          port.needs--;
        }
      };
    },
    onAvailable(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return port;
}

/** A lock port that serialises per name inside this object (one device = one browser profile). */
export function localLocks(): LockPort {
  const chains = new Map<string, Promise<unknown>>();
  return {
    run<T>(name: string, fn: () => Promise<T>): Promise<T> {
      const prev = chains.get(name) ?? Promise.resolve();
      const next = prev.then(fn, fn);
      chains.set(name, next.catch(() => undefined));
      return next;
    },
  };
}

export class Device {
  readonly factory = new IDBFactory();
  readonly clock: FakeClock;
  readonly port: Port;
  store!: ContactsStore;
  pairing!: Pairing;
  readonly locks = localLocks();
  constructor(readonly name: string, readonly server: FakeServer, start: number, readonly appUrl = 'https://example.test/app/') {
    this.clock = new FakeClock(start, (f) => this.run(f));
    this.port = fakePort(server, () => this.clock.t, (f) => this.run(f));
  }
  /** Runs `fn` in this device's context (its IndexedDB). */
  run<T>(fn: () => T): T {
    return als.run(this.factory, fn);
  }
  async boot(): Promise<void> {
    installRouter();
    await this.run(async () => {
      await optIn('en', this.clock);
      this.store = await openStore(this.clock);
      this.pairing = createPairing({ store: this.store, mailbox: this.port, clock: this.clock, locks: this.locks, appUrl: this.appUrl });
      await this.pairing.start();
    });
  }
  /** A second runner on the same store: a second tab. */
  async secondTab(locks: LockPort = this.locks): Promise<Pairing> {
    return this.run(async () => {
      const p = createPairing({ store: this.store, mailbox: this.port, clock: this.clock, locks, appUrl: this.appUrl });
      await p.start();
      return p;
    });
  }
  /** Reopens the page: a new store and a new runner on the same database; everything in memory is gone. */
  async reload(): Promise<void> {
    await this.run(async () => {
      this.pairing.close();
      this.store.close();
      this.store = await openStore(this.clock);
      this.pairing = createPairing({ store: this.store, mailbox: this.port, clock: this.clock, locks: this.locks, appUrl: this.appUrl });
      await this.pairing.start();
    });
  }
  call<T>(fn: () => Promise<T>): Promise<T> {
    return this.run(fn);
  }
  close(): void {
    this.pairing?.close();
    this.store?.close();
  }
}

export const idOf = (mailboxId: Bytes): string => b64url(mailboxId);
/** Waits (real time) until `check` holds; the fake IndexedDB works on real macrotasks. */
export async function until(check: () => boolean | Promise<boolean>, what = 'condition', ms = 15_000): Promise<void> {
  const t0 = Date.now();
  while (!(await check())) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
