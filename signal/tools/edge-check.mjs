#!/usr/bin/env node
// The edge checks P7-1 to P7-3 of docs/online-deploy-runbook.md, section "Post-deploy checks". No dependencies.
// It sends only random data. Result lines go to stdout with a UTC time, progress lines to stderr.
// Not resumable and without lock or --status: a check measures open sockets, so a stopped run starts again from the beginning.
// Exit codes: 0 done and what the client can see passed, 1 failed or inconclusive, 2 wrong call, 130/143 interrupted.
import { createHash, randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { connect } from "./raw-ws.mjs";

const USAGE =
  "usage: node tools/edge-check.mjs <p7-1|p7-2|p7-3a|p7-3b|p7-3c> <wss://host/v2/ws> <origin> [--count 20000] [--minutes 60|10] [--interval 30] [--idle 120]";

let parsed;
try {
  parsed = parseArgs({ allowPositionals: true, options: { count: { type: "string" }, minutes: { type: "string" }, interval: { type: "string" }, idle: { type: "string" } } });
} catch (e) {
  console.error(`${e.message}\n${USAGE}`);
  process.exit(2);
}
const [command, url, origin] = parsed.positionals;
const number = (name, fallback) => {
  const v = parsed.values[name] === undefined ? fallback : Number(parsed.values[name]);
  if (!(v > 0)) {
    console.error(`--${name} needs a number above 0\n${USAGE}`);
    process.exit(2);
  }
  return v;
};

const say = (text) => console.log(`${new Date().toISOString()} ${text}`);
const progress = (text) => console.error(`${new Date().toISOString()} ... ${text}`);
const seconds = (since) => `${((Date.now() - since) / 1000).toFixed(1)} s`;
const b64 = (n) => randomBytes(n).toString("base64url");

class Interrupted extends Error {}
const stop = new AbortController();
let signal;
for (const name of ["SIGINT", "SIGTERM"]) {
  process.on(name, () => {
    signal ??= name;
    stop.abort();
  });
}
const checkStop = () => {
  if (stop.signal.aborted) throw new Interrupted();
};
const sleep = (ms) =>
  new Promise((resolve, reject) => {
    checkStop();
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Interrupted());
    };
    const timer = setTimeout(() => {
      stop.signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    stop.signal.addEventListener("abort", onAbort, { once: true });
  });

class Failed extends Error {}
const expect = (condition, text) => {
  if (!condition) throw new Failed(text);
};

const open = () => connect(url, { origin });
/** The first message from index `from` on that `pick` accepts, as an object. */
const reply = async (conn, pick, from = 0, ms = 15000) => {
  const found = await conn.waitFor(() => conn.messages.slice(from).map((m) => JSON.parse(m)).find(pick), ms);
  checkStop();
  return found;
};
let id = 0;
const request = async (conn, message) => {
  const n = ++id;
  const from = conn.messages.length;
  expect(conn.send(JSON.stringify({ ...message, id: n })), `${message.t}: the socket is gone`);
  const answer = await reply(conn, (m) => m.id === n, from);
  expect(answer !== undefined, `${message.t}: no reply, close code ${conn.closeCode}`);
  return answer;
};

/** A connection that has read `hello` and waited out its connect delay, plus 1 s of margin. */
async function ready() {
  const conn = await open();
  expect(conn.status === 101, `upgrade answered ${conn.status}, expected 101`);
  const hello = await reply(conn, (m) => m.t === "hello");
  expect(hello !== undefined, `no hello, close code ${conn.closeCode}`);
  await sleep(hello.wait + 1000);
  return conn;
}
async function claimed(connId = b64(16)) {
  const conn = await ready();
  const answer = await request(conn, { t: "claim", connId });
  expect(answer.t === "ok", `claim answered ${JSON.stringify(answer)}`);
  return conn;
}
/** A binary frame makes the server drop the connection with 1003; the Close frame stays unanswered. */
async function drop(conn) {
  conn.sendBinary(Buffer.from([0]));
  const code = await conn.waitFor(() => conn.closeCode ?? undefined, 15000);
  checkStop();
  expect(code === 1003, `binary frame: close code ${code}, expected 1003`);
}

const commands = {
  async "p7-1"() {
    const [a, b, c] = [await claimed(), await claimed(), await claimed()];
    say("claim: ok on 3 connections");
    const token = b64(16);
    for (const conn of [a, b]) expect((await request(conn, { t: "subscribe", tokens: [token] })).t === "ok", "subscribe refused");
    say("subscribe: ok on 2 connections");
    const relay = await request(a, { t: "relay", token, blob: b64(32) });
    say(`relay: ${relay.t}`);
    expect(relay.t === "ok", `relay answered ${JSON.stringify(relay)}`);
    const write = await request(c, { t: "mailbox.write", inviteId: b64(32), slot: "offer", blob: b64(32), verifier: createHash("sha256").update(randomBytes(32)).digest("base64url") });
    say(`mailbox.write: ${write.t} (the random offer expires after 48 h)`);
    expect(write.t === "ok", `mailbox.write answered ${JSON.stringify(write)}`);
    const turn = await request(a, { t: "turn", token });
    say(`turn: ${turn.t === "error" ? turn.code : turn.t}`);
    expect(turn.code === "turn_unavailable", "turn: expected turn_unavailable, the answer of relay mode ws");
    for (const conn of [a, b, c]) conn.sendClose(1000);
    say("P7-1 requests sent. Now wait 15 minutes, then read logs, invocations, traces and Logpush in the dashboard.");
  },

  async "p7-2"() {
    const count = number("count", 20000);
    const conn = await open();
    expect(conn.status === 101, `upgrade answered ${conn.status}, expected 101`);
    say(`connected; sending ${count} exact pings`);
    let sent = 0;
    let pongs = 0;
    let read = 0;
    const tally = () => {
      for (; read < conn.messages.length; read++) if (conn.messages[read] === '{"t":"pong"}') pongs++;
      return pongs;
    };
    while (sent < count) {
      for (const end = Math.min(sent + 1000, count); sent < end; sent++) expect(conn.send('{"t":"ping"}'), `socket gone after ${sent} pings`);
      await sleep(100);
      progress(`${sent}/${count} pings sent, ${tally()} pongs, close code ${conn.closeCode}`);
      expect(conn.closeCode === null, `closed with ${conn.closeCode} after ${sent} pings`);
    }
    // Ends when all pongs are in, or when none arrived for 30 s.
    while (tally() < count) {
      const before = conn.messages.length;
      const more = await conn.waitFor(() => (conn.messages.length > before ? true : undefined), 30000);
      checkStop();
      if (!more) break;
    }
    conn.sendClose(1000);
    say(`P7-2: ${sent} pings sent, ${tally()} pongs received. The billed usage in the dashboard decides.`);
    expect(pongs === count, `${count - pongs} pongs are missing`);
  },

  async "p7-3a"() {
    const limit = number("minutes", 60) * 60000;
    const interval = number("interval", 30) * 1000;
    const conns = await Promise.all(Array.from({ length: 8 }, () => claimed()));
    say("8 connections claimed");
    // The later 101 says something only if the cap refuses now: otherwise the connections do not share one address, or no cap holds.
    const before = await open();
    before.destroy();
    expect(before.status === 429, `ninth upgrade before the drop answered ${before.status}, expected 429 from the cap of 8 per address`);
    say("ninth upgrade before the drop: 429");
    const t0 = Date.now();
    await Promise.all(conns.map(drop));
    say("8 connections dropped with 1003; no Close frame is answered");
    const ended = new Set();
    for (;;) {
      conns.forEach((c, i) => {
        if (c.tcpEndedAt !== null && !ended.has(i)) {
          ended.add(i);
          say(`dropped socket ${i + 1}: the server ended the TCP stream ${((c.tcpEndedAt - t0) / 1000).toFixed(1)} s after the drop`);
        }
      });
      let status;
      try {
        const ninth = await open();
        status = ninth.status;
        if (status === 101) {
          say(`ninth upgrade: first 101 ${seconds(t0)} after the drop`);
          ninth.sendClose(1000);
          ninth.destroy();
          return say("P7-3 step 2: a dropped socket ended within the limit");
        }
      } catch (e) {
        status = e.message;
      }
      progress(`ninth upgrade: ${status}, ${seconds(t0)} of at most ${limit / 1000} s`);
      expect(Date.now() - t0 < limit, `no 101 within ${limit / 60000} minutes: no dropped socket ended`);
      await sleep(Math.min(interval, limit - (Date.now() - t0) + 1));
    }
  },

  async "p7-3b"() {
    const frames = Math.round(number("minutes", 10) * 60);
    const conn = await claimed();
    await drop(conn);
    say(`dropped with 1003; sending 1 frame a second for ${frames} s`);
    const t0 = Date.now();
    let sent = 0;
    let told = false;
    const before = conn.messages.length;
    while (sent < frames && conn.send('{"t":"p7-3"}')) {
      sent++;
      await sleep(Math.max(0, t0 + sent * 1000 - Date.now()));
      if (conn.tcpEndedAt !== null && !told) {
        told = true;
        say(`the server ended the TCP stream after ${sent} frames`);
      }
      if (sent % 30 === 0) progress(`${sent}/${frames} frames sent`);
    }
    say(`P7-3 step 3: ${sent} of ${frames} frames written in ${seconds(t0)}, ${conn.messages.length - before} replies. Read the incoming WebSocket messages in the Durable Object analytics.`);
    conn.destroy();
    expect(sent === frames, `inconclusive: the socket was gone after ${sent} of ${frames} frames`);
  },

  async "p7-3c"() {
    const idle = number("idle", 120);
    const connId = b64(16);
    const a = await claimed(connId);
    const b = await claimed(connId);
    const code = await a.waitFor(() => a.closeCode ?? undefined, 15000);
    expect(code === 4000, `A: close code ${code}, expected 4000`);
    say(`A dropped with 4000 and does not answer; both idle for ${idle} s`);
    await sleep(idle * 1000);
    expect(b.closeCode === null, `inconclusive: B closed with ${b.closeCode} while idle`);
    // A write into an ended stream succeeds locally, and B would stay open without the claim having arrived.
    const gone = "inconclusive: the server ended A's TCP stream, so the claim cannot be shown to arrive";
    expect(a.tcpEndedAt === null, gone);
    expect(a.send(JSON.stringify({ t: "claim", id: ++id, connId })), gone);
    say("A sent its claim again");
    await b.waitFor(() => b.closeCode ?? undefined, 5000);
    checkStop();
    expect(b.closeCode === null, `B was closed with ${b.closeCode} after A's claim`);
    expect(a.tcpEndedAt === null, gone);
    const answer = await request(b, { t: "unsubscribe", tokens: [b64(16)] });
    expect(answer.t === "ok", `B answered ${JSON.stringify(answer)}`);
    b.sendClose(1000);
    say("P7-3 step 4: B stays open");
  },
};

const usable = Object.hasOwn(commands, command ?? "") && parsed.positionals.length === 3 && /^wss?:\/\/./.test(url);
if (!usable) {
  console.error(USAGE);
  process.exit(2);
}
let exit = 0;
try {
  await commands[command]();
} catch (e) {
  if (e instanceof Interrupted) say(`${command}: interrupted by ${signal}, no result`);
  else say(`FAIL ${command}: ${e instanceof Failed ? e.message : `error: ${e.message}`}`);
  exit = 1;
}
// Open sockets and timers would keep the process alive.
process.exit(signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : exit);
