/**
 * Leader and follower tabs: the Web Lock, the BroadcastChannel, the forwarding of a follower's calls and `takeOver()`.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "One connection per installation" (lock `marble-lantern-online`, channel of the same name,
 * tab ID of 16 random bytes in hex, 20 s for a forwarded call, the leader broadcasts its state, a granted waiting request is released at once and the
 * tab ends as `offline-default` with `leaderGone`, `takeOver()` with `steal` in a follower and without a lock request in `replaced`), rule K7, owner
 * decision D8 (a tab never goes online by itself; `takeOver()` is a user action), ADR 0006 "One connection per installation", D13.
 * Rationale: one connection per installation keeps two tabs from answering the same challenge. The facade returned by `createTabbed` is the instance
 * that P5 and P6 hold: it keeps their listeners and needs while the tab changes from leader to follower (a stolen lock) and back (`takeOver()`), and
 * it hands every call to the leader core (`index.ts`) or forwards it to the leader tab. Only the facade touches `navigator.locks` and `BroadcastChannel`;
 * both come in through the `TabsEnv` seam, whose default is the browser's own.
 * Browser support: the Web Locks API is "Baseline Widely available" since March 2022 (MDN, `LockManager.request()`); the oldest versions of the spec
 * (Chrome 69, Firefox 96, Safari 15.4) are listed there too. MDN states no per-version support for the option `steal`; the unit tests cover only the
 * semantics that MDN describes (steal releases a held lock and grants ahead of the queue), and a real browser must confirm it (spec, criterion 55).
 * MDN does not say how the holder of a stolen lock learns it. This code treats any end of the holder's own request that it did not cause (a rejection
 * with `AbortError` according to the W3C Web Locks specification, or a resolution) as "the lock is gone".
 * Limits: a game never runs in a follower tab; `connect`, `expectOffer` and `allowReconnect` refuse there. The needs of a follower live on a lease:
 * the follower repeats them every 10 s and the leader drops them after 30 s of silence, because a crashed tab sends no goodbye (proposal, not in the
 * spec). A browser without Web Locks or `BroadcastChannel` runs the tab alone as the leader: nothing else can coordinate there.
 */
import { ConsentRequiredError, isCurrentConsent } from '../consent.ts';
import { CONNECTION_LOCK, TRANSPORT_CHANNEL, type Bytes, type Clock, type MailboxPort, type StorePort } from '../contract.ts';
import type { OnlineCore } from './index.ts';
import type { PeerSession } from './session.ts';
import type { OnlineState, PresenceState, SendOutcome } from './states.ts';

export interface LockOptionsLike {
  ifAvailable?: boolean;
  steal?: boolean;
  signal?: AbortSignal;
}
/** The subset of `LockManager` that this file uses. */
export interface LockManagerLike {
  request(name: string, options: LockOptionsLike, callback: (lock: object | null) => unknown): Promise<unknown>;
}
export interface ChannelLike {
  postMessage(message: unknown): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  close(): void;
}
/** What a tab needs from the browser; production fills it with `navigator.locks` and `BroadcastChannel`, the tests with fakes. */
export interface TabsEnv {
  locks: LockManagerLike;
  channel(name: string): ChannelLike;
  /** 16 random bytes from `crypto.getRandomValues`, in hex (spec, "One connection per installation"). */
  tabId(): string;
}

export function defaultTabs(): TabsEnv | null {
  const locks = (globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks;
  if (!locks || typeof BroadcastChannel === 'undefined') return null;
  return {
    locks,
    channel: (name) => new BroadcastChannel(name) as unknown as ChannelLike,
    tabId: () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''),
  };
}

/** A game, or a call that needs the leader's sessions, in a tab that is not the leader. */
export class NotLeaderError extends Error {
  constructor() {
    super('this tab is not the leader tab');
    this.name = 'NotLeaderError';
  }
}

