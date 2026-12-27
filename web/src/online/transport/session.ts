/**
 * One peer session per game: peer connection, DataChannel, handshake, encrypted records, ICE restarts and the close rules.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Peer session" and "States and causes for P6"; ADR 0006, "Session
 * handshake", "ICE restart", "Records, limits and close", "Errors", "Reconnect"; ADR 0007, row S10 (the relay line).
 * Rationale: a session never reuses a key, nonce or counter: after any end, a new session needs a new session ID, a new peer
 * connection and a new handshake. Any failure destroys the handshake and the channel, closes the DataChannel and the peer
 * connection, sends nothing more and gives the one generic cause `failed` (ADR 0006: a reason is an oracle).
 * Limits: the session talks to its owner through `SessionHost`; it does not know the signalling client. No log of any kind.
 */
import type { IceServer, RelayMode } from '../../../../signal/src/protocol.ts';
import type { Bytes, Clock, ContactRecord } from '../contract.ts';
import {
  HANDSHAKE_TIMEOUT_MS,
  InitiatorHandshake,
  ResponderHandshake,
  SESSION_LIFETIME_MS,
  dtlsFingerprintSet,
  type Identity,
  type RecordChannel,
  type SessionParams,
  type SignalMessage,
} from '../crypto/index.ts';
import type { SessionView } from './acceptance.ts';
import type { DataChannelLike, PeerConnectionLike } from './ports.ts';
import type { RelayLine, SendOutcome, SessionState } from './states.ts';

export interface PeerSession {
  readonly contactId: string;
  readonly role: 'initiator' | 'responder';
  readonly sessionId: Bytes;
  /** Built to use the relay only (the player hides the IP address and did not choose "Play directly this time"). */
  readonly relayOnly: boolean;
  state(): SessionState;
  onState(listener: (s: SessionState) => void): () => void;
  /** One app message, innerType 0x01, 0 to 16,365 bytes. */
  send(body: Uint8Array): Promise<void>;
  onMessage(listener: (body: Uint8Array) => void): () => void;
  close(reason: 'normal' | 'player-left'): Promise<void>;
}

export type TurnResult = { kind: 'ok'; iceServers: IceServer[] } | { kind: 'error'; line: RelayLine };
/** The answer to `room.open`: the room's remaining time and bytes, or the line of the failure; `unavailable`: the service said `room_unavailable`. */
export type RoomResult = { kind: 'ok'; ms: number; bytes: number } | { kind: 'error'; line: RelayLine; unavailable: boolean };
export interface HandshakeApi {
  initiator: { start(p: SessionParams): Promise<{ hs: { onHelloR(msg: Bytes, now: number): Promise<{ finishI: Bytes; sendNotBefore: number; channel: RecordChannel }>; expired(now: number): boolean; destroy(): void }; helloI: Bytes }> };
  responder: { create(p: SessionParams): { onHelloI(msg: Bytes, now: number): Promise<{ helloR: Bytes; sendNotBefore: number }>; onFinishI(msg: Bytes, now: number): Promise<RecordChannel>; expired(now: number): boolean; destroy(): void } };
}
export interface SessionHost {
  clock: Clock;
  identity: Identity;
  contact: ContactRecord;
  peers(config: RTCConfiguration): PeerConnectionLike;
  /** The `stun` list of the `hello` of the current signalling connection. */
  stun(): IceServer[];
  /** Seals and relays one signalling blob of this session to the contact. */
  send(type: number, sessionId: Bytes, payload: string): Promise<SendOutcome>;
  /** One `turn` request; the error carries the line A to D of W-RELAY-BUSY. */
  turn(): Promise<TurnResult>;
  /** The relay mode of the `hello` of the current signalling connection. */
  relayMode(): RelayMode;
  /** The token under which this session opened its room; null before. Errors and `off` reports of the service name tokens, and only this session's room is concerned. */
  roomToken?(): string | null;
  /** One `room.open` request for this session's contact (spec "WebSocket relay"). */
  openRoom(): Promise<RoomResult>;
  /** One `app` frame of the room; resolves `sent` when it has left the device and `closed` when the connection closed first. */
  sendApp(blob: Bytes): Promise<'sent' | 'closed'>;
  /** The crypto module's handshakes; the unit tests of the record limits pass a fake with the same shape. */
  handshakes?: HandshakeApi;
  ended(s: PeerSessionImpl): void;
}

export const DIRECT_ATTEMPT_MS = 8_000;
export const RELAYED_PATH_MS = 15_000;
export const ANSWER_TIMEOUT_MS = 30_000;
export const DISCONNECT_RESTART_MS = 5_000;
export const MAX_RESTARTS = 3;
export const TURN_RENEWAL_MS = 540_000;
export const CLOSE_GRACE_MS = 1_000;
/**
 * The client treats a room as over this long before its expiry. The service counts the expiry from its own clock, the client from the arrival of the reply,
 * and a frame can wait in the pacing queue and in the send buffer; a frame that reaches the service after the expiry costs the sender its whole signalling
 * connection (close 4005; review finding of 2026-12-10).
 */
export const ROOM_SAFETY_MS = 10_000;
/** The next 00:00 UTC after `t`: when the daily relay budgets restart (ADR 0007, W-RELAY-BUSY). */
const nextUtcMidnight = (t: number): number => (Math.floor(t / 86_400_000) + 1) * 86_400_000;
export const BUFFER_HIGH = 1_048_576;
export const BUFFER_LOW = 262_144;
export const MAX_BODY = 16_365;
export const MAX_DC_MESSAGE = 16_384;
export const MAX_CANDIDATE = 1_024;
/** Remote candidates that a side passes to the browser per generation, the `a=candidate` lines of the SDP text included (delegated decision of 2026-12-09). */
export const MAX_REMOTE_CANDIDATES = 32;
/** Restart offers (`0x06`) that R accepts without its ICE state reaching `connected` between them (delegated decision of 2026-12-09). */
export const MAX_RESTART_OFFERS = 3;
/** Lifetime of TURN credentials; a restart reuses them while they are younger (spec "TURN credentials", bullet "Reuse"). */
export const TURN_LIFETIME_MS = 600_000;
/** The monitor of a relayed path (owner decision D11; the numbers are proposals of the spec). */
export const MONITOR_INTERVAL_MS = 10_000;
export const MONITOR_WINDOW_MS = 60_000;
export const MONITOR_MAX_BYTES = 1_500_000;

/**
 * The transport descriptor of a side on the WebSocket relay (spec "WebSocket relay", bullet "Descriptor instead of SDP"): its first line, and
 * a fingerprint line with the SHA-256 digest of the ASCII text `marble-lantern/online/v1/ws-relay`, 32 bytes in upper-case hex with colons.
 * The digest is a constant, computed outside this code with `printf %s 'marble-lantern/online/v1/ws-relay' | openssl dgst -sha256`.
 */
export const WS_RELAY_DIGEST = 'D4:FB:9D:51:BB:F5:FC:D0:F4:49:85:19:45:48:3A:9E:B7:5F:0A:06:C5:86:69:B1:C4:F6:E4:85:10:A1:21:83';
export const WS_RELAY_HEADER = 'marble-lantern-ws-relay/1';
export const WS_RELAY_DESCRIPTOR = `${WS_RELAY_HEADER}\r\na=fingerprint:sha-256 ${WS_RELAY_DIGEST}`;
const isDescriptor = (text: string): boolean => text.split(/\r\n|\n/, 1)[0] === WS_RELAY_HEADER;
/** The handshake over the room counts 15 s from the moment the room is ready (spec "Relay unavailable"). */
export const ROOM_HANDSHAKE_MS = 15_000;

