// Wire protocol, version 2, of the signalling Worker (path /v2/ws).
// Spec: docs/plans/2026-12-06-signal-worker.spec.md, section "Wire protocol, version 2".
// This module is pure: no imports and no Cloudflare APIs, so that the web client (phase P4)
// can import it.

export const PROTOCOL_VERSION = 2 as const;

/** Limits that the server announces in `hello`. */
export const LIMITS = { tokens: 200, blob: 16384, frame: 32768 } as const;

/** Largest legal value of the optional request `id` (a signed 32-bit integer). */
export const MAX_ID = 2147483647;

export const TURN_TTL_SECONDS = 600;

/** The relay modes of the service setting `RELAY_MODE` (spec, "Relay mode and the WebSocket relay"). */
export const RELAY_MODES = ["turn", "ws", "both"] as const;
export type RelayMode = (typeof RELAY_MODES)[number];

/** The mode named by a setting value, exactly as written; null for anything else (a missing value, another letter case, a trailing space). */
export function parseRelayMode(v: unknown): RelayMode | null {
  return RELAY_MODES.find((m) => m === v) ?? null;
}

/** The five mailbox slots, in the order in which they are written (ADR 0006, "Pairing over the mailbox"). */
export const SLOTS = ["offer", "answer", "confirm", "sasOkB", "sasOkA"] as const;
export type Slot = (typeof SLOTS)[number];

export type ErrorCode =
  | "bad_request"
  | "unknown_type"
  | "not_claimed"
  | "too_many_tokens"
  | "token_full"
  | "too_large"
  | "not_subscribed"
  | "no_peer"
  | "mailbox_full"
  | "mailbox_gone"
  | "slot_taken"
  | "bad_capability"
  | "out_of_order"
  | "rate_limited"
  | "turn_unavailable"
  | "turn_busy"
  | "room_unavailable"
  | "no_room"
  | "server_error";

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

/** `B16`: exactly 16 bytes, canonical base64url, 22 characters. Presence tokens and connection IDs. */
export function isB16(s: unknown): s is string {
  return typeof s === "string" && s.length === 22 && b64urlByteLength(s) === 16;
}

/** `B32`: exactly 32 bytes, canonical base64url, 43 characters. Invite IDs, capabilities and verifiers. */
export function isB32(s: unknown): s is string {
  return typeof s === "string" && s.length === 43 && b64urlByteLength(s) === 32;
}

const textEncoder = new TextEncoder();

/** Size of a text frame on the wire (UTF-8). */
export function frameByteLength(s: string): number {
  return textEncoder.encode(s).length;
}

// ---- client to server ----

/** `offer` and `answer` carry the verifier SHA-256(cap); the later slots carry the capability itself. */
export type MailboxWrite =
  | { t: "mailbox.write"; id?: number; inviteId: string; slot: "offer" | "answer"; blob: string; verifier: string }
  | { t: "mailbox.write"; id?: number; inviteId: string; slot: "confirm" | "sasOkB" | "sasOkA"; blob: string; cap: string };