export const FORWARD_TIMEOUT_MS = 20_000; // spec: a forwarded call without an answer within 20 s
export const NEEDS_LEASE_MS = 30_000;
export const NEEDS_BEAT_MS = 10_000;
const MAX_NEEDS_PER_TAB = 16;

type NeedKind = 'lobby' | 'game' | 'pairing';
const NEED_KINDS: readonly string[] = ['lobby', 'game', 'pairing'];
const SLOTS: readonly string[] = ['offer', 'answer', 'confirm', 'sasOkB', 'sasOkA'];
const PRESENCE: readonly string[] = ['offline', 'probing', 'online', 'unavailable', 'hidden'];
type Op = 'write' | 'read' | 'deleteOnce' | 'probe';
const OUTCOME_KINDS: Record<Exclude<Op, 'probe'>, readonly string[]> = {
  write: ['accepted', 'final', 'retry'],
  read: ['slots', 'gone', 'retry'],
  deleteOnce: ['deleted', 'gone', 'refused', 'unknown'],
};

export interface TabbedDeps {
  tabs: TabsEnv;
  clock: Clock;
  store: StorePort;
  /** Builds the leader core; it reads the consent itself and throws `ConsentRequiredError` when it is not current. */
  makeCore: () => Promise<OnlineCore>;
}

