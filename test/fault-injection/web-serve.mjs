// Static server for the web container: the production build at `/` and the harness page at `/fi/`. No dependencies, no caching, no directory listings.
// Test code: it serves two read-only directories and nothing else.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

const ROOTS = [
  ['/fi/', '/srv/fi'],
  ['/', '/srv/app'],
];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm',
  '.gz': 'application/gzip', '.bin': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8',
};

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = decodeURIComponent(url.pathname);
    const [prefix, dir] = ROOTS.find(([p]) => path.startsWith(p)) ?? ROOTS[1];
    let file = normalize(join(dir, path.slice(prefix.length)));
    if (file !== dir && !file.startsWith(dir + sep)) throw Object.assign(new Error('outside'), { code: 'ENOENT' });
    if ((await stat(file).catch(() => null))?.isDirectory()) file = join(file, 'index.html');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch (e) {
    res.writeHead(e?.code === 'ENOENT' ? 404 : 500, { 'content-type': 'text/plain' });
    res.end(e?.code === 'ENOENT' ? 'not found' : 'error');
  }
}).listen(8080, '0.0.0.0', () => console.log('web-serve: listening on 8080'));
