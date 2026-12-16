"use strict";
// Oracles of the fuzz harnesses and of test/pure/fuzz-regression.test.ts.
// Every expected value comes from a source other than the code under test, named at each oracle:
//   spec  = docs/plans/2026-12-06-signal-worker.spec.md (sections "Field formats", "Client to server", "TURN credentials")
//   rfc   = RFC 4648 (base64url) and RFC 4291 (IPv6 text form)
//   node  = Node's own Buffer and URL parsers, as independent implementations
// The functions take the modules under test as arguments: the harness passes the esbuild bundle, the vitest
// test passes the TypeScript sources.
const MAX_ID = 2147483647; // spec, row `id`
const BLOB_BYTES = 16384; // spec, row `Blob`
const MAX_TOKENS = 200; // spec, row `subscribe`
const SLOTS = ["offer", "answer", "confirm", "sasOkB", "sasOkA"]; // spec, row `Slot`
const ERROR_CODES = new Set([
  "bad_request", "unknown_type", "too_many_tokens", "too_large",
]); // spec "Client to server": the codes a parser can give
const TIME_LIMIT_MS = Number(process.env.FUZZ_TIME_LIMIT_MS ?? 250);

class OracleFailure extends Error {}
function check(cond, msg) {
  if (!cond) throw new OracleFailure(msg);
}

/** Canonical base64url without padding and its byte length, or null. Independent of src: rfc 4648 s.3.5 via Buffer. */
function refB64Bytes(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null;
  const buf = Buffer.from(s, "base64url");
  return buf.toString("base64url") === s ? buf : null;
}
const refB16 = (s) => typeof s === "string" && refB64Bytes(s)?.length === 16 && s.length === 22;
const refB32 = (s) => typeof s === "string" && refB64Bytes(s)?.length === 32 && s.length === 43;

/** Verdict of the spec on a parsed JSON value: "ok", "too_large" or "bad" (the code is not decided here). */
function refVerdict(o) {
  if (typeof o !== "object" || o === null || Array.isArray(o) || typeof o.t !== "string") return "bad";
  if (o.t === "ping") return "ok";
  const blob = (b) => {
    const buf = refB64Bytes(b);
    if (buf === null || buf.length === 0) return "bad";
    return buf.length > BLOB_BYTES ? "too_large" : "ok";
  };
  // spec, row `app`: `token: B16`, `blob: Blob`, no `id`; a bad id does not fail the frame (it is ignored, never echoed).
  if (o.t === "app") return refB16(o.token) ? blob(o.blob) : "bad";
  if (Object.hasOwn(o, "id") && !(typeof o.id === "number" && Number.isInteger(o.id) && o.id >= 0 && o.id <= MAX_ID)) return "bad";
  switch (o.t) {
    case "claim": return refB16(o.connId) ? "ok" : "bad";
    case "subscribe": case "unsubscribe":
      if (!Array.isArray(o.tokens) || o.tokens.length === 0) return "bad";
      if (o.tokens.length > MAX_TOKENS) return o.t === "subscribe" ? "too_many" : "bad";
      return o.tokens.every(refB16) ? "ok" : "bad";
    case "relay": return refB16(o.token) ? blob(o.blob) : "bad";
    case "mailbox.write": {
      if (!refB32(o.inviteId) || !SLOTS.includes(o.slot)) return "bad";
      const v = o.slot === "offer" || o.slot === "answer";
      if (!refB32(v ? o.verifier : o.cap) || Object.hasOwn(o, v ? "cap" : "verifier")) return "bad";
      return blob(o.blob);
    }
    case "mailbox.get": return refB32(o.inviteId) ? "ok" : "bad";
    case "mailbox.delete": return refB32(o.inviteId) && refB32(o.cap) ? "ok" : "bad";
    case "turn": return refB16(o.token) ? "ok" : "bad";
    case "room.open": return refB16(o.token) ? "ok" : "bad"; // spec, row `room.open`
    default: return "unknown";
  }
}

const protoNames = () => Object.getOwnPropertyNames(Object.prototype).sort().join(",");
const PROTO_BEFORE = protoNames();

