/**
 * Stops and starts the containers of the players, through the Docker Engine API on the socket that compose.yaml mounts into the controller only.
 *
 * Origin: the scenario "a player is killed and restarted" of three-player.spec.ts (the request that extended this suite, 2026-12-15): the controller runs in a container
 * and has no Docker command, so it speaks the Engine API over the socket (`POST /containers/{name}/stop`, `/start`, `/restart`).
 * Rationale: the socket gives whoever holds it control of the Docker engine. The allow-list below limits this module to the containers `player-X` and `netem-X` of this
 * compose project and to three actions; nothing else in the controller touches the socket.
 * Limits: a stopped `player-X` takes its network namespace with it, and `netem-X` (which shares it) keeps a stale one, so `restartPlayer` restarts `netem-X` after the player.
 */
import http from 'node:http';

const SOCKET = process.env.FI_DOCKER_SOCKET ?? '/var/run/docker.sock';
const PROJECT = process.env.FI_COMPOSE_PROJECT ?? 'stern-halma-fault-injection';
const SERVICES = new Set(['a', 'b', 'c'].flatMap((x) => [`player-${x}`, `netem-${x}`]));

const call = (method: 'GET' | 'POST', path: string): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const req = http.request({ socketPath: SOCKET, method, path, timeout: 60_000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('timeout', () => req.destroy(new Error(`docker ${method} ${path}: no answer within 60 s`)));
    req.on('error', reject);
    req.end();
  });

function nameOf(service: string): string {
  if (!SERVICES.has(service)) throw new Error(`docker: '${service}' is not a player container (allowed: ${[...SERVICES].join(', ')})`);
  return `${PROJECT}-${service}-1`;
}

async function act(service: string, action: 'stop' | 'start' | 'restart', query = ''): Promise<void> {
  const r = await call('POST', `/containers/${nameOf(service)}/${action}${query}`);
  // 204: done; 304: it was already in that state
  if (r.status !== 204 && r.status !== 304) throw new Error(`docker ${action} ${service}: HTTP ${r.status} ${r.body.slice(0, 200)}`);
}

/** `running`, `exited`, `restarting`, ... as Docker reports it. */
export async function stateOf(service: string): Promise<string> {
  const r = await call('GET', `/containers/${nameOf(service)}/json`);
  if (r.status !== 200) throw new Error(`docker inspect ${service}: HTTP ${r.status} ${r.body.slice(0, 200)}`);
  return (JSON.parse(r.body) as { State: { Status: string } }).State.Status;
}

/** `docker stop` of the player's container, with `graceSeconds` between SIGTERM and SIGKILL, and then of its netem sidecar. */
export async function stopPlayer(id: string, graceSeconds = 1): Promise<void> {
  await act(`netem-${id}`, 'stop', '?t=1');
  await act(`player-${id}`, 'stop', `?t=${graceSeconds}`);
}

/** `docker start` of the player's container, then a restart of its netem sidecar, which joins the new network namespace. */
export async function startPlayer(id: string): Promise<void> {
  await act(`player-${id}`, 'start');
  await act(`netem-${id}`, 'restart', '?t=1');
}
