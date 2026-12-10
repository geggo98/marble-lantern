/**
 * Fake RTCPeerConnection pair for the unit tests of P4. Written from the W3C WebRTC semantics (ICE connection states,
 * negotiated DataChannels, `getStats` candidate pairs), not from the session code. Connectivity is driven by the test:
 * `net.establish(pc)` makes a linked pair `connected` and opens the DataChannels; `pc.setIceState(...)` moves one side.
 * Limits: it does not model STUN or TURN servers, only the candidates that the test configures.
 */
import type { DataChannelLike, IceCandidateLike, PeerConnectionLike, StatsReportLike } from '../ports.ts';

export class FakeChannel implements DataChannelLike {
  readyState: 'connecting' | 'open' | 'closing' | 'closed' = 'connecting';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType: 'arraybuffer' | 'blob' = 'blob';
  onopen: DataChannelLike['onopen'] = null;
  onmessage: DataChannelLike['onmessage'] = null;
  onclose: DataChannelLike['onclose'] = null;
  onerror: DataChannelLike['onerror'] = null;
  onbufferedamountlow: DataChannelLike['onbufferedamountlow'] = null;
  partner: FakeChannel | null = null;
  readonly sent: Uint8Array[] = [];
  /** The fake time of each `send`, in step with `sent`. */
  readonly sentAt: number[] = [];
  /** When false, `send` records the message but does not deliver it. */
  deliver = true;
  /** Changes what the partner receives: gets the message and its index, returns the messages to deliver (none, one or many). */
  tamper: ((data: Uint8Array, index: number) => Uint8Array[]) | null = null;
  constructor(readonly owner: FakePeer, readonly init: { negotiated: true; id: number; ordered: true }) {}
  send(data: Uint8Array): void {
    if (this.readyState !== 'open') throw new Error('InvalidStateError');
    const index = this.sent.length;
    this.sent.push(Uint8Array.from(data));
    this.sentAt.push(this.owner.net.clock.now());
    const p = this.partner;
    const out = this.tamper ? this.tamper(Uint8Array.from(data), index) : [Uint8Array.from(data)];
    if (this.deliver && p) for (const m of out) queueMicrotask(() => p.readyState === 'open' && p.onmessage?.({ data: m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength) }));
  }
  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    queueMicrotask(() => this.onclose?.());
    const p = this.partner;
    if (p && p.readyState !== 'closed') {
      p.readyState = 'closed';
      queueMicrotask(() => p.onclose?.());
    }
  }
  open(): void {
    if (this.readyState !== 'connecting') return;
    this.readyState = 'open';
    this.onopen?.();
  }
}

let counter = 0;
const fpHex = (n: number): string => Array.from({ length: 32 }, (_, i) => ((n * 37 + i * 11) & 255).toString(16).padStart(2, '0').toUpperCase()).join(':');

