/**
 * The message layer: the token table, the subscription set, presence by encrypted ping and pong, and the routing of the
 * blobs that the crypto module opens and the acceptance rules pass.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Presence" and "Signalling acceptance"; ADR 0006, "Presence
 * confirmation", "Pair keys and presence tokens", "Incoming blobs".
 * Rationale: co-presence on a token proves nothing; only a holder of the pair secret can answer a probe under the peer's
 * direction key. A blob that fails any rule is dropped: no reply, no state change, no log.
 * Limits: if the two devices' clocks differ by more than 10 minutes, the contacts lose each other around midnight. While a
 * stale connection holds a contact's token, the server sends no `off` when the contact leaves, and the contact stays online
 * until the next probe fails. The hub keeps all of its state in memory; the store holds what must survive a reload.
 */
import { b64urlEncode } from '../../../../signal/src/protocol.ts';
import type { Bytes, Clock, ContactRecord, StorePort } from '../contract.ts';
import { openSignal, pairContext, presenceToken, sealSignal, subscriptionSet, utcDay, type Identity, type PairKeys, type SignalMessage } from '../crypto/index.ts';
import { Acceptance, type AcceptanceQueries } from './acceptance.ts';
import { newProbe } from './ids.ts';
import { SESSION_WAIT_MS, type Reply, type RequestBody } from './signalling-client.ts';
import type { PresenceState, SendOutcome } from './states.ts';

export const PROBE_WINDOW_MS = 30_000;
const DAY_MS = 86_400_000;
const WINDOW_MS = 600_000;

export interface HubClient {
  sendPresence(key: string, token: string, blob: Uint8Array, onSent?: () => void): Promise<Reply>;
  request(body: RequestBody, opts?: { session?: boolean }): Promise<Reply>;
  /** After close 4004, a live session that must send a restart blob lets the client connect on its own. */
  wake(): void;
  /** Resolves `true` when the connection is online and subscribed, `false` after `ms`. */
  ready(ms: number): Promise<boolean>;
}
export interface HubEvents {
  presenceChanged(): void;
  /** An accepted `0x01`. `yieldGlare`: this side yields and answers as R under the peer's session ID. */
  offer(contactId: string, m: SignalMessage, yieldGlare: boolean): void;
  /** An accepted `0x02` to `0x08`. */
  sessionSignal(contactId: string, m: SignalMessage): void;
  /** An accepted `0x10` to `0x1F`. */
  appSignal(contactId: string, m: { type: number; sessionId: Bytes; sentAt: number; payload: string }): void;
  /** The service reported `off` for a token of this contact: it may have revoked TURN credentials of a session with the contact (owner decision D9). */
  tokenOff?(contactId: string, token: string): void;
}
export interface HubDeps {
  clock: Clock;
  identity: Identity;
  client: HubClient;
  store: Pick<StorePort, 'acceptOffer'>;
  queries: Omit<AcceptanceQueries, 'now' | 'hidePresence'>;
  events: HubEvents;
  /** The token set to hold; empty while no need subscribes. */
  setTokens(tokens: string[]): void;
}