interface Hold {
  held: boolean;
  byUs: boolean;
  release: () => void;
}
interface Need {
  kind: NeedKind;
  release?: () => void;
}
interface Pending {
  ok: (v: unknown) => void;
  fail: () => void;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isBytes = (v: unknown): v is Bytes => v instanceof Uint8Array;

export async function createTabbed(d: TabbedDeps): Promise<OnlineCore> {
  const { tabs, clock, store } = d;
  const locks = tabs.locks;
  const id = tabs.tabId();
  const channel = tabs.channel(TRANSPORT_CHANNEL);

  let dead = false;
  let gone = false;
  let role: 'leader' | 'follower' = 'follower';
  let core: OnlineCore | null = null;
  let coreOff: (() => void)[] = [];
  let hold: Hold | null = null;
  let waiting: AbortController | null = null;
  let promoting: Promise<void> | null = null;
  let mirror: Record<string, PresenceState> = {};
  let leaderSeen = '';
  let lastPublished = '';
  let seq = 0;
  let cancelBeat: (() => void) | null = null;
  const pending = new Map<number, Pending>();
  const stateListeners = new Set<(s: OnlineState) => void>();
  const appListeners = new Set<(c: string, m: { type: number; sessionId: Bytes; sentAt: number; payload: string }) => void>();
  const incomingListeners = new Set<(s: PeerSession) => void>();
  const availableListeners = new Set<() => void>();
  const needs = new Set<Need>();
  const tabNeeds = new Map<string, { kinds: string; releases: (() => void)[]; cancel: () => void }>();

  const guard = (): void => {
    if (dead) throw new ConsentRequiredError();
  };
  const leading = (): OnlineCore | null => (!dead && role === 'leader' ? core : null);
  const post = (m: Record<string, unknown>): void => {
    if (dead) return;
    try {
      channel.postMessage({ v: 1, ...m });
    } catch {
      // a closed channel: the tab is going away
    }
  };

  // ------------------------------------------------------------------------------------------------------ state
  const state = (): OnlineState => {
    if (dead) return { connection: { kind: 'off' }, contacts: {}, sessions: [] };
    const c = leading();
    if (c) return c.state();
    return { connection: { kind: 'follower' }, contacts: mirror, sessions: [] };
  };
  const postState = (): void => {
    if (leading()) post({ t: 'state', from: id, state: state() });
  };
  const publish = (): void => {
    const s = state();
    const j = JSON.stringify(s);
    if (j === lastPublished) return;
    lastPublished = j;
    postState();
    for (const l of [...stateListeners]) l(s);
  };

  // ------------------------------------------------------------------------------------- a follower's forwarded calls
  function forward<T>(op: Op, args: unknown[], fallback: () => T, valid: (v: unknown) => boolean): Promise<T> {
    if (dead) return Promise.reject(new ConsentRequiredError());
    return new Promise<T>((resolve) => {
      const n = ++seq;
      const cancel = clock.setTimer(FORWARD_TIMEOUT_MS, () => finish(fallback()));
      const finish = (v: T): void => {
        if (!pending.delete(n)) return;
        cancel();
        resolve(v);
      };
      pending.set(n, { ok: (v) => (valid(v) ? finish(v as T) : finish(fallback())), fail: () => finish(fallback()) });
      post({ t: 'req', from: id, n, op, args });
    });
  }
  const failPending = (): void => {
    for (const p of [...pending.values()]) p.fail();
  };
  const retryNow = (): { kind: 'retry'; notBefore: number } => ({ kind: 'retry', notBefore: clock.now() });
  const outcome = (op: Exclude<Op, 'probe'>) => (v: unknown): boolean => isObj(v) && typeof v.kind === 'string' && OUTCOME_KINDS[op].includes(v.kind);

  // -------------------------------------------------------------------------------------------------------- needs
  const takeKind = (kind: NeedKind): (() => void) => {
    const c = core;
    if (!c) return () => undefined;
    return kind === 'pairing' ? c.mailbox.needPairing() : c.need(kind);
  };
  const sendNeeds = (): void => post({ t: 'needs', from: id, kinds: [...needs].map((n) => n.kind) });
  const stopBeat = (): void => {
    cancelBeat?.();
    cancelBeat = null;
  };
  const scheduleBeat = (): void => {
    if (cancelBeat || dead || role !== 'follower' || needs.size === 0) return;
    cancelBeat = clock.setTimer(NEEDS_BEAT_MS, () => {
      cancelBeat = null;
      if (dead || role !== 'follower') return;
      sendNeeds();
      scheduleBeat();
    });
  };
  const attachNeed = (n: Need): void => {
    if (leading()) {
      try {
        n.release = takeKind(n.kind);
      } catch {
        // the core ended meanwhile: the shutdown that follows ends this need
      }
    } else if (!dead) {
      sendNeeds();
      scheduleBeat();
    }
  };
  const addNeed = (kind: NeedKind): (() => void) => {
    const n: Need = { kind };
    needs.add(n);
    attachNeed(n);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      needs.delete(n);
      n.release?.();
      n.release = undefined;
      if (role === 'follower' && !dead) {
        sendNeeds();
        if (needs.size === 0) stopBeat();
      }
    };
  };
  const dropTab = (from: string): void => {
    const t = tabNeeds.get(from);
    if (!t) return;
    tabNeeds.delete(from);
    t.cancel();
    for (const r of t.releases) r();
  };
  const setTabNeeds = (from: string, kinds: string[]): void => {
    if (!leading()) return; // the channel never delivers a tab's own message to that tab
    const key = kinds.slice(0, MAX_NEEDS_PER_TAB).join(',');
    const known = tabNeeds.get(from);
    if (known && kinds.length > 0 && known.kinds === key) {
      // a heartbeat that repeats the taken kinds only renews the lease; it is not a need start
      known.cancel();
      known.cancel = clock.setTimer(NEEDS_LEASE_MS, () => dropTab(from));
      return;
    }
    const releases: (() => void)[] = [];
    for (const k of kinds.slice(0, MAX_NEEDS_PER_TAB)) {
      try {
        releases.push(takeKind(k as NeedKind));
      } catch {
        // the core ended meanwhile
      }
    }
    dropTab(from); // after the new ones are taken, so that the connection never sees zero needs in between
    if (kinds.length === 0) {
      for (const r of releases) r();
      return;
    }
    tabNeeds.set(from, { kinds: key, releases, cancel: clock.setTimer(NEEDS_LEASE_MS, () => dropTab(from)) });
  };