export class FakePeer implements PeerConnectionLike {
  iceConnectionState: PeerConnectionLike['iceConnectionState'] = 'new';
  onicecandidate: PeerConnectionLike['onicecandidate'] = null;
  oniceconnectionstatechange: PeerConnectionLike['oniceconnectionstatechange'] = null;
  readonly id = ++counter;
  readonly configs: RTCConfiguration[];
  channel: FakeChannel | null = null;
  localDescriptions: { type: string; sdp: string }[] = [];
  remoteDescriptions: { type: string; sdp: string }[] = [];
  addedCandidates: { candidate: string }[] = [];
  restarts = 0;
  closed = false;
  /** Candidate strings that the next gathering reports; `null`: derive them from the configuration. */
  forceCandidates: string[] | null = null;
  /** The pair that `getStats` reports as selected: the types of the local and the remote candidate. */
  selected: { local: 'host' | 'srflx' | 'relay'; remote: 'host' | 'srflx' | 'relay' } = { local: 'host', remote: 'host' };
  /** Cumulative bytes of the selected pair (W3C WebRTC statistics, `RTCIceCandidatePairStats.bytesSent` and `bytesReceived`). */
  pairBytes = { sent: 0, received: 0 };
  statsReads = 0;
  #ufrag = 0;
  #restartPending = false;
  constructor(config: RTCConfiguration, readonly net: FakeNet) {
    this.configs = [config];
  }
  get config(): RTCConfiguration {
    return this.configs[this.configs.length - 1]!;
  }
  createDataChannel(_label: string, init: { negotiated: true; id: number; ordered: true }): FakeChannel {
    this.channel = new FakeChannel(this, init);
    return this.channel;
  }
  #sdp(): string {
    if (this.#restartPending) (this.#ufrag++, (this.#restartPending = false));
    return ['v=0', `o=- ${this.id} 2 IN IP4 127.0.0.1`, 's=-', 't=0 0', `a=fingerprint:sha-256 ${fpHex(this.id)}`, `a=ice-ufrag:u${this.id}x${this.#ufrag}`, 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', ''].join('\r\n');
  }
  async createOffer() {
    return { type: 'offer' as const, sdp: this.#sdp() };
  }
  async createAnswer() {
    return { type: 'answer' as const, sdp: this.#sdp() };
  }
  async setLocalDescription(d: { type: 'offer' | 'answer'; sdp: string }): Promise<void> {
    this.localDescriptions.push(d);
    queueMicrotask(() => this.#gather());
  }
  async setRemoteDescription(d: { type: 'offer' | 'answer'; sdp: string }): Promise<void> {
    this.remoteDescriptions.push(d);
    this.net.matchRemote(this, d.sdp);
  }
  async addIceCandidate(c: { candidate: string }): Promise<void> {
    if (this.remoteDescriptions.length === 0) throw new Error('InvalidStateError: no remote description');
    this.addedCandidates.push(c);
  }
  setConfiguration(config: RTCConfiguration): void {
    this.configs.push(config);
  }
  restartIce(): void {
    this.restarts++;
    this.#restartPending = true;
  }
  async getStats(): Promise<StatsReportLike> {
    this.statsReads++;
    const items: Record<string, unknown>[] = [
      { type: 'candidate-pair', state: 'failed', nominated: false, localCandidateId: 'X', remoteCandidateId: 'Y' }, // a pair that is not the selected one comes first
      { type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'L', remoteCandidateId: 'R', bytesSent: this.pairBytes.sent, bytesReceived: this.pairBytes.received },
      { type: 'local-candidate', id: 'L', candidateType: this.selected.local },
      { type: 'remote-candidate', id: 'R', candidateType: this.selected.remote },
      { type: 'local-candidate', id: 'X', candidateType: 'relay' },
      { type: 'remote-candidate', id: 'Y', candidateType: 'relay' },
    ];
    return { forEach: (cb) => items.forEach(cb) };
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.iceConnectionState = 'closed';
    this.channel?.close();
  }
  setIceState(s: PeerConnectionLike['iceConnectionState']): void {
    this.iceConnectionState = s;
    this.oniceconnectionstatechange?.();
  }
  #gather(): void {
    const c = this.config as RTCConfiguration & { iceServers?: { urls: string | string[] }[] };
    const hasTurn = (c.iceServers ?? []).some((s) => [s.urls].flat().some((u) => u.startsWith('turn')));
    const relayOnly = c.iceTransportPolicy === 'relay';
    const list =
      this.forceCandidates ??
      this.net.forceCandidates ??
      [
        ...(relayOnly ? [] : [`candidate:1 1 udp 2122260223 192.0.2.${this.id} 5000${this.id} typ host`, `candidate:2 1 udp 1686052607 198.51.100.${this.id} 6000${this.id} typ srflx raddr 0.0.0.0 rport 0`]),
        ...(hasTurn ? [`candidate:3 1 udp 41885439 203.0.113.${this.id} 7000${this.id} typ relay raddr 0.0.0.0 rport 0`] : []),
      ];
    for (const s of list) {
      const cand: IceCandidateLike = { candidate: s, toJSON: () => ({ candidate: s, sdpMid: '0', sdpMLineIndex: 0, usernameFragment: `u${this.id}` }) };
      this.onicecandidate?.({ candidate: cand });
    }
    this.onicecandidate?.({ candidate: null });
  }
}

export class FakeNet {
  readonly pcs: FakePeer[] = [];
  /** Candidates that every new pc reports, whatever its configuration (a browser that ignores the policy). */
  forceCandidates: string[] | null = null;
  constructor(readonly clock: { now(): number }) {}
  readonly peers = (config: RTCConfiguration): FakePeer => {
    const pc = new FakePeer(config, this);
    this.pcs.push(pc);
    return pc;
  };
  readonly #partner = new Map<FakePeer, FakePeer>();
  /** Links a pc whose remote description is the exact text of another pc's local description. */
  matchRemote(pc: FakePeer, sdp: string): void {
    for (const other of this.pcs) {
      if (other !== pc && other.localDescriptions.some((d) => d.sdp === sdp)) {
        this.#partner.set(pc, other);
        this.#partner.set(other, pc);
        if (pc.channel && other.channel) (pc.channel.partner = other.channel, (other.channel.partner = pc.channel));
      }
    }
  }
  partnerOf(pc: FakePeer): FakePeer | undefined {
    return this.#partner.get(pc);
  }
  /** Both sides become `connected`, their DataChannels open. */
  async establish(pc: FakePeer, path: 'direct' | 'relay' = 'direct'): Promise<void> {
    const other = this.#partner.get(pc);
    if (!other) throw new Error('pcs are not linked');
    if (pc.channel && other.channel) (pc.channel.partner = other.channel, (other.channel.partner = pc.channel));
    for (const p of [pc, other]) {
      p.selected = path === 'relay' ? { local: 'relay', remote: 'host' } : { local: 'host', remote: 'host' };
      p.setIceState('connected');
    }
    pc.channel?.open();
    other.channel?.open();
  }
}