interface Entry {
  state: 'offline' | 'probing' | 'online';
  onTokens: Set<string>;
  outstanding: { probe: Bytes; sentAt: number | null; cancel: () => void; waiters: ((r: 'online' | 'offline') => void)[] } | null;
}
const hexOf = (b: Bytes): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const sameBytes = (a: Bytes, b: Bytes): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export class Hub {
  readonly #d: HubDeps;
  readonly #acceptance: Acceptance;
  #contacts = new Map<string, ContactRecord>();
  #table = new Map<string, string>(); // token (base64url) -> contact ID, for the days d-1, d and d+1
  #today = new Map<string, string>(); // contact ID -> token(d) of the day of the last rebuild
  readonly #entries = new Map<string, Entry>();
  readonly #fullTokens = new Set<string>();
  readonly #chains = new Map<string, Promise<void>>();
  readonly #seqOut = new Map<string, number>();
  #subscribing = false;
  #connected = false;
  #dead = false;
  #gen = 0;
  #lastTokens = '[]';
  #cancelBoundary: (() => void) | null = null;
  #lastView = '';

  constructor(d: HubDeps) {
    this.#d = d;
    this.#acceptance = new Acceptance(
      { ...d.queries, now: () => d.clock.now(), hidePresence: (c) => this.#contacts.get(c)?.hidePresence === true },
      d.store,
    );
  }

  // ------------------------------------------------------------------------------------------------ contacts and tokens

  async setContacts(contacts: ContactRecord[]): Promise<void> {
    if (this.#dead) return;
    this.#contacts = new Map(contacts.map((c) => [c.id, c]));
    for (const [id, e] of this.#entries) if (!this.#contacts.has(id)) (this.#abort(e), this.#entries.delete(id));
    for (const id of this.#contacts.keys()) if (!this.#entries.has(id)) this.#entries.set(id, { state: 'offline', onTokens: new Set(), outstanding: null });
    await this.#rebuild();
    this.#changed();
  }

  setSubscribing(on: boolean): void {
    if (this.#dead || this.#subscribing === on) return;
    this.#subscribing = on;
    if (!on) this.#publish([]);
    else void this.#rebuild();
  }

  #publish(tokens: string[]): void {
    const j = JSON.stringify(tokens);
    if (j === this.#lastTokens) return;
    this.#lastTokens = j;
    this.#d.setTokens(tokens);
  }

  async #rebuild(): Promise<void> {
    const gen = ++this.#gen;
    const now = this.#d.clock.now();
    const day = utcDay(now);
    const own = this.#d.identity;
    const list = [...this.#contacts.values()];
    const ctx = new Map(list.map((c) => [c.id, pairContext(own.fp, c.fp)]));
    const table = new Map<string, string>();
    const today = new Map<string, string>();
    await Promise.all(
      list.flatMap((c) =>
        [day - 1, day, day + 1].map(async (dd) => {
          const t = b64urlEncode(await presenceToken(c.pairSecret, ctx.get(c.id)!, dd));
          table.set(t, c.id);
          if (dd === day) today.set(c.id, t);
        }),
      ),
    );
    let set: string[] | null = null;
    if (this.#subscribing) {
      const visible = list.filter((c) => !c.hidePresence).map((c) => ({ pairSecret: c.pairSecret, pairCtx: ctx.get(c.id)! }));
      set = (await subscriptionSet({ installSecret: own.installSecret }, visible, now, false)).map((b) => b64urlEncode(b));
    }
    if (gen !== this.#gen || this.#dead) return; // a newer rebuild supersedes this one
    this.#table = table;
    this.#today = today;
    if (set && this.#subscribing) this.#publish(set);
    this.#arm();
  }

  /** The set changes at 23:50:00.000 and 00:10:00.000 UTC, the token table at 00:00:00.000 (ADR 0006, "Subscription"). */
  #arm(): void {
    this.#cancelBoundary?.();
    const t = this.#d.clock.now() % DAY_MS;
    const marks = [0, WINDOW_MS, DAY_MS - WINDOW_MS, DAY_MS];
    const next = marks.find((m) => m > t)!;
    this.#cancelBoundary = this.#d.clock.setTimer(next - t, () => {
      this.#cancelBoundary = null;
      void this.#rebuild();
    });
  }

  // ------------------------------------------------------------------------------------------------ state

  /** The connection state: while it is not online, no contact counts as online and no probe is outstanding. */
  setConnected(on: boolean): void {
    if (this.#dead || this.#connected === on) return;
    this.#connected = on;
    if (!on) {
      this.#fullTokens.clear();
      for (const e of this.#entries.values()) {
        this.#abort(e);
        e.onTokens.clear();
        e.state = 'offline';
      }
    }
    this.#changed();
  }

  onTokensFull(tokens: string[]): void {
    for (const t of tokens) this.#fullTokens.add(t);
    this.#changed();
  }

  presenceStates(): Record<string, PresenceState> {
    const out: Record<string, PresenceState> = {};
    for (const [id, c] of this.#contacts) {
      const e = this.#entries.get(id);
      if (c.hidePresence) out[id] = 'hidden';
      else if (e && e.state === 'offline' && this.#fullTokens.has(this.#today.get(id) ?? '')) out[id] = 'unavailable';
      else out[id] = e?.state ?? 'offline';
    }
    return out;
  }

  #changed(): void {
    const v = JSON.stringify(this.presenceStates());
    if (v === this.#lastView) return;
    this.#lastView = v;
    this.#d.events.presenceChanged();
  }

  #abort(e: Entry): void {
    const o = e.outstanding;
    e.outstanding = null;
    if (o) {
      o.cancel();
      for (const w of o.waiters) w('offline');
    }
  }

  #setOffline(id: string): void {
    const e = this.#entries.get(id);
    if (!e) return;
    this.#abort(e);
    e.state = 'offline';
    this.#changed();
  }

  onPresence(on: string[], off: string[]): void {
    if (this.#dead) return;
    for (const t of on) {
      const id = this.#table.get(t);
      const e = id === undefined ? undefined : this.#entries.get(id);
      if (!id || !e) continue;
      e.onTokens.add(t);
      if (e.state === 'offline' && !this.#contacts.get(id)!.hidePresence) {
        e.state = 'probing';
        this.#sendPing(id, e);
      }
    }
    for (const t of off) {
      const id = this.#table.get(t);
      const e = id === undefined ? undefined : this.#entries.get(id);
      if (!id || !e) continue;
      e.onTokens.delete(t);
      this.#d.events.tokenOff?.(id, t);
      if (e.onTokens.size === 0) this.#setOffline(id);
    }
    this.#changed();
  }

  // ------------------------------------------------------------------------------------------------ probes

  #keys(c: ContactRecord): PairKeys {
    return { pairSecret: c.pairSecret, fpSelf: this.#d.identity.fp, fpPeer: c.fp };
  }

  async #tokenNow(c: ContactRecord): Promise<string> {
    return b64urlEncode(await presenceToken(c.pairSecret, pairContext(this.#d.identity.fp, c.fp), utcDay(this.#d.clock.now())));
  }
  /** The contact whose token table holds `token` (the days d-1, d and d+1), or undefined. */
  contactOfToken(token: string): string | undefined {
    return this.#table.get(token);
  }
  tokenOf(contactId: string): Promise<string> {
    const c = this.#contacts.get(contactId);
    if (!c) return Promise.reject(new RangeError('unknown contact'));
    return this.#tokenNow(c);
  }

  #sendPing(id: string, e: Entry): void {
    if (e.outstanding) return;
    const c = this.#contacts.get(id);
    if (!c) return;
    const probe = newProbe();
    const created = this.#d.clock.now();
    // The window of 30 s starts when the ping leaves the device: with the pacing of one billed frame per second it may wait in the queue longer.
    const o = {
      probe,
      sentAt: null as number | null,
      waiters: [] as ((r: 'online' | 'offline') => void)[],
      cancel: (): void => undefined,
    };
    const expire = (): void => {
      if (e.outstanding !== o) return;
      o.cancel();
      e.outstanding = null;
      e.state = 'offline';
      for (const w of o.waiters) w('offline');
      this.#changed();
    };
    e.outstanding = o;
    void (async () => {
      try {
        const blob = await sealSignal(this.#keys(c), { type: 0x09, sessionId: probe, sentAt: created, seq: 0, payload: '' });
        const r = await this.#d.client.sendPresence(`ping:${id}`, await this.#tokenNow(c), blob, () => {
          if (e.outstanding !== o) return;
          o.sentAt = this.#d.clock.now();
          o.cancel = this.#d.clock.setTimer(PROBE_WINDOW_MS + 1, expire);
        });
        if (r.kind === 'error' && (r.code === 'no_peer' || r.code === 'not_subscribed') && e.outstanding === o) this.#setOffline(id);
        else if (o.sentAt === null) expire(); // the ping never left (connection closed, or replaced in the queue): the probe ends offline
      } catch {
        expire(); // sealing failed
      }
    })();
  }

  probe(contactId: string): Promise<'online' | 'offline'> {
    const c = this.#contacts.get(contactId);
    const e = this.#entries.get(contactId);
    if (!c || !e || c.hidePresence || !this.#connected || this.#dead) return Promise.resolve('offline');
    return new Promise((resolve) => {
      if (!e.outstanding) {
        if (e.state === 'online') e.state = 'probing';
        else if (e.state === 'offline') e.state = 'probing';
        this.#sendPing(contactId, e);
        this.#changed();
      }
      e.outstanding?.waiters.push(resolve);
      if (!e.outstanding) resolve('offline');
    });
  }

  #onPing(id: string, probe: Bytes): void {
    const c = this.#contacts.get(id);
    const e = this.#entries.get(id);
    if (!c || !e || c.hidePresence) return;
    void (async () => {
      try {
        const blob = await sealSignal(this.#keys(c), { type: 0x0a, sessionId: probe, sentAt: this.#d.clock.now(), seq: 0, payload: '' });
        await this.#d.client.sendPresence(`pong:${id}`, await this.#tokenNow(c), blob);
      } catch {
        // dropped
      }
    })();
    if (e.state !== 'online' && !e.outstanding) {
      e.state = 'probing';
      this.#sendPing(id, e);
      this.#changed();
    }
  }

  #onPong(id: string, probe: Bytes): void {
    const e = this.#entries.get(id);
    const o = e?.outstanding;
    if (!e || !o || !sameBytes(o.probe, probe) || o.sentAt === null || this.#d.clock.now() - o.sentAt > PROBE_WINDOW_MS) return;
    o.cancel();
    e.outstanding = null;
    e.state = 'online';
    for (const w of o.waiters) w('online');
    this.#changed();
  }

  // ------------------------------------------------------------------------------------------------ incoming and outgoing blobs

  onRelay(token: string, blob: Uint8Array): void {
    if (this.#dead) return;
    const id = this.#table.get(token);
    if (id === undefined) return;
    const prev = this.#chains.get(id) ?? Promise.resolve();
    const next = prev.then(() => this.#handle(id, blob)).catch(() => undefined);
    this.#chains.set(id, next);
    void next.then(() => this.#chains.get(id) === next && this.#chains.delete(id));
  }

  async #handle(id: string, blob: Uint8Array): Promise<void> {
    const c = this.#contacts.get(id);
    if (!c || this.#dead) return;
    let m: SignalMessage;
    try {
      m = await openSignal(this.#keys(c), blob, this.#d.clock.now());
    } catch {
      return; // a blob that fails a stateless check is dropped without a trace
    }
    const decision = await this.#acceptance.check(id, m);
    if (decision.kind === 'drop' || this.#dead) return;
    if (m.type === 0x09) return this.#onPing(id, m.sessionId);
    if (m.type === 0x0a) return this.#onPong(id, m.sessionId);
    if (m.type === 0x01) return this.#d.events.offer(id, m, decision.kind === 'offer' && decision.yieldGlare);
    if (m.type >= 0x10) return this.#d.events.appSignal(id, { type: m.type, sessionId: m.sessionId, sentAt: m.sentAt, payload: m.payload });
    this.#d.events.sessionSignal(id, m);
  }

  /** Seals one blob to the contact and relays it on the token of the current UTC day. */
  async send(contactId: string, type: number, sessionId: Bytes, payload: string): Promise<SendOutcome> {
    const c = this.#contacts.get(contactId);
    if (!c) return 'offline';
    if (c.hidePresence) return 'hidden';
    if (this.#dead) return 'not-connected';
    if (!this.#connected) {
      // a live session that must send a restart (0x06, 0x08) lets a connection that the service ended for idleness come back (P3 rule C6)
      if (type !== 0x06 && type !== 0x08) return 'not-connected';
      this.#d.client.wake();
      if (!(await this.#d.client.ready(SESSION_WAIT_MS)) || !this.#connected || this.#dead) return 'not-connected';
    }
    const k = `${contactId}:${hexOf(sessionId)}`;
    const seq = type === 0x09 || type === 0x0a ? 0 : (this.#seqOut.get(k) ?? 0);
    if (seq !== 0 || (type !== 0x09 && type !== 0x0a)) this.#seqOut.set(k, seq + 1);
    const blob = await sealSignal(this.#keys(c), { type, sessionId, sentAt: this.#d.clock.now(), seq, payload });
    const r = await this.#d.client.request({ t: 'relay', token: await this.#tokenNow(c), blob: b64urlEncode(blob) });
    if (r.kind === 'ok') return 'sent';
    if (r.kind === 'error') {
      if (r.code === 'no_peer' || r.code === 'not_subscribed') this.#setOffline(contactId);
      return 'offline';
    }
    return 'not-connected';
  }

  /** Offers that wait for `acceptOffer`: each holds a place of the 3 sessions (spec "Sessions at a time"). */
  pendingOffers(): number {
    return this.#acceptance.pendingAccepts;
  }
  /** True while an offer of this contact waits for `acceptOffer`. */
  acceptingFor(contactId: string): boolean {
    return this.#acceptance.acceptingFor(contactId);
  }
  expectOffer(contactId: string, sessionId: Bytes, acceptedAt: number): void {
    this.#acceptance.expectOffer(contactId, sessionId, acceptedAt);
  }
  allowReconnect(contactId: string, allowed: boolean): void {
    this.#acceptance.allowReconnect(contactId, allowed);
  }

  destroy(): void {
    this.#dead = true;
    this.#cancelBoundary?.();
    this.#cancelBoundary = null;
    for (const e of this.#entries.values()) this.#abort(e);
  }
}