  // ----------------------------------------------------------------------------------- the leader answers a follower
  async function serve(m: Record<string, unknown>): Promise<void> {
    const c = leading();
    if (!c || typeof m.from !== 'string' || typeof m.n !== 'number' || !Array.isArray(m.args)) return;
    const a = m.args as unknown[];
    let result: unknown;
    try {
      if (m.op === 'write' && isBytes(a[0]) && typeof a[1] === 'string' && SLOTS.includes(a[1]) && isBytes(a[2]) && isObj(a[3])) {
        result = await c.mailbox.write(a[0], a[1] as Parameters<MailboxPort['write']>[1], a[2], a[3] as Parameters<MailboxPort['write']>[3]);
      } else if (m.op === 'read' && isBytes(a[0])) {
        result = await c.mailbox.read(a[0]);
      } else if (m.op === 'deleteOnce' && isBytes(a[0]) && isBytes(a[1])) {
        result = await c.mailbox.deleteOnce(a[0], a[1]);
      } else if (m.op === 'probe' && typeof a[0] === 'string') {
        result = await c.probe(a[0]);
      } else {
        return;
      }
    } catch {
      return; // a core that ended gives no answer; the follower's own timer or the end of the leader resolves the call
    }
    post({ t: 'res', to: m.from, n: m.n, result });
  }

  const handle = (data: unknown): void => {
    if (dead || !isObj(data) || data.v !== 1 || typeof data.t !== 'string') return;
    switch (data.t) {
      case 'state': {
        if (role === 'leader' || typeof data.from !== 'string' || data.from === id || !isObj(data.state) || !isObj(data.state.contacts)) return;
        const next: Record<string, PresenceState> = {};
        for (const [k, v] of Object.entries(data.state.contacts)) if (typeof v === 'string' && PRESENCE.includes(v)) next[k] = v as PresenceState;
        mirror = next;
        if (data.from !== leaderSeen) {
          leaderSeen = data.from;
          if (needs.size > 0) sendNeeds(); // a new leader does not know this tab's needs yet
        }
        publish();
        return;
      }
      case 'res':
        if (data.to === id && typeof data.n === 'number') pending.get(data.n)?.ok(data.result);
        return;
      case 'available':
        if (role === 'follower') for (const l of [...availableListeners]) l();
        return;
      case 'hello':
        postState();
        return;
      case 'req':
        void serve(data);
        return;
      case 'needs':
        if (typeof data.from === 'string' && Array.isArray(data.kinds) && data.kinds.every((k) => typeof k === 'string' && NEED_KINDS.includes(k))) setTabNeeds(data.from, data.kinds as string[]);
        return;
      case 'bye':
        if (typeof data.from === 'string') dropTab(data.from);
    }
  };
  channel.onmessage = (ev) => handle(ev.data);

