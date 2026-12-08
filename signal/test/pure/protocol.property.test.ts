// Property-based tests of the wire codec and the validators (src/protocol.ts).
//
// Oracles (skill `testing`, "Never Bend the Test to the Code"; none is taken from the code under test):
//  - base64url: RFC 4648 section 5, evaluated by Node's own `Buffer` codec ("base64url" has no padding).
//  - field formats and limits: spec docs/plans/2026-12-06-signal-worker.spec.md, section "Wire protocol, version 2"
//    (B16 = 16 bytes, B32 = 32 bytes, blob 1 to 16,384 bytes, at most 200 tokens, id 0 to 2^31 - 1, frame 32,768 bytes).
//  - the set of error codes a parser may return: the same section. Numbers are written as literals here on purpose.
import { describe, expect, it } from "vitest";
import {
  b64urlByteLength,
  b64urlDecode,
  b64urlEncode,
  encodeServerMessage,
  frameByteLength,
  isB16,
  isB32,
  parseClientMessage,
  type ServerMessage,
} from "../../src/protocol";
import { fc, params } from "../support/prop";

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const bytesOf = (n: number) => fc.uint8Array({ minLength: n, maxLength: n });
const b16 = bytesOf(16).map(b64);
const b32 = bytesOf(32).map(b64);
/** A valid blob: 1 to `max` bytes. `max` is the size parameter; the worst case is added as an explicit example below. */
const blob = (max = 600) => fc.uint8Array({ minLength: 1, maxLength: max }).map(b64);
const id = fc.option(fc.integer({ min: 0, max: 2147483647 }), { nil: undefined });
const withId = <T extends object>(m: T, i: number | undefined) => (i === undefined ? m : { ...m, id: i });

const SLOTS_VERIFIER = ["offer", "answer"] as const;
const SLOTS_CAP = ["confirm", "sasOkB", "sasOkA"] as const;
const DOCUMENTED_FAILURES = new Set(["bad_request", "unknown_type", "too_many_tokens", "too_large"]);
const KNOWN_TYPES = new Set(["claim", "subscribe", "unsubscribe", "relay", "mailbox.write", "mailbox.get", "mailbox.delete", "turn", "ping"]);

/** Valid client messages, built directly from the field table of the spec. */
const validMessage = fc.oneof(
  fc.record({ t: fc.constant("claim"), connId: b16, i: id }).map(({ i, ...m }) => withId(m, i)),
  fc.record({ t: fc.constant("subscribe"), tokens: fc.array(b16, { minLength: 1, maxLength: 12 }), i: id }).map(({ i, ...m }) => withId(m, i)),
  fc.record({ t: fc.constant("unsubscribe"), tokens: fc.array(b16, { minLength: 1, maxLength: 12 }), i: id }).map(({ i, ...m }) => withId(m, i)),
  fc.record({ t: fc.constant("relay"), token: b16, blob: blob(), i: id }).map(({ i, ...m }) => withId(m, i)),
  fc.record({ t: fc.constant("mailbox.write"), inviteId: b32, slot: fc.constantFrom(...SLOTS_VERIFIER), blob: blob(), verifier: b32, i: id }).map(({ i, ...m }) => withId(m, i)),
  fc.record({ t: fc.constant("mailbox.write"), inviteId: b32, slot: fc.constantFrom(...SLOTS_CAP), blob: blob(), cap: b32, i: id }).map(({ i, ...m }) => withId(m, i)),
  fc.record({ t: fc.constant("mailbox.get"), inviteId: b32, i: id }).map(({ i, ...m }) => withId(m, i)),
  fc.record({ t: fc.constant("mailbox.delete"), inviteId: b32, cap: b32, i: id }).map(({ i, ...m }) => withId(m, i)),
  fc.record({ t: fc.constant("turn"), token: b16, i: id }).map(({ i, ...m }) => withId(m, i)),
);

