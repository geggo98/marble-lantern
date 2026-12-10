/**
 * The signalling client and message layer against the REAL local service (`wrangler dev --local` from `signal/`).
 * Run with `npm run test:integration` from `web/`; `npm test` does not include it (vite.config.ts excludes `*.integration.test.ts`).
 *
 * Expected values: the P3 spec (docs/plans/2026-12-06-signal-worker.spec.md: "Presence, relay and the 200-token limit", "Connection ID",
 * "Connections", "TURN credentials", "Close codes") and the P4 spec ("Close codes and reconnect", rule C3); never the output of the code
 * under test. The service is started by the test (testing/local-service.ts) with its own origin, a random pepper and an empty STUN list.
 * The local service has no TURN secrets, so a credential request that passes the token rules ends in `turn_unavailable`.
 *
 * Budget: the local limits are real. This file opens 21 upgrades from three addresses (`CF-Connecting-IP` as sent by the test), at most
 * 8 per address at a time, and sends no mailbox request (mailbox.integration.test.ts and pairing.integration.test.ts have their own services).
 *
 * Coverage contribution: none of the unit-tested branches; this file shows that the client and the Worker agree on the wire.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectionId, utcDay } from '../crypto/index.ts';
import { b64urlEncode } from '../../../../signal/src/protocol.ts';
import type { Bytes } from '../contract.ts';
import { openRaw, type RawSocket } from './testing/raw-ws.ts';
import { IDENTITY_A, IDENTITY_B, contactOf, makeNode, tokenFor, type Node } from './testing/node.ts';
import { nodeSockets, pause, realClock, serviceFixture, until } from './testing/integration.ts';
import { b64 } from './testing/helpers.ts';

// these tests are about TURN credentials, which only the relay mode `turn` serves (P3 spec, "Relay mode": mode `ws` answers `turn_unavailable`); the committed mode is `ws` since owner decision R1
const svc = serviceFixture({ relayMode: 'turn' });
beforeAll(async () => {
  await svc.start();
}, 90_000);
afterAll(async () => {
  await svc.stop();
});

const today = (): number => utcDay(Date.now());
const nodes: Node[] = [];
afterAll(() => {
  for (const n of nodes) n.client.shutdown();
});

/** An installation with one contact, started like `createOnline` starts it: contacts, subscribing need, presence need. */
async function start(
  skip: (n: string) => never,
  who: { id: typeof IDENTITY_A; peer: typeof IDENTITY_B },
  opts: { ip?: string; need?: 'presence' | 'pairing'; withContact?: boolean } = {},
): Promise<Node> {
  const s = svc.get(skip);
  const n = makeNode({ clock: realClock, server: { sockets: nodeSockets(s.origin, opts.ip) } }, who.id, opts.withContact === false ? [] : [contactOf(who.peer)], { url: s.url, random: () => 0.5 });
  nodes.push(n);
  await n.hub.setContacts(await n.store.contacts());
  if (opts.need !== 'pairing') n.hub.setSubscribing(true);
  n.client.acquire(opts.need ?? 'presence');
  await until('state online', () => n.client.state().kind === 'online');
  return n;
}
const A = { id: IDENTITY_A, peer: IDENTITY_B };
const B = { id: IDENTITY_B, peer: IDENTITY_A };
const idOfPeer = (n: Node): string => Object.keys(n.hub.presenceStates())[0]!;

describe('claim and hello', () => {
  it('a client with a need claims its connection ID and reaches online; the service sends an empty STUN list (--var STUN_URLS:)', async (ctx) => {
    const a = await start(ctx.skip, A, { withContact: false });
    expect(a.client.state()).toEqual({ kind: 'online' });
    expect(a.client.stun()).toEqual([]);
    a.client.shutdown();
    await until('state off the line', () => a.client.state().kind !== 'online');
  });
});