/** The address field of a candidate line, or null when the line has no such field. */
function candidateAddress(line: string): string | null {
  // matches:  candidate:1 1 udp 2122260223 192.168.1.10 50001 typ host   a=candidate:2 1 udp 1686052607 [2001:db8::1] 6000 typ srflx raddr 0.0.0.0 rport 0
  const m = /^(?:a=)?candidate:\S+\s+\d+\s+\S+\s+\d+\s+(?<addr>\S+)\s+\d+\s+typ\s/i.exec(line);
  return m?.groups?.['addr'] ?? null;
}
/**
 * False for a loopback, unspecified, link-local, multicast or broadcast address and for a host name that is no mDNS name `<name>.local`.
 * Private addresses (RFC 1918, unique-local IPv6) stay: two players on one network may need them (spec "Peer session", bullet "Candidates").
 */
export function plausibleAddress(raw: string): boolean {
  const a = raw.replace(/^\[|\]$/g, '').toLowerCase();
  if (a.includes(':')) {
    if (a.includes('%')) return false;
    const mapped = /^::ffff:(?<v4>\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped?.groups) return plausibleAddress(mapped.groups['v4']!);
    return !(a === '::' || a === '::1' || /^fe[89ab]/.test(a) || /^ff/.test(a)) && /^[0-9a-f:]+$/.test(a);
  }
  const q = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (q) {
    const o = q.slice(1).map(Number);
    if (o.some((n) => n > 255)) return false;
    return !(o[0] === 0 || o[0] === 127 || (o[0] === 169 && o[1] === 254) || o[0]! >= 224);
  }
  return /^[a-z0-9][a-z0-9-]*\.local$/.test(a); // an mDNS name; any other host name is dropped
}
/** The number of `a=candidate` lines of an SDP text, or null when one of them has an implausible address. */
function sdpCandidates(sdp: string): number | null {
  let n = 0;
  for (const line of sdp.split(/\r\n|\n/)) {
    if (!line.startsWith('a=candidate:')) continue;
    const addr = candidateAddress(line);
    if (addr === null || !plausibleAddress(addr)) return null;
    n++;
  }
  return n;
}

type Cancel = () => void;
const sameBytes = (a: Bytes, b: Bytes): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const CLOSE_REASON = ['normal', 'record-limit', 'lifetime', 'player-left'] as const;

export class PeerSessionImpl implements PeerSession {
  readonly contactId: string;
  readonly role: 'initiator' | 'responder';
  readonly sessionId: Bytes;
  readonly #h: SessionHost;
  readonly #hs: HandshakeApi;
  readonly #relayOnly: boolean;
  #pc!: PeerConnectionLike;
  #dc!: DataChannelLike;
  #base!: RTCConfiguration;
  #state: SessionState = { kind: 'signalling' };
  readonly #listeners = new Set<(s: SessionState) => void>();
  readonly #msgs = new Set<(b: Uint8Array) => void>();
  #ended = false;
  readonly #timers = new Set<Cancel>();
  #out: Promise<unknown> = Promise.resolve();
  #in: Promise<unknown> = Promise.resolve();
  #rx: Promise<unknown> = Promise.resolve();
  #tx: Promise<unknown> = Promise.resolve();
  #dtlsI: Bytes | null = null;
  #dtlsR: Bytes | null = null;
  #answered = false;
  #remoteSet = false;
  #pendingCandidates: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null }[] = [];
  #gathered: string[] = []; // payloads held back until the first offer or answer has left (0x03 and 0x04 must follow it)
  #firstSent = false;
  #restartPending = false;
  /** A renewal waits for its turn reply. */
  #renewing = false;
  #restartsInARow = 0;
  #usedRelay = false;
  /** When the current TURN credentials arrived; a restart reuses them while they are younger than the renewal clock. */
  #credsAt: number | null = null;
  #fallbackStarted = false;
  /** Remote candidates of the current generation, the SDP lines included (spec "Peer session", bullet "Candidates"). */
  #remoteCandidates = 0;
  /** `0x06` offers that R accepted without `connected` between them. */
  #offersWithoutConnected = 0;
  /** A sign that the service revoked the credentials: the next restart fetches new ones. */
  #credsStale = false;
  #cancelMonitor: Cancel | null = null;
  readonly #mode: RelayMode;
  /** `off`: the session has no room; `ready`: its room is ready and carries the handshake and the records. */
  #ws: 'off' | 'ready' = 'off';
  /** The peer hides its IP address (its `0x01` or `0x02` carried the descriptor) or this side follows it into the room: no TURN fallback in mode `both`. */
  #noTurn = false;
  #room: { readyAt: number; ms: number; bytes: number; used: number } | null = null;
  #appBuffer: Uint8Array[] = [];
  #handshakeStarted = false;
  /** This side has no peer connection and never creates one: it is on the room, or its setup goes to the room. */
  #pcless = false;
  #cancelRoomClock: Cancel | null = null;
  #samples: { at: number; bytes: number }[] = [];
  #cancelAnswer: Cancel | null = null;
  #cancelDirect: Cancel | null = null;
  #cancelRelayed: Cancel | null = null;
  #cancelDisconnect: Cancel | null = null;
  #cancelRestart: Cancel | null = null;
  #cancelRenew: Cancel | null = null;
  #cancelHandshake: Cancel | null = null;
  #phase: 'setup' | 'hs' | 'open' | 'closing' | 'dead' = 'setup';
  #hsI: Awaited<ReturnType<HandshakeApi['initiator']['start']>>['hs'] | null = null;
  #hsR: ReturnType<HandshakeApi['responder']['create']> | null = null;
  #gotHelloI = false;
  #channel: RecordChannel | null = null;
  #openedAt = 0;
  #path: 'direct' | 'relay' | 'ws' = 'direct';

  private constructor(host: SessionHost, sessionId: Bytes, role: 'initiator' | 'responder', relayOnly: boolean) {
    this.#h = host;
    this.#hs = host.handshakes ?? { initiator: InitiatorHandshake, responder: ResponderHandshake };
    this.contactId = host.contact.id;
    this.sessionId = Uint8Array.from(sessionId);
    this.role = role;
    this.#relayOnly = relayOnly;
    this.#mode = host.relayMode();
    if (relayOnly) this.#path = 'relay';
  }

  static initiate(host: SessionHost, sessionId: Bytes, opts: { relayOnly: boolean }): PeerSessionImpl {
    const s = new PeerSessionImpl(host, sessionId, 'initiator', opts.relayOnly);
    void s.#runInitiator();
    return s;
  }
  static respond(host: SessionHost, sessionId: Bytes, offerSdp: string, opts: { relayOnly: boolean }): PeerSessionImpl {
    const s = new PeerSessionImpl(host, sessionId, 'responder', opts.relayOnly);
    void s.#runResponder(offerSdp);
    return s;
  }

  // ------------------------------------------------------------------------------------------------ public