  // ------------------------------------------------------------------------------------------------- the lock
  /** Requests the lock; resolves with the hold when it is granted, with `null` when `ifAvailable` found it held. */
  function request(options: LockOptionsLike): Promise<Hold | null> {
    return new Promise((resolve, reject) => {
      const h: Hold = { held: false, byUs: false, release: () => undefined };
      let settled = false;
      const ended = (): void => {
        if (h.held && !h.byUs) onHoldLost(h);
      };
      try {
        locks
          .request(CONNECTION_LOCK, options, (lock) => {
            if (!lock) {
              settled = true;
              resolve(null);
              return undefined;
            }
            return new Promise<void>((release) => {
              h.held = true;
              h.release = () => {
                h.byUs = true;
                release();
              };
              settled = true;
              resolve(h);
            });
          })
          .then(ended, (e: unknown) => {
            if (!settled) reject(e);
            else ended();
          });
      } catch (e) {
        reject(e);
      }
    });
  }
  /** The lock ended without our release: another tab stole it (a rejection with `AbortError`, W3C Web Locks). */
  function onHoldLost(h: Hold): void {
    if (hold !== h || dead) return;
    hold = null;
    detachCore();
    role = 'follower';
    mirror = {};
    leaderSeen = '';
    for (const n of needs) n.release = undefined;
    publish();
    startFollowing();
  }
  function detachCore(): void {
    for (const off of coreOff) off();
    coreOff = [];
    for (const from of [...tabNeeds.keys()]) dropTab(from);
    const c = core;
    core = null;
    c?.shutdown(); // closes the socket with 1000 and every peer connection in this task
  }
  function startFollowing(): void {
    const ac = new AbortController();
    waiting = ac;
    // Without `ifAvailable` and `steal`, a request with a signal is allowed (MDN, "Exceptions": NotSupportedError only for those two options).
    locks
      .request(CONNECTION_LOCK, { signal: ac.signal }, () => {
        if (waiting === ac) waiting = null;
        onLeaderGone();
        return undefined; // released in the same task: this tab opens nothing
      })
      .catch(() => undefined); // an abort: the tab shut down or took over
    post({ t: 'hello', from: id });
    if (needs.size > 0) {
      sendNeeds();
      scheduleBeat();
    }
  }
  function onLeaderGone(): void {
    if (dead) return;
    gone = true;
    shutdown();
  }

  // --------------------------------------------------------------------------------------- the leader core
  function attachCore(c: OnlineCore): void {
    coreOff = [
      c.subscribe((s) => {
        if (s.connection.kind === 'off') shutdown(); // the core ended on its own (consent withdrawn, data deleted)
        else publish();
      }),
      c.onAppSignal((contact, m) => {
        for (const l of [...appListeners]) l(contact, m);
      }),
      c.onIncomingSession((s) => {
        for (const l of [...incomingListeners]) l(s);
      }),
      c.mailbox.onAvailable(() => {
        post({ t: 'available' });
        for (const l of [...availableListeners]) l();
      }),
    ];
  }
  /** Builds the core under the held lock `h`. `false`: the lock was lost or the tab shut down meanwhile, and nothing stays open. */
  async function becomeLeader(h: Hold): Promise<boolean> {
    hold = h;
    let c: OnlineCore;
    try {
      c = await d.makeCore();
    } catch (e) {
      if (hold === h) hold = null;
      h.release();
      throw e;
    }
    if (c.state().connection.kind === 'off' && !dead) {
      // the core ended while it was built (the consent was withdrawn): it holds nothing, and neither does this tab
      hold = null;
      h.release();
      throw new ConsentRequiredError();
    }
    if (dead || hold !== h) {
      c.shutdown();
      return false;
    }
    stopBeat();
    failPending();
    core = c;
    role = 'leader';
    mirror = {};
    attachCore(c);
    for (const n of needs) attachNeed(n);
    lastPublished = '';
    publish();
    return true;
  }
  async function promote(): Promise<void> {
    waiting?.abort(); // this tab's own waiting request would be granted behind its own lock and look like a gone leader
    waiting = null;
    let h: Hold | null;
    try {
      h = await request({ steal: true });
    } catch (e) {
      // another tab stole the lock before this one ran: this tab stays a follower and waits again
      if (!dead && e instanceof DOMException && e.name === 'AbortError') {
        startFollowing();
        return;
      }
      throw e;
    }
    if (!h) throw new Error('lock request with steal returned no lock');
    if (dead) {
      h.release();
      throw new ConsentRequiredError();
    }
    try {
      await becomeLeader(h);
    } catch (e) {
      shutdown(); // the instance cannot continue: the consent ended
      throw e;
    }
  }

