// Replays the committed seeds and the minimised fuzz corpus (signal/fuzz) through the oracles of
// fuzz/oracles.cjs, against the TypeScript sources. Fast suite: runs on every commit, no fuzzer needed.
//
// Oracle: every expected value is computed in fuzz/oracles.cjs from the spec (field formats, limits, TURN
// request), from Node's own Buffer and URL parsers (RFC 4648, RFC 4291) and from the bucket arithmetic
// (capacity + refill * elapsed) -- never from the output of the code under test.
// Contribution: no new line or branch of src; it pins the behaviour that the fuzz runs established
// (round trip, caps, differential agreement) so that a regression fails on every commit, not only in a fuzz run.
// The corpus of parseStructured is not replayed here: it is a typed field stream that only Jazzer.js's
// FuzzedDataProvider in fuzz/targets.cjs decodes (see fuzz/README.md). Its findings are pinned by the table below.
import { createRequire } from "node:module";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as protocol from "../../src/protocol";
import * as ip from "../../src/ip";
import * as limits from "../../src/limits";
import * as turn from "../../src/turn";

const O = createRequire(import.meta.url)("../../fuzz/oracles.cjs") as {
  checkParse(p: unknown, text: string): unknown;
  checkB64(p: unknown, s: string): void;
  checkB64Bytes(p: unknown, b: Uint8Array): void;
  checkIp(p: unknown, s: string): void;
  checkBucketBytes(p: unknown, d: Buffer): void;
  checkBucket(p: unknown, capacity: number, refill: number, ops: [number, number][], useDefaults?: boolean): void;
  checkTurn(t: unknown, text: string, status?: number): Promise<void>;
};

const dirs = (target: string) =>
  ["seeds", "corpus"].flatMap((kind) => {
    const dir = new URL(`../../fuzz/${kind}/${target}/`, import.meta.url);
    return existsSync(dir) ? readdirSync(dir).map((f) => ({ name: `${kind}/${target}/${f}`, data: readFileSync(new URL(f, dir)) })) : [];
  });


