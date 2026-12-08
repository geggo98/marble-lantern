/**
 * Counters on every network entry point of a page, for the activation tests (spec criteria 47 to 49: "Network spies").
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Done looks like", block "Activation per page load and per tab": spies on `WebSocket`,
 * `RTCPeerConnection`, `fetch`, `XMLHttpRequest`, `EventSource`, `navigator.sendBeacon` and `navigator.locks.request`. The two factories of
 * `createOnline` are not reachable from the gate, so the gate tests see only the global constructors; the factory half of the criterion is
 * tested where a test calls `createOnline` itself.
 * Rationale: the claim "nothing leaves the page before the click" holds only if every way out is counted. A count of zero says nothing
 * unless the same spy counts the call after the click; every test that expects zero also expects a count above zero afterwards.
 * Limits: test helper, no production file imports it. A `WebSocket` stub returns the socket of the `sockets` factory that the test passes (a fake
 * service or the real service with an Origin header); without one it returns a socket that never opens.
 */
import { vi } from 'vitest';
import type { WebSocketLike } from '../ports.ts';
import { FakeBrowser } from './fake-tabs.ts';

export type SpyName = 'WebSocket' | 'RTCPeerConnection' | 'fetch' | 'XMLHttpRequest' | 'EventSource' | 'sendBeacon' | 'locks.request';

export interface NetworkSpies {
  counts: Record<SpyName, number>;
  /** The sum of every counter. */
  total(): number;
  /** Closes of sockets that the `WebSocket` stub handed out, by code, in order. */
  readonly sockets: WebSocketLike[];
  uninstall(): void;
}

class SilentSocket implements WebSocketLike {
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  closedWith: number | null = null;
  send(): void {}
  close(code?: number): void {
    this.closedWith = code ?? 1005;
  }
}

export function installNetworkSpies(opts: { sockets?: (url: string) => WebSocketLike } = {}): NetworkSpies {
  const counts: Record<SpyName, number> = { WebSocket: 0, RTCPeerConnection: 0, fetch: 0, XMLHttpRequest: 0, EventSource: 0, sendBeacon: 0, 'locks.request': 0 };
  const sockets: WebSocketLike[] = [];
  const bump = (n: SpyName): void => void (counts[n]++);
  vi.stubGlobal(
    'WebSocket',
    function (this: unknown, url: string) {
      bump('WebSocket');
      const s = opts.sockets ? opts.sockets(url) : new SilentSocket();
      sockets.push(s);
      return s;
    },
  );
  vi.stubGlobal('RTCPeerConnection', function () {
    bump('RTCPeerConnection');
    throw new Error('no peer connection in a test of the gate');
  });
  vi.stubGlobal('fetch', () => {
    bump('fetch');
    return Promise.reject(new Error('no fetch in a test of the gate'));
  });
  vi.stubGlobal('XMLHttpRequest', function () {
    bump('XMLHttpRequest');
    throw new Error('no XMLHttpRequest in a test of the gate');
  });
  vi.stubGlobal('EventSource', function () {
    bump('EventSource');
    throw new Error('no EventSource in a test of the gate');
  });
  // one browser profile for the page: the lock manager and the channels that the tab layer of createOnline reaches through the globals
  const browser = new FakeBrowser();
  const env = browser.tab();
  vi.stubGlobal('BroadcastChannel', function (name: string) {
    return env.channel(name);
  });
  const realNavigator = globalThis.navigator;
  vi.stubGlobal(
    'navigator',
    Object.create(realNavigator, {
      sendBeacon: { value: () => (bump('sendBeacon'), false) },
      locks: { value: { request: (...a: Parameters<FakeBrowser['locks']['request']>) => (bump('locks.request'), browser.locks.request(...a)) } },
    }),
  );
  return {
    counts,
    total: () => Object.values(counts).reduce((a, b) => a + b, 0),
    sockets,
    uninstall: () => void vi.unstubAllGlobals(),
  };
}
