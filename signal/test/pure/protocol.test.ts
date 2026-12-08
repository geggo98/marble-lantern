import { describe, expect, it } from "vitest";
import {
  LIMITS,
  PROTOCOL_VERSION,
  SLOTS,
  b64urlByteLength,
  b64urlDecode,
  b64urlEncode,
  frameByteLength,
  isB16,
  isB32,
  parseClientMessage,
} from "../../src/protocol";

const enc = (s: string) => new TextEncoder().encode(s);
const bytes = (n: number, fill = 0x41) => new Uint8Array(n).fill(fill);
/** 16 zero bytes: 22 times "A" (RFC 4648, section 4: A = 0). */
const T1 = "A".repeat(22);
/** 16 bytes, last byte 0x01: "Q" = 16 = 010000 has its 4 padding bits clear. */
const T2 = "A".repeat(21) + "Q";
/** 32 zero bytes: 43 times "A". */
const I1 = "A".repeat(43);
const I2 = "A".repeat(42) + "Q";
const blobOf = (n: number) => b64urlEncode(bytes(n));

describe("limits and version (plan: 200 tokens, 16 KB blob; spec: 32 KiB frame)", () => {
  it("fixes the contract values", () => {
    expect(PROTOCOL_VERSION).toBe(2);
    expect(LIMITS).toEqual({ tokens: 200, blob: 16384, frame: 32768 });
  });
});