describe("fuzz corpus replay (oracles of fuzz/oracles.cjs)", () => {
  it("has inputs to replay for every raw target", () => {
    // Filter validation (rule filter-validation.md): an empty replay would pass for the wrong reason.
    for (const t of ["parseRaw", "b64", "ip", "turn"]) expect(dirs(t).length, t).toBeGreaterThan(3);
  });
  it.each(dirs("parseRaw"))("parseClientMessage: $name", ({ data }) => {
    O.checkParse(protocol, data.toString("utf8"));
  });
  it.each(dirs("b64"))("base64url: $name", ({ data }) => {
    O.checkB64(protocol, data.toString("utf8"));
    O.checkB64Bytes(protocol, new Uint8Array(data));
  });
  it.each(dirs("ip"))("normaliseIp: $name", ({ data }) => {
    O.checkIp(ip, data.toString("utf8"));
  });
  it.each(dirs("turn"))("requestIceServers: $name", async ({ data }) => {
    await O.checkTurn(turn, data.toString("utf8"), 200);
  });
  it.each(dirs("bucket"))("TokenBucket run: $name", ({ data }) => {
    O.checkBucketBytes(limits, data);
  });
  it("TokenBucket: defaults and a custom bucket honour capacity + refill * elapsed", () => {
    O.checkBucket(limits, 20, 5, [[0, 30], [199, 1], [1, 2], [5000, 40]], true);
    O.checkBucket(limits, 3, 7, [[0, 5], [143, 1], [1000, 9]]);
    O.checkBucket(limits, 3, 0.75, [[0, 4], [1000, 1]]); // a fractional rate: 1000 / 0.75 ms = 1.33 s, so retryAfter is 2 s (spec: refill per second)
  });

  // Boundary table (ON and OFF point of each limit). Oracle: spec "Field formats" and "Client to server"
  // (blob 1..16,384 bytes, tokens 1..200, id 0..2,147,483,647, B16/B32 canonical, verifier xor cap), through
  // refVerdict in fuzz/oracles.cjs. Contribution: no new branch; found by mutation of the fuzz harness
  // (mutants of protocol.ts that the corpus replay alone did not kill), so the fast suite pins them.
  const I = "A".repeat(43);
  const T = "A".repeat(22);
  const blob = (n: number) => protocol.b64urlEncode(new Uint8Array(n).fill(0x41));
  const tokens = (n: number) => Array.from({ length: n }, () => T);
  const cases: [string, unknown][] = [
    ["blob 16384 bytes (ON)", { t: "relay", token: T, blob: blob(16384) }],
    ["blob 16385 bytes (OFF)", { t: "relay", token: T, blob: blob(16385) }],
    ["blob 0 bytes", { t: "relay", token: T, blob: "" }],
    ["200 tokens (ON)", { t: "subscribe", tokens: tokens(200) }],
    ["201 tokens (OFF)", { t: "subscribe", tokens: tokens(201) }],
    ["201 tokens unsubscribe", { t: "unsubscribe", tokens: tokens(201) }],
    ["0 tokens", { t: "subscribe", tokens: [] }],
    ["id 0 (ON)", { t: "claim", id: 0, connId: T }],
    ["id -1 (OFF)", { t: "claim", id: -1, connId: T }],
    ["id 2147483647 (ON)", { t: "claim", id: 2147483647, connId: T }],
    ["id 2147483648 (OFF)", { t: "claim", id: 2147483648, connId: T }],
    ["offer with verifier", { t: "mailbox.write", inviteId: I, slot: "offer", blob: blob(1), verifier: I }],
    ["offer with verifier and cap", { t: "mailbox.write", inviteId: I, slot: "offer", blob: blob(1), verifier: I, cap: I }],
    ["confirm with verifier and cap", { t: "mailbox.write", inviteId: I, slot: "confirm", blob: blob(1), verifier: I, cap: I }],
    ["B16 with non-zero padding bits", { t: "turn", token: "A".repeat(21) + "I" }],
    ["B16 with zero padding bits", { t: "turn", token: "A".repeat(21) + "Q" }],
    ["JSON array", [{ t: "ping" }]],
    ["JSON null", null],
    ["unknown type with bad id", { t: "x", id: -1 }],
    // Message types added with the WebSocket relay (spec "Client to server", rows `room.open` and `app`;
    // review finding "fuzz oracle predates room.open and app message types").
    // Oracle: row `room.open`: `id`, `token: B16`; row `app`: `token: B16`, `blob: Blob`, no `id`.
    ["room.open (ON)", { t: "room.open", token: T }],
    ["room.open with id 0 (ON)", { t: "room.open", id: 0, token: T }],
    ["room.open with id -1 (OFF)", { t: "room.open", id: -1, token: T }],
    ["room.open with a B16 of non-zero padding bits", { t: "room.open", token: "A".repeat(21) + "I" }],
    ["room.open without token", { t: "room.open" }],
    ["app (ON)", { t: "app", token: T, blob: blob(1) }],
    ["app with blob 16384 bytes (ON)", { t: "app", token: T, blob: blob(16384) }],
    ["app with blob 16385 bytes (OFF)", { t: "app", token: T, blob: blob(16385) }],
    ["app with blob 0 bytes", { t: "app", token: T, blob: "" }],
    ["app with a valid id, which is ignored", { t: "app", id: 5, token: T, blob: blob(1) }],
    ["app with id -1, which is ignored", { t: "app", id: -1, token: T, blob: blob(1) }],
    ["app with a valid id and a blob of 16385 bytes: no id is echoed", { t: "app", id: 5, token: T, blob: blob(16385) }],
    ["app with a bad token", { t: "app", token: "x", blob: blob(1) }],
  ];
  it.each(cases)("parseClientMessage boundary: %s", (_name, frame) => {
    O.checkParse(protocol, JSON.stringify(frame));
  });
});