describe("base64url (RFC 4648 section 5), oracle: Node Buffer", () => {
  it("encode equals the Buffer encoding, and decode gives the bytes back, for 0 to 300 bytes", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 300 }), (bytes) => {
        const s = b64(bytes);
        expect(b64urlEncode(bytes)).toBe(s);
        expect(b64urlByteLength(s)).toBe(bytes.length);
        expect(Array.from(b64urlDecode(s) ?? [])).toEqual(Array.from(bytes));
      }),
      params(400),
    );
  });

  // Contribution: closes the unobserved `o < len` false outcome of b64urlDecode (lengths 4n+2 and 4n+3) and the `?? 0` right side of b64urlEncode (lengths 3n+1, 3n+2).
  it("a string is accepted exactly when Buffer decodes and encodes it to the same text (canonical form)", () => {
    const text = fc.string({ unit: fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"), maxLength: 40 });
    fc.assert(
      fc.property(text, (s) => {
        const canonical = Buffer.from(s, "base64url").toString("base64url") === s;
        expect(b64urlByteLength(s) !== null).toBe(canonical);
        expect(b64urlDecode(s) !== null).toBe(canonical);
        if (canonical) expect(b64urlEncode(b64urlDecode(s)!)).toBe(s);
      }),
      params(600),
    );
  });

  it("a string with a character outside the alphabet is never accepted", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), fc.constantFrom("=", "+", "/", " ", "\n", "ä", "\u0000"), fc.nat(30), (s, bad, at) => {
        const x = s.slice(0, at) + bad + s.slice(at);
        expect(b64urlByteLength(x)).toBeNull();
        expect(isB16(x)).toBe(false);
        expect(isB32(x)).toBe(false);
      }),
      params(300),
    );
  });

  it("isB16 and isB32 accept exactly 16 and 32 bytes, in canonical form", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 48 }), (bytes) => {
        const s = b64(bytes);
        expect(isB16(s)).toBe(bytes.length === 16);
        expect(isB32(s)).toBe(bytes.length === 32);
      }),
      params(400),
    );
    fc.assert(fc.property(fc.anything(), (x) => { if (typeof x !== "string") { expect(isB16(x)).toBe(false); expect(isB32(x)).toBe(false); } }), params(100));
  });

  it("the last character of a 16-byte value must carry zero padding bits: all 4 non-canonical last characters are refused", () => {
    // 16 bytes = 22 characters; the 22nd carries 2 data bits and 4 padding bits (RFC 4648, section 3.5).
    fc.assert(
      fc.property(b16, fc.integer({ min: 1, max: 15 }), (s, noise) => {
        const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        const last = alphabet.indexOf(s[21]!);
        const forged = s.slice(0, 21) + alphabet[last | noise];
        expect(forged).not.toBe(s);
        expect(isB16(forged)).toBe(false);
      }),
      params(200),
    );
  });
});

describe("frameByteLength, oracle: Buffer.byteLength (UTF-8)", () => {
  it("equals the UTF-8 length of any string, lone surrogates included", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 200 }), (s) => {
        expect(frameByteLength(s)).toBe(Buffer.byteLength(s, "utf8"));
      }),
      params(300),
    );
  });
});

