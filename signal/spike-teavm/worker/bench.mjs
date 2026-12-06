// usage: node bench.mjs <port> <pidfile> [connections=300] [msgsPerConn=10]
// Drives the Durable Object over WebSockets, checks replies against values derived from the message contract,
// measures round-trip latency per message (client side) and the CPU time of the workerd process tree (ps delta).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const [port, pidfile, C = "300", M = "10"] = process.argv.slice(2);
const conns = +C, per = +M;
const rootPid = +readFileSync(pidfile, "utf8").trim();

function descendants(pid) {
  const rows = execFileSync("ps", ["-ax", "-o", "pid=,ppid="]).toString().trim().split("\n").map(l => l.trim().split(/\s+/).map(Number));
  const out = new Set([pid]);
  for (let changed = true; changed;) { changed = false; for (const [p, pp] of rows) if (out.has(pp) && !out.has(p)) { out.add(p); changed = true; } }
  return [...out];
}
function cpuSeconds() { // cumulative CPU time of the workerd process in the tree, via ps time (hh:mm:ss or mm:ss.cc)
  const rows = execFileSync("ps", ["-ww", "-o", "pid=,time=,command=", "-p", descendants(rootPid).join(",")]).toString().trim().split("\n");
  let total = 0;
  for (const l of rows) {
    const m = l.trim().match(/^(\d+)\s+(?:(\d+):)?(\d+):(\d+\.?\d*)\s+(.*)$/);
    if (m && /workerd/.test(m[5])) total += (+(m[2] || 0)) * 3600 + (+m[3]) * 60 + +m[4];
  }
  return total;
}
const hex = (n) => [...Array(n)].map(() => "0123456789abcdef"[Math.random() * 16 | 0]).join("");
const pool = Array.from({ length: 2000 }, () => hex(32));
const msg = () => JSON.stringify({ t: "sub", tokens: Array.from({ length: 200 }, () => pool[Math.random() * pool.length | 0]).filter((v, i, a) => a.indexOf(v) === i) });

function open() {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://localhost:${port}/`);
    const q = []; let waiter = null;
    ws.onmessage = (e) => { if (waiter) { const w = waiter; waiter = null; w(e.data); } else q.push(e.data); };
    ws.onopen = () => res({ ws, rtt: (m) => new Promise((r) => { const t0 = performance.now(); waiter = (d) => r([d, performance.now() - t0]); ws.send(m); }) });
    ws.onerror = rej;
  });
}

// Contract checks (expected values from the message contract in Signal.java's header, not from a run)
const toks = (n, pfx) => Array.from({ length: n }, (_, i) => pfx + String(i).padStart(32 - pfx.length, "0"));
const a = await open(), b = await open();
const sub = JSON.stringify({ t: "sub", tokens: toks(200, "a") });
const checks = [];
checks.push(["first subscriber of 200 tokens: ok 200 0", (await a.rtt(sub))[0] === "ok 200 0"]);
checks.push(["second connection, same 200 tokens: ok 200 200", (await b.rtt(sub))[0] === "ok 200 200"]);
checks.push(["malformed json: error parse", (await b.rtt("{nope"))[0] === "error parse"]);
checks.push(["201 tokens: error parse", (await b.rtt(JSON.stringify({ t: "sub", tokens: toks(201, "b") })))[0] === "error parse"]);
let replies = []; const c = await open();
for (let i = 0; i < 30; i++) replies.push((await c.rtt(JSON.stringify({ t: "sub", tokens: toks(1, "c") })))[0]);
checks.push(["bucket capacity 20 then error rate (30 quick msgs: 20 ok + 10 rate, +-1 for refill)", Math.abs(replies.filter(r => r === "error rate").length - 10) <= 1]);
for (const x of [a, b, c]) x.ws.close();
for (const [n, ok] of checks) console.log((ok ? "PASS " : "FAIL ") + n);

// Load
const socks = []; for (let i = 0; i < conns; i++) socks.push(await open());
const msgs = Array.from({ length: per }, msg);
await new Promise(r => setTimeout(r, 1500));
const cpu0 = cpuSeconds(), t0 = performance.now();
const lat = []; let bad = 0;
for (let k = 0; k < per; k++) for (const s of socks) { const [d, ms] = await s.rtt(msgs[k]); lat.push(ms); if (!d.startsWith("ok 2") && !d.startsWith("ok 1")) bad++; }
const wall = performance.now() - t0, cpu1 = cpuSeconds();
lat.sort((x, y) => x - y);
const pc = (p) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))];
console.log(JSON.stringify({ port, messages: lat.length, unexpectedReplies: bad, wallS: +(wall / 1000).toFixed(2),
  rttMedianMs: +pc(0.5).toFixed(3), rttP99Ms: +pc(0.99).toFixed(3), workerdCpuS: +(cpu1 - cpu0).toFixed(2),
  cpuPerMessageMs: +((cpu1 - cpu0) * 1000 / lat.length).toFixed(3) }));
for (const s of socks) s.ws.close();
process.exit(0);
