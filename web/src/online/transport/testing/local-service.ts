/**
 * Starts the real signalling service of `signal/` as `wrangler dev --local` for the integration and browser tests.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Testing strategy", "Integration suite", steps 1 to 5.
 * Rationale: only the local service shows that the client and the Worker agree. The committed `signal/wrangler.jsonc` refuses every
 * upgrade (empty ALLOWED_ORIGINS, owner decision D3), so this file passes the origin, a random pepper and an empty STUN list as
 * `--var`; no file with a secret is written. The process runs in its own process group and the whole group is stopped.
 * Limits: workerd, not the Cloudflare edge. The local rate limits are real (RL_CONNECT 20 and RL_MAILBOX 10 per 60 s per address,
 * 8 connections per address), so a caller starts a fresh service for each group of tests that needs a full budget. Test helper:
 * no production file imports it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SIGNAL_DIR = join(HERE, '..', '..', '..', '..', '..', 'signal');
export const WRANGLER = join(SIGNAL_DIR, 'node_modules', '.bin', 'wrangler');
export const TEST_ORIGIN = 'http://127.0.0.1:5173';
export const NOT_AVAILABLE = 'local signalling service not available: run `devenv shell -- npm ci --ignore-scripts` in signal/';

export interface LocalService {
  /** `ws://127.0.0.1:<port>/v2/ws` */
  readonly url: string;
  readonly port: number;
  readonly origin: string;
  /** Stops the process group and removes the temporary directory. Safe to call twice. */
  stop(): Promise<void>;
}
export type StartResult = { kind: 'started'; service: LocalService } | { kind: 'skipped'; message: string };

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** True when something listens on the port (so a fixed port that another run holds is noticed, not shared). */
export function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(true));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(false)));
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface StartOptions {
  /** Fixed port, for the browser suite, whose configuration is evaluated in more than one process. Default: a free port. */
  port?: number;
  /** Default `TEST_ORIGIN`. */
  origin?: string;
  /** Milliseconds to wait for the service; the spec says 60 s. */
  timeoutMs?: number;
  /** The relay mode of the service (`--var RELAY_MODE:<mode>`, spec "Integration suite", step 2); default: the committed `ws` (ADR 0008). */
  relayMode?: 'turn' | 'ws' | 'both';
}

export async function startLocalService(opts: StartOptions = {}): Promise<StartResult> {
  if (!existsSync(WRANGLER)) return { kind: 'skipped', message: NOT_AVAILABLE };
  const port = opts.port ?? (await freePort());
  if (opts.port !== undefined && (await portInUse(port))) return { kind: 'skipped', message: `local signalling service did not start: port ${port} is in use` };
  const origin = opts.origin ?? TEST_ORIGIN;
  const persist = mkdtempSync(join(tmpdir(), 'ml-signal-'));
  const tail: string[] = [];
  const keep = (chunk: Buffer): void => {
    for (const line of chunk.toString('utf8').split('\n')) if (line.trim() !== '') tail.push(line);
    while (tail.length > 20) tail.shift();
  };
  const child: ChildProcess = spawn(
    WRANGLER,
    ['dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', persist,
      '--var', `ALLOWED_ORIGINS:${origin}`, '--var', `RL_PEPPER:${randomBytes(32).toString('hex')}`, '--var', 'STUN_URLS:',
      ...(opts.relayMode === undefined ? [] : ['--var', `RELAY_MODE:${opts.relayMode}`])],
    { cwd: SIGNAL_DIR, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1' } },
  );
  let exited = false;
  child.on('exit', () => {
    exited = true;
  });
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);

  let stopped: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    stopped ??= (async () => {
      const kill = (sig: NodeJS.Signals): void => {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, sig); // the group: wrangler and workerd
        } catch {
          // already gone
        }
      };
      if (!exited) {
        kill('SIGTERM');
        for (let i = 0; i < 50 && !exited; i++) await sleep(100);
        if (!exited) kill('SIGKILL');
      }
      rmSync(persist, { recursive: true, force: true });
    })();
    return stopped;
  };

  // `GET /v2/ws` without an upgrade answers 426 once the Worker runs
  const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
  while (Date.now() < deadline && !exited) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/v2/ws`, { signal: AbortSignal.timeout(2000) });
      if (r.status === 426) return { kind: 'started', service: { url: `ws://127.0.0.1:${port}/v2/ws`, port, origin, stop } };
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  await stop();
  return { kind: 'skipped', message: `local signalling service did not start; last lines of its output:\n${tail.join('\n')}` };
}
