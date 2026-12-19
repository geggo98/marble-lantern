// Reads a measurement build (vite.measure.config.ts or the normal build with --sourcemap --manifest) and prints, per JavaScript chunk, whether it is eager (entry chunk of an
// HTML or script entry, or reachable from one through static `imports` of .vite/manifest.json) or lazy, its raw and gzip -9 sizes, and how its output bytes divide over the source
// groups (from the source map: for each mapped segment, the output columns up to the next segment belong to that segment's source).
// Usage: node e2e/bundle/analyse.mjs <build directory> [--json | --tiers | --offline]
// --tiers (UI spec docs/plans/2026-12-15-online-ui.spec.md, "Code splitting, network and build", "Where the build checks the tiers"): checks the three tiers and exits 1 on a failure.
//   The first failure: the static import closure (dynamic imports excluded) of the chunk whose entry module is `local-entry.ts` holds bytes of a source of the network tier.
//   The second: an eager chunk holds bytes of any source under web/src/online/ (the shell's own modules lie in web/src/online-shell/, outside it, so the check needs no list of exceptions).
//   It prints the sizes of the budgets (rule 5) and never fails for them: "if a budget is exceeded, the builder records the number and the owner decides".
// --offline (UI spec, criterion 11 and "Code splitting, network and build", rule 5; review of UI slice 4): reads a plain build WITHOUT a signal URL (`vite build --sourcemap --manifest`) and exits 1 when any chunk holds a byte of a source
//   under web/src/online/ or web/src/online-shell/, or of the app's game host (web/src/app/online-host.ts, which only a network build lends). The text markers of check 6 of scripts/web/build.zsh cannot see a source that holds no text (a frozen empty record, a function that returns a constant).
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
const normSource = (s) => s.replaceAll('\\', '/').replace(/^(\.\.\/)+/, '');
function attribute(code, map, gzip) {
  const bySrc = {};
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
      bySrc[normSource(src)] = (bySrc[normSource(src)] ?? 0) + n;
      if (/src\/online\/|signal\/src\//.test(src)) mine[src.replace(/^(\.\.\/)+/, '')] = (mine[src.replace(/^(\.\.\/)+/, '')] ?? 0) + n;
    });
  });
  const total = Object.values(sizes).reduce((a, b) => a + b, 0) || 1;
  for (const [f, n] of Object.entries(mine)) {
    const e = (perFile[f] ??= { bytes: 0, gz: 0 });
    e.bytes += n;
    e.gz += (gzip * n) / total;
  }
  attribute.last = bySrc;
  return sizes;
}

