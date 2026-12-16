"use strict";
// Writes the hand-made seed inputs (valid examples of every message of the spec table "Client to server",
// values from test/pure/protocol.test.ts: T1 = 22 x "A", I1 = 43 x "A", ...). Run once; the output is committed.
const fs = require("node:fs");
const path = require("node:path");
const T1 = "A".repeat(22), T2 = "A".repeat(21) + "Q", I1 = "A".repeat(43), I2 = "A".repeat(42) + "Q";
const blob = (n) => Buffer.alloc(n, 0x41).toString("base64url");
const frames = {
  claim: { t: "claim", id: 1, connId: T1 },
  sub: { t: "subscribe", id: 2, tokens: [T1, T2] },
  unsub: { t: "unsubscribe", tokens: [T1] },
  relay: { t: "relay", id: 3, token: T1, blob: blob(10) },
  write_offer: { t: "mailbox.write", id: 4, inviteId: I1, slot: "offer", blob: blob(10), verifier: I2 },
  write_confirm: { t: "mailbox.write", inviteId: I1, slot: "confirm", blob: blob(10), cap: I2 },
  get: { t: "mailbox.get", id: 5, inviteId: I1 },
  del: { t: "mailbox.delete", id: 6, inviteId: I1, cap: I2 },
  turn: { t: "turn", id: 7, token: T1 },
  room_open: { t: "room.open", id: 8, token: T1 },
  app: { t: "app", token: T1, blob: blob(10) },
};
const out = (dir, name, data) => {
  fs.mkdirSync(path.join(__dirname, "seeds", dir), { recursive: true });
  fs.writeFileSync(path.join(__dirname, "seeds", dir, name), data);
};
for (const [n, o] of Object.entries(frames)) { out("parseRaw", n, JSON.stringify(o)); }
out("parseRaw", "ping", '{"t":"ping"}');
out("parseRaw", "unknown", '{"t":"x","id":2147483647}');
out("parseRaw", "proto", '{"t":"relay","__proto__":{"polluted":1},"constructor":{"prototype":{"x":1}}}');
for (const [n, s] of Object.entries({ T1, T2, I1, I2, blob: blob(100), padded: "Zg==", std: "+/+/", five: "Zm9vY" })) out("b64", n, s);
for (const s of ["192.0.2.1", "2001:db8::1", "::ffff:192.0.2.1", "::1", "::", "fe80::1:2:3:4", "1:2:3:4:5:6:7:8", "1:2:3:4:5:6:1.2.3.4", "999.1.1.1", "x", "2001:db8:0:0:1:0:0:1"]) out("ip", s.replace(/[:.]/g, "_") || "e", s);
const ice = { iceServers: [{ urls: ["stun:stun.cloudflare.com:3478", "turn:turn.cloudflare.com:3478?transport=udp"], username: "u", credential: "c" }] };
out("turn", "ok", JSON.stringify(ice));
out("turn", "stunonly", '{"iceServers":[{"urls":"stun:stun.cloudflare.com:3478"}]}');
out("turn", "proto", '{"iceServers":[{"__proto__":{"urls":"x"}}]}');
out("turn", "empty", '{"iceServers":[]}');
out("bucket", "a", Buffer.from([19, 4, 0, 1, 10, 3, 200, 8, 255, 1, 3, 2]));
out("bucket", "b", Buffer.from([0, 0, 1, 1, 100, 1]));
// parseStructured reads typed fields from raw bytes: one all-zero and one all-0x41 input are enough to start.
out("parseStructured", "zeros", Buffer.alloc(64));
out("parseStructured", "a", Buffer.alloc(64, 0x41));
