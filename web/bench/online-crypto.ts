// CPU and wall time of one session handshake per side in Node.js (spec 2026-12-06-online-crypto, "Budgets", task 47).
//
//   node bench/online-crypto.ts [--runs 50] [--sign 0]
//
// Runs the production API of web/src/online/crypto (hedged signatures, fresh randomness) `runs` times and prints, for each
// side, the median, the minimum and the maximum of the wall time and of the CPU time (process.cpuUsage, user + system), plus
// the one-minute load average before and after, because the machine's load changes the numbers (the project measured throttling).
// `--sign N` additionally prints N signing times (compSign), to see the long tail of ML-DSA-87 rejection sampling.
// Not a CI gate: the budget (median <= 30 ms per side) informs a decision (spec "Budgets", "How it is checked").
//
// Origin: spec "Budgets" row "CPU per handshake side" and task 47; ADR 0006 "Cost" (21.6 ms per side, measured once).
// Limits: Node.js on this machine, not a phone. The CPU time of WebCrypto's thread pool is included by cpuUsage, so it can exceed the wall time.
import { loadavg } from 'node:os';
import { parseArgs } from 'node:util';
import { generateIdentity, InitiatorHandshake, ResponderHandshake, dtlsFingerprintSet } from '../src/online/crypto/index.ts';
import { compSign } from '../src/online/crypto/compsig.ts';

const { values } = parseArgs({ options: { runs: { type: 'string', default: '50' }, sign: { type: 'string', default: '0' } }, strict: true });
const runs = Number(values.runs);
const signRuns = Number(values.sign);
if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a positive integer');

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const fmt = (a: number[]) => `median ${median(a).toFixed(1)} ms, min ${Math.min(...a).toFixed(1)}, max ${Math.max(...a).toFixed(1)}`;
const cpuMs = (c: NodeJS.CpuUsage) => (c.user + c.system) / 1000;

async function timed<T>(f: () => Promise<T>, wall: number[], cpu: number[]): Promise<T> {
  const c0 = process.cpuUsage();
  const t0 = performance.now();
  const r = await f();
  wall.push(performance.now() - t0);
  cpu.push(cpuMs(process.cpuUsage(c0)));
  return r;
}

const sdp = (b: number) => `a=fingerprint:sha-256 ${Array.from({ length: 32 }, (_, i) => ((i + b) & 255).toString(16).padStart(2, '0')).join(':')}`;
const [idI, idR] = await Promise.all([generateIdentity(), generateIdentity()]);
const base = { sessionId: new Uint8Array(16).fill(1), pairSecret: new Uint8Array(32).fill(2), dtlsI: dtlsFingerprintSet(sdp(1)), dtlsR: dtlsFingerprintSet(sdp(2)) };
console.error(`load average (1 min) before: ${loadavg()[0]!.toFixed(2)}`);

const iWall: number[] = [], iCpu: number[] = [], rWall: number[] = [], rCpu: number[] = [];
for (let n = -3; n < runs; n++) { // three warm-up rounds that are not recorded
  const w = n < 0 ? [] : undefined;
  const sink = (a: number[]) => (w ? [] : a);
  const openedAt = 1_000_000;
  const pi = { ...base, self: idI, peerBundle: idR.bundle, openedAt };
  const pr = { ...base, self: idR, peerBundle: idI.bundle, openedAt };
  const resp = ResponderHandshake.create(pr);
  const { hs, helloI } = await timed(() => InitiatorHandshake.start(pi), sink(iWall), sink(iCpu));
  const r = await timed(() => resp.onHelloI(helloI, openedAt + 10), sink(rWall), sink(rCpu));
  const f = await timed(() => hs.onHelloR(r.helloR, openedAt + 20), sink(iWall), sink(iCpu));
  await timed(() => resp.onFinishI(f.finishI, openedAt + 30), sink(rWall), sink(rCpu));
  if (n < 0) { iWall.length = iCpu.length = rWall.length = rCpu.length = 0; }
}
// the arrays hold two samples per handshake and side; fold them into one sample per handshake
const fold = (a: number[]) => Array.from({ length: runs }, (_, i) => a[2 * i]! + a[2 * i + 1]!);
console.log(`handshakes: ${runs} (Node.js ${process.version}), one sample = all work of one side of one handshake`);
console.log(`initiator wall: ${fmt(fold(iWall))}`);
console.log(`initiator cpu : ${fmt(fold(iCpu))}`);
console.log(`responder wall: ${fmt(fold(rWall))}`);
console.log(`responder cpu : ${fmt(fold(rCpu))}`);
if (signRuns > 0) {
  const s: number[] = [];
  for (let i = 0; i < signRuns; i++) { const t0 = performance.now(); compSign(idI.sk, new Uint8Array(64).fill(i & 255), new Uint8Array(8)); s.push(performance.now() - t0); }
  console.log(`compSign x${signRuns}: ${fmt(s)}`);
}
console.error(`load average (1 min) after: ${loadavg()[0]!.toFixed(2)}`);
