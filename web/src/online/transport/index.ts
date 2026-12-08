/**
 * `createOnline`: wires the consent gate, the signalling client, the message layer and the peer sessions into one instance.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Public API", "Consent gate", "Needs", "Sessions at a time"; ADR 0007,
 * "What the app never does", item 1 (no request before consent) and "Controls", row "Online mode" (off: close at once).
 * Rationale: this is the only file that names `WebSocket` and `RTCPeerConnection`, and only to build the default factories.
 * `createOnline` reads the consent before it calls any factory; every later change of the store re-reads it; `shutdown()`
 * closes every socket and peer connection in the same task and makes each later call fail with `ConsentRequiredError`.
 * Limits: this part holds no leader or follower logic and no `MailboxPort`: the instance acts as the leader tab (part B of
 * the work order adds `mailbox`, `takeOver` and the tab forwarding). It logs nothing.
 */
import type { Bytes, Clock, StorePort, ContactRecord, OnlineSettings } from '../contract.ts';
import { ConsentRequiredError, isCurrentConsent } from '../consent.ts';
import { connectionId, type Identity } from '../crypto/index.ts';
import { Hub } from './hub.ts';
import type { PeerConnectionLike, WebSocketLike } from './ports.ts';
import { PeerSessionImpl, type PeerSession, type SessionHost } from './session.ts';
import { SignallingClient, type NeedKind, type Reply } from './signalling-client.ts';
import type { ConnectionState, OnlineState, RelayLine, SendOutcome } from './states.ts';

export { ConsentRequiredError } from '../consent.ts';
export type { PeerSession } from './session.ts';
export type { OnlineState, SessionState, ConnectionState, PresenceState, SendOutcome } from './states.ts';

export interface OnlineCore {
  state(): OnlineState;
  subscribe(listener: (s: OnlineState) => void): () => void;
  need(kind: 'lobby' | 'game'): () => void;
  probe(contactId: string): Promise<'online' | 'offline'>;
  sendAppSignal(contactId: string, type: number, sessionId: Bytes, payload: string): Promise<SendOutcome>;
  onAppSignal(listener: (contactId: string, m: { type: number; sessionId: Bytes; sentAt: number; payload: string }) => void): () => void;
  expectOffer(contactId: string, sessionId: Bytes, acceptedAt: number, opts?: { directOnce?: boolean }): void;
  allowReconnect(contactId: string, allowed: boolean): void;
  connect(contactId: string, sessionId: Bytes, opts?: { directOnce?: boolean }): Promise<PeerSession>;
  onIncomingSession(listener: (s: PeerSession) => void): () => void;
  retryNow(): void;
  shutdown(): void;
}

export interface OnlineDeps {
  store: StorePort;
  signalUrl: string;
  clock?: Clock;
  /** Default: `new WebSocket(url)`. */
  sockets?: (url: string) => WebSocketLike;
  /** Default: `new RTCPeerConnection(config)`. */
  peers?: (config: RTCConfiguration) => PeerConnectionLike;
}

export const MAX_SESSIONS_TOTAL = 3;
const hexOf = (b: Bytes): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const compare = (a: Bytes, b: Bytes): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
};