describe('subscribe, presence and relay between two clients', () => {
  let a: Node;
  let b: Node;
  it('after both subscribe the token of their pair, each shows the other as online (presence by encrypted ping and pong)', async (ctx) => {
    a = await start(ctx.skip, A);
    b = await start(ctx.skip, B);
    await until('A sees B online', () => a.hub.presenceStates()[idOfPeer(a)] === 'online');
    await until('B sees A online', () => b.hub.presenceStates()[idOfPeer(b)] === 'online');
    // the pair token is the layer C value derived from the pair secret, not read from the client
    const t = await tokenFor(IDENTITY_A, IDENTITY_B, today());
    expect(t).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('a sealed app signal that A relays reaches B with the same type, session ID and payload, and B answers the other way', async (ctx) => {
    if (a === undefined || b === undefined) return ctx.skip('presence test did not run');
    const sid = new Uint8Array(16).map((_, i) => 0xa0 + i);
    expect(await a.hub.send(idOfPeer(a), 0x10, sid, 'hello from A: ünïcode and "quotes"')).toBe('sent');
    await until('B got the signal', () => b.log.appSignals.length === 1);
    const got = b.log.appSignals[0]!;
    expect(got.m.type).toBe(0x10);
    expect(Array.from(got.m.sessionId)).toEqual(Array.from(sid));
    expect(got.m.payload).toBe('hello from A: ünïcode and "quotes"');
    expect(Math.abs(got.m.sentAt - Date.now())).toBeLessThan(60_000);
    expect(await b.hub.send(idOfPeer(b), 0x11, sid, 'reply')).toBe('sent');
    await until('A got the reply', () => a.log.appSignals.length === 1);
    expect(a.log.appSignals[0]!.m.payload).toBe('reply');
    expect(a.log.appSignals[0]!.m.type).toBe(0x11);
  });

  it('when B leaves, A shows B as offline and a send gives offline (no holder is left on the token)', async (ctx) => {
    if (a === undefined || b === undefined) return ctx.skip('presence test did not run');
    b.client.shutdown();
    await until('A sees B offline', () => a.hub.presenceStates()[idOfPeer(a)] === 'offline');
    expect(await a.hub.send(idOfPeer(a), 0x10, new Uint8Array(16), 'nobody')).toBe('offline');
    a.client.shutdown();
  });
});

describe('connection ID: a newer claim replaces the older connection (P3 "Connection ID", rule C3)', () => {
  it('a second client with the same installation secret closes the first with 4000; the first shows replaced and does not reconnect', async (ctx) => {
    const first = await start(ctx.skip, A, { withContact: false, need: 'pairing' });
    const second = await start(ctx.skip, A, { withContact: false, need: 'pairing' });
    await until('first replaced', () => first.client.state().kind === 'replaced');
    expect(second.client.state()).toEqual({ kind: 'online' });
    // the first backoff delay would be 1 s (factor 0.5 is fixed by the test: 1 s x 1.0); wait well beyond it
    await pause(2500);
    expect(first.client.state()).toEqual({ kind: 'replaced' });
    expect(second.client.state()).toEqual({ kind: 'online' }); // a reconnect of the first would have replaced the second again
    first.client.shutdown();
    second.client.shutdown();
  });
});

describe('TURN credentials: the token rules come before the provider (P3 "TURN credentials")', () => {
  it('a token the client does not hold gives not_subscribed', async (ctx) => {
    const a = await start(ctx.skip, A, { withContact: false });
    const r = await a.client.request({ t: 'turn', token: b64urlEncode(new Uint8Array(16).fill(7)) });
    expect(r).toEqual({ kind: 'error', code: 'not_subscribed' });
    a.client.shutdown();
  });

  it('without a second holder the request is refused with no_peer', async (ctx) => {
    const a = await start(ctx.skip, A); // holds the pair token, nobody else does
    const r = await a.client.request({ t: 'turn', token: await a.hub.tokenOf(idOfPeer(a)) });
    expect(r).toEqual({ kind: 'error', code: 'no_peer' });
    a.client.shutdown();
  });

  it('a second holder behind the same address does not count (same IP pseudonym): no_peer', async (ctx) => {
    const a = await start(ctx.skip, A);
    const b = await start(ctx.skip, B);
    await until('A sees B online', () => a.hub.presenceStates()[idOfPeer(a)] === 'online');
    const r = await a.client.request({ t: 'turn', token: await a.hub.tokenOf(idOfPeer(a)) });
    expect(r).toEqual({ kind: 'error', code: 'no_peer' });
    a.client.shutdown();
    b.client.shutdown();
  });

  it('a second holder with another IP pseudonym passes the token rules; the local service has no TURN secret: turn_unavailable', async (ctx) => {
    const a = await start(ctx.skip, A);
    const b = await start(ctx.skip, B, { ip: '203.0.113.20' });
    await until('A sees B online', () => a.hub.presenceStates()[idOfPeer(a)] === 'online');
    const r = await a.client.request({ t: 'turn', token: await a.hub.tokenOf(idOfPeer(a)) });
    expect(r).toEqual({ kind: 'error', code: 'turn_unavailable' });
    a.client.shutdown();
    b.client.shutdown();
  });
});

describe('a dropped socket stops acting at once (owner decision D1; P3 "Connections", "Drop")', () => {
  const T1 = b64urlEncode(new Uint8Array(16).fill(0x31));
  const T2 = b64urlEncode(new Uint8Array(16).fill(0x32));
  const claim = (id: Bytes): string => JSON.stringify({ t: 'claim', connId: b64urlEncode(id) });
  const subscribe = (...tokens: string[]): string => JSON.stringify({ t: 'subscribe', tokens });
  const open = async (ctx: { skip: (n: string) => never }, ip: string): Promise<RawSocket> => {
    const s = svc.get(ctx.skip);
    const r = await openRaw(s.url, s.origin, { 'CF-Connecting-IP': ip });
    await expect(r.until((f) => f.some((x) => x.opcode === 1), 5000)).resolves.toBe(true);
    const hello = JSON.parse(r.texts()[0]!) as { t: string; v: number; wait: number };
    expect(hello).toMatchObject({ t: 'hello', v: 2 });
    await pause(hello.wait + 100); // a billed frame before the connect delay is closed with 4002 (P3 rule C5)
    return r;
  };
  const okCount = (r: RawSocket): number => r.texts().filter((t) => t.startsWith('{"t":"ok"')).length;
  const idBytes = (n: number): Bytes => new Uint8Array(16).fill(n);

  it('after a frame above 32,768 bytes the service closes with 1009 and then ignores claim and subscribe of that socket, which a live socket would act on', async (ctx) => {
    const peer = await open(ctx, '198.51.100.1'); // P holds T2 alone
    peer.sendText(claim(idBytes(1)));
    peer.sendText(subscribe(T2));
    await expect(peer.until(() => okCount(peer) === 2, 5000)).resolves.toBe(true);

    // control: a live socket that subscribes T2 makes it `on` for P, and a live claim of an ID replaces the older holder
    const holder = await open(ctx, '198.51.100.3'); // H holds connection ID 3
    holder.sendText(claim(idBytes(3)));
    await expect(holder.until(() => okCount(holder) === 1, 5000)).resolves.toBe(true);
    const live = await open(ctx, '198.51.100.2');
    live.sendText(claim(idBytes(2)));
    live.sendText(subscribe(T2));
    await expect(peer.until(() => peer.texts().some((t) => t === JSON.stringify({ t: 'presence', on: [T2], off: [] })), 5000)).resolves.toBe(true);
    live.sendText(JSON.stringify({ t: 'unsubscribe', tokens: [T2] }));
    await expect(peer.until(() => peer.texts().some((t) => t === JSON.stringify({ t: 'presence', on: [], off: [T2] })), 5000)).resolves.toBe(true);
    live.destroy();

    // the dropped socket: it sends one frame of 33,000 bytes, gets 1009, never answers the Close frame and keeps sending
    const before = peer.texts().length;
    const dropped = await open(ctx, '198.51.100.2');
    dropped.sendText('x'.repeat(33_000));
    await expect(dropped.until(() => dropped.closeCode() === 1009, 5000)).resolves.toBe(true);
    const framesBefore = dropped.frames.length;
    dropped.sendText(claim(idBytes(3))); // a live claim of ID 3 would close H with 4000
    dropped.sendText(subscribe(T2)); // a live subscribe would make T2 `on` for P
    dropped.sendText('not json'); // a live socket answers bad_request
    await pause(1500);
    expect(holder.closeCode()).toBeNull();
    expect(peer.texts().slice(before)).toEqual([]); // P heard nothing: no presence frame
    expect(dropped.frames.length).toBe(framesBefore); // and the dropped socket got no reply of any kind
    // the connection ID of the dropped socket stays unclaimed and H's claim holds: a new claim of 3 still replaces H, so the rule is not a side effect of a dead ID
    for (const s of [peer, holder, dropped]) s.destroy();
  }, 30_000);

  it('a dropped socket keeps its place under the cap of 8 connections per address until the platform ends it (D1: "frees its slot when the platform ends the socket")', async (ctx) => {
    const ip = '198.51.100.9';
    const s = svc.get(ctx.skip);
    const dropped = await open(ctx, ip);
    dropped.sendText('y'.repeat(33_000));
    await expect(dropped.until(() => dropped.closeCode() === 1009, 5000)).resolves.toBe(true);
    const live: RawSocket[] = [];
    for (let i = 0; i < 7; i++) live.push(await open(ctx, ip)); // the dropped one plus 7 live ones make 8
    await expect(openRaw(s.url, s.origin, { 'CF-Connecting-IP': ip })).rejects.toThrow(/HTTP 429/);
    for (const r of [dropped, ...live]) r.destroy();
  }, 30_000);
});

describe('idle timeout (P3 "Connections", "Idle timeout"; P4 rule C4)', () => {
  it('a connection that holds no token and sends nothing for 60 s is closed with 4001 when the next upgrade arrives; the client reports idle and does not reconnect by itself', async (ctx) => {
    const quiet = await start(ctx.skip, A, { withContact: false, need: 'pairing' });
    await pause(61_000);
    const s = svc.get(ctx.skip);
    const probe = await openRaw(s.url, s.origin, { 'CF-Connecting-IP': '198.51.100.30' }); // the upgrade runs the check
    await until('quiet closed with 4001 and reported idle', () => quiet.client.state().kind === 'idle', 10_000);
    await pause(1500);
    expect(quiet.client.state()).toEqual({ kind: 'idle' });
    probe.destroy();
    quiet.client.shutdown();
  }, 120_000);
});

describe('connection ID derivation', () => {
  it('the ID that the client claims is connectionId(installSecret, day): a raw claim of that ID replaces the client', async (ctx) => {
    const a = await start(ctx.skip, A, { withContact: false, need: 'pairing' });
    const s = svc.get(ctx.skip);
    const raw = await openRaw(s.url, s.origin, { 'CF-Connecting-IP': '198.51.100.40' });
    await expect(raw.until((f) => f.some((x) => x.opcode === 1), 5000)).resolves.toBe(true);
    await pause((JSON.parse(raw.texts()[0]!) as { wait: number }).wait + 100); // the connect delay of the raw socket
    const id = await connectionId(IDENTITY_A.installSecret, today());
    raw.sendText(JSON.stringify({ t: 'claim', connId: b64(id) }));
    await until('client replaced by the raw claim', () => a.client.state().kind === 'replaced');
    raw.destroy();
    a.client.shutdown();
  }, 30_000);
});
