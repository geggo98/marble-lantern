/**
 * Shared pieces of the integration tests against the real local service (no production file imports this).
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Testing strategy", "Integration suite", step 4: the clients use Node's
 * built-in `WebSocket` with an `Origin` header. The extra header `CF-Connecting-IP` is read by the Worker as the client address
 * (signal/src/index.ts); the Cloudflare edge overwrites it in production, the local service takes it as sent, so a test can give a
 * second client another IP pseudonym. Rationale: the TURN rule needs a holder with a different pseudonym (P3 spec, "TURN credentials").
 * Limits: this shapes the client side only; the service side stays untouched.
 */
import type { Clock } from '../../contract.ts';
import type { WebSocketLike } from '../ports.ts';
import { NOT_AVAILABLE, startLocalService, type LocalService } from './local-service.ts';

export const realClock: Clock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

/** Node's `WebSocket` with headers (a Node extension of the WHATWG constructor). `ip` becomes `CF-Connecting-IP`. */
export function nodeSockets(origin: string, ip?: string, opened?: (ws: WebSocketLike) => void): (url: string) => WebSocketLike {
  return (url) => {
    const headers: Record<string, string> = { Origin: origin };
    if (ip !== undefined) headers['CF-Connecting-IP'] = ip;
    const ws = new (WebSocket as unknown as new (u: string, o: { headers: Record<string, string> }) => WebSocketLike)(url, { headers });
    opened?.(ws);
    return ws;
  };
}

export async function until(what: string, check: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const t0 = Date.now();
  while (!(await check())) {
    if (Date.now() - t0 > ms) throw new Error(`timeout after ${ms} ms waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
export const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface ServiceFixtureOptions {
  relayMode?: 'turn' | 'ws' | 'both';
}
export interface ServiceFixture {
  /** Throws the skip through the vitest context when the service did not start. */
  get(skip: (note: string) => never): LocalService;
  start(): Promise<void>;
  stop(): Promise<void>;
  skippedBecause(): string | null;
}

/** One service for a group of tests. `start` never throws: a service that cannot start skips the tests with the reason. */
export function serviceFixture(opts: ServiceFixtureOptions = {}): ServiceFixture {
  let service: LocalService | null = null;
  let why: string | null = NOT_AVAILABLE;
  return {
    async start() {
      const r = await startLocalService(opts);
      if (r.kind === 'started') {
        service = r.service;
        why = null;
      } else why = r.message;
    },
    async stop() {
      await service?.stop();
      service = null;
    },
    skippedBecause: () => why,
    get(skip) {
      if (service === null) return skip(why ?? 'local signalling service did not start');
      return service;
    },
  };
}