describe("base64url, RFC 4648", () => {
  // RFC 4648, section 10 test vectors, without padding (section 5 permits dropping it when the length is known)
  const vectors: [string, string][] = [
    ["", ""],
    ["f", "Zg"],
    ["fo", "Zm8"],
    ["foo", "Zm9v"],
    ["foob", "Zm9vYg"],
    ["fooba", "Zm9vYmE"],
    ["foobar", "Zm9vYmFy"],
  ];
  it.each(vectors)("encodes %j as %j", (plain, b64) => {
    expect(b64urlEncode(enc(plain))).toBe(b64);
  });
  it.each(vectors)("decodes %j back", (plain, b64) => {
    expect(b64urlDecode(b64)).toEqual(enc(plain));
  });
  it("uses - and _ for the values 62 and 63 (section 5, table 2)", () => {
    // 0xFB 0xFF 0xBF = 111110 111111 111110 111111 = 62 63 62 63
    expect(b64urlEncode(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe("-_-_");
    expect(b64urlDecode("-_-_")).toEqual(new Uint8Array([0xfb, 0xff, 0xbf]));
  });
  it("rejects the standard alphabet, padding and a length of 4n+1", () => {
    expect(b64urlDecode("+/+/")).toBeNull();
    expect(b64urlDecode("Zg==")).toBeNull();
    expect(b64urlDecode("Zm9vY")).toBeNull();
  });
  it("rejects non-canonical trailing bits (section 3.5)", () => {
    // "Zh" decodes to "f" but sets a padding bit: Zg is the only canonical form of "f"
    expect(b64urlDecode("Zh")).toBeNull();
    // "Zm9" carries 2 padding bits; "Zm8" (8 = 001000) is canonical, "Zm9" (9 = 001001) is not
    expect(b64urlDecode("Zm9")).toBeNull();
    // bit 3 of the last character of a 2-character group is a padding bit: "Zo" (o = 101000) is not canonical either
    expect(b64urlDecode("Zo")).toBeNull();
    // bit 1 of the last character of a 3-character group is a padding bit: "Zm-" (- = 111110) is not canonical
    expect(b64urlDecode("Zm-")).toBeNull();
  });
  it("reports the byte length without decoding", () => {
    expect(b64urlByteLength("")).toBe(0);
    expect(b64urlByteLength("Zg")).toBe(1);
    expect(b64urlByteLength("Zm8")).toBe(2);
    expect(b64urlByteLength("Zm9v")).toBe(3);
    expect(b64urlByteLength("Zh")).toBeNull();
  });
});


// Spec, "Field formats": B16 = exactly 16 bytes (ADR 0006, D10), B32 = exactly 32 bytes.
describe("B16 (ADR 0006, D10: presence token and connection ID are 16 bytes)", () => {
  it("accepts 16 bytes = 22 characters", () => {
    expect(isB16(T1)).toBe(true);
    expect(isB16(T2)).toBe(true);
  });
  it("rejects 15 and 17 bytes (OFF points either side of the limit) and 32 bytes", () => {
    expect(isB16(b64urlEncode(bytes(15)))).toBe(false);
    expect(isB16(b64urlEncode(bytes(17)))).toBe(false);
    expect(isB16(b64urlEncode(bytes(32)))).toBe(false);
  });
  it("rejects padding, the standard alphabet, a non-canonical form and non-strings", () => {
    expect(isB16(T1 + "==")).toBe(false);
    expect(isB16("+" + "A".repeat(21))).toBe(false);
    expect(isB16("A".repeat(21) + "B")).toBe(false); // B = 1: lowest padding bit set
    expect(isB16("A".repeat(21) + "I")).toBe(false); // I = 8: highest padding bit set
    expect(isB16(undefined)).toBe(false);
    expect(isB16(22)).toBe(false);
  });
});

describe("B32 (ADR 0006: invite ID, capability and verifier are 32 bytes)", () => {
  it("accepts 32 bytes = 43 characters", () => {
    expect(isB32(I1)).toBe(true);
    expect(isB32(I2)).toBe(true);
  });
  it("rejects 31 and 33 bytes, and 16 bytes", () => {
    expect(isB32(b64urlEncode(bytes(31)))).toBe(false);
    expect(isB32(b64urlEncode(bytes(33)))).toBe(false);
    expect(isB32(T1)).toBe(false);
  });
  it("rejects padding, the standard alphabet, a non-canonical form and non-strings", () => {
    expect(isB32(I1 + "=")).toBe(false);
    expect(isB32("+" + "A".repeat(42))).toBe(false);
    expect(isB32("A".repeat(42) + "B")).toBe(false); // B = 1: low padding bit set
    expect(isB32("A".repeat(42) + "C")).toBe(false); // C = 2: second padding bit set
    expect(isB32(undefined)).toBe(false);
    expect(isB32(43)).toBe(false);
  });
});

describe("slots (ADR 0006, 'Pairing over the mailbox'): five, in this order", () => {
  it("lists offer, answer, confirm, sasOkB, sasOkA", () => {
    expect([...SLOTS]).toEqual(["offer", "answer", "confirm", "sasOkB", "sasOkA"]);
  });
});

describe("frame size is counted in UTF-8 bytes (spec: 32,768 bytes)", () => {
  it("counts ASCII and multi-byte characters", () => {
    expect(frameByteLength("abc")).toBe(3);
    expect(frameByteLength("ä")).toBe(2); // U+00E4 = C3 A4, RFC 3629
    expect(frameByteLength("€")).toBe(3); // U+20AC = E2 82 AC
    expect(frameByteLength("😀")).toBe(4); // U+1F600, one surrogate pair
  });
});

describe("parseClientMessage, shape", () => {
  const bad = (text: string) => {
    const r = parseClientMessage(text);
    expect(r.ok).toBe(false);
    return r as { ok: false; code: string; id?: number };
  };
  it("rejects malformed JSON, non-objects and a missing or non-string t as bad_request", () => {
    for (const text of ["", "{", '{"t":"ping"', "[]", "null", "42", '"ping"', "{}", '{"t":1}', '{"t":null}']) {
      expect(bad(text).code, text).toBe("bad_request");
    }
  });
  it("rejects a truncated frame (valid prefix of a valid message)", () => {
    const full = JSON.stringify({ t: "subscribe", id: 1, tokens: [T1] });
    for (const cut of [1, 10, full.length - 1]) {
      expect(bad(full.slice(0, cut)).code, `cut ${cut}`).toBe("bad_request");
    }
  });
  it("answers an unknown t with unknown_type and keeps a valid id", () => {
    expect(bad('{"t":"nope","id":5}')).toEqual({ ok: false, code: "unknown_type", id: 5 });
    expect(bad('{"t":"nope"}')).toEqual({ ok: false, code: "unknown_type" });
  });
  it("the request mailbox.put of version 1 is unknown in version 2", () => {
    expect(bad(JSON.stringify({ t: "mailbox.put", id: 1, inviteId: I1, blob: "Zg" }))).toEqual({ ok: false, code: "unknown_type", id: 1 });
  });
  it("ignores unknown fields (spec: forward compatible)", () => {
    expect(parseClientMessage('{"t":"ping","extra":[1,2]}')).toEqual({ ok: true, msg: { t: "ping" } });
  });
  it("id: integer 0..2147483647 only", () => {
    const withId = (id: unknown) => parseClientMessage(JSON.stringify({ t: "mailbox.get", id, inviteId: I1 }));
    expect(withId(0).ok).toBe(true);
    expect(withId(2147483647).ok).toBe(true);
    for (const id of [-1, 2147483648, 1.5, "1", null, true, [], {}]) {
      const r = withId(id);
      expect(r.ok, JSON.stringify(id)).toBe(false);
      expect((r as { code: string }).code).toBe("bad_request");
    }
  });
  it("a missing id is allowed", () => {
    expect(parseClientMessage(JSON.stringify({ t: "mailbox.get", inviteId: I1 })).ok).toBe(true);
  });
  it("keys named __proto__ and constructor do not change the result or the prototype", () => {
    const r = parseClientMessage('{"t":"ping","__proto__":{"t":"x"},"constructor":1}');
    expect(r.ok).toBe(true);
    expect(({} as { t?: string }).t).toBeUndefined();
  });
});

describe("parseClientMessage, claim (spec, 'Client to server': connId is B16)", () => {
  const claim = (connId: unknown) => parseClientMessage(JSON.stringify({ t: "claim", id: 4, connId }));
  it("accepts 16 bytes", () => {
    expect(claim(T1)).toEqual({ ok: true, msg: { t: "claim", id: 4, connId: T1 } });
  });
  it("rejects 15 bytes, 17 bytes, 32 bytes, a missing, padded or non-canonical value", () => {
    for (const v of [b64urlEncode(bytes(15)), b64urlEncode(bytes(17)), I1, undefined, T1 + "==", "A".repeat(21) + "B", 7]) {
      expect(claim(v), JSON.stringify(v)).toEqual({ ok: false, code: "bad_request", id: 4 });
    }
  });
});

describe("parseClientMessage, subscribe and unsubscribe (plan: at most 200 tokens)", () => {
  /** n distinct valid tokens: 16 bytes, the first two bytes carry the index. */
  const tokens = (n: number) =>
    Array.from({ length: n }, (_, i) => {
      const b = new Uint8Array(16);
      b[0] = i & 0xff;
      b[1] = i >> 8;
      return b64urlEncode(b);
    });
  const sub = (t: string, toks: unknown) => parseClientMessage(JSON.stringify({ t, id: 1, tokens: toks }));
  it("subscribe accepts 1 and 200 tokens", () => {
    expect(sub("subscribe", tokens(1)).ok).toBe(true);
    expect(sub("subscribe", tokens(200)).ok).toBe(true);
  });
  it("subscribe with 201 tokens is too_many_tokens and carries the id", () => {
    expect(sub("subscribe", tokens(201))).toEqual({ ok: false, code: "too_many_tokens", id: 1 });
  });
  it("subscribe with 0 tokens, a non-array or a bad token is bad_request", () => {
    for (const bad of [[], "x", null, [T1, "nope"], [T1, 7], [b64urlEncode(bytes(15))], [b64urlEncode(bytes(17))], [I1]]) {
      expect(sub("subscribe", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "bad_request", id: 1 });
    }
  });
  it("unsubscribe accepts 200 tokens; 201 is bad_request (its table row has no too_many_tokens)", () => {
    expect(sub("unsubscribe", tokens(200)).ok).toBe(true);
    expect(sub("unsubscribe", tokens(201))).toEqual({ ok: false, code: "bad_request", id: 1 });
  });
});

describe("parseClientMessage, blob (plan: at most 16 KB)", () => {
  const relay = (blob: unknown) => parseClientMessage(JSON.stringify({ t: "relay", id: 2, token: T1, blob }));
  it("accepts 1 and 16,384 bytes", () => {
    expect(relay(blobOf(1)).ok).toBe(true);
    expect(relay(blobOf(16384)).ok).toBe(true);
  });
  it("16,384 bytes are 21,846 characters", () => {
    expect(blobOf(16384).length).toBe(21846); // 5461 groups of 3 bytes = 21844 characters, plus 1 byte = 2 characters
  });
  it("16,385 bytes are too_large", () => {
    expect(relay(blobOf(16385))).toEqual({ ok: false, code: "too_large", id: 2 });
  });
  it("empty, padded, standard-alphabet and non-string blobs are bad_request", () => {
    for (const b of ["", "Zg==", "+/+/", 5, null, "Zh"]) {
      expect(relay(b), JSON.stringify(b)).toEqual({ ok: false, code: "bad_request", id: 2 });
    }
  });
});

describe("parseClientMessage, mailbox.write (spec, 'Client to server')", () => {
  const write = (o: Record<string, unknown>) => parseClientMessage(JSON.stringify({ t: "mailbox.write", id: 3, inviteId: I1, blob: blobOf(1), ...o }));
  it("offer and answer take verifier, the three later slots take cap", () => {
    for (const slot of ["offer", "answer"]) expect(write({ slot, verifier: I1 }), slot).toEqual({ ok: true, msg: { t: "mailbox.write", id: 3, inviteId: I1, slot, blob: blobOf(1), verifier: I1 } });
    for (const slot of ["confirm", "sasOkB", "sasOkA"]) expect(write({ slot, cap: I2 }), slot).toEqual({ ok: true, msg: { t: "mailbox.write", id: 3, inviteId: I1, slot, blob: blobOf(1), cap: I2 } });
  });
  it("the other field, both fields or none give bad_request", () => {
    for (const slot of ["offer", "answer"]) {
      for (const extra of [{ cap: I1 }, { verifier: I1, cap: I1 }, {}]) expect(write({ slot, ...extra }), `${slot} ${JSON.stringify(extra)}`).toEqual({ ok: false, code: "bad_request", id: 3 });
    }
    for (const slot of ["confirm", "sasOkB", "sasOkA"]) {
      for (const extra of [{ verifier: I1 }, { verifier: I1, cap: I1 }, {}]) expect(write({ slot, ...extra }), `${slot} ${JSON.stringify(extra)}`).toEqual({ ok: false, code: "bad_request", id: 3 });
    }
  });
  it("an unknown or missing slot, a bad invite ID, verifier or cap give bad_request", () => {
    expect(write({ slot: "sasOk", cap: I1 })).toEqual({ ok: false, code: "bad_request", id: 3 });
    expect(write({ slot: undefined, cap: I1 })).toEqual({ ok: false, code: "bad_request", id: 3 });
    expect(write({ slot: "offer", verifier: I1, inviteId: T1 })).toEqual({ ok: false, code: "bad_request", id: 3 });
    expect(write({ slot: "offer", verifier: b64urlEncode(bytes(31)) })).toEqual({ ok: false, code: "bad_request", id: 3 });
    expect(write({ slot: "offer", verifier: b64urlEncode(bytes(33)) })).toEqual({ ok: false, code: "bad_request", id: 3 });
    expect(write({ slot: "confirm", cap: T1 })).toEqual({ ok: false, code: "bad_request", id: 3 });
  });
  it("blob: 16,384 bytes pass, 16,385 are too_large, empty is bad_request", () => {
    expect(write({ slot: "offer", verifier: I1, blob: blobOf(16384) }).ok).toBe(true);
    expect(write({ slot: "offer", verifier: I1, blob: blobOf(16385) })).toEqual({ ok: false, code: "too_large", id: 3 });
    expect(write({ slot: "offer", verifier: I1, blob: "" })).toEqual({ ok: false, code: "bad_request", id: 3 });
  });
});

describe("parseClientMessage, other types", () => {
  it("relay needs a B16 token", () => {
    expect(parseClientMessage(JSON.stringify({ t: "relay", token: T1, blob: "Zg" })).ok).toBe(true);
    expect(parseClientMessage(JSON.stringify({ t: "relay", token: I1, blob: "Zg" })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ t: "relay", token: "x", blob: "Zg" })).ok).toBe(false);
  });
  it("mailbox.get needs a B32 invite ID, turn a B16 token", () => {
    expect(parseClientMessage(JSON.stringify({ t: "mailbox.get", inviteId: I1 })).ok).toBe(true);
    expect(parseClientMessage(JSON.stringify({ t: "mailbox.get", inviteId: T1 })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ t: "mailbox.get" })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ t: "turn", token: T1 })).ok).toBe(true);
    expect(parseClientMessage(JSON.stringify({ t: "turn", token: I1 })).ok).toBe(false);
    expect(parseClientMessage(JSON.stringify({ t: "turn", token: "x" })).ok).toBe(false);
  });
  it("mailbox.delete needs a B32 invite ID and a B32 cap", () => {
    expect(parseClientMessage(JSON.stringify({ t: "mailbox.delete", id: 6, inviteId: I1, cap: I2 }))).toEqual({ ok: true, msg: { t: "mailbox.delete", id: 6, inviteId: I1, cap: I2 } });
    for (const o of [{ inviteId: I1 }, { cap: I2 }, { inviteId: T1, cap: I2 }, { inviteId: I1, cap: T1 }]) {
      expect(parseClientMessage(JSON.stringify({ t: "mailbox.delete", id: 6, ...o })), JSON.stringify(o)).toEqual({ ok: false, code: "bad_request", id: 6 });
    }
  });
  it("ping needs nothing", () => {
    expect(parseClientMessage('{"t":"ping"}')).toEqual({ ok: true, msg: { t: "ping" } });
  });
  // G-8; expected value from docs/plans/2026-12-06-signal-worker.spec.md, row ping (line 134), criterion 41; contributes the ping-before-id-check branch of parseClientMessage.
  it("ping with an id outside the id format is still a valid ping", () => {
    for (const id of ["x", -1, 1.5, null, 2147483648]) {
      const r = parseClientMessage(JSON.stringify({ t: "ping", id }));
      expect(r.ok, JSON.stringify(id)).toBe(true);
      expect(r.ok && r.msg.t, JSON.stringify(id)).toBe("ping");
    }
  });
});