/** Oracles for parseClientMessage: spec verdict, exact key set, round trip, caps, no prototype pollution, bounded time. */
function checkParse(P, text) {
  const t0 = performance.now();
  const r = P.parseClientMessage(text);
  const dt = performance.now() - t0;
  check(dt < TIME_LIMIT_MS, `parseClientMessage took ${dt.toFixed(1)} ms for ${text.length} chars (limit ${TIME_LIMIT_MS})`);
  check(protoNames() === PROTO_BEFORE && ({}).polluted === undefined, "Object.prototype changed");
  let raw, parsed = true;
  try { raw = JSON.parse(text); } catch { parsed = false; }
  const verdict = parsed ? refVerdict(raw) : "bad";
  if (r.ok) {
    check(verdict === "ok", `accepted a frame that the spec refuses (verdict ${verdict})`);
    const m = r.msg;
    check(Object.getPrototypeOf(m) === Object.prototype, "msg is no plain object");
    const keys = Object.keys(m).sort().join(",");
    const exact = {
      ping: "t", claim: "connId,t", subscribe: "t,tokens", unsubscribe: "t,tokens", relay: "blob,t,token", app: "blob,t,token",
      "mailbox.get": "inviteId,t", "mailbox.delete": "cap,inviteId,t", turn: "t,token", "room.open": "t,token",
    };
    const idKey = (k) => (m.id === undefined || m.t === "app" ? k : [...k.split(","), "id"].sort().join(","));
    if (m.t === "mailbox.write") {
      const extra = m.slot === "offer" || m.slot === "answer" ? "verifier" : "cap";
      check(keys === idKey(["blob", "inviteId", "slot", "t", extra].sort().join(",")), `mailbox.write keys ${keys}`);
    } else {
      check(keys === idKey(exact[m.t] ?? "?"), `keys of ${m.t}: ${keys}`);
    }
    if (m.t !== "ping") check(m.id === undefined || (Number.isInteger(m.id) && m.id >= 0 && m.id <= MAX_ID), "id out of range");
    if (m.tokens) check(m.tokens.length >= 1 && m.tokens.length <= MAX_TOKENS && m.tokens.every(refB16), "tokens");
    if (m.blob !== undefined) check(refB64Bytes(m.blob)?.length >= 1 && refB64Bytes(m.blob).length <= BLOB_BYTES, "blob cap");
    // Round trip: the accepted message, serialised and parsed again, is accepted and equal.
    const again = P.parseClientMessage(JSON.stringify(m));
    check(again.ok && JSON.stringify(again.msg) === JSON.stringify(m), "round trip changed the message");
  } else {
    check(ERROR_CODES.has(r.code), `code ${r.code} is none of a parser`);
    const want = { bad: "bad_request", too_large: "too_large", too_many: "too_many_tokens", unknown: "unknown_type" }[verdict];
    check(r.code === want, `refused with ${r.code}, the spec verdict is ${verdict}`);
    if (raw && raw.t === "app") check(r.id === undefined, "an app frame has no id, so a refusal must not echo one"); // spec, row app: no id
    if (r.id !== undefined) {
      check(raw && Number.isInteger(raw.id) && raw.id >= 0 && raw.id <= MAX_ID && r.id === raw.id, "error echoes an id that the request did not carry validly");
    }
    check(Object.keys(r).every((k) => k === "ok" || k === "code" || k === "id"), "extra keys in a refusal");
  }
  return r;
}

/** Oracles for base64url: differential against Buffer (rfc 4648 s.5 and s.3.5), round trip, length formula. */
function checkB64(P, s) {
  const ref = refB64Bytes(s);
  const len = P.b64urlByteLength(s);
  const dec = P.b64urlDecode(s);
  if (ref === null) {
    check(len === null && dec === null, `accepted a non-canonical string of ${s.length} chars`);
  } else {
    check(len === ref.length, `byte length ${len} instead of ${ref.length}`);
    check(dec !== null && Buffer.compare(Buffer.from(dec), ref) === 0, "decoded bytes differ from Buffer");
    check(P.b64urlEncode(dec) === s, "encode(decode(s)) != s");
  }
  check(P.isB16(s) === refB16(s) && P.isB32(s) === refB32(s), "isB16/isB32 disagree with the reference");
}
function checkB64Bytes(P, bytes) {
  const enc = P.b64urlEncode(bytes);
  check(enc === Buffer.from(bytes).toString("base64url"), "encode differs from Buffer");
  const dec = P.b64urlDecode(enc);
  check(dec !== null && Buffer.compare(Buffer.from(dec), Buffer.from(bytes)) === 0, "decode(encode(b)) != b");
}