/** The line of W-RELAY-BUSY for a failed `turn` request (spec "Error replies"). */
export function relayLineOf(r: Reply): RelayLine {
  if (r.kind !== 'error') return 'D';
  if (r.code === 'turn_unavailable') return 'A';
  if (r.code === 'rate_limited') return 'B';
  if (r.code === 'no_peer') return 'C';
  return 'D'; // not_subscribed, any other code, and a lost reply
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

export async function createOnline(deps: OnlineDeps): Promise<OnlineCore> {
  // 1. The consent, before any factory or constructor.
  const first = await deps.store.consent();
  if (!isCurrentConsent(first.record, first.settings)) throw new ConsentRequiredError();

  const clock = deps.clock ?? realClock;
  const sockets = deps.sockets ?? ((url: string): WebSocketLike => new WebSocket(url) as unknown as WebSocketLike);
  const peers = deps.peers ?? ((config: RTCConfiguration): PeerConnectionLike => new RTCPeerConnection(config) as unknown as PeerConnectionLike);

  const identity: Identity = await deps.store.identity();
  let contacts = new Map<string, ContactRecord>((await deps.store.contacts()).map((c) => [c.id, c]));
  let settings: OnlineSettings = await deps.store.settings();

  let dead = false;
  const sessions = new Set<PeerSessionImpl>();
  const stateListeners = new Set<(s: OnlineState) => void>();
  const appListeners = new Set<(contactId: string, m: { type: number; sessionId: Bytes; sentAt: number; payload: string }) => void>();
  const incomingListeners = new Set<(s: PeerSession) => void>();
  const directOnce = new Set<string>(); // `${contactId}:${hex(sessionId)}` of sessions that the player starts directly this time
  let connState: ConnectionState = { kind: 'idle' };
  let lastPublished = '';
  const guard = (): void => {
    if (dead) throw new ConsentRequiredError();
  };

  const publish = (): void => {
    const s = snapshot();
    const j = JSON.stringify(s);
    if (j === lastPublished) return;
    lastPublished = j;
    for (const l of [...stateListeners]) l(s);
  };
  const snapshot = (): OnlineState => ({
    connection: connState,
    contacts: dead ? {} : hub.presenceStates(),
    sessions: [...sessions].map((s) => ({ contactId: s.contactId, role: s.role, state: s.state() })),
  });

  const holder: { hub?: Hub } = {};
  const client = new SignallingClient({
    url: deps.signalUrl,
    sockets,
    clock,
    connectionId: (day) => connectionId(identity.installSecret, day),
    consent: () => consentStillCurrent(),
    events: {
      state: (s) => {
        connState = s;
        holder.hub?.setConnected(s.kind === 'online');
        publish();
      },
      relay: (t, b) => holder.hub?.onRelay(t, b),
      presence: (on, off) => holder.hub?.onPresence(on, off),
      tokensFull: (t) => holder.hub?.onTokensFull(t),
    },
  });

  const sessionOf = (contactId: string, sessionId: Bytes): PeerSessionImpl | undefined =>
    [...sessions].find((s) => s.contactId === contactId && s.live && hexOf(s.sessionId) === hexOf(sessionId));
  const ownPending = (contactId: string): PeerSessionImpl | undefined =>
    [...sessions].find((s) => s.contactId === contactId && s.role === 'initiator' && s.live && s.view().awaitingAnswer);

  const hub: Hub = new Hub({
    clock,
    identity,
    client,
    store: deps.store,
    queries: {
      session: (c, sid) => sessionOf(c, sid)?.view(),
      liveWithContact: (c) => [...sessions].some((s) => s.contactId === c && s.live),
      ownPendingOffer: (c) => {
        const s = ownPending(c);
        return s ? { sessionId: s.sessionId } : undefined;
      },
      ownFpSmaller: (c) => compare(identity.fp, contacts.get(c)!.fp) < 0,
      sessionCount: () => [...sessions].filter((s) => s.live).length,
    },
    events: {
      presenceChanged: publish,
      offer: (contactId, m, yieldGlare) => onOffer(contactId, m.sessionId, m.payload, yieldGlare),
      sessionSignal: (contactId, m) => sessionOf(contactId, m.sessionId)?.onSignal(m),
      appSignal: (contactId, m) => {
        for (const l of [...appListeners]) l(contactId, m);
      },
    },
    setTokens: (tokens) => client.setDesiredTokens(tokens),
  });
  holder.hub = hub;

  const relayOnlyFor = (contact: ContactRecord, once: boolean): boolean => !once && (settings.hideIp || contact.ipChoice === 'hidden');

  const hostFor = (contact: ContactRecord): SessionHost => ({
    clock,
    identity,
    contact,
    peers,
    stun: () => client.stun(),
    send: (type, sessionId, payload) => hub.send(contact.id, type, sessionId, payload),
    turn: async () => {
      const token = await hub.tokenOf(contact.id);
      const r = await client.request({ t: 'turn', token });
      return r.kind === 'turn' ? { kind: 'ok', iceServers: r.iceServers } : { kind: 'error', line: relayLineOf(r) };
    },
    ended: (s) => {
      sessions.delete(s);
      publish();
    },
  });

  const register = (s: PeerSessionImpl): void => {
    sessions.add(s);
    s.onState(() => publish());
    publish();
  };

  function onOffer(contactId: string, sessionId: Bytes, sdp: string, yieldGlare: boolean): void {
    const contact = contacts.get(contactId);
    if (!contact || dead) return;
    if (yieldGlare) ownPending(contactId)?.endGlare(); // the yielding side closes its own attempt and answers as R
    const key = `${contactId}:${hexOf(sessionId)}`;
    const once = directOnce.delete(key);
    const s = PeerSessionImpl.respond(hostFor(contact), sessionId, sdp, { relayOnly: relayOnlyFor(contact, once) });
    register(s);
    for (const l of [...incomingListeners]) l(s);
  }

  // --- needs: the connection is held while a need exists; presence, lobby and game subscribe the full set
  let subscribers = 0;
  const releases = new Set<() => void>();
  const take = (kind: NeedKind, subscribes: boolean): (() => void) => {
    const release = client.acquire(kind);
    if (subscribes) (subscribers++, hub.setSubscribing(true));
    let done = false;
    const r = (): void => {
      if (done) return;
      done = true;
      releases.delete(r);
      release();
      if (subscribes) {
        subscribers--;
        hub.setSubscribing(subscribers > 0);
      }
    };
    releases.add(r);
    return r;
  };
  let releasePresence: (() => void) | null = null;
  const applyPresenceNeed = (): void => {
    const want = settings.onlineMode && !settings.lobbyOnly;
    if (want && !releasePresence) releasePresence = take('presence', true);
    else if (!want && releasePresence) (releasePresence(), (releasePresence = null));
  };

  // --- shutdown and re-check of the consent
  const windowListeners: [string, () => void][] = [];
  const shutdown = (): void => {
    if (dead) return;
    dead = true;
    unsubscribeStore();
    for (const [name, fn] of windowListeners) {
      try {
        globalThis.removeEventListener?.(name, fn);
        (globalThis as { document?: Document }).document?.removeEventListener?.(name, fn);
      } catch {
        // no event target in this environment
      }
    }
    client.shutdown();
    for (const s of [...sessions]) s.destroy();
    sessions.clear();
    hub.destroy();
    connState = { kind: 'off' };
    publish();
  };
  /** Before every socket: re-reads the consent; a withdrawn or unreadable one shuts the instance down (spec "Consent gate"). */
  async function consentStillCurrent(): Promise<boolean> {
    if (dead) return false;
    try {
      const { record, settings: st } = await deps.store.consent();
      if (dead) return false;
      if (isCurrentConsent(record, st)) return true;
    } catch {
      // a store that cannot be read gives no consent
    }
    shutdown();
    return false;
  }
  const reload = async (): Promise<void> => {
    const [c, st] = await Promise.all([deps.store.contacts(), deps.store.settings()]);
    if (dead) return;
    contacts = new Map(c.map((x) => [x.id, x]));
    settings = st;
    await hub.setContacts(c);
    applyPresenceNeed();
  };
  const unsubscribeStore = deps.store.onChange(() => {
    void (async () => {
      try {
        const { record, settings: st } = await deps.store.consent();
        if (dead) return;
        if (!isCurrentConsent(record, st)) return shutdown();
        await reload();
      } catch {
        // a store that cannot be read gives no consent: stop
        shutdown();
      }
    })();
  });

  await hub.setContacts([...contacts.values()]);
  // A StoreChange that fired while the reads above ran found no listener: re-read the consent once more before the first need (spec "Consent gate").
  if (await consentStillCurrent()) applyPresenceNeed();
  // a browser `online` event or a page that becomes visible shortens a running wait (spec "Close codes and reconnect")
  const nudge = (): void => client.nudge();
  if (!dead) try {
    // a dead instance registers no listener
    globalThis.addEventListener?.('online', nudge);
    windowListeners.push(['online', nudge]);
    const doc = (globalThis as { document?: Document }).document;
    if (doc?.addEventListener) {
      const vis = (): void => {
        if (doc.visibilityState === 'visible') nudge();
      };
      doc.addEventListener('visibilitychange', vis);
      windowListeners.push(['visibilitychange', vis]);
    }
  } catch {
    // no event target in this environment
  }

  return {
    state: snapshot,
    subscribe(l) {
      stateListeners.add(l);
      return () => void stateListeners.delete(l);
    },
    need(kind) {
      guard();
      return take(kind, true);
    },
    async probe(contactId) {
      guard();
      return hub.probe(contactId);
    },
    async sendAppSignal(contactId, type, sessionId, payload) {
      guard();
      if (!Number.isInteger(type) || type < 0x10 || type > 0x1f) throw new RangeError('app signal type must be 0x10 to 0x1F');
      return hub.send(contactId, type, sessionId, payload);
    },
    onAppSignal(l) {
      appListeners.add(l);
      return () => void appListeners.delete(l);
    },
    expectOffer(contactId, sessionId, acceptedAt, opts) {
      guard();
      hub.expectOffer(contactId, sessionId, acceptedAt);
      if (opts?.directOnce) directOnce.add(`${contactId}:${hexOf(sessionId)}`);
    },
    allowReconnect(contactId, allowed) {
      guard();
      hub.allowReconnect(contactId, allowed);
    },
    async connect(contactId, sessionId, opts) {
      guard();
      // a step that opens a connection re-reads the consent
      const { record, settings: st } = await deps.store.consent();
      if (dead) throw new ConsentRequiredError();
      if (!isCurrentConsent(record, st)) {
        shutdown();
        throw new ConsentRequiredError();
      }
      const contact = contacts.get(contactId);
      if (!contact) throw new RangeError('unknown contact');
      const live = [...sessions].filter((s) => s.live);
      if (live.some((s) => s.contactId === contactId) || live.length >= MAX_SESSIONS_TOTAL) throw new RangeError('too many sessions');
      const s = PeerSessionImpl.initiate(hostFor(contact), sessionId, { relayOnly: relayOnlyFor(contact, opts?.directOnce === true) });
      register(s);
      return s;
    },
    onIncomingSession(l) {
      incomingListeners.add(l);
      return () => void incomingListeners.delete(l);
    },
    retryNow() {
      guard();
      client.retryNow();
    },
    shutdown,
  };
}