  state(): SessionState {
    return this.#state;
  }
  onState(l: (s: SessionState) => void): () => void {
    this.#listeners.add(l);
    return () => void this.#listeners.delete(l);
  }
  onMessage(l: (b: Uint8Array) => void): () => void {
    this.#msgs.add(l);
    return () => void this.#msgs.delete(l);
  }
  get relayOnly(): boolean {
    return this.#relayOnly;
  }
  view(): SessionView {
    return { role: this.role, awaitingAnswer: this.role === 'initiator' && !this.#answered && !this.#ended, restartPending: this.#restartPending };
  }
  /** True from the `0x01` until the session ended. */
  get live(): boolean {
    return !this.#ended;
  }

  send(body: Uint8Array): Promise<void> {
    if (!(body instanceof Uint8Array)) return Promise.reject(new TypeError('body must be a Uint8Array'));
    if (body.length > MAX_BODY) return Promise.reject(new RangeError('app message longer than 16,365 bytes'));
    const p = this.#tx.then(() => this.#sendRecord(body));
    this.#tx = p.catch(() => undefined);
    return p;
  }

  async close(reason: 'normal' | 'player-left'): Promise<void> {
    if (this.#ended || this.#phase === 'closing') return;
    if (this.#phase === 'open' && this.#channel) return this.#closeWithRecord(reason === 'normal' ? 0 : 3);
    // before the handshake has finished: one hang-up, then the peer connection closes
    if (this.#firstSent) await this.#send(0x05, '');
    this.#end({ kind: 'closed', reason }, true);
  }

  /** The glare rule: this side yields; its own attempt ends without a `0x05`. */
  endGlare(): void {
    this.#end({ kind: 'closed', reason: 'glare' }, true);
  }

  /** A presence `off` for the session's token, or a close of the client's own connection: the service revoked the credentials (owner decision D9). */
  markCredentialsStale(): void {
    this.#credsStale = true;
  }

  /** `shutdown()`: synchronous, overwrites the keys, closes the peer connection. */
  destroy(): void {
    this.#end({ kind: 'closed', reason: 'lost' }, true);
  }

  /** An accepted signalling blob `0x02` to `0x08` of this session. */
  onSignal(m: SignalMessage): void {
    if (this.#ended) return;
    this.#in = this.#in.then(() => this.#handleSignal(m)).catch(() => this.#fail('failed'));
  }

  // ------------------------------------------------------------------------------------------------ plumbing

  #set(s: SessionState): void {
    if (this.#ended && s.kind !== 'closed' && s.kind !== 'failed') return;
    this.#state = s;
    for (const l of [...this.#listeners]) l(s);
  }
  #timer(ms: number, run: () => void): Cancel {
    const cancel = this.#h.clock.setTimer(ms, () => {
      this.#timers.delete(cancel);
      if (!this.#ended) run();
    });
    this.#timers.add(cancel);
    return cancel;
  }
  #cancel(c: Cancel | null): null {
    if (c) {
      c();
      this.#timers.delete(c);
    }
    return null;
  }

  /** Adds the candidate lines of a received SDP text to this generation. False (and the session failed) when the text breaks the bounds. */
  #countSdp(sdp: string): boolean {
    const n = sdpCandidates(sdp);
    if (n === null || this.#remoteCandidates + n > MAX_REMOTE_CANDIDATES) {
      this.#fail('failed');
      return false;
    }
    this.#remoteCandidates += n;
    return true;
  }

  /** Ends the session: no further frame leaves, keys are overwritten, the connection closes. */
  #end(final: SessionState, closeNow: boolean): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#phase = 'dead';
    for (const c of this.#timers) c();
    this.#timers.clear();
    try { this.#hsI?.destroy(); } catch { /* already dead */ }
    try { this.#hsR?.destroy(); } catch { /* already dead */ }
    try { this.#channel?.destroy(); } catch { /* already dead */ }
    if (closeNow) this.#closeTransport();
    this.#set(final);
    this.#h.ended(this);
  }
  #closeTransport(): void {
    try { if (this.#dc) { this.#dc.onclose = null; this.#dc.onmessage = null; this.#dc.close(); } } catch { /* closed */ }
    try { if (this.#pc) { this.#pc.onicecandidate = null; this.#pc.oniceconnectionstatechange = null; this.#pc.close(); } } catch { /* closed */ }
  }
  #fail(cause: 'no-path' | 'relay-unavailable' | 'failed' | 'timeout' | 'peer-offline' | 'hidden' | 'traffic' | 'relay-limit', relayLine?: RelayLine, restartAt?: number): void {
    this.#end(relayLine ? { kind: 'failed', cause, relayLine, ...(restartAt === undefined ? {} : { restartAt }) } : { kind: 'failed', cause }, true);
  }

  #send(type: number, payload: string): Promise<SendOutcome> {
    const p = this.#out.then(() => this.#h.send(type, this.sessionId, payload)).catch((): SendOutcome => 'not-connected');
    this.#out = p;
    return p;
  }

  #makePc(config: RTCConfiguration): void {
    this.#base = config;
    const pc = this.#h.peers(config);
    this.#pc = pc;
    this.#dc = pc.createDataChannel('game', { negotiated: true, id: 0, ordered: true });
    this.#dc.binaryType = 'arraybuffer';
    this.#dc.onopen = () => void this.#onDcOpen();
    this.#dc.onmessage = (ev) => this.#onDcMessage(ev.data);
    this.#dc.onclose = () => this.#onTransportClosed();
    pc.onicecandidate = (ev) => this.#onLocalCandidate(ev.candidate);
    pc.oniceconnectionstatechange = () => this.#onIceState();
  }
  #config(servers: IceServer[]): RTCConfiguration {
    return { iceServers: servers as RTCIceServer[], iceTransportPolicy: this.#relayOnly ? 'relay' : 'all', bundlePolicy: 'max-bundle' };
  }

  #connected(): boolean {
    const s = this.#pc?.iceConnectionState;
    return s === 'connected' || s === 'completed';
  }

  // ------------------------------------------------------------------------------------------------ setup: initiator

  async #runInitiator(): Promise<void> {
    try {
      if (this.#relayOnly && this.#mode !== 'turn') {
        // relay only over the WebSocket relay: no peer connection; `room.open` precedes the `0x01`, whose payload is the descriptor
        this.#pcless = true;
        const room = await this.#openRoom();
        if (room === 'failed') return;
        if (room !== 'turn') return await this.#offerOverRoom(room);
        this.#pcless = false;
        // mode `both` and `room_unavailable`: this side uses TURN instead, as in mode `turn`
      }
      let servers = this.#h.stun();
      if (this.#relayOnly) {
        const creds = await this.#fetchCredentials();
        if (!creds) return;
        servers = creds;
      }
      this.#makePc(this.#config(servers));
      const offer = await this.#pc.createOffer();
      await this.#pc.setLocalDescription(offer);
      this.#dtlsI = dtlsFingerprintSet(offer.sdp);
      const out = await this.#send(0x01, offer.sdp);
      if (this.#ended) return;
      // a reply that arrives after the answer or after the data channel opened concerns a setup that is over (spec :532)
      const late = this.#answered || this.#phase !== 'setup';
      if (out !== 'sent') return late ? undefined : this.#fail(out === 'hidden' ? 'hidden' : 'peer-offline');
      this.#flushGathered();
      if (!late) this.#cancelAnswer = this.#timer(ANSWER_TIMEOUT_MS, () => this.#fail('timeout'));
    } catch {
      this.#fail('failed');
    }
  }

  async #runResponder(offerSdp: string): Promise<void> {
    try {
      const descriptor = isDescriptor(offerSdp);
      if (descriptor && this.#mode === 'turn') return this.#fail('failed'); // no WebSocket relay in this mode
      if (!descriptor && !this.#countSdp(offerSdp)) return; // a text with more than 32 candidate lines or an implausible address fails the session
      this.#dtlsI = dtlsFingerprintSet(offerSdp);
      if (descriptor || (this.#relayOnly && this.#mode !== 'turn')) {
        // the peer or this side is on the WebSocket relay: no peer connection; `room.open` precedes the `0x02`, which carries the descriptor
        this.#noTurn = descriptor;
        this.#pcless = true;
        const room = await this.#openRoom();
        if (room === 'failed') return;
        if (room !== 'turn') return await this.#answerOverRoom(room);
        this.#pcless = false;
        // this side hides, the peer sent SDP, mode `both` and `room_unavailable`: TURN, as in mode `turn`
      }
      let servers = this.#h.stun();
      if (this.#relayOnly) {
        const creds = await this.#fetchCredentials();
        if (!creds) return;
        servers = creds;
      }
      this.#makePc(this.#config(servers));
      await this.#pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
      this.#remoteSet = true;
      const answer = await this.#pc.createAnswer();
      await this.#pc.setLocalDescription(answer);
      this.#dtlsR = dtlsFingerprintSet(answer.sdp);
      const out = await this.#send(0x02, answer.sdp);
      if (this.#ended) return;
      // a reply that arrives after the data channel opened concerns a setup that is over (spec :532)
      const late = this.#phase !== 'setup';
      if (out !== 'sent') return late ? undefined : this.#fail(out === 'hidden' ? 'hidden' : 'peer-offline');
      this.#flushGathered();
      if (!late) {
        this.#set({ kind: 'connecting', path: this.#path });
        // R3-2: R waits for I; ICE stays "new" until a remote candidate arrives, so only this clock ends a session whose I vanished
        this.#cancelAnswer = this.#timer(ANSWER_TIMEOUT_MS, () => this.#fail('timeout'));
      }
      await this.#flushRemoteCandidates();
    } catch {
      this.#fail('failed');
    }
  }

  /** One `turn` request. On success the 15 s clock of the relayed path and the renewal clock start. */
  async #fetchCredentials(): Promise<IceServer[] | null> {
    let r: Awaited<ReturnType<SessionHost['turn']>>;
    try {
      r = await this.#h.turn();
    } catch {
      // the request could not even be made (the contact is gone): an error that reaches the caller as a state, spec "Fallback failed"
      if (!this.#ended) this.#fail(this.#relayOnly ? 'relay-unavailable' : 'no-path', 'D');
      return null;
    }
    if (this.#ended) return null;
    if (r.kind === 'error') {
      this.#fail(this.#relayOnly ? 'relay-unavailable' : 'no-path', r.line);
      return null;
    }
    this.#usedRelay = true;
    this.#gotCredentials();
    this.#path = 'relay';
    this.#cancelRelayed = this.#cancel(this.#cancelRelayed);
    this.#cancelRelayed = this.#timer(RELAYED_PATH_MS, () => {
      if (!this.#connected()) this.#fail(this.#relayOnly ? 'relay-unavailable' : 'no-path', 'D');
    });
    this.#cancelRenew = this.#cancel(this.#cancelRenew);
    this.#cancelRenew = this.#timer(TURN_RENEWAL_MS, () => void this.#renew());
    return r.iceServers;
  }

  #gotCredentials(): void {
    this.#credsAt = this.#h.clock.now();
    this.#credsStale = false;
  }

  #applyCredentials(creds: IceServer[]): void {
    const servers = this.#relayOnly ? creds : [...this.#h.stun(), ...creds];
    this.#base = { ...this.#base, iceServers: servers as RTCIceServer[] };
    this.#pc.setConfiguration(this.#base);
  }

  #onLocalCandidate(c: { candidate: string; toJSON(): unknown } | null): void {
    let payload: string | null;
    if (c === null) payload = '';
    else {
      if (this.#relayOnly && !/\styp\s+relay(\s|$)/.test(c.candidate)) return; // a hidden address must not leave, whatever the browser reports
      payload = JSON.stringify(c.toJSON());
    }
    const type = c === null ? 0x04 : 0x03;
    if (!this.#firstSent) this.#gathered.push(`${type}:${payload}`);
    else void this.#send(type, payload);
  }
  #flushGathered(): void {
    this.#firstSent = true;
    for (const g of this.#gathered.splice(0)) void this.#send(Number(g.slice(0, 1)), g.slice(2));
  }

  // ------------------------------------------------------------------------------------------------ signals of the peer

  async #handleSignal(m: SignalMessage): Promise<void> {
    if (this.#ended) return;
    // a session on the room has no ICE: it sends and accepts no 0x03, 0x04, 0x06, 0x07 or 0x08 (spec "WebSocket relay", bullet "No ICE")
    if (this.#pcless && (m.type === 0x03 || m.type === 0x04 || (m.type >= 0x06 && m.type <= 0x08))) return;
    switch (m.type) {
      case 0x02:
        return this.#onAnswer(m.payload);
      case 0x03:
        return this.#onCandidate(m.payload);
      case 0x04:
        return;
      case 0x05:
        return this.#end({ kind: 'closed', reason: 'player-left' }, true);
      case 0x06:
        return this.#onRestartOffer(m.payload);
      case 0x07:
        return this.#onRestartAnswer(m.payload);
      case 0x08:
        if (this.#restartPending) return;
        // a peer that keeps asking must not cost a TURN credential each time: the bound of `#interruption` holds here too
        if (this.#restartsInARow >= MAX_RESTARTS) return this.#end({ kind: 'closed', reason: 'lost' }, true);
        this.#restartsInARow++;
        await this.#restart();
        return;
      default:
        return;
    }
  }

  async #onAnswer(sdp: string): Promise<void> {
    if (isDescriptor(sdp)) return this.#onDescriptorAnswer(sdp);
    if (this.#pcless) return this.#fail('failed'); // this side is on the room: its peer must answer with the descriptor
    if (!this.#countSdp(sdp)) return;
    this.#answered = true;
    this.#cancelAnswer = this.#cancel(this.#cancelAnswer);
    if (!this.#relayOnly) this.#cancelDirect = this.#timer(DIRECT_ATTEMPT_MS, () => void this.#directTimeout());
    this.#dtlsR = dtlsFingerprintSet(sdp);
    await this.#pc.setRemoteDescription({ type: 'answer', sdp });
    this.#remoteSet = true;
    this.#set({ kind: 'connecting', path: this.#path });
    await this.#flushRemoteCandidates();
  }

  async #onCandidate(payload: string): Promise<void> {
    let o: unknown;
    try {
      o = JSON.parse(payload);
    } catch {
      return;
    }
    if (typeof o !== 'object' || o === null || Array.isArray(o)) return;
    const r = o as Record<string, unknown>;
    if (typeof r.candidate !== 'string' || r.candidate.length > MAX_CANDIDATE) return;
    const address = candidateAddress(r.candidate);
    if (address === null || !plausibleAddress(address)) return; // an implausible address is dropped
    if (this.#remoteCandidates >= MAX_REMOTE_CANDIDATES) return; // the 33rd of a generation is dropped
    this.#remoteCandidates++;
    const c = {
      candidate: r.candidate,
      ...(typeof r.sdpMid === 'string' || r.sdpMid === null ? { sdpMid: r.sdpMid } : {}),
      ...(typeof r.sdpMLineIndex === 'number' || r.sdpMLineIndex === null ? { sdpMLineIndex: r.sdpMLineIndex } : {}),
      ...(typeof r.usernameFragment === 'string' || r.usernameFragment === null ? { usernameFragment: r.usernameFragment } : {}),
    };
    if (!this.#remoteSet) this.#pendingCandidates.push(c);
    else await this.#pc.addIceCandidate(c).catch(() => undefined); // a candidate that the browser refuses does not end the session
  }
  async #flushRemoteCandidates(): Promise<void> {
    for (const c of this.#pendingCandidates.splice(0)) await this.#pc.addIceCandidate(c).catch(() => undefined);
  }

  // ------------------------------------------------------------------------------------------------ fallback, restarts, interruptions

  async #directTimeout(): Promise<void> {
    this.#cancelDirect = null;
    if (this.#fallbackStarted || this.#connected() || this.#phase !== 'setup') return;
    await this.#startFallback();
  }

  async #startFallback(): Promise<void> {
    if (this.#fallbackStarted || this.role !== 'initiator') return;
    this.#fallbackStarted = true;
    this.#cancelDirect = this.#cancel(this.#cancelDirect);
    if (this.#mode !== 'turn') {
      // modes `ws` and `both`: one `room.open` instead of a `turn` request; `both` falls back to TURN after `room_unavailable`
      const room = await this.#openRoom();
      if (room === 'failed') return;
      if (room !== 'turn') return await this.#switchToRoom(room);
    }
    const creds = await this.#fetchCredentials();
    if (!creds) return;
    this.#applyCredentials(creds);
    this.#set({ kind: 'connecting', path: 'relay' });
    await this.#sendRestartOffer();
  }

  async #sendRestartOffer(): Promise<void> {
    this.#pc.restartIce();
    const offer = await this.#pc.createOffer();
    await this.#pc.setLocalDescription(offer);
    this.#restartPending = true;
    this.#cancelRestart = this.#cancel(this.#cancelRestart);
    // The 30 s count from the moment the 0x06 has left the device: the blob may wait for the signalling connection to come back (review finding of 2026-12-10).
    await this.#send(0x06, offer.sdp);
    if (this.#restartPending && !this.#ended) {
      this.#cancelRestart = this.#cancel(this.#cancelRestart);
      this.#cancelRestart = this.#timer(ANSWER_TIMEOUT_MS, () => this.#endUnlessSetup());
    }
  }
  /** An unanswered restart: a session that was open is lost; one that never opened fails. */
  #endUnlessSetup(): void {
    if (this.#phase === 'open' || this.#phase === 'hs') this.#end({ kind: 'closed', reason: 'lost' }, true);
    else this.#fail('timeout');
  }

  /** I: a restart with fresh credentials when the session uses or needs the relay. */
  async #restart(): Promise<void> {
    if (this.role !== 'initiator' || this.#restartPending || this.#ended) return;
    this.#restartPending = true; // set before the first await: a `0x08` that arrives meanwhile starts no second restart
    if (this.#usedRelay || this.#relayOnly) {
      // a peer must not make a restart cost a credential each time: credentials younger than their lifetime are reused, unless the service revoked them (D9)
      const young = this.#renewing || (!this.#credsStale && this.#credsAt !== null && this.#h.clock.now() - this.#credsAt < TURN_LIFETIME_MS); // A-NF-2: a renewal in flight counts as young
      let ok = young;
      if (!young) {
        const r = await this.#h.turn();
        if (this.#ended) return;
        if (r.kind === 'ok') {
          ok = true;
          this.#usedRelay = true;
          this.#gotCredentials();
          this.#applyCredentials(r.iceServers);
          this.#cancelRenew = this.#cancel(this.#cancelRenew);
          this.#cancelRenew = this.#timer(TURN_RENEWAL_MS, () => void this.#renew());
        }
      }
      if (ok) {
        this.#cancelRelayed = this.#cancel(this.#cancelRelayed);
        // a restart in the setup is a new relayed attempt: its path gets its own 15 s, else a session that never connects stays live
        if (this.#phase === 'setup') {
          this.#cancelRelayed = this.#timer(RELAYED_PATH_MS, () => {
            if (!this.#connected()) this.#fail(this.#relayOnly ? 'relay-unavailable' : 'no-path', 'D');
          });
        }
      }
    }
    await this.#sendRestartOffer();
  }

  async #onRestartOffer(sdp: string): Promise<void> {
    const set = dtlsFingerprintSet(sdp);
    if (!this.#dtlsI || !sameBytes(set, this.#dtlsI)) return this.#fail('failed');
    // R accepts 3 restart offers without `connected` between them; a fourth ends the session and gets no answer (delegated decision of 2026-12-09)
    if (++this.#offersWithoutConnected > MAX_RESTART_OFFERS) return this.#endUnlessSetup();
    this.#remoteCandidates = 0; // a new generation
    if (!this.#countSdp(sdp)) return;
    this.#cancelRestart = this.#cancel(this.#cancelRestart); // I answers the 0x08 of R with this 0x06
    this.#restartPending = true;
    await this.#pc.setRemoteDescription({ type: 'offer', sdp });
    const answer = await this.#pc.createAnswer();
    await this.#pc.setLocalDescription(answer);
    await this.#send(0x07, answer.sdp);
    if (!this.#ended) this.#restartPending = false; // the answer has gone out: a restart that begins while ICE stays `connected` fires no state event that could clear it
  }

  async #onRestartAnswer(sdp: string): Promise<void> {
    const set = dtlsFingerprintSet(sdp);
    if (!this.#dtlsR || !sameBytes(set, this.#dtlsR)) return this.#fail('failed');
    this.#remoteCandidates = 0; // a new generation
    if (!this.#countSdp(sdp)) return;
    this.#cancelRestart = this.#cancel(this.#cancelRestart);
    this.#restartPending = false;
    await this.#pc.setRemoteDescription({ type: 'answer', sdp });
  }

  #onIceState(): void {
    if (this.#ended) return;
    const st = this.#pc.iceConnectionState;
    if (st === 'connected' || st === 'completed') {
      this.#cancelDisconnect = this.#cancel(this.#cancelDisconnect);
      this.#cancelDirect = this.#cancel(this.#cancelDirect);
      this.#cancelRelayed = this.#cancel(this.#cancelRelayed);
      this.#restartsInARow = 0;
      this.#offersWithoutConnected = 0;
      if (this.role === 'responder') {
        this.#restartPending = false;
        this.#cancelRestart = this.#cancel(this.#cancelRestart);
      }
      if (this.#state.kind === 'interrupted') void this.#pathOf().then((p) => !this.#ended && this.#set({ kind: 'open', path: p }));
    } else if (st === 'disconnected') {
      this.#cancelDisconnect ??= this.#timer(DISCONNECT_RESTART_MS, () => {
        this.#cancelDisconnect = null;
        void this.#interruption();
      });
    } else if (st === 'failed') {
      this.#cancelDisconnect = this.#cancel(this.#cancelDisconnect);
      if (this.#phase === 'setup' && this.role === 'initiator' && !this.#relayOnly && this.#answered && !this.#fallbackStarted) void this.#startFallback();
      else void this.#interruption();
    } else if (st === 'closed') {
      this.#onTransportClosed();
    }
  }

  async #interruption(): Promise<void> {
    if (this.#ended) return;
    if (this.#phase === 'open') this.#set({ kind: 'interrupted' });
    if (this.#restartsInARow >= MAX_RESTARTS) return this.#end({ kind: 'closed', reason: 'lost' }, true);
    this.#restartsInARow++;
    if (this.role === 'initiator') await this.#restart();
    else if (!this.#restartPending) {
      // a restart that I already started needs no request; an unanswered request ends the session as an unanswered 0x06 does
      await this.#send(0x08, '');
      if (!this.#ended) this.#cancelRestart ??= this.#timer(ANSWER_TIMEOUT_MS, () => this.#endUnlessSetup());
    }
  }

  async #renew(): Promise<void> {
    this.#cancelRenew = null;
    if (this.#ended || !(await this.#localRelay())) return;
    this.#renewing = true; // a restart meanwhile reuses the current credentials, it draws no second set
    let r: Awaited<ReturnType<SessionHost['turn']>>;
    try {
      r = await this.#h.turn();
    } finally {
      this.#renewing = false;
    }
    if (this.#ended) return;
    this.#cancelRenew = this.#timer(TURN_RENEWAL_MS, () => void this.#renew());
    if (r.kind !== 'ok') return; // the session goes on until its path fails
    this.#gotCredentials();
    this.#applyCredentials(r.iceServers);
    if (this.role === 'initiator') await this.#sendRestartOffer();
    else await this.#send(0x08, '');
  }

  async #selected(): Promise<{ local: string; remote: string; bytes: number } | null> {
    try {
      const stats = await this.#pc.getStats();
      const cands = new Map<string, string>();
      const pairs: { local: unknown; remote: unknown; bytes: number }[] = [];
      stats.forEach((v) => {
        if (v.type === 'local-candidate' || v.type === 'remote-candidate') cands.set(String(v.id), String(v.candidateType));
        else if (v.type === 'candidate-pair' && v.state === 'succeeded' && v.nominated === true) {
          const n = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
          pairs.push({ local: v.localCandidateId, remote: v.remoteCandidateId, bytes: n(v.bytesSent) + n(v.bytesReceived) });
        }
      });
      const p = pairs[0];
      if (!p) return null;
      return { local: cands.get(String(p.local)) ?? '', remote: cands.get(String(p.remote)) ?? '', bytes: p.bytes };
    } catch {
      return null;
    }
  }
  async #pathOf(): Promise<'direct' | 'relay'> {
    const s = await this.#selected();
    return s && (s.local === 'relay' || s.remote === 'relay') ? 'relay' : 'direct';
  }
  /**
   * The monitor of a relayed path (owner decision D11): while the selected pair has a relay candidate, the side reads the bytes of the pair every
   * 10 s and ends the session with `traffic` when the bytes of the last 60 s exceed 1,500,000. The first reading is the baseline.
   */
  #startMonitor(): void {
    if (this.#cancelMonitor || this.#ended) return;
    this.#samples = [];
    const tick = (): void => {
      this.#cancelMonitor = this.#timer(MONITOR_INTERVAL_MS, tick);
      void this.#monitorReading();
    };
    void this.#monitorReading();
    this.#cancelMonitor = this.#timer(MONITOR_INTERVAL_MS, tick);
  }
  async #monitorReading(): Promise<void> {
    const sel = await this.#selected();
    if (this.#ended) return;
    const now = this.#h.clock.now();
    if (!sel || (sel.local !== 'relay' && sel.remote !== 'relay')) {
      this.#samples = []; // a direct path is not monitored
      return;
    }
    const last = this.#samples[this.#samples.length - 1];
    if (last && sel.bytes < last.bytes) this.#samples = []; // another pair: its counters start again
    this.#samples.push({ at: now, bytes: sel.bytes });
    while (this.#samples.length > 1 && this.#samples[1]!.at <= now - MONITOR_WINDOW_MS) this.#samples.shift();
    const base = this.#samples[0]!;
    if (sel.bytes - base.bytes > MONITOR_MAX_BYTES) this.#fail('traffic');
  }

  async #localRelay(): Promise<boolean> {
    return (await this.#selected())?.local === 'relay';
  }

  // ------------------------------------------------------------------------------------------------ DataChannel: handshake and records

  async #onDcOpen(): Promise<void> {
    if (this.#ended || this.#ws === 'ready') return; // a session that moved to the room ignores a late open of the abandoned channel
    this.#cancelDirect = this.#cancel(this.#cancelDirect);
    this.#cancelAnswer = this.#cancel(this.#cancelAnswer);
    await this.#startHandshake(this.#h.clock.now());
  }

  /**
   * Starts the handshake at `openedAt`: the open event of the DataChannel, or the moment the room is ready. I sends HELLO_I; R creates its handshake.
   * Over a DataChannel a handshake that has not finished after 15 s fails with `timeout`; over the room it fails as the relayed path does (spec "Relay unavailable").
   */
  async #startHandshake(openedAt: number): Promise<void> {
    if (this.#ended || this.#handshakeStarted) return;
    this.#handshakeStarted = true;
    try {
      this.#openedAt = openedAt;
      this.#phase = 'hs';
      this.#set({ kind: 'handshake' });
      if (this.#ws === 'off') this.#cancelHandshake = this.#timer(HANDSHAKE_TIMEOUT_MS, () => this.#fail('timeout'));
      this.#timer(SESSION_LIFETIME_MS, () => void this.#lifetime());
      const p: SessionParams = {
        sessionId: this.sessionId,
        self: this.#h.identity,
        peerBundle: this.#h.contact.bundle,
        pairSecret: this.#h.contact.pairSecret,
        dtlsI: this.#dtlsI!,
        dtlsR: this.#dtlsR!,
        openedAt,
      };
      if (this.role === 'initiator') {
        const { hs, helloI } = await this.#hs.initiator.start(p);
        if (this.#ended) return hs.destroy();
        this.#hsI = hs;
        await this.#wire(helloI);
      } else {
        this.#hsR = this.#hs.responder.create(p);
      }
      for (const b of this.#appBuffer.splice(0)) this.#onWire(b); // frames that arrived before the handshake existed
    } catch {
      this.#fail('failed');
    }
  }

  #onDcMessage(data: unknown): void {
    if (this.#ended) return;
    let bytes: Uint8Array;
    if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else if (data instanceof Uint8Array) bytes = data;
    else return this.#fail('failed');
    this.#onWire(bytes);
  }

  /** One protocol message of the peer, from the DataChannel or from an `app` frame: handshake messages and records are processed in arrival order. */
  #onWire(bytes: Uint8Array): void {
    if (this.#ended) return;
    const arrival = this.#h.clock.now();
    if (bytes.length > MAX_DC_MESSAGE) return this.#fail('failed');
    this.#rx = this.#rx.then(() => this.#process(bytes, arrival)).catch(() => this.#fail('failed'));
  }

  #waitUntil(t: number): Promise<void> {
    const delay = t - this.#h.clock.now();
    if (delay <= 0) return Promise.resolve();
    return new Promise<void>((res) => void this.#timer(delay, res));
  }

  async #process(bytes: Uint8Array, arrival: number): Promise<void> {
    if (this.#ended) return;
    if (this.#phase === 'hs') {
      if (this.role === 'initiator') {
        const hs = this.#hsI;
        if (!hs) return this.#fail('failed');
        const r = await hs.onHelloR(bytes, arrival);
        await this.#waitUntil(r.sendNotBefore);
        if (this.#ended) return;
        this.#channel = r.channel;
        await this.#wire(r.finishI);
        await this.#becomeOpen();
      } else if (!this.#gotHelloI) {
        const r = await this.#hsR!.onHelloI(bytes, arrival);
        this.#gotHelloI = true;
        await this.#waitUntil(r.sendNotBefore);
        if (this.#ended) return;
        await this.#wire(r.helloR);
      } else {
        this.#channel = await this.#hsR!.onFinishI(bytes, arrival);
        await this.#becomeOpen();
      }
      return;
    }
    if (this.#phase !== 'open' || !this.#channel) return this.#fail('failed');
    const res = await this.#channel.open(bytes, this.#h.clock.now());
    if (this.#ended) return;
    if (res.kind === 'app') {
      for (const l of [...this.#msgs]) l(res.body);
      return;
    }
    const reason = CLOSE_REASON[res.reason]!;
    this.#end({ kind: 'closed', reason }, true);
  }

  async #becomeOpen(): Promise<void> {
    if (this.#ended) return;
    this.#phase = 'open';
    this.#cancelHandshake = this.#cancel(this.#cancelHandshake);
    this.#restartsInARow = 0;
    this.#cancelRoomClock = this.#cancel(this.#cancelRoomClock);
    const path = this.#ws === 'ready' ? 'ws' : await this.#pathOf();
    if (this.#ended) return;
    this.#path = path;
    this.#set({ kind: 'open', path });
    if (path !== 'ws') this.#startMonitor();
  }

  async #sendRecord(body: Uint8Array): Promise<void> {
    if (this.#phase !== 'open' || !this.#channel) throw new Error('session is not open');
    const rec = await this.#channel.seal(body, this.#h.clock.now());
    if (this.#phase !== 'open') throw new Error('session is not open');
    if (this.#ws === 'ready') {
      await this.#wire(rec); // the signalling client holds the frame back while its socket buffers more than 1,048,576 bytes
      if (this.#channel.dataRecordsLeft === 0) await this.#closeWithRecord(1);
      return;
    }
    while (this.#dc.bufferedAmount > BUFFER_HIGH) {
      this.#dc.bufferedAmountLowThreshold = BUFFER_LOW;
      await new Promise<void>((res) => {
        this.#dc.onbufferedamountlow = () => {
          this.#dc.onbufferedamountlow = null;
          res();
        };
      });
      if (this.#ended) throw new Error('session is not open');
    }
    this.#dc.send(rec);
    if (this.#channel.dataRecordsLeft === 0) await this.#closeWithRecord(1);
  }

  async #lifetime(): Promise<void> {
    if (this.#phase !== 'open' || !this.#channel) return;
    // when both apply, the record limit goes first (P1 spec, "Record channel")
    await this.#closeWithRecord(this.#channel.dataRecordsLeft === 0 ? 1 : 2);
  }

  async #closeWithRecord(code: 0 | 1 | 2 | 3): Promise<void> {
    if (this.#phase !== 'open' || !this.#channel) return;
    this.#phase = 'closing';
    const reason = CLOSE_REASON[code]!;
    try {
      const rec = await this.#channel.sealClose(code, this.#h.clock.now());
      await this.#wire(rec);
    } catch {
      return this.#fail('failed');
    }
    // the side sends nothing more; the peer connection closes within 1,000 ms
    this.#h.clock.setTimer(CLOSE_GRACE_MS, () => this.#closeTransport());
    this.#end({ kind: 'closed', reason }, false);
  }

  // ------------------------------------------------------------------------------------------------ the WebSocket relay

  /** The cause of a session whose relayed path fails: `relay-unavailable` for a side that hides its IP address, `no-path` for one that does not. */
  #relayFailCause(): 'relay-unavailable' | 'no-path' {
    return this.#relayOnly ? 'relay-unavailable' : 'no-path';
  }

  /**
   * One `room.open`. Returns the room, `turn` when this side may use TURN instead (mode `both`, `room_unavailable`, and the peer has a peer connection
   * for it), or `failed` when the session ended with the cause and the line of the failure.
   */
  async #openRoom(): Promise<{ ms: number; bytes: number } | 'turn' | 'failed'> {
    let r: RoomResult;
    try {
      r = await this.#h.openRoom();
    } catch {
      if (!this.#ended) this.#fail(this.#relayFailCause(), 'D'); // the request could not be made (the contact is gone)
      return 'failed';
    }
    if (this.#ended) return 'failed';
    if (r.kind === 'ok' && r.bytes === 0) {
      // the room's bytes are spent: the next room opens at this room's end (ADR 0007, W-RELAY-BUSY, line F)
      this.#fail(this.#relayFailCause(), 'F', this.#h.clock.now() + r.ms);
      return 'failed';
    }
    if (r.kind === 'ok') return { ms: r.ms, bytes: r.bytes };
    if (r.unavailable && this.#mode === 'both' && !this.#noTurn) return 'turn';
    this.#fail(this.#relayFailCause(), r.line);
    return 'failed';
  }

  /** The room is ready: the session moves to the path `ws`; the handshake over the room has 15 s from now. */
  #enterRoom(room: { ms: number; bytes: number }): number {
    const now = this.#h.clock.now();
    this.#ws = 'ready';
    this.#pcless = true;
    this.#path = 'ws';
    this.#room = { readyAt: now, ms: room.ms, bytes: room.bytes, used: this.#appBuffer.reduce((n, b) => n + b.length, 0) };
    for (const c of [this.#cancelDirect, this.#cancelRelayed, this.#cancelRenew, this.#cancelDisconnect, this.#cancelRestart, this.#cancelMonitor]) this.#cancel(c);
    this.#cancelDirect = this.#cancelRelayed = this.#cancelRenew = this.#cancelDisconnect = this.#cancelRestart = this.#cancelMonitor = null;
    this.#cancelRoomClock = this.#cancel(this.#cancelRoomClock);
    this.#cancelRoomClock = this.#timer(ROOM_HANDSHAKE_MS, () => this.#fail(this.#relayFailCause(), 'D'));
    this.#set({ kind: 'connecting', path: 'ws' });
    return now;
  }

  /** Closes the peer connection of a session that moves to the room; the session itself goes on. */
  #dropPc(): void {
    this.#pcless = true;
    try { if (this.#dc) { this.#dc.onopen = null; this.#dc.onclose = null; this.#dc.onmessage = null; this.#dc.close(); } } catch { /* closed */ }
    try { if (this.#pc) { this.#pc.onicecandidate = null; this.#pc.oniceconnectionstatechange = null; this.#pc.close(); } } catch { /* closed */ }
  }

  /** I, relay only over the room: its `0x01` carries the descriptor. */
  async #offerOverRoom(room: { ms: number; bytes: number }): Promise<void> {
    this.#enterRoom(room);
    this.#dtlsI = dtlsFingerprintSet(WS_RELAY_DESCRIPTOR);
    this.#firstSent = true;
    const out = await this.#send(0x01, WS_RELAY_DESCRIPTOR);
    if (this.#ended) return;
    const late = this.#answered || this.#phase !== 'setup';
    if (out !== 'sent') return late ? undefined : this.#fail(out === 'hidden' ? 'hidden' : 'peer-offline');
    if (!late) this.#cancelAnswer = this.#timer(ANSWER_TIMEOUT_MS, () => this.#fail('timeout'));
  }

  /** R, on the room: its handshake exists before it sends the `0x02`, which carries the descriptor. */
  async #answerOverRoom(room: { ms: number; bytes: number }): Promise<void> {
    const readyAt = this.#enterRoom(room);
    this.#dtlsR = dtlsFingerprintSet(WS_RELAY_DESCRIPTOR);
    this.#firstSent = true;
    await this.#startHandshake(readyAt);
    if (this.#ended) return;
    const out = await this.#send(0x02, WS_RELAY_DESCRIPTOR);
    if (this.#ended) return;
    if (out !== 'sent') return this.#phase === 'setup' || this.#phase === 'hs' ? this.#fail(out === 'hidden' ? 'hidden' : 'peer-offline') : undefined;
  }

  /** I, direct first, fallback in the modes `ws` and `both`: moves from its peer connection to the room. */
  async #switchToRoom(room: { ms: number; bytes: number }): Promise<void> {
    if (this.#phase !== 'setup') return; // the peer connection connected while the room opened: it stays
    this.#dropPc();
    const readyAt = this.#enterRoom(room);
    await this.#startHandshake(readyAt);
  }

  /** I received a `0x02` with the descriptor. */
  async #onDescriptorAnswer(text: string): Promise<void> {
    if (this.#mode === 'turn') return this.#fail('failed'); // no WebSocket relay in this mode
    this.#answered = true;
    this.#cancelAnswer = this.#cancel(this.#cancelAnswer);
    this.#dtlsR = dtlsFingerprintSet(text);
    if (this.#ws === 'ready') return void (await this.#startHandshake(this.#room!.readyAt)); // this side hides: its room has been ready since before the `0x01`
    // this side does not hide: it follows its peer into the room and starts no 8 s timer
    this.#noTurn = true;
    this.#pcless = true;
    const room = await this.#openRoom();
    if (room === 'failed') return;
    if (room === 'turn') return this.#fail('failed'); // not reachable: `noTurn` is set
    this.#dropPc();
    const readyAt = this.#enterRoom(room);
    await this.#startHandshake(readyAt);
  }

  /** An `app` frame of the room, from the signalling client; the owner has matched the token to this session's contact. */
  onAppFrame(bytes: Uint8Array): void {
    if (this.#ended || this.#mode === 'turn') return;
    if (bytes.length > MAX_DC_MESSAGE) return this.#fail('failed');
    if (this.#ws === 'ready' && this.#room) this.#room.used += bytes.length;
    if (this.#pcless || this.#ws === 'ready') {
      if (this.#handshakeStarted) return this.#onWire(bytes);
      if (this.#appBuffer.length >= 8) return this.#fail('failed');
      this.#appBuffer.push(bytes);
      return;
    }
    // R, direct first, no DataChannel yet: the first frame moves it to the room (spec "WebSocket relay", bullet "Switch in the fallback")
    if (this.role === 'responder' && this.#phase === 'setup' && this.#pc) {
      this.#noTurn = true;
      this.#pcless = true;
      this.#appBuffer.push(bytes);
      void (async () => {
        try {
          const room = await this.#openRoom();
          if (room === 'failed' || room === 'turn') return;
          if (this.#phase !== 'setup' || this.#ended) return;
          this.#cancelAnswer = this.#cancel(this.#cancelAnswer);
          this.#dropPc();
          const readyAt = this.#enterRoom(room);
          await this.#startHandshake(readyAt);
        } catch {
          this.#fail('failed');
        }
      })();
    }
  }

  /**
   * The signalling connection closed. A session on the room (or on its way there) ends: with `relay-limit` after close 4005, otherwise with `lost`,
   * because the service stores and forwards nothing (spec "WebSocket relay", bullet "End"). A session on a peer connection is not affected.
   */
  onConnectionClosed(cause: 'lost' | 'relay-limit'): void {
    if (this.#ended || !(this.#ws === 'ready' || this.#pcless)) return;
    if (cause === 'relay-limit') this.#fail('relay-limit');
    else this.#end({ kind: 'closed', reason: 'lost' }, true);
  }

  /** The service answered an `app` frame with an error: `no_room` fails the session, `not_subscribed` and `no_peer` end it with `lost` (spec "Error replies"). */
  onAppError(code: string, token?: string): void {
    if (this.#ended || this.#ws !== 'ready') return;
    if (token !== undefined && this.#h.roomToken?.() !== token) return; // the refused frame belonged to another session
    if (code === 'no_room') this.#fail('failed');
    // a refused record is lost for good, so the record layer of the peer would fail at the next one: the session ends (review finding of 2026-12-10)
    else if (code === 'not_subscribed' || code === 'no_peer' || code === 'rate_limited') this.#end({ kind: 'closed', reason: 'lost' }, true);
  }

  /**
   * The service reports that a holder of `token` left. For a session on the room (or on its way there) under that token the peer is gone: it has no
   * ICE consent checks, so this is the only sign (spec "WebSocket relay", bullet "End"; review finding of 2026-12-10).
   */
  onPeerOff(token: string): void {
    if (this.#ended || !(this.#ws === 'ready' || this.#pcless)) return;
    if (this.#h.roomToken?.() !== token) return;
    this.#end({ kind: 'closed', reason: 'lost' }, true);
  }

  /** Sends one wire message: an `app` frame on the room (counted against its budget), otherwise a DataChannel message. */
  async #wire(bytes: Uint8Array): Promise<void> {
    if (this.#ws === 'ready') {
      if (!this.#spend(bytes.length)) throw new Error('relay limit');
      if ((await this.#h.sendApp(bytes)) !== 'sent') throw new Error('connection closed');
      return;
    }
    this.#dc.send(bytes);
  }

  /** Counts a frame against the room before it leaves. When the room has expired or the frame would exceed its bytes, the session ends and the frame stays unsent. */
  #spend(n: number): boolean {
    const r = this.#room;
    if (!r) return true;
    if (this.#h.clock.now() - r.readyAt >= r.ms - ROOM_SAFETY_MS || r.used + n > r.bytes) {
      // before the session is open the player has no game yet: line F of W-RELAY-BUSY, with the time at which the limits restart (UI spec, gaps G3 and G4); later it is the plain end "relay limit"
      if (this.#phase === 'open') this.#fail('relay-limit');
      else this.#fail(this.#relayFailCause(), 'F', Math.max(r.readyAt + r.ms, nextUtcMidnight(this.#h.clock.now())));
      return false;
    }
    r.used += n;
    return true;
  }

  #onTransportClosed(): void {
    if (this.#ended || this.#ws === 'ready') return;
    // R in modes `ws` and `both`: a channel that closes before it ever opened may be the old channel of an I that moves to the room; the `app` frame
    // that follows moves R there too, and R's clock of 30 s ends the session if it does not (spec "Switch in the fallback")
    if (this.role === 'responder' && this.#phase === 'setup' && this.#mode !== 'turn') return;
    if (this.#phase === 'open' || this.#phase === 'closing') this.#end({ kind: 'closed', reason: 'lost' }, true);
    else this.#fail('failed');
  }
}
