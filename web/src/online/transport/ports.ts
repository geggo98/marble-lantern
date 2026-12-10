/**
 * The subsets of the browser interfaces that P4 uses (spec "Module layout", "Public API").
 *
 * Origin: W3C WebSockets (WHATWG), W3C WebRTC. Rationale: the factories are constructor parameters that production fills with
 * the browser classes; they are seams for fakes, not switches that only tests use. Limits: only what P4 calls is listed.
 */
export interface WebSocketLike {
  /** Bytes queued and not yet sent (W3C WebSockets); the WebSocket relay waits while this is above 1,048,576 (spec "WebSocket relay", bullet "Backpressure"). */
  readonly bufferedAmount?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
}

export interface DataChannelLike {
  readonly readyState: 'connecting' | 'open' | 'closing' | 'closed';
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  binaryType: 'arraybuffer' | 'blob';
  send(data: Uint8Array): void;
  close(): void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onbufferedamountlow: ((ev?: unknown) => void) | null;
}

export interface IceCandidateLike {
  readonly candidate: string;
  toJSON(): { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null };
}

export interface StatsReportLike {
  forEach(cb: (value: Record<string, unknown>) => void): void;
}

export interface PeerConnectionLike {
  readonly iceConnectionState: 'new' | 'checking' | 'connected' | 'completed' | 'failed' | 'disconnected' | 'closed';
  createDataChannel(label: string, init: { negotiated: true; id: number; ordered: true }): DataChannelLike;
  createOffer(): Promise<{ type: 'offer'; sdp: string }>;
  createAnswer(): Promise<{ type: 'answer'; sdp: string }>;
  setLocalDescription(d: { type: 'offer' | 'answer'; sdp: string }): Promise<void>;
  setRemoteDescription(d: { type: 'offer' | 'answer'; sdp: string }): Promise<void>;
  addIceCandidate(c: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null }): Promise<void>;
  setConfiguration(config: RTCConfiguration): void;
  restartIce(): void;
  getStats(): Promise<StatsReportLike>;
  close(): void;
  onicecandidate: ((ev: { candidate: IceCandidateLike | null }) => void) | null;
  oniceconnectionstatechange: (() => void) | null;
}
