// usage: node loop.mjs <port> <pidfile> <n>   CPU of workerd for n in-DO calls (ps delta), minus the same for n=0
import { execFileSync } from "node:child_process"; import { readFileSync } from "node:fs";
const [port, pidfile, n] = process.argv.slice(2); const root = +readFileSync(pidfile, "utf8").trim();
function cpu() {
  const rows = execFileSync("ps", ["-ax", "-o", "pid=,ppid="]).toString().trim().split("\n").map(l => l.trim().split(/\s+/).map(Number));
  const set = new Set([root]); for (let c = true; c;) { c = false; for (const [p, pp] of rows) if (set.has(pp) && !set.has(p)) { set.add(p); c = true; } }
  let t = 0; for (const l of execFileSync("ps", ["-ww", "-o", "time=,command=", "-p", [...set].join(",")]).toString().trim().split("\n")) {
    const m = l.trim().match(/^(?:(\d+):)?(\d+):(\d+\.?\d*)\s+(.*)$/); if (m && /workerd/.test(m[4])) t += (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + +m[3]; } return t; }
await fetch(`http://localhost:${port}/loop?n=2000`).then(r => r.text());   // warm-up (JIT)
const c0 = cpu(); const r = await (await fetch(`http://localhost:${port}/loop?n=${n}`)).text(); const c1 = cpu();
console.log(`${r}; workerd cpu ${(c1 - c0).toFixed(2)} s for ${n} calls = ${((c1 - c0) / n * 1e6).toFixed(1)} us/call (incl. setup of 200 messages)`);
