// Entry of a player container: two local forwarders and the Playwright server.
//
// Why forwarders: the browser must see the page at `http://127.0.0.1:8080` (a secure context, so WebCrypto and Web Locks exist, and the one origin that the
// signalling service allows) and reach the service at `ws://127.0.0.1:8787` (the consent gate accepts `ws:` only on loopback). Both addresses are
// local to the container; the forwarders carry them over the fault-injected network to the web container and to this player's proxy in toxiproxy.
//   127.0.0.1:8080  ->  $WEB_TARGET     (plain TCP)
//   127.0.0.1:8787  ->  $SIGNAL_TARGET  (WebSocket upgrade; adds `CF-Connecting-IP: $PLAYER_IP`, so that each player has its own IP pseudonym at the
//                                        service, as in production; the idea is that of web/e2e/online-ip-proxy.ts)
// Limits: test code. The forwarders rewrite only the head of the upgrade request; everything after it is piped byte for byte.
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, readdirSync } from 'node:fs';
import { chromium } from '/opt/fi/node_modules/playwright/index.mjs';

const { WEB_TARGET, SIGNAL_TARGET, PLAYER_IP, PLAYER_NAME } = process.env;
for (const [k, v] of Object.entries({ WEB_TARGET, SIGNAL_TARGET, PLAYER_IP, PLAYER_NAME })) if (!v) throw new Error(`${k} is not set`);
const target = (t) => ({ host: t.split(':')[0], port: Number(t.split(':')[1]) });
const open = new Set();
const track = (a, b) => {
  open.add(a);
  open.add(b);
  const drop = () => {
    a.destroy();
    b.destroy();
    open.delete(a);
    open.delete(b);
  };
  for (const s of [a, b]) {
    s.on('error', drop);
    s.on('close', drop);
  }
};

// plain TCP forwarder for the web container
const web = target(WEB_TARGET);
net
  .createServer((client) => {
    const up = net.connect(web.port, web.host);
    track(client, up);
    client.pipe(up);
    up.pipe(client);
  })
  .listen(8080, '127.0.0.1');

// WebSocket forwarder for the signalling service
const sig = target(SIGNAL_TARGET);
const server = http.createServer((_req, res) => {
  res.statusCode = 426; // only WebSocket connections are forwarded
  res.end();
});
server.on('upgrade', (req, client, head) => {
  const up = net.connect(sig.port, sig.host);
  track(client, up);
  up.on('connect', () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) if (req.rawHeaders[i].toLowerCase() !== 'cf-connecting-ip') lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    lines.push(`CF-Connecting-IP: ${PLAYER_IP}`);
    up.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length > 0) up.write(head);
    up.pipe(client);
    client.pipe(up);
  });
});
server.listen(8787, '127.0.0.1');

// The persistent browser of the games of three people (three-player.spec.ts): one Chromium with a profile in /profile, which survives `docker stop` and `docker start` of this container
// (the writable layer stays), so that a player that is killed and restarted still has its identity, its contacts and its stored games. The controller connects over the Chrome DevTools
// Protocol (port 9222); the browser itself listens on loopback only, and the forwarder below carries port 9222 to it. The Playwright server below stays as it was for the other specs.
const PROFILE = '/profile';
mkdirSync(PROFILE, { recursive: true });
for (const f of readdirSync(PROFILE, { withFileTypes: true }).filter((e) => /^Singleton/.test(e.name))) rmSync(`${PROFILE}/${f.name}`, { force: true }); // a lock of the killed process
net
  .createServer((client) => {
    const up = net.connect(9223, '127.0.0.1');
    track(client, up);
    client.pipe(up);
    up.pipe(client);
  })
  .listen(9222, '0.0.0.0');
const persistent = await chromium.launchPersistentContext(PROFILE, { headless: true, args: ['--remote-debugging-port=9223', '--remote-debugging-address=127.0.0.1'] });

// the Playwright server: the browser runs in this container, so its traffic leaves through this container's interface
const child = spawn(process.execPath, ['/opt/fi/node_modules/playwright/cli.js', 'run-server', '--port', '3000', '--host', '0.0.0.0'], { stdio: 'inherit' });
console.log(`player ${PLAYER_NAME}: forwarders on 127.0.0.1:8080 and :8787, Playwright server on :3000, persistent browser on :9222`);
const stop = (sig) => () => {
  for (const s of open) s.destroy();
  child.kill(sig);
  void persistent.close().catch(() => undefined);
};
process.on('SIGTERM', stop('SIGTERM'));
process.on('SIGINT', stop('SIGINT'));
child.on('exit', (code) => process.exit(code ?? 1));