/** Expected normaliseIp, from Node's URL parser (WHATWG, RFC 4291 text forms) and the spec rule: v4 as is, mapped v6 as v4, other v6 as first 64 bits. */
function refIp(s) {
  if (/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(s)) {
    const o = s.split(".").map(Number);
    return o.every((x) => x <= 255) ? o.join(".") : "unknown";
  }
  if (!/^[0-9a-fA-F:.]+$/.test(s) || !s.includes(":")) return "unknown";
  // Leading zeros in an IPv4 tail: WHATWG reads them as octal and refuses; ip.ts reads decimal (observation F1 in README.md). Normalise them here.
  { const i = s.lastIndexOf(":"), tail = s.slice(i + 1); if (/^\d{1,3}(\.\d{1,3}){3}$/.test(tail)) s = s.slice(0, i + 1) + tail.split(".").map(Number).join("."); }
  let host;
  try { host = new URL(`http://[${s}]/`).hostname; } catch { return "unknown"; }
  const inner = host.slice(1, -1);
  const parts = inner.split("::");
  const side = (p) => (p === "" ? [] : p.split(":"));
  const head = side(parts[0]);
  const tail = parts.length === 2 ? side(parts[1]) : [];
  const groups = parts.length === 2 ? [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail] : head;
  const n = groups.map((g) => parseInt(g, 16));
  if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff) return [n[6] >> 8, n[6] & 255, n[7] >> 8, n[7] & 255].join(".");
  return `${n.slice(0, 4).map((x) => x.toString(16)).join(":")}::/64`;
}
function checkIp(P, s) {
  const t0 = performance.now();
  const r = P.normaliseIp(s);
  check(performance.now() - t0 < TIME_LIMIT_MS, `normaliseIp slow on ${s.length} chars`);
  check(r === "unknown" || /^\d{1,3}(\.\d{1,3}){3}$/.test(r) || /^([0-9a-f]{1,4}:){3}[0-9a-f]{1,4}::\/64$/.test(r), `shape of result ${r}`);
  check(P.normaliseIp(r.replace(/::\/64$/, "::")) === r || r === "unknown" || !r.endsWith("/64"), "not idempotent on the /64 form");
  if (!r.endsWith("/64")) check(P.normaliseIp(r) === r, "not idempotent");
  check(r === refIp(s), `normaliseIp(${JSON.stringify(s)}) = ${r}, reference ${refIp(s)}`);
}

/**
 * Oracles for TokenBucket from the spec ("Rate limits": capacity, refill per second, 1 token per frame):
 * the accepted count in any run never exceeds capacity + refill * elapsed; retryAfter is an integer >= 1 and
 * a take after retryAfter seconds succeeds; level never exceeds capacity (a burst of capacity + 1 at one instant fails).
 * ops: array of [dtMs (may be negative), n takes].
 */
function checkBucket(P, capacity, refill, ops, useDefaults = false) {
  const t0 = 1_000_000;
  // Defaults: capacity 20, refill 5 per second (spec, "Rate limits", row Messages).
  if (useDefaults) { capacity = 20; refill = 5; }
  const b = useDefaults ? new P.TokenBucket(t0) : new P.TokenBucket(t0, capacity, refill);
  let now = t0, maxNow = t0, accepted = 0;
  for (const [dt, n] of ops) {
    now += dt;
    maxNow = Math.max(maxNow, now);
    for (let i = 0; i < n; i++) {
      if (b.take(now)) accepted++;
      else {
        const ra = b.retryAfterSeconds();
        check(Number.isInteger(ra) && ra >= 1, `retryAfter ${ra}`);
        check(ra <= Math.ceil(1 / refill) + 0, `retryAfter ${ra} larger than one token needs (${1 / refill} s)`);
      }
      check(accepted <= capacity + Math.floor(((maxNow - t0) * refill) / 1000), `accepted ${accepted} above capacity + refill * elapsed`);
    }
  }
  // Wait out the retryAfter after draining: a take must succeed.
  const c = useDefaults ? new P.TokenBucket(t0) : new P.TokenBucket(t0, capacity, refill);
  for (let i = 0; i < capacity; i++) check(c.take(t0), "a fresh bucket refuses within its capacity");
  check(!c.take(t0), "a fresh bucket accepts capacity + 1 at one instant");
  const ra = c.retryAfterSeconds();
  check(c.take(t0 + ra * 1000), "no token after retryAfter seconds");
}

