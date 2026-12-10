/**
 * Criterion 69 and the byte-budget close against the REAL local service started with `RELAY_MODE:ws`: two installations in relay-only mode open a
 * session on the path `ws` (no peer connection), 20 app messages travel each way in order, the first billed frame of each connection leaves no earlier
 * than `wait` after its `hello` (owner decisions D10 and D12), and a game that fills the room ends with `relay-limit` on the client before the service
 * closes the connection with 4005.
 *
 * Expected values: the P3 spec ("Connect delay", rule C5; "Relay mode and the WebSocket relay": room of 4,000,000 bytes, close 4005) and the transport
 * spec ("WebSocket relay"). The second installation uses another `CF-Connecting-IP`, because the service wants two holders behind different IP pseudonyms.
 * Budget of time: the byte-budget test needs about 2 to 4 minutes, because every `app` frame takes a token of the pacing bucket (1 a second).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WebSocketLike } from './ports.ts';
import { createOnline, type OnlineCore } from './index.ts';
import type { PeerSession } from './session.ts';
import { FakeBrowser } from './testing/fake-tabs.ts';
import { DEFAULT_SETTINGS, FakeStore } from './testing/fake-store.ts';
import { nodeSockets, pause, realClock, serviceFixture, until } from './testing/integration.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from './testing/node.ts';
import { b64 } from './testing/helpers.ts';

const svc = serviceFixture({ relayMode: 'ws' });
beforeAll(async () => {
  await svc.start();
}, 90_000);
afterAll(async () => {
  for (const o of installs) o.shutdown();
  await svc.stop();
});

const idA = b64(IDENTITY_A.fp);
const idB = b64(IDENTITY_B.fp);
const installs: OnlineCore[] = [];
/** Frames that each client sent and the hello it got, with the real time. */
interface Wire { helloAt: number | null; wait: number | null; firstBilledAt: number | null; sockets: number }

async function install(s: { url: string; origin: string }, me: typeof IDENTITY_A, peer: typeof IDENTITY_B, ip: string, wire: Wire): Promise<OnlineCore> {
  const store = new FakeStore(me);
  store.contactList = [contactOf(peer)];
  store.settingsValue = { ...DEFAULT_SETTINGS, hideIp: true };
  const record = (ws: WebSocketLike): void => {
    wire.sockets++;
    const send = ws.send.bind(ws);
    ws.send = (data: string): void => {
      if (data !== '{"t":"ping"}' && wire.firstBilledAt === null) wire.firstBilledAt = Date.now();
      send(data);
    };
    // the hello is the first message of the socket: note its time and `wait`; this listener runs before the handler of the client
    let first = true;
    (ws as unknown as EventTarget).addEventListener('message', (ev) => {
      const data = (ev as MessageEvent).data as unknown;
      if (first && typeof data === 'string') {
        first = false;
        wire.helloAt = Date.now();
        wire.wait = (JSON.parse(data) as { wait: number }).wait;
      }
    });
  };
  const peers = (): never => {
    throw new Error('a peer connection was constructed: relay only over the WebSocket relay builds none');
  };
  return createOnline({ store, signalUrl: s.url, sockets: nodeSockets(s.origin, ip, record), peers, clock: realClock, tabs: new FakeBrowser().tab() });
}

async function pair(skip: (n: string) => never) {
  const s = svc.get(skip);
  const wa: Wire = { helloAt: null, wait: null, firstBilledAt: null, sockets: 0 };
  const wb: Wire = { helloAt: null, wait: null, firstBilledAt: null, sockets: 0 };
  const a = await install(s, IDENTITY_A, IDENTITY_B, '198.51.100.11', wa);
  const b = await install(s, IDENTITY_B, IDENTITY_A, '203.0.113.12', wb);
  installs.push(a, b);
  await until('both online', () => a.state().contacts[idB] === 'online' && b.state().contacts[idA] === 'online', 60_000);
  const sid = new Uint8Array(16).fill(0x44);
  const incoming: PeerSession[] = [];
  b.onIncomingSession((x) => incoming.push(x));
  b.expectOffer(idA, sid, Date.now());
  const sa = await a.connect(idB, sid);
  await until('incoming', () => incoming.length === 1, 30_000);
  const sb = incoming[0]!;
  await until('both open', () => sa.state().kind === 'open' && sb.state().kind === 'open', 60_000);
  return { a, b, sa, sb, wa, wb };
}

describe('a session on the WebSocket relay against the local service (criterion 69)', () => {
  it('two clients in relay-only mode open a session on the path ws and exchange 20 messages each way in order', async (ctx) => {
    const { sa, sb } = await pair(ctx.skip);
    expect(sa.state()).toEqual({ kind: 'open', path: 'ws' });
    expect(sb.state()).toEqual({ kind: 'open', path: 'ws' });
    const ga: string[] = [], gb: string[] = [];
    sa.onMessage((m) => ga.push(new TextDecoder().decode(m)));
    sb.onMessage((m) => gb.push(new TextDecoder().decode(m)));
    for (let i = 0; i < 20; i++) {
      await sa.send(new TextEncoder().encode(`a${i}`));
      await sb.send(new TextEncoder().encode(`b${i}`));
    }
    await until('all arrived', () => ga.length === 20 && gb.length === 20, 60_000);
    expect(gb).toEqual(Array.from({ length: 20 }, (_, i) => `a${i}`));
    expect(ga).toEqual(Array.from({ length: 20 }, (_, i) => `b${i}`));
    await sa.close('normal');
    await until('closed', () => sb.state().kind === 'closed', 30_000);
    expect(sb.state()).toEqual({ kind: 'closed', reason: 'normal' });
  }, 180_000);

  it('the first billed frame of each connection leaves no earlier than wait after its hello', async (ctx) => {
    const { wa, wb } = await pair(ctx.skip);
    for (const w of [wa, wb]) {
      expect(w.helloAt).not.toBeNull();
      expect(w.wait).toBeGreaterThanOrEqual(3_000);
      expect(w.firstBilledAt! - w.helloAt!).toBeGreaterThanOrEqual(w.wait! - 5); // the clocks of the test and of the client are the same system clock
    }
    await pause(200);
  }, 180_000);
});

describe('the byte budget of a room (D12)', () => {
  it('a game that fills the room of 4,000,000 bytes ends with relay-limit on the client, and the service closes no connection with 4005', async (ctx) => {
    const { a, b, sa, sb } = await pair(ctx.skip);
    const body = new Uint8Array(16_365).fill(0x5a);
    let ended: 'relay-limit' | null = null;
    const pump = async (s: PeerSession): Promise<void> => {
      for (let i = 0; i < 400 && ended === null; i++) {
        try {
          await s.send(body);
        } catch {
          ended = 'relay-limit';
        }
      }
    };
    await Promise.race([Promise.all([pump(sa), pump(sb)]), until('a session ended', () => ended !== null || sa.state().kind === 'failed' || sb.state().kind === 'failed', 290_000)]);
    const failed = [sa, sb].map((s) => s.state()).filter((s) => s.kind === 'failed');
    expect(failed.length).toBeGreaterThanOrEqual(1);
    expect(failed[0]).toEqual({ kind: 'failed', cause: 'relay-limit' });
    // the service never reached its own limit: no connection ended with 4005
    for (const o of [a, b]) expect(o.state().connection.kind, 'no 4005: the client ended its session first').not.toBe('ended');
  }, 330_000);
});
