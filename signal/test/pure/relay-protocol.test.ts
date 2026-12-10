import { describe, expect, it } from "vitest";
import { b64urlEncode, parseClientMessage, parseRelayMode, RELAY_MODES } from "../../src/protocol";

// Oracle: spec, "Wire protocol, version 2": the tables "Client to server", "Field formats" and "Error codes"; section
// "Relay mode and the WebSocket relay" for the three values of the relay mode. Nothing here is read from the output of the code under test.
const T = b64urlEncode(new Uint8Array(16).fill(7)); // a B16 value: 22 characters
const blobOf = (n: number): string => b64urlEncode(new Uint8Array(n).fill(0x5a));
const parse = (o: unknown) => parseClientMessage(JSON.stringify(o));

describe("relay mode (spec 'Relay mode and the WebSocket relay', criterion 51)", () => {
  it("knows exactly the three values turn, ws and both", () => {
    expect([...RELAY_MODES].sort()).toEqual(["both", "turn", "ws"]);
  });
  it("accepts each of them exactly as written", () => {
    for (const m of ["turn", "ws", "both"]) expect(parseRelayMode(m), m).toBe(m);
  });
  it("refuses a missing value, an empty one, another letter case, a trailing space and a prototype key", () => {
    for (const v of [undefined, null, "", "TURN", "Turn", "ws ", " ws", "both,turn", "toString", "__proto__", 1, {}]) {
      expect(parseRelayMode(v), String(v)).toBeNull();
    }
  });
});

describe("room.open (spec 'Client to server', row room.open)", () => {
  it("parses a token with and without id", () => {
    expect(parse({ t: "room.open", id: 4, token: T })).toEqual({ ok: true, msg: { t: "room.open", id: 4, token: T } });
    expect(parse({ t: "room.open", token: T })).toEqual({ ok: true, msg: { t: "room.open", token: T } });
  });
  it("gives bad_request, with the id, for a token that is not a canonical B16", () => {
    for (const token of [undefined, 5, "", "AA", b64urlEncode(new Uint8Array(15)), b64urlEncode(new Uint8Array(17)), `${T.slice(0, 21)}B`]) {
      expect(parse({ t: "room.open", id: 9, token }), String(token)).toEqual({ ok: false, code: "bad_request", id: 9 });
    }
  });
  it("gives bad_request without id for an id outside 0 to 2,147,483,647", () => {
    for (const id of [-1, 2147483648, 1.5, "1"]) expect(parse({ t: "room.open", id, token: T }), String(id)).toEqual({ ok: false, code: "bad_request" });
  });
});

describe("app (spec 'Client to server', row app: no id, no reply)", () => {
  it("parses a token and a blob, and ignores unknown fields", () => {
    expect(parse({ t: "app", token: T, blob: "AA", extra: 1 })).toEqual({ ok: true, msg: { t: "app", token: T, blob: "AA" } });
  });
  it("never carries an id: a valid id is dropped, an invalid id does not fail the frame", () => {
    expect(parse({ t: "app", id: 5, token: T, blob: "AA" })).toEqual({ ok: true, msg: { t: "app", token: T, blob: "AA" } });
    expect(parse({ t: "app", id: -7, token: T, blob: "AA" })).toEqual({ ok: true, msg: { t: "app", token: T, blob: "AA" } });
  });
  it("accepts a blob of 16,384 bytes and gives too_large for 16,385 bytes", () => {
    expect(parse({ t: "app", token: T, blob: blobOf(16384) }).ok).toBe(true);
    expect(parse({ t: "app", token: T, blob: blobOf(16385) })).toEqual({ ok: false, code: "too_large" });
  });
  it("gives bad_request for an empty, padded or non-canonical blob and for a bad token", () => {
    for (const blob of [undefined, 5, "", "AA==", "A", "AB", "a b"]) expect(parse({ t: "app", token: T, blob }), String(blob)).toEqual({ ok: false, code: "bad_request" });
    expect(parse({ t: "app", token: "x", blob: "AA" })).toEqual({ ok: false, code: "bad_request" });
  });
});