/**
 * Decodes a fuzz input into a bucket run: capacity = 1 + d[0] % 60, refill = (1 + d[1] % 40) / 4 per second
 * (fractions make retryAfter exceed 1 s), then pairs (dt in ms, signed, steps of 1 or 100 ms; n takes).
 * Both default arguments are used when d[0] and d[1] are 0.
 */
function checkBucketBytes(P, d) {
  if (d.length < 2) return;
  const ops = [];
  for (let i = 2; i + 1 < d.length; i += 2) ops.push([(d.readInt8(i) % 100) * (d[i] & 1 ? 100 : 1), 1 + (d[i + 1] % 8)]);
  checkBucket(P, 1 + (d[0] % 60), (1 + (d[1] % 40)) / 4, ops, d[0] === 0 && d[1] === 0);
}

/** Expected clean-up of a provider answer, from the W3C RTCIceServer dictionary and the spec ("TURN credentials"). */
function refIce(text) {
  if (text.length > 65536) return null;
  let p;
  try { p = JSON.parse(text); } catch { return null; }
  if (typeof p !== "object" || p === null || !Array.isArray(p.iceServers) || p.iceServers.length === 0) return null;
  const out = [];
  for (const s of p.iceServers) {
    if (typeof s !== "object" || s === null) return null;
    const u = s.urls;
    if (!(typeof u === "string" || (Array.isArray(u) && u.length > 0 && u.every((x) => typeof x === "string")))) return null;
    const e = { urls: u };
    if (s.username !== undefined) { if (typeof s.username !== "string") return null; e.username = s.username; }
    if (s.credential !== undefined) { if (typeof s.credential !== "string") return null; e.credential = s.credential; }
    out.push(e);
  }
  return out;
}
const FETCH_URL = "https://rtc.live.cloudflare.com/v1/turn/keys/KEYID/credentials/generate-ice-servers"; // spec "TURN credentials"; ADR 0005
async function checkTurn(T, text, status = 200, env = { TURN_KEY_ID: "KEYID", TURN_KEY_API_TOKEN: "SECRET-TOKEN" }) {
  const calls = [];
  const fake = async (url, init) => {
    calls.push([url, init]);
    return { ok: status >= 200 && status < 300, status, text: async () => text };
  };
  const got = await T.requestIceServers(env, 600, 5000, fake);
  const complete = Boolean(env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN);
  check(calls.length === (complete ? 1 : 0), `${calls.length} provider calls with a ${complete ? "complete" : "missing"} secret`); // spec: no secret, no call
  if (!complete) { check(got === null, "answer without a secret"); return; }
  const [url, init] = calls[0];
  check(url === FETCH_URL && init.method === "POST" && init.body === '{"ttl":600}' && init.redirect === "manual", "provider request differs from the spec");
  check(Object.keys(init.headers).sort().join() === "Authorization,Content-Type", "provider headers");
  check(protoNames() === PROTO_BEFORE && ({}).polluted === undefined, "Object.prototype changed");
  const want = status >= 200 && status < 300 ? refIce(text) : null;
  check(JSON.stringify(got) === JSON.stringify(want), `cleaned answer differs from the reference: ${JSON.stringify(got)} vs ${JSON.stringify(want)}`);
  if (got !== null) check(!JSON.stringify(got).includes("SECRET-TOKEN") || text.includes("SECRET-TOKEN"), "token leaked");
}

module.exports = { checkParse, checkB64, checkB64Bytes, checkIp, checkBucket, checkBucketBytes, checkTurn, OracleFailure, refVerdict, refIp };