export type ClientMessage =
  | { t: "claim"; id?: number; connId: string }
  | { t: "subscribe"; id?: number; tokens: string[] }
  | { t: "unsubscribe"; id?: number; tokens: string[] }
  | { t: "relay"; id?: number; token: string; blob: string }
  | MailboxWrite
  | { t: "mailbox.get"; id?: number; inviteId: string }
  | { t: "mailbox.delete"; id?: number; inviteId: string; cap: string }
  | { t: "turn"; id?: number; token: string }
  | { t: "room.open"; id?: number; token: string }
  | { t: "app"; token: string; blob: string }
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

  // A ping has no id field (spec, row ping): extra fields are ignored, so a bad id must not fail it, and it is dropped so that no error frame can echo it.
  if (o.t === "ping") return { ok: true, msg: { t: "ping" } };

  // An app frame has no id either (spec, row app): it is ignored, never echoed, and a bad one does not fail the frame.
  if (o.t === "app") {
    if (!isB16(o.token)) return fail("bad_request", undefined);
    const e = blobError(o.blob);
    if (e !== null) return fail(e, undefined);
    return { ok: true, msg: { t: "app", token: o.token, blob: o.blob as string } };
  }

  let id: number | undefined;
  if (o.id !== undefined) {
    if (typeof o.id !== "number" || !Number.isInteger(o.id) || o.id < 0 || o.id > MAX_ID) return fail("bad_request", undefined);
    id = o.id;
  }
  const good = (m: object): ParseResult => ({ ok: true, msg: (id === undefined ? m : { ...m, id }) as ClientMessage });

  switch (o.t) {
    case "claim":
      if (!isB16(o.connId)) return fail("bad_request", id);
      return good({ t: "claim", connId: o.connId });
    case "subscribe":
    case "unsubscribe": {
      const toks = o.tokens;
      if (!Array.isArray(toks) || toks.length === 0) return fail("bad_request", id);
      if (toks.length > LIMITS.tokens) return fail(o.t === "subscribe" ? "too_many_tokens" : "bad_request", id);
      if (!toks.every(isB16)) return fail("bad_request", id);
      return good({ t: o.t, tokens: toks as string[] });
    }
    case "relay": {
      if (!isB16(o.token)) return fail("bad_request", id);
      const e = blobError(o.blob);
      if (e !== null) return fail(e, id);
      return good({ t: "relay", token: o.token, blob: o.blob as string });
    }
    case "mailbox.write": {
      if (!isB32(o.inviteId)) return fail("bad_request", id);
      const slot = SLOTS.find((s) => s === o.slot);
      if (slot === undefined) return fail("bad_request", id);
      // offer and answer carry `verifier`, the other slots `cap`; the other field, or both, is bad_request.
      const takesVerifier = slot === "offer" || slot === "answer";
      const [needed, forbidden] = takesVerifier ? [o.verifier, o.cap] : [o.cap, o.verifier];
      if (!isB32(needed) || forbidden !== undefined) return fail("bad_request", id);
      const e = blobError(o.blob);
      if (e !== null) return fail(e, id);
      const base = { t: "mailbox.write", inviteId: o.inviteId, slot, blob: o.blob as string };
      return good(takesVerifier ? { ...base, verifier: needed } : { ...base, cap: needed });
    }
    case "mailbox.get":
      if (!isB32(o.inviteId)) return fail("bad_request", id);
      return good({ t: "mailbox.get", inviteId: o.inviteId });
    case "mailbox.delete":
      if (!isB32(o.inviteId) || !isB32(o.cap)) return fail("bad_request", id);
      return good({ t: "mailbox.delete", inviteId: o.inviteId, cap: o.cap });
    case "turn":
      if (!isB16(o.token)) return fail("bad_request", id);
      return good({ t: "turn", token: o.token });
    case "room.open":
      if (!isB16(o.token)) return fail("bad_request", id);
      return good({ t: "room.open", token: o.token });
    default:
      return fail("unknown_type", id);
  }
}

// ---- server to client ----

export type ServerMessage =
  | { t: "hello"; v: typeof PROTOCOL_VERSION; stun: IceServer[]; limits: typeof LIMITS; relay: RelayMode; wait: number }
  | { t: "ok"; id?: number }
  | { t: "presence"; on: string[]; off: string[] }
  | { t: "relay"; token: string; blob: string }
  | { t: "mailbox"; id?: number; inviteId: string; slots: Record<Slot, string | null> }
  | { t: "turn"; id?: number; iceServers: IceServer[]; ttl: typeof TURN_TTL_SECONDS }
  | { t: "room"; id?: number; token: string; ms: number; bytes: number }
  | { t: "app"; token: string; blob: string }
  | { t: "pong" }
  | { t: "error"; id?: number; code: ErrorCode; retryAfter?: number; token?: string };

export function encodeServerMessage(m: ServerMessage): string {
  return JSON.stringify(m);
}