describe("parseClientMessage", () => {
  it("never throws and answers only with the documented shapes, for any text", () => {
    const texts = fc.oneof(
      fc.string({ unit: "binary", maxLength: 80 }),
      fc.json(),
      fc.jsonValue().map((v) => JSON.stringify(v)),
      fc.constantFrom("", "null", "[]", "{}", '{"t":1}', '{"t":"claim","id":1e400}', "\u0000", "{"),
    );
    fc.assert(
      fc.property(texts, (text) => {
        const r = parseClientMessage(text);
        if (r.ok) {
          expect(KNOWN_TYPES.has(r.msg.t)).toBe(true);
        } else {
          expect(DOCUMENTED_FAILURES.has(r.code), r.code).toBe(true);
          if ("id" in r) expect(Number.isInteger(r.id) && r.id! >= 0 && r.id! <= 2147483647).toBe(true);
        }
      }),
      params(800),
    );
  });

  it("round trip: every valid message parses to itself; unknown extra fields are ignored", () => {
    const extra = fc.dictionary(fc.string({ minLength: 1, maxLength: 6 }).map((k) => `ext_${k}`), fc.jsonValue(), { maxKeys: 4 });
    fc.assert(
      fc.property(validMessage, extra, (m, x) => {
        const r = parseClientMessage(JSON.stringify({ ...x, ...m }));
        expect(r).toEqual({ ok: true, msg: m });
      }),
      params(500),
    );
  });

  it("a ping parses to a bare ping whatever else the frame carries (no id is echoed)", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string({ maxLength: 5 }), fc.jsonValue(), { maxKeys: 5 }), (x) => {
        expect(parseClientMessage(JSON.stringify({ ...x, t: "ping" }))).toEqual({ ok: true, msg: { t: "ping" } });
      }),
      params(200),
    );
  });

  it("a valid message with one field replaced by any JSON value is refused, or accepted only with all fields still valid", () => {
    const fields = ["connId", "tokens", "token", "blob", "inviteId", "slot", "verifier", "cap", "id"] as const;
    fc.assert(
      fc.property(validMessage, fc.constantFrom(...fields), fc.jsonValue(), (m, field, v) => {
        if (!(field in m) && field !== "id") return; // replace only fields the message has (or the id)
        const r = parseClientMessage(JSON.stringify({ ...m, [field]: v }));
        if (!r.ok) {
          expect(DOCUMENTED_FAILURES.has(r.code)).toBe(true);
          return;
        }
        // Accepted: every format field of the result is canonical, and the caps hold.
        const a = r.msg as Record<string, unknown>;
        for (const k of ["connId", "token"]) if (k in a) expect(Buffer.from(a[k] as string, "base64url")).toHaveLength(16);
        for (const k of ["inviteId", "cap", "verifier"]) if (k in a) expect(Buffer.from(a[k] as string, "base64url")).toHaveLength(32);
        if ("blob" in a) expect(Buffer.from(a.blob as string, "base64url").length).toBeGreaterThanOrEqual(1);
        if ("blob" in a) expect(Buffer.from(a.blob as string, "base64url").length).toBeLessThanOrEqual(16384);
        if ("tokens" in a) expect((a.tokens as string[]).length).toBeLessThanOrEqual(200);
      }),
      params(800),
    );
  });

  it("no accepted message exceeds a cap: blob at most 16,384 bytes, at most 200 tokens (sizes 0 to 20,000 bytes, 0 to 260 tokens)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 20000 }), fc.integer({ min: 0, max: 260 }), (n, k) => {
        const blobText = b64(new Uint8Array(n).fill(0x5a));
        const relay = parseClientMessage(JSON.stringify({ t: "relay", token: "A".repeat(22), blob: blobText, id: 5 }));
        if (n === 0) expect(relay).toEqual({ ok: false, code: "bad_request", id: 5 });
        else if (n <= 16384) expect(relay.ok).toBe(true);
        else expect(relay).toEqual({ ok: false, code: "too_large", id: 5 });

        const toks = Array.from({ length: k }, () => "A".repeat(22));
        const sub = parseClientMessage(JSON.stringify({ t: "subscribe", tokens: toks }));
        const unsub = parseClientMessage(JSON.stringify({ t: "unsubscribe", tokens: toks }));
        if (k === 0) {
          expect(sub).toEqual({ ok: false, code: "bad_request" });
          expect(unsub).toEqual({ ok: false, code: "bad_request" });
        } else if (k <= 200) {
          expect(sub.ok && unsub.ok).toBe(true);
        } else {
          expect(sub).toEqual({ ok: false, code: "too_many_tokens" });
          expect(unsub).toEqual({ ok: false, code: "bad_request" });
        }
      }),
      params(200),
    );
  });

  // ON and OFF points written as examples: the generators above rarely hit the exact edge.
  it("ON and OFF points: blob 16,384 bytes accepted and 16,385 too_large; 200 tokens accepted and 201 too_many_tokens; id 2^31 - 1 accepted and 2^31 refused", () => {
    const rel = (n: number) => parseClientMessage(JSON.stringify({ t: "relay", token: "A".repeat(22), blob: b64(new Uint8Array(n).fill(1)) }));
    expect(rel(16384).ok).toBe(true);
    expect(rel(16385)).toEqual({ ok: false, code: "too_large" });
    const sub = (k: number) => parseClientMessage(JSON.stringify({ t: "subscribe", tokens: Array(k).fill("A".repeat(22)) }));
    expect(sub(200).ok).toBe(true);
    expect(sub(201)).toEqual({ ok: false, code: "too_many_tokens" });
    const claim = (idText: string) => parseClientMessage(`{"t":"claim","connId":"${"A".repeat(22)}","id":${idText}}`);
    expect(claim("2147483647")).toEqual({ ok: true, msg: { t: "claim", connId: "A".repeat(22), id: 2147483647 } });
    expect(claim("2147483648")).toEqual({ ok: false, code: "bad_request" });
    expect(claim("-1")).toEqual({ ok: false, code: "bad_request" });
    expect(claim("0").ok).toBe(true);
  });

  it("an id that is no integer in 0 to 2^31 - 1 gives bad_request without an id, whatever the type; 1.0 is echoed as 1", () => {
    const bad = fc.oneof(
      fc.integer({ min: -2147483648, max: -1 }),
      fc.integer({ min: 2147483648, max: 9007199254740991 }),
      fc.double({ noNaN: true, noDefaultInfinity: true }).filter((d) => !Number.isInteger(d)),
      fc.string({ maxLength: 8 }),
      fc.boolean(),
      fc.constant(null),
      fc.array(fc.integer(), { maxLength: 2 }),
      fc.dictionary(fc.string({ maxLength: 3 }), fc.integer(), { maxKeys: 2 }),
    );
    fc.assert(
      fc.property(validMessage, bad, (m, badId) => {
        const r = parseClientMessage(JSON.stringify({ ...m, id: badId }));
        if ((m as { t: string }).t === "ping") return;
        expect(r).toEqual({ ok: false, code: "bad_request" });
        expect("id" in r).toBe(false);
      }),
      params(400),
    );
    const claim = (idText: string) => parseClientMessage(`{"t":"claim","connId":"${"A".repeat(22)}","id":${idText}}`);
    expect(claim("1.0")).toMatchObject({ ok: true, msg: { id: 1 } });
    expect(claim("1e400")).toEqual({ ok: false, code: "bad_request" });
    expect(claim('"1"')).toEqual({ ok: false, code: "bad_request" });
  });

  it("a failure keeps a valid id: the code is bad_request and the id comes back unchanged (generated field errors)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2147483647 }), fc.jsonValue(), (i, v) => {
        // connId is the only field of a claim; a value that is no B16 must fail with the id.
        const r = parseClientMessage(JSON.stringify({ t: "claim", connId: v, id: i }));
        if (!r.ok) expect(r).toEqual({ ok: false, code: "bad_request", id: i });
        else expect(isB16(v)).toBe(true);
      }),
      params(300),
    );
  });

  it("mailbox.write takes exactly one of verifier and cap, depending on the slot (spec table): the other field, or both, is bad_request", () => {
    fc.assert(
      fc.property(b32, b32, b32, blob(40), fc.constantFrom(...SLOTS_VERIFIER, ...SLOTS_CAP), (inv, v, c, bl, slot) => {
        const needsVerifier = (SLOTS_VERIFIER as readonly string[]).includes(slot);
        const right = needsVerifier ? { verifier: v } : { cap: c };
        const wrong = needsVerifier ? { cap: c } : { verifier: v };
        const base = { t: "mailbox.write", inviteId: inv, slot, blob: bl };
        expect(parseClientMessage(JSON.stringify({ ...base, ...right })).ok).toBe(true);
        expect(parseClientMessage(JSON.stringify({ ...base, ...wrong }))).toEqual({ ok: false, code: "bad_request" });
        expect(parseClientMessage(JSON.stringify({ ...base, ...right, ...wrong }))).toEqual({ ok: false, code: "bad_request" });
        expect(parseClientMessage(JSON.stringify(base))).toEqual({ ok: false, code: "bad_request" });
      }),
      params(200),
    );
  });

  it("a type that is not in the spec table is unknown_type, with a valid id echoed", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 12 }).filter((t) => !KNOWN_TYPES.has(t)), id, (t, i) => {
        expect(parseClientMessage(JSON.stringify(withId({ t }, i)))).toEqual(withId({ ok: false, code: "unknown_type" }, i));
      }),
      params(200),
    );
  });
});

