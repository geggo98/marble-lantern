// Reads a measurement build (vite.measure.config.ts or the normal build with --sourcemap --manifest) and prints, per JavaScript chunk, whether it is eager (entry chunk of an
// HTML or script entry, or reachable from one through static `imports` of .vite/manifest.json) or lazy, its raw and gzip -9 sizes, and how its output bytes divide over the source
// groups (from the source map: for each mapped segment, the output columns up to the next segment belong to that segment's source).
// Usage: node e2e/bundle/analyse.mjs <build directory> [--json]
// Limits: the split by source is an attribution of output columns, exact to the segment; gzip of a part is the chunk's gzip scaled by its share of mapped bytes (an estimate, marked as one).
import { gzipSync } from 'node:zlib';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const dir = process.argv[2];
if (!dir) throw new Error('usage: node analyse.mjs <build directory> [--json]');
const manifest = JSON.parse(readFileSync(`${dir}/.vite/manifest.json`, 'utf8'));
const eager = new Set();
const visit = (k) => {
  if (eager.has(k)) return;
  eager.add(k);
  for (const i of manifest[k].imports ?? []) visit(i);
};
for (const [k, v] of Object.entries(manifest)) if (v.isEntry) visit(k);
const eagerFiles = new Set([...eager].map((k) => manifest[k].file));

function group(source) {
  const s = source.replaceAll('\\', '/');
  const m = /\/node_modules\/(@[^/]+\/[^/]+|[^/]+)\//.exec(s);
  if (m) return `npm:${m[1]}`;
  for (const g of ['src/online/transport/', 'src/online/contacts/', 'src/online/crypto/', 'src/online/', 'signal/src/']) if (s.includes(g)) return g;
  return 'other';
}
function vlq(seg) {
  const out = [];
  let shift = 0;
  let val = 0;
  for (const c of seg) {
    const x = B64.indexOf(c);
    val += (x & 31) << shift;
    if (x & 32) shift += 5;
    else {
      out.push(val & 1 ? -(val >> 1) : val >> 1);
      val = 0;
      shift = 0;
    }
  }
  return out;
}
const perFile = {}; // source file -> { bytes: mapped output bytes, gz: estimated gzip bytes }
function attribute(code, map, gzip) {
  const lines = code.split('\n');
  const sizes = {};
  const mine = {};
  let sourceIndex = 0;
  map.mappings.split(';').forEach((line, ln) => {
    let col = 0;
    const segs = [];
    for (const seg of line.split(',')) {
      if (!seg) continue;
      const v = vlq(seg);
      col += v[0];
      if (v.length >= 4) {
        sourceIndex += v[1];
        segs.push([col, sourceIndex]);
      }
    }
    const text = lines[ln] ?? '';
    segs.forEach(([c, si], i) => {
      const end = i + 1 < segs.length ? segs[i + 1][0] : text.length;
      const g = group(map.sources[si]);
      const n = Buffer.byteLength(text.slice(c, Math.max(c, end)));
      sizes[g] = (sizes[g] ?? 0) + n;
      const src = map.sources[si].replaceAll('\\', '/');
      if (/src\/online\/|signal\/src\//.test(src)) mine[src.replace(/^(\.\.\/)+/, '')] = (mine[src.replace(/^(\.\.\/)+/, '')] ?? 0) + n;
    });
  });
  const total = Object.values(sizes).reduce((a, b) => a + b, 0) || 1;
  for (const [f, n] of Object.entries(mine)) {
    const e = (perFile[f] ??= { bytes: 0, gz: 0 });
    e.bytes += n;
    e.gz += (gzip * n) / total;
  }
  return sizes;
}

const rows = [];
for (const f of readdirSync(`${dir}/assets`).filter((x) => x.endsWith('.js'))) {
  const raw = readFileSync(`${dir}/assets/${f}`);
  const mapFile = `${dir}/assets/${f}.map`;
  const gz = gzipSync(raw, { level: 9 }).length;
  const parts = existsSync(mapFile) ? attribute(raw.toString('utf8'), JSON.parse(readFileSync(mapFile, 'utf8')), gz) : {};
  rows.push({ file: `assets/${f}`, eager: eagerFiles.has(`assets/${f}`), raw: raw.length, gzip: gz, parts });
}
const mapped = (r) => Object.values(r.parts).reduce((a, b) => a + b, 0);
const share = (r, names) => {
  const total = mapped(r);
  if (total === 0) return 0;
  const part = Object.entries(r.parts).filter(([g]) => names(g)).reduce((a, [, b]) => a + b, 0);
  return Math.round((r.gzip * part) / total);
};
const isCrypto = (g) => g === 'src/online/crypto/' || g.startsWith('npm:@noble/');
const isOnlineP2P4 = (g) => g === 'src/online/transport/' || g === 'src/online/contacts/' || g === 'src/online/' || g === 'signal/src/';
const online = rows.filter((r) => Object.keys(r.parts).some((g) => g.startsWith('src/online') || g.startsWith('npm:@noble/')));
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ rows: online, eagerFiles: [...eagerFiles] }, null, 1));
} else {
  for (const r of online.sort((a, b) => b.gzip - a.gzip)) {
    console.log(`${r.file}  ${r.eager ? 'EAGER' : 'lazy '}  raw ${r.raw}  gzip ${r.gzip}  est. gzip of crypto+noble ${share(r, isCrypto)}, of P2+P4 ${share(r, isOnlineP2P4)}`);
    for (const [g, n] of Object.entries(r.parts).sort((a, b) => b[1] - a[1])) console.log(`    ${String(n).padStart(8)}  ${g}`);
  }
  const lazy = online.filter((r) => !r.eager);
  const withP2P4 = lazy.filter((r) => Object.keys(r.parts).some(isOnlineP2P4));
  console.log(`\nlazy chunks with P2 or P4 source: ${withP2P4.length}; sum of their whole gzip sizes: ${withP2P4.reduce((a, r) => a + r.gzip, 0)} B`);
  console.log(`estimated gzip of the P2 and P4 sources alone (share of mapped bytes): ${withP2P4.reduce((a, r) => a + share(r, isOnlineP2P4), 0)} B`);
  console.log('\nlargest source files of P2 and P4 (mapped output bytes, estimated gzip bytes):');
  for (const [f, e] of Object.entries(perFile).filter(([f]) => !f.includes('src/online/crypto/')).sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 14)) console.log(`  ${String(e.bytes).padStart(7)}  ${String(Math.round(e.gz)).padStart(6)}  ${f}`);
  console.log(`eager chunks with any src/online or @noble source: ${online.filter((r) => r.eager).map((r) => r.file).join(', ') || 'none'}`);
  console.log(`eager chunks: ${[...eagerFiles].join(', ')}`);
}
