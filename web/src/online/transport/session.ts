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
import type { IceServer } from '../../../../signal/src/protocol.ts';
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
  state(): SessionState;
  onState(listener: (s: SessionState) => void): () => void;
  /** One app message, innerType 0x01, 0 to 16,365 bytes. */
  send(body: Uint8Array): Promise<void>;
  onMessage(listener: (body: Uint8Array) => void): () => void;
  close(reason: 'normal' | 'player-left'): Promise<void>;
}

export type TurnResult = { kind: 'ok'; iceServers: IceServer[] } | { kind: 'error'; line: RelayLine };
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
export const BUFFER_HIGH = 1_048_576;
export const BUFFER_LOW = 262_144;
export const MAX_BODY = 16_365;
export const MAX_DC_MESSAGE = 16_384;
export const MAX_CANDIDATE = 1_024;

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
  #path: 'direct' | 'relay' = 'direct';

  private constructor(host: SessionHost, sessionId: Bytes, role: 'initiator' | 'responder', relayOnly: boolean) {
    this.#h = host;
    this.#hs = host.handshakes ?? { initiator: InitiatorHandshake, responder: ResponderHandshake };
    this.contactId = host.contact.id;
    this.sessionId = Uint8Array.from(sessionId);
    this.role = role;
    this.#relayOnly = relayOnly;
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
  #fail(cause: 'no-path' | 'relay-unavailable' | 'failed' | 'timeout' | 'peer-offline' | 'hidden', relayLine?: RelayLine): void {
    this.#end(relayLine ? { kind: 'failed', cause, relayLine } : { kind: 'failed', cause }, true);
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
      this.#dtlsI = dtlsFingerprintSet(offerSdp);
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
    this.#credsAt = this.#h.clock.now();
    this.#path = 'relay';
    this.#cancelRelayed = this.#cancel(this.#cancelRelayed);
    this.#cancelRelayed = this.#timer(RELAYED_PATH_MS, () => {
      if (!this.#connected()) this.#fail(this.#relayOnly ? 'relay-unavailable' : 'no-path', 'D');
    });
    this.#cancelRenew = this.#cancel(this.#cancelRenew);
    this.#cancelRenew = this.#timer(TURN_RENEWAL_MS, () => void this.#renew());
    return r.iceServers;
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
    this.#cancelRestart = this.#timer(ANSWER_TIMEOUT_MS, () => this.#endUnlessSetup());
    await this.#send(0x06, offer.sdp);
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
      // a peer must not make a restart cost a credential each time: credentials younger than the renewal clock are reused
      const young = this.#renewing || (this.#credsAt !== null && this.#h.clock.now() - this.#credsAt < TURN_RENEWAL_MS); // A-NF-2: a renewal in flight counts as young
      let ok = young;
      if (!young) {
        const r = await this.#h.turn();
        if (this.#ended) return;
        if (r.kind === 'ok') {
          ok = true;
          this.#usedRelay = true;
          this.#credsAt = this.#h.clock.now();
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
      this.#cancelRestart ??= this.#timer(ANSWER_TIMEOUT_MS, () => this.#endUnlessSetup());
      await this.#send(0x08, '');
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
    this.#credsAt = this.#h.clock.now();
    this.#applyCredentials(r.iceServers);
    if (this.role === 'initiator') await this.#sendRestartOffer();
    else await this.#send(0x08, '');
  }

  async #selected(): Promise<{ local: string; remote: string } | null> {
    try {
      const stats = await this.#pc.getStats();
      const cands = new Map<string, string>();
      const pairs: { local: unknown; remote: unknown }[] = [];
      stats.forEach((v) => {
        if (v.type === 'local-candidate' || v.type === 'remote-candidate') cands.set(String(v.id), String(v.candidateType));
        else if (v.type === 'candidate-pair' && v.state === 'succeeded' && v.nominated === true) pairs.push({ local: v.localCandidateId, remote: v.remoteCandidateId });
      });
      const p = pairs[0];
      if (!p) return null;
      return { local: cands.get(String(p.local)) ?? '', remote: cands.get(String(p.remote)) ?? '' };
    } catch {
      return null;
    }
  }
  async #pathOf(): Promise<'direct' | 'relay'> {
    const s = await this.#selected();
    return s && (s.local === 'relay' || s.remote === 'relay') ? 'relay' : 'direct';
  }
  async #localRelay(): Promise<boolean> {
    return (await this.#selected())?.local === 'relay';
  }

  // ------------------------------------------------------------------------------------------------ DataChannel: handshake and records

  async #onDcOpen(): Promise<void> {
    if (this.#ended) return;
    try {
      this.#openedAt = this.#h.clock.now();
      this.#phase = 'hs';
      this.#set({ kind: 'handshake' });
      this.#cancelDirect = this.#cancel(this.#cancelDirect);
      this.#cancelAnswer = this.#cancel(this.#cancelAnswer);
      this.#cancelHandshake = this.#timer(HANDSHAKE_TIMEOUT_MS, () => this.#fail('timeout'));
      this.#timer(SESSION_LIFETIME_MS, () => void this.#lifetime());
      const p: SessionParams = {
        sessionId: this.sessionId,
        self: this.#h.identity,
        peerBundle: this.#h.contact.bundle,
        pairSecret: this.#h.contact.pairSecret,
        dtlsI: this.#dtlsI!,
        dtlsR: this.#dtlsR!,
        openedAt: this.#openedAt,
      };
      if (this.role === 'initiator') {
        const { hs, helloI } = await this.#hs.initiator.start(p);
        if (this.#ended) return hs.destroy();
        this.#hsI = hs;
        this.#dc.send(helloI);
      } else {
        this.#hsR = this.#hs.responder.create(p);
      }
    } catch {
      this.#fail('failed');
    }
  }

  #onDcMessage(data: unknown): void {
    if (this.#ended) return;
    const arrival = this.#h.clock.now();
    let bytes: Uint8Array;
    if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else if (data instanceof Uint8Array) bytes = data;
    else return this.#fail('failed');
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
        this.#dc.send(r.finishI);
        await this.#becomeOpen();
      } else if (!this.#gotHelloI) {
        const r = await this.#hsR!.onHelloI(bytes, arrival);
        this.#gotHelloI = true;
        await this.#waitUntil(r.sendNotBefore);
        if (this.#ended) return;
        this.#dc.send(r.helloR);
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
    const path = await this.#pathOf();
    if (this.#ended) return;
    this.#path = path;
    this.#set({ kind: 'open', path });
  }

  async #sendRecord(body: Uint8Array): Promise<void> {
    if (this.#phase !== 'open' || !this.#channel) throw new Error('session is not open');
    const rec = await this.#channel.seal(body, this.#h.clock.now());
    if (this.#phase !== 'open') throw new Error('session is not open');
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
      this.#dc.send(rec);
    } catch {
      return this.#fail('failed');
    }
    // the side sends nothing more; the peer connection closes within 1,000 ms
    this.#h.clock.setTimer(CLOSE_GRACE_MS, () => this.#closeTransport());
    this.#end({ kind: 'closed', reason }, false);
  }

  #onTransportClosed(): void {
    if (this.#ended) return;
    if (this.#phase === 'open' || this.#phase === 'closing') this.#end({ kind: 'closed', reason: 'lost' }, true);
    else this.#fail('failed');
  }
}
