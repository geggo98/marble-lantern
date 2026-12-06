// Pure compute cost of one "subscribe" message (200 tokens) per implementation, in node 24 (V8, as in workerd).
// Each call uses a fresh connection id (so the bucket never limits) and the connection is disconnected after the call,
// like a short-lived socket; time per call by process.hrtime.bigint(), 20000 calls after 5000 warm-up calls.
import { pathToFileURL } from "node:url";
const hex = (n) => [...Array(n)].map(() => "0123456789abcdef"[Math.random() * 16 | 0]).join("");
const pool = Array.from({ length: 2000 }, () => hex(32));
const msgs = Array.from({ length: 500 }, () => JSON.stringify({ t: "sub", tokens: [...new Set(Array.from({ length: 200 }, () => pool[Math.random() * pool.length | 0]))] }));
async function bench(name, core) {
  let c = 0;
  const one = (i) => { const id = "c" + c++; const r = core.handle(id, msgs[i % msgs.length], 1000); core.disconnect(id); return r; };
  for (let i = 0; i < 5000; i++) one(i);
  const n = 20000, t = new Float64Array(n);
  for (let i = 0; i < n; i++) { const a = process.hrtime.bigint(); one(i); t[i] = Number(process.hrtime.bigint() - a) / 1000; }
  t.sort();
  console.log(`${name.padEnd(12)} median ${t[n >> 1].toFixed(1)} us, p99 ${t[Math.floor(n * 0.99)].toFixed(1)} us, max ${t[n - 1].toFixed(0)} us (handle+disconnect, 200 tokens)`);
}
await bench("baseline-js", await import("./src/baseline.js"));
await bench("java-js", await import("./gen/signal-java.js"));
await import(pathToFileURL(new URL("./gen/signal-java.wasm-runtime.js", import.meta.url).pathname).href);
const t0 = performance.now();
const w = await globalThis.TeaVM.wasmGC.load(new URL("./gen/signal-java.wasm", import.meta.url).pathname);
console.log("wasm-gc instantiate in node: " + (performance.now() - t0).toFixed(1) + " ms");
await bench("java-wasmgc", w.exports);