const rows = [];
for (const f of readdirSync(`${dir}/assets`).filter((x) => x.endsWith('.js'))) {
  const raw = readFileSync(`${dir}/assets/${f}`);
  const mapFile = `${dir}/assets/${f}.map`;
  const gz = gzipSync(raw, { level: 9 }).length;
  const parts = existsSync(mapFile) ? attribute(raw.toString('utf8'), JSON.parse(readFileSync(mapFile, 'utf8')), gz) : {};
  rows.push({ file: `assets/${f}`, eager: eagerFiles.has(`assets/${f}`), raw: raw.length, gzip: gz, parts, sources: existsSync(mapFile) ? attribute.last : {} });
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
if (process.argv.includes('--offline')) {
  process.exit(offline());
} else if (process.argv.includes('--tiers')) {
  process.exit(tiers());
} else if (process.argv.includes('--json')) {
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

/** The check of the tiers; returns the exit code. */
function tiers() {
  // the sources of the network tier (spec tier table): transport with the protocol, the pairing runner with its machine, QR and invite, the game except levels.ts and address.ts, the network entry
  const NETWORK = /src\/online\/(transport\/|contacts\/(pairing-runner|pairing-machine|qr|invite)\.ts|game\/(?!levels\.ts|address\.ts)|ui\/network-entry\.ts)|signal\/src\/protocol\.ts/;
  const byFile = Object.fromEntries(rows.map((r) => [r.file, r]));
  const problems = [];
  const key = Object.keys(manifest).find((k) => /(^|\/)online\/ui\/local-entry\.ts$/.test(manifest[k].src ?? k));
  if (!key) problems.push('no chunk has local-entry.ts as its entry module (the build does not hold the local tier)');
  const closure = new Set();
  const walk = (k) => {
    if (closure.has(k) || !manifest[k]) return;
    closure.add(k);
    for (const i of manifest[k].imports ?? []) walk(i);
  };
  if (key) walk(key);
  const closureFiles = [...closure].map((k) => manifest[k].file);
  for (const f of closureFiles) {
    const r = byFile[f];
    if (!r) continue;
    const hit = Object.entries(r.sources ?? {}).filter(([src, n]) => n > 0 && NETWORK.test(src)).map(([src]) => src);
    if (hit.length) problems.push(`the local tier's chunk ${f} holds network-tier source: ${hit.join(', ')}`);
  }
  for (const r of rows.filter((x) => x.eager)) {
    const hit = Object.entries(r.sources ?? {}).filter(([src, n]) => n > 0 && /src\/online\//.test(src)).map(([src]) => src);
    if (hit.length) problems.push(`the eager chunk ${r.file} holds source of web/src/online/: ${hit.join(', ')}`);
    // criterion 72: no byte of the crypto library in an eager chunk
    const noble = Object.entries(r.sources ?? {}).filter(([src, n]) => n > 0 && /node_modules\/@noble\//.test(src)).map(([src]) => src);
    if (noble.length) problems.push(`the eager chunk ${r.file} holds the crypto library: ${noble.slice(0, 3).join(', ')}`);
  }
  // control: the scan must see the network tier somewhere, outside the local tier's closure, or it reads the wrong files
  const networkSeen = rows.filter((r) => !closureFiles.includes(r.file) && Object.keys(r.sources ?? {}).some((src) => NETWORK.test(src)));
  if (networkSeen.length === 0) problems.push('control failed: no chunk outside the local tier holds a source of the network tier (does the build hold the network entry? are source maps on?)');
  const sourcesSeen = rows.reduce((a, r) => a + Object.keys(r.sources ?? {}).length, 0);
  if (sourcesSeen === 0) problems.push('control failed: the source maps attribute nothing');
  // sizes (rule 5): the budgets are proposals; the numbers are recorded, not enforced
  const gzOf = (re) => Object.entries(perFile).filter(([f]) => re.test(f)).reduce((a, [, e]) => a + e.gz, 0);
  const eager = rows.filter((r) => r.eager);
  console.log(`tiers: local-tier closure ${closureFiles.join(', ') || 'none'}`);
  console.log(`tiers: network-tier chunks ${networkSeen.map((r) => r.file).join(', ') || 'none'}`);
  console.log(`tiers: eager chunks ${eager.map((r) => `${r.file} (gzip ${r.gzip} B)`).join(', ')}`);
  // the shell of the online mode inside the eager chunks (rule 5: at most 2 KB gzip): its mapped bytes, and their share of the chunk's gzip size (an estimate)
  let shellBytes = 0;
  let shellGz = 0;
  for (const r of eager) {
    const mappedAll = Object.values(r.sources ?? {}).reduce((a, b) => a + b, 0) || 1;
    const n = Object.entries(r.sources ?? {}).filter(([src]) => /src\/online-shell\//.test(src)).reduce((a, [, b]) => a + b, 0);
    shellBytes += n;
    shellGz += (r.gzip * n) / mappedAll;
  }
  console.log(`budget: the shell of the online mode in the eager chunks (src/online-shell/): ${shellBytes} B of output, estimated gzip ${Math.round(shellGz)} B (proposal: at most 2048 B)`);
  if (shellBytes === 0) problems.push('control failed: the eager chunks hold no byte of src/online-shell/ (the entry does not import the app shell)');
  console.log(`budget: estimated gzip of the online screens (src/online/ui/, the catalogs src/online/i18n/ and the page of the notice): ${Math.round(gzOf(/src\/online\/(ui|i18n)\//) + gzOf(/privacy-page|docs\/online-privacy-page/))} B (proposal: at most 40960 B beyond the 30 KB of P2 and P4)`);
  console.log(`budget: estimated gzip of all of src/online/ in lazy chunks: ${Math.round(gzOf(/src\/online\//))} B`);
  for (const p of problems) console.error(`tiers: FAIL ${p}`);
  if (problems.length === 0) console.log('tiers: ok (no eager chunk holds a source of web/src/online/; no chunk of the local tier holds a source of the network tier)');
  return problems.length ? 1 : 0;
}

/** The check of an offline build; returns the exit code. */
function offline() {
  const problems = [];
  for (const r of rows) {
    const hit = Object.entries(r.sources ?? {}).filter(([src, n]) => n > 0 && /(^|\/)src\/(online\/|online-shell\/|app\/online-host\.ts)/.test(src)).map(([src, n]) => `${src} (${n} B)`);
    if (hit.length) problems.push(`the offline build's chunk ${r.file} holds source of the online mode: ${hit.join(', ')}`);
  }
  // control: the scan must see the app's own sources, or it reads the wrong files or source maps are off
  const seen = rows.reduce((a, r) => a + Object.entries(r.sources ?? {}).filter(([src, n]) => n > 0 && /(^|\/)src\/app\//.test(src)).length, 0);
  if (seen === 0) problems.push('control failed: no chunk holds a byte of src/app/ (are source maps on?)');
  for (const p of problems) console.error(`offline: FAIL ${p}`);
  if (problems.length === 0) console.log(`offline: ok (${rows.length} chunks, ${seen} app sources seen, none from src/online/, src/online-shell/ or the game host)`);
  return problems.length ? 1 : 0;
}
