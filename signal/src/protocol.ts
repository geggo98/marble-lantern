// Wire protocol, version 1, of the signalling Worker.
// Spec: docs/plans/2026-12-06-signal-worker.spec.md, section "Wire protocol, version 1".
// This module is pure: no imports and no Cloudflare APIs, so that the web client (phase P4)
// can import it.

export const PROTOCOL_VERSION = 1 as const;

/** Limits that the server announces in `hello`. */
export const LIMITS = { tokens: 200, blob: 16384, frame: 32768 } as const;

/** Largest legal value of the optional request `id` (a signed 32-bit integer). */
export const MAX_ID = 2147483647;

export const TURN_TTL_SECONDS = 600;

export type ErrorCode =
  | "bad_request"
  | "unknown_type"
  | "too_many_tokens"
  | "token_full"
  | "too_large"
  | "not_subscribed"
  | "no_peer"
  | "mailbox_full"
  | "rate_limited"
  | "turn_unavailable";

/** The WebRTC `RTCIceServer` dictionary (W3C WebRTC), without a DOM dependency. */
export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

// ---- base64url without padding, RFC 4648 section 5 ----

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const ALPHABET_RE = /^[A-Za-z0-9_-]*$/;

/**
 * Byte length of a canonical base64url string without padding, or null when the string is not
 * canonical: a foreign character, a length of 4n+1, or non-zero padding bits in the last character
 * (RFC 4648 section 3.5). Decoding and encoding again gives the same string exactly when this
 * returns a number.
 */
export function b64urlByteLength(s: string): number | null {
  if (!ALPHABET_RE.test(s)) return null;
  const rest = s.length % 4;
  if (rest === 1) return null;
  if (rest !== 0) {
    const last = ALPHABET.indexOf(s.charAt(s.length - 1));
    const padBits = rest === 2 ? 0x0f : 0x03; // 2 characters carry 12 bits for 1 byte, 3 carry 18 for 2
    if ((last & padBits) !== 0) return null;
  }
  return ((s.length - rest) / 4) * 3 + (rest === 2 ? 1 : rest === 3 ? 2 : 0);
}

export function b64urlEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += ALPHABET.charAt((n >> 18) & 63) + ALPHABET.charAt((n >> 12) & 63);
    if (i + 1 < bytes.length) out += ALPHABET.charAt((n >> 6) & 63);
    if (i + 2 < bytes.length) out += ALPHABET.charAt(n & 63);
  }
  return out;
}

/** Decodes a canonical string; returns null for anything else. */
export function b64urlDecode(s: string): Uint8Array | null {
  const len = b64urlByteLength(s);
  if (len === null) return null;
  const out = new Uint8Array(len);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    let n = 0;
    for (let j = 0; j < 4; j++) n = (n << 6) | (i + j < s.length ? ALPHABET.indexOf(s.charAt(i + j)) : 0);
    if (o < len) out[o++] = (n >> 16) & 255;
    if (o < len) out[o++] = (n >> 8) & 255;
    if (o < len) out[o++] = n & 255;
  }
  return out;
}

/** `B32`: exactly 32 bytes, canonical base64url, 43 characters. */
export function isB32(s: unknown): s is string {
  return typeof s === "string" && s.length === 43 && b64urlByteLength(s) === 32;
}

const textEncoder = new TextEncoder();

/** Size of a text frame on the wire (UTF-8). */
export function frameByteLength(s: string): number {
  return textEncoder.encode(s).length;
}

// ---- client to server ----

export type ClientMessage =
  | { t: "subscribe"; id?: number; tokens: string[] }
  | { t: "unsubscribe"; id?: number; tokens: string[] }
  | { t: "relay"; id?: number; token: string; blob: string }
  | { t: "mailbox.put"; id?: number; inviteId: string; blob: string }
  | { t: "mailbox.get"; id?: number; inviteId: string }
  | { t: "turn"; id?: number; token: string }
  | { t: "ping" };

export type ParseResult = { ok: true; msg: ClientMessage } | { ok: false; code: ErrorCode; id?: number };

const fail = (code: ErrorCode, id: number | undefined): ParseResult => (id === undefined ? { ok: false, code } : { ok: false, code, id });

/** "ok", or the error code for a blob field. */
function blobError(b: unknown): ErrorCode | null {
  if (typeof b !== "string") return "bad_request";
  const n = b64urlByteLength(b);
  if (n === null || n === 0) return "bad_request";
  return n > LIMITS.blob ? "too_large" : null;
}

/**
 * Parses and validates one client frame. Unknown fields are ignored. On failure it returns the
 * error code and, if the request carried a valid `id`, that id.
 */
export function parseClientMessage(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail("bad_request", undefined);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail("bad_request", undefined);
  const o = raw as Record<string, unknown>;
  if (typeof o.t !== "string") return fail("bad_request", undefined);

  let id: number | undefined;
  if (o.id !== undefined) {
    if (typeof o.id !== "number" || !Number.isInteger(o.id) || o.id < 0 || o.id > MAX_ID) return fail("bad_request", undefined);
    id = o.id;
  }
  const good = (m: object): ParseResult => ({ ok: true, msg: (id === undefined ? m : { ...m, id }) as ClientMessage });

  switch (o.t) {
    case "ping":
      return { ok: true, msg: { ...o, t: "ping" } as ClientMessage };
    case "subscribe":
    case "unsubscribe": {
      const toks = o.tokens;
      if (!Array.isArray(toks) || toks.length === 0) return fail("bad_request", id);
      if (toks.length > LIMITS.tokens) return fail(o.t === "subscribe" ? "too_many_tokens" : "bad_request", id);
      if (!toks.every(isB32)) return fail("bad_request", id);
      return good({ t: o.t, tokens: toks as string[] });
    }
    case "relay": {
      if (!isB32(o.token)) return fail("bad_request", id);
      const e = blobError(o.blob);
      if (e !== null) return fail(e, id);
      return good({ t: "relay", token: o.token, blob: o.blob as string });
    }
    case "mailbox.put": {
      if (!isB32(o.inviteId)) return fail("bad_request", id);
      const e = blobError(o.blob);
      if (e !== null) return fail(e, id);
      return good({ t: "mailbox.put", inviteId: o.inviteId, blob: o.blob as string });
    }
    case "mailbox.get":
      if (!isB32(o.inviteId)) return fail("bad_request", id);
      return good({ t: "mailbox.get", inviteId: o.inviteId });
    case "turn":
      if (!isB32(o.token)) return fail("bad_request", id);
      return good({ t: "turn", token: o.token });
    default:
      return fail("unknown_type", id);
  }
}

// ---- server to client ----

export type ServerMessage =
  | { t: "hello"; v: typeof PROTOCOL_VERSION; stun: IceServer[]; limits: typeof LIMITS }
  | { t: "ok"; id?: number }
  | { t: "presence"; on: string[]; off: string[] }
  | { t: "relay"; token: string; blob: string }
  | { t: "mailbox"; id?: number; inviteId: string; blobs: string[] }
  | { t: "turn"; id?: number; iceServers: IceServer[]; ttl: typeof TURN_TTL_SECONDS }
  | { t: "pong" }
  | { t: "error"; id?: number; code: ErrorCode; retryAfter?: number };

export function encodeServerMessage(m: ServerMessage): string {
  return JSON.stringify(m);
}