  // ----------------------------------------------------------------------------------------------------- shutdown
  const unsubscribeStore = store.onChange(() => {
    if (leading()) return; // the leader core re-reads the consent itself
    void (async () => {
      try {
        const { record, settings } = await store.consent();
        if (dead || isCurrentConsent(record, settings)) return;
      } catch {
        // a store that cannot be read gives no consent
      }
      shutdown();
    })();
  });
  function shutdown(): void {
    if (dead) return;
    if (role === 'follower') post({ t: 'bye', from: id }); // before `dead`: `post` sends nothing afterwards
    dead = true;
    unsubscribeStore();
    waiting?.abort();
    waiting = null;
    stopBeat();
    failPending();
    detachCore();
    const h = hold;
    hold = null;
    h?.release();
    for (const n of needs) n.release = undefined;
    needs.clear();
    lastPublished = '';
    publish();
    channel.onmessage = null;
    channel.close();
  }

  // ----------------------------------------------------------------------------------------------------- start
  try {
    const h = await request({ ifAvailable: true });
    if (h) {
      if (!(await becomeLeader(h))) startFollowingIfAlive();
    } else {
      startFollowing();
    }
  } catch (e) {
    dead = true;
    unsubscribeStore();
    channel.onmessage = null;
    channel.close();
    throw e;
  }
  function startFollowingIfAlive(): void {
    if (!dead && role === 'follower' && !waiting) startFollowing();
  }

  // ------------------------------------------------------------------------------------------------------- facade
  const mailbox: MailboxPort = {
    write: (mailboxId, slot, blob, auth) => leading()?.mailbox.write(mailboxId, slot, blob, auth) ?? forward('write', [mailboxId, slot, blob, auth], retryNow, outcome('write')),
    read: (mailboxId) => leading()?.mailbox.read(mailboxId) ?? forward('read', [mailboxId], retryNow, outcome('read')),
    deleteOnce: (mailboxId, capA) => leading()?.mailbox.deleteOnce(mailboxId, capA) ?? forward('deleteOnce', [mailboxId, capA], () => ({ kind: 'unknown' as const }), outcome('deleteOnce')),
    needPairing: () => (dead ? () => undefined : addNeed('pairing')),
    onAvailable(listener) {
      if (dead) return () => undefined;
      availableListeners.add(listener);
      return () => void availableListeners.delete(listener);
    },
  };

  return {
    mailbox,
    state,
    subscribe(l) {
      stateListeners.add(l);
      return () => void stateListeners.delete(l);
    },
    need(kind) {
      guard();
      return addNeed(kind);
    },
    async probe(contactId) {
      guard();
      const c = leading();
      return c ? c.probe(contactId) : forward<'online' | 'offline'>('probe', [contactId], () => 'offline', (v) => v === 'online' || v === 'offline');
    },
    async sendAppSignal(contactId, type, sessionId, payload): Promise<SendOutcome> {
      guard();
      const c = leading();
      return c ? c.sendAppSignal(contactId, type, sessionId, payload) : 'not-connected';
    },
    onAppSignal(l) {
      appListeners.add(l);
      return () => void appListeners.delete(l);
    },
    expectOffer(contactId, sessionId, acceptedAt, opts) {
      guard();
      const c = leading();
      if (!c) throw new NotLeaderError();
      c.expectOffer(contactId, sessionId, acceptedAt, opts);
    },
    allowReconnect(contactId, allowed) {
      guard();
      const c = leading();
      if (!c) throw new NotLeaderError();
      c.allowReconnect(contactId, allowed);
    },
    async connect(contactId, sessionId, opts) {
      guard();
      const c = leading();
      if (!c) throw new NotLeaderError();
      return c.connect(contactId, sessionId, opts);
    },
    onIncomingSession(l) {
      incomingListeners.add(l);
      return () => void incomingListeners.delete(l);
    },
    retryNow() {
      guard();
      leading()?.retryNow();
    },
    async takeOver() {
      guard();
      if (role === 'leader') {
        await core?.takeOver(); // in `replaced` it resumes without a lock request, in every other state it does nothing
        return;
      }
      promoting ??= promote().finally(() => void (promoting = null));
      return promoting;
    },
    leaderGone: () => gone,
    shutdown,
  };
}
