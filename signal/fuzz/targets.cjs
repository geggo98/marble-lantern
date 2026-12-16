"use strict";
// Fuzz targets for Jazzer.js. Run through run.sh; see README.md.
// Each export is one target: `jazzer fuzz/targets.cjs --fuzzEntryPoint=<name>`.
const { FuzzedDataProvider } = require("@jazzer.js/core");
const O = require("./oracles.cjs");
const P = require("./.build/protocol.js");
const L = require("./.build/limits.js");
const I = require("./.build/ip.js");
const T = require("./.build/turn.js");

const utf8 = (d) => d.toString("utf8");

/** Raw bytes as one client frame. */
module.exports.parseRaw = (d) => {
  O.checkParse(P, utf8(d));
};

const TYPES = ["claim", "subscribe", "unsubscribe", "relay", "mailbox.write", "mailbox.get", "mailbox.delete", "turn", "room.open", "app", "ping", "x"];
const SLOT = ["offer", "answer", "confirm", "sasOkB", "sasOkA", "other"];
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");

/**
 * Structure-aware: builds a JSON frame from fields (lengths chosen by the fuzzer, so that 16,384 bytes of
 * blob and 200 tokens are reachable), then damages it with a few raw character edits. Fuzz blockers removed
 * here: the length of a canonical base64url string and the shape of the JSON (see README.md, "Blockers").
 */
module.exports.parseStructured = (d) => {
  const f = new FuzzedDataProvider(d);
  const pick = (n) => f.consumeIntegralInRange(0, n - 1);
  const bytesOf = (n) => b64(f.consumeBytes(n));
  const b16 = () => (f.consumeBoolean() ? bytesOf(16) : f.consumeString(22, "ascii"));
  const b32 = () => (f.consumeBoolean() ? bytesOf(32) : f.consumeString(43, "ascii"));
  const o = { t: TYPES[pick(TYPES.length)] };
  if (f.consumeBoolean()) o.id = f.consumeBoolean() ? f.consumeIntegralInRange(0, 2147483648) : f.consumeIntegralInRange(-2, 5);
  const blobLen = f.consumeBoolean() ? f.consumeIntegralInRange(0, 40) : f.consumeIntegralInRange(16380, 16390);
  const blobBytes = new Uint8Array(blobLen).fill(f.consumeIntegralInRange(0, 255));
  o.blob = b64(blobBytes);
  o.connId = b16();
  o.token = b16();
  o.inviteId = b32();
  o.slot = SLOT[pick(SLOT.length)];
  if (f.consumeBoolean()) o.verifier = b32();
  if (f.consumeBoolean()) o.cap = b32();
  const nTok = f.consumeBoolean() ? f.consumeIntegralInRange(0, 4) : f.consumeIntegralInRange(198, 202);
  // Blocker "200 tokens need 3,200 input bytes": few distinct tokens, the first one repeated.
  const few = Array.from({ length: Math.min(nTok, 3) }, () => (f.consumeIntegralInRange(0, 15) === 0 ? f.consumeString(22, "ascii") : bytesOf(16)));
  o.tokens = Array.from({ length: nTok }, (_, i) => few[i] ?? few[0] ?? "A".repeat(22));
  for (const k of Object.keys(o)) if (f.consumeIntegralInRange(0, 9) === 0) delete o[k];
  let text = JSON.stringify(o);
  const edits = f.consumeIntegralInRange(0, 3);
  for (let i = 0; i < edits && text.length > 0; i++) {
    const at = f.consumeIntegralInRange(0, text.length - 1);
    text = text.slice(0, at) + f.consumeString(2, "utf8") + text.slice(at + f.consumeIntegralInRange(0, 2));
  }
  O.checkParse(P, text);
};

/** base64url differential: the bytes as a string, and as bytes to encode. */
module.exports.b64 = (d) => {
  O.checkB64(P, utf8(d));
  O.checkB64Bytes(P, new Uint8Array(d));
};

module.exports.ip = (d) => {
  O.checkIp(I, utf8(d));
};

/** Token bucket: capacity and refill from the first two bytes, then pairs of bytes (see oracles.checkBucketBytes). */
module.exports.bucket = (d) => {
  O.checkBucketBytes(L, d);
};

/** Provider answer text (the 200 case) and a status variant. */
module.exports.turn = async (d) => {
  const text = utf8(d);
  await O.checkTurn(T, text, 200);
  if (d.length > 0 && d[0] % 7 === 0) await O.checkTurn(T, text, 500);
  // Blockers: the 65,536-character cap needs 64 KiB of input, and the secrets are always set. Pad and vary here.
  if (d.length > 1 && d[0] % 5 === 0) await O.checkTurn(T, text + " ".repeat(65_530 + (d[1] % 12)), 200);
  if (d.length > 1 && d[0] % 3 === 0) await O.checkTurn(T, text, 200, d[1] % 2 ? { TURN_KEY_ID: "KEYID" } : { TURN_KEY_API_TOKEN: "SECRET-TOKEN" });
};
