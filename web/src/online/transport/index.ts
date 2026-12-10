/**
 * `createOnline`: wires the consent gate, the signalling client, the message layer and the peer sessions into one instance.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Public API", "Consent gate", "Needs", "Sessions at a time"; ADR 0007,
 * "What the app never does", item 1 (no request before consent) and "Controls", row "Online mode" (off: close at once).
 * Rationale: this is the only file that names `WebSocket` and `RTCPeerConnection`, and only to build the default factories.
 * `createOnline` reads the consent before it calls any factory; every later change of the store re-reads it; `shutdown()`
 * closes every socket and peer connection in the same task and makes each later call fail with `ConsentRequiredError`.
 * Limits: `createOnline` adds the tab layer of `leader.ts` (election, forwarding, `takeOver`); `createCore` is the leader tab's instance and holds no tab logic. It logs nothing.
 */
import type { Bytes, Clock, StorePort, ContactRecord, MailboxPort, OnlineSettings } from '../contract.ts';
import { ConsentRequiredError, isCurrentConsent } from '../consent.ts';
import { connectionId, type Identity } from '../crypto/index.ts';
import { Hub } from './hub.ts';
import { createTabbed, defaultTabs, NotLeaderError, type TabsEnv } from './leader.ts';
import { createMailboxPort } from './mailbox-port.ts';
import type { PeerConnectionLike, WebSocketLike } from './ports.ts';
import { PeerSessionImpl, type PeerSession, type SessionHost } from './session.ts';
import { SignallingClient, type NeedKind, type Reply } from './signalling-client.ts';
import type { ConnectionState, OnlineState, RelayLine, SendOutcome } from './states.ts';

export { ConsentRequiredError } from '../consent.ts';
export { NotLeaderError };
export type { PeerSession } from './session.ts';
export type { OnlineState, SessionState, ConnectionState, PresenceState, SendOutcome } from './states.ts';

export interface OnlineCore {
  /** The mailbox requests of the pairing flow, for P2's runner (contract rule K1); P6 passes it to `createPairing`. */
  readonly mailbox: MailboxPort;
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
  /** A user action (spec "One connection per installation"): in a follower tab it steals the Web Lock and makes this tab the leader; in a leader tab in `replaced` it connects again; otherwise it does nothing. */
  takeOver(): Promise<void>;
  /** True after this instance ended because the leader tab ended; the gate reads it to set `leaderGone`. */
  leaderGone(): boolean;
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
  /** Default: `navigator.locks` and `BroadcastChannel` of the browser (`defaultTabs`). */
  tabs?: TabsEnv;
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
  if (r.code === 'rate_limited' || r.code === 'turn_busy') return 'B';
  if (r.code === 'no_peer') return 'C';
  if (r.code === 'room_unavailable') return 'E';
  return 'D'; // not_subscribed, a refused ICE server list, any other code, and a lost reply
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

/**
 * The instance of one tab: it takes part in the election of the leader tab (`leader.ts`) and builds the leader core only when it wins the Web Lock.
 * The consent is read first, so that a tab without a current consent touches neither the lock nor the channel.
 */
export async function createOnline(deps: OnlineDeps): Promise<OnlineCore> {
  const first = await deps.store.consent();
  if (!isCurrentConsent(first.record, first.settings)) throw new ConsentRequiredError();
  const tabs = deps.tabs ?? defaultTabs();
  if (!tabs) return createCore(deps); // a browser without Web Locks or BroadcastChannel: the only tab is the leader
  return createTabbed({ tabs, clock: deps.clock ?? realClock, store: deps.store, makeCore: () => createCore(deps) });
}

export async function createCore(deps: OnlineDeps): Promise<OnlineCore> {
  // 1. The consent, before any factory or constructor.
  const first = await deps.store.consent();
  if (!isCurrentConsent(first.record, first.settings)) throw new ConsentRequiredError();

  const clock = deps.clock ?? realClock;
  const sockets = deps.sockets ?? ((url: string): WebSocketLike => new WebSocket(url) as unknown as WebSocketLike);
  const peers = deps.peers ?? ((config: RTCConfiguration): PeerConnectionLike => new RTCPeerConnection(config) as unknown as PeerConnectionLike);

  let identity: Identity = await deps.store.identity(); // re-read by reload(): a reset of the online identity replaces it while the tab stays online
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

  const holder: { hub?: Hub; mailbox?: ReturnType<typeof createMailboxPort> } = {};
  const client = new SignallingClient({
    url: deps.signalUrl,
    sockets,
    clock,
    connectionId: (day) => connectionId(identity.installSecret, day),
    consent: () => consentStillCurrent(),
    events: {
      state: (s) => {
        const was = connState;
        connState = s;
        holder.hub?.setConnected(s.kind === 'online');
        if (was.kind === 'online' && s.kind !== 'online') {
          // the client's own connection closed: the service revokes the credentials of a token that lost a holder (D9), and every session on the room is lost
          for (const x of [...sessions]) {
            x.markCredentialsStale();
            x.onConnectionClosed(s.kind === 'ended' && s.cause === 'relay-limit' ? 'relay-limit' : 'lost');
          }
        }
        publish();
      },
      app: (token, blob) => {
        const id = holder.hub?.contactOfToken(token);
        if (id === undefined) return; // a token without a contact: dropped
        for (const x of [...sessions]) if (x.contactId === id && x.live) x.onAppFrame(blob);
      },
      appError: (code, token) => {
        // the error names the room token of the refused frame: only the session of that room is concerned (an older service names none: all sessions)
        for (const x of [...sessions]) x.onAppError(code, token);
      },
      claimed: () => holder.mailbox?.notifyAvailable(),
      relay: (t, b) => holder.hub?.onRelay(t, b),
      presence: (on, off) => holder.hub?.onPresence(on, off),
      tokensFull: (t) => holder.hub?.onTokensFull(t),
    },
  });

  const mailbox = createMailboxPort({ client, clock, dead: () => dead });
  holder.mailbox = mailbox;

  const sessionOf = (contactId: string, sessionId: Bytes): PeerSessionImpl | undefined =>
    [...sessions].find((s) => s.contactId === contactId && s.live && hexOf(s.sessionId) === hexOf(sessionId));
  const ownPending = (contactId: string): PeerSessionImpl | undefined =>
    [...sessions].find((s) => s.contactId === contactId && s.role === 'initiator' && s.live && s.view().awaitingAnswer);

  const hub: Hub = new Hub({
    clock,
    get identity() {
      return identity;
    },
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
      tokenOff: (contactId, token) => {
        for (const x of [...sessions])
          if (x.contactId === contactId) {
            x.markCredentialsStale();
            x.onPeerOff(token); // a session on the room ends when the other holder of its room token leaves
          }
      },
    },
    setTokens: (tokens) => client.setDesiredTokens(tokens),
  });
  holder.hub = hub;