describe("O5 (goal c, C3): prototype pollution through a frame", () => {
  // Oracle: spec goal (c), C3: a frame whose JSON has `t` only under `__proto__` gets the reply of the spec table (bad_request: no `t` string), and no frame changes Object.prototype.
  it("t only on __proto__ is bad_request; __proto__ and constructor keys are ignored; Object.prototype keeps its own property names", () => {
    const before = Object.getOwnPropertyNames(Object.prototype).sort();
    expect(parseClientMessage('{"__proto__":{"t":"claim"}}')).toEqual({ ok: false, code: "bad_request" });
    expect(parseClientMessage('{"__proto__":{"t":"ping"},"constructor":{"prototype":{"polluted":1}}}')).toEqual({ ok: false, code: "bad_request" });
    const claim = `{"t":"claim","connId":"${"A".repeat(22)}","__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":2}},"id":3}`;
    expect(parseClientMessage(claim)).toEqual({ ok: true, msg: { t: "claim", connId: "A".repeat(22), id: 3 } });
    fc.assert(
      fc.property(fc.dictionary(fc.constantFrom("__proto__", "constructor", "prototype", "toString", "hasOwnProperty", "t", "id", "tokens"), fc.jsonValue(), { maxKeys: 6 }), (o) => {
        const text = JSON.stringify(o);
        const r = parseClientMessage(text);
        expect(r.ok === true || DOCUMENTED_FAILURES.has(r.code)).toBe(true);
      }),
      params(200),
    );
    expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(before);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("encodeServerMessage", () => {
  // Contribution: executes `encodeServerMessage`, which no pure test called (the Worker tests reach it only over the wire).
  // Oracle: JSON (RFC 8259) is the wire format of the spec section "Server to client": decode(encode(m)) is m, and the text is one line.
  it("round trip: the text parses back to the message and has no line break", () => {
    const iceServer = fc.record({ urls: fc.oneof(fc.string({ maxLength: 10 }), fc.array(fc.string({ maxLength: 10 }), { minLength: 1, maxLength: 3 })) });
    const server: fc.Arbitrary<ServerMessage> = fc.oneof(
      fc.constant<ServerMessage>({ t: "pong" }),
      fc.record({ t: fc.constant("ok" as const) }),
      fc.record({ t: fc.constant("presence" as const), on: fc.array(b16, { maxLength: 4 }), off: fc.array(b16, { maxLength: 4 }) }),
      fc.record({ t: fc.constant("relay" as const), token: b16, blob: blob(50) }),
      fc.record({ t: fc.constant("turn" as const), iceServers: fc.array(iceServer, { maxLength: 3 }), ttl: fc.constant(600 as const) }),
      fc.record({ t: fc.constant("error" as const), code: fc.constantFrom("bad_request" as const, "rate_limited" as const), retryAfter: fc.integer({ min: 1, max: 60 }) }),
    );
    fc.assert(
      fc.property(server, (m) => {
        const text = encodeServerMessage(m);
        expect(text).not.toMatch(/[\r\n]/);
        expect(JSON.parse(text)).toEqual(m);
      }),
      params(200),
    );
  });
});