  const relayOnlyFor = (contact: ContactRecord, once: boolean): boolean => !once && (settings.hideIp || contact.ipChoice === 'hidden');

  const hostFor = (contact: ContactRecord): SessionHost => {
    let roomToken: string | null = null; // the token under which this session opened its room
    return {
      clock,
      get identity() {
        return identity;
      },
      contact,
      peers,
      stun: () => client.stun(),
      send: (type, sessionId, payload) => hub.send(contact.id, type, sessionId, payload),
      turn: async () => {
        const token = await hub.tokenOf(contact.id);
        const r = await client.request({ t: 'turn', token }, { session: true });
        return r.kind === 'turn' ? { kind: 'ok', iceServers: r.iceServers } : { kind: 'error', line: relayLineOf(r) };
      },
      relayMode: () => client.relayMode(),
      roomToken: () => roomToken,
      openRoom: async () => {
        roomToken = await hub.tokenOf(contact.id);
        const r = await client.request({ t: 'room.open', token: roomToken }, { session: true });
        if (r.kind === 'room') return { kind: 'ok', ms: r.ms, bytes: r.bytes };
        return { kind: 'error', line: relayLineOf(r), unavailable: r.kind === 'error' && r.code === 'room_unavailable' };
      },
      sendApp: async (blob) => {
        // every frame of the session uses the token under which its room was opened
        const r = roomToken === null ? ({ kind: 'closed' } as const) : await client.sendApp(roomToken, blob);
        return r.kind === 'ok' ? 'sent' : 'closed';
      },
      ended: (s) => {
        sessions.delete(s);
        publish();
      },
    };
  };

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
    const [c, st, id] = await Promise.all([deps.store.contacts(), deps.store.settings(), deps.store.identity()]);
    if (dead) return;
    const secretChanged = hexOf(id.installSecret) !== hexOf(identity.installSecret);
    if (secretChanged) client.renewClaim(); // before the new token set: the old connection never carries the new identity
    identity = id;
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
    mailbox: mailbox.port,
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
      if (live.some((s) => s.contactId === contactId) || hub.acceptingFor(contactId) || live.length + hub.pendingOffers() >= MAX_SESSIONS_TOTAL) throw new RangeError('too many sessions');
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
    async takeOver() {
      guard();
      client.resume(); // only acts in `replaced`: the lock of this tab is already held (spec, "One connection per installation")
    },
    leaderGone: () => false,
    shutdown,
  };
}
