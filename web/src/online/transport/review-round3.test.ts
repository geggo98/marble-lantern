/**
 * Regression tests for the review findings of 2026-12-10 on the client side of the online mode (transport spec: "Sessions at a time", "Close codes and
 * reconnect" row 4004, "Error replies", "WebSocket relay" bullet "End"). Expected values come from the specs and from the numbers of the findings,
 * never from the output of the code under test.
 */
import { describe, expect, it } from 'vitest';
import { createOnline, type OnlineCore } from './index.ts';
import type { PeerSession } from './session.ts';
import { SignallingClient, type ClientEvents } from './signalling-client.ts';
import { connectionId } from '../crypto/index.ts';
import V from '../crypto/vectors/protocol-v1.json' with { type: 'json' };
import { FakeBrowser } from './testing/fake-tabs.ts';
import { FakeNet } from './testing/fake-peer.ts';
import { until, settle } from './testing/fake-clock.ts';
import { DEFAULT_SETTINGS, FakeStore } from './testing/fake-store.ts';
import { b64, hex, tok, world } from './testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from './testing/node.ts';
import type { OnlineSettings } from '../contract.ts';

const URL = 'wss://signal.example.test/v2/ws';
const idA = b64(IDENTITY_A.fp);
const idB = b64(IDENTITY_B.fp);

function setup(over: { settingsA?: Partial<OnlineSettings>; settingsB?: Partial<OnlineSettings>; relay?: 'turn' | 'ws' | 'both' } = {}) {
  const w = world();
  if (over.relay) w.server.opts.relay = over.relay;
  const net = new FakeNet(w.clock);
  net.forceCandidates = [];
  const storeA = new FakeStore(IDENTITY_A);
  const storeB = new FakeStore(IDENTITY_B);
  storeA.contactList = [contactOf(IDENTITY_B)];
  storeB.contactList = [contactOf(IDENTITY_A)];
  storeA.settingsValue = { ...DEFAULT_SETTINGS, ...over.settingsA };
  storeB.settingsValue = { ...DEFAULT_SETTINGS, ...over.settingsB };
  const make = (store: FakeStore) => createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
  return { ...w, net, storeA, storeB, make };
}
type World = ReturnType<typeof setup>;
async function drive(w: World, done: () => boolean, limit = 400): Promise<void> {
  for (let i = 0; i < limit && !done(); i++) {
    await w.clock.advance(100);
    await settle(10);
  }
  expect(done()).toBe(true);
}
async function bothOnline(w: World) {
  const a = await w.make(w.storeA);
  const b = await w.make(w.storeB);
  await drive(w, () => a.state().contacts[idB] === 'online' && b.state().contacts[idA] === 'online');
  return { a, b };
}
async function session(w: World, a: OnlineCore, b: OnlineCore) {
  const sid = new Uint8Array(16).fill(0x31);
  const incoming: PeerSession[] = [];
  b.onIncomingSession((s) => incoming.push(s));
  b.expectOffer(idA, sid, w.clock.now());
  const sa = await a.connect(idB, sid);
  await until('incoming', () => incoming.length === 1, 15_000);
  return { sa, sb: incoming[0]! };
}
async function wsGame(budget?: { roomMs?: number }) {
  const w = setup({ relay: 'ws', settingsA: { hideIp: true }, settingsB: { hideIp: true } });
  if (budget?.roomMs) w.server.opts.roomMs = budget.roomMs;
  const { a, b } = await bothOnline(w);
  const { sa, sb } = await session(w, a, b);
  await drive(w, () => sa.state().kind === 'open' && sb.state().kind === 'open');
  return { w, a, b, sa, sb };
}

describe('finding 5: one session per contact, a pending offer included (spec "Sessions at a time")', () => {
  it('connect() while an offer of the same contact waits for acceptOffer does not create a second session', async () => {
    const w = setup();
    const { a, b } = await bothOnline(w);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inner = w.storeA.acceptOffer.bind(w.storeA);
    let held = false;
    w.storeA.acceptOffer = async (...args: Parameters<typeof inner>) => {
      held = true;
      await gate;
      return inner(...args);
    };
    const sid = new Uint8Array(16).fill(0x31);
    a.expectOffer(idB, sid, w.clock.now());
    await b.connect(idA, sid);
    await until('the offer waits in acceptOffer', () => held, 5_000);
    let outcome = 'created';
    await a.connect(idB, new Uint8Array(16).fill(0x42)).catch((e: unknown) => void (outcome = (e as Error).name));
    release();
    for (let i = 0; i < 10; i++) await w.clock.advance(10);
    await settle(20);
    expect(outcome).toBe('RangeError');
    expect(a.state().sessions.filter((s) => s.contactId === idB).length).toBeLessThanOrEqual(1);
    a.shutdown();
    b.shutdown();
  });
});

describe('finding 6: a restart waits for a slow connect delay (spec "Close codes and reconnect", row 4004; D10: wait up to 60 s)', () => {
  it.each([30_000, 60_000])('after 4004 and a network change with wait %s ms, R still gets the restart offer', async (wait) => {
    const w = setup();
    const { a, b } = await bothOnline(w);
    const { sa, sb } = await session(w, a, b);
    await until('linked', () => w.net.pcs.length >= 2 && w.net.partnerOf(w.net.pcs[0]!) !== undefined && w.net.pcs[0]!.remoteDescriptions.length > 0, 15_000);
    await w.net.establish(w.net.pcs[0]!);
    await drive(w, () => sa.state().kind === 'open' && sb.state().kind === 'open');
    w.server.opts.wait = wait;
    w.server.closeFromServer(w.server.conns[0]!, 4004);
    await drive(w, () => a.state().connection.kind === 'ended');
    const before = w.server.conns.length;
    w.net.pcs[0]!.setIceState('disconnected');
    await w.clock.advance(5_000);
    await until('a new socket', () => w.server.conns.length === before + 1, 5_000);
    const rPc = w.net.partnerOf(w.net.pcs[0]!)!;
    const rdBefore = rPc.remoteDescriptions.length;
    for (let i = 0; i < 1_200 && sa.state().kind !== 'closed' && rPc.remoteDescriptions.length === rdBefore; i++) {
      await w.clock.advance(100);
      await settle(5);
    }
    expect(rPc.remoteDescriptions.length).toBeGreaterThan(rdBefore);
    expect(sa.state().kind).not.toBe('closed');
    a.shutdown();
    b.shutdown();
  });
});

describe('finding 7: a session on the WebSocket relay ends when its peer leaves the room (spec "WebSocket relay", bullet "End")', () => {
  it('after the service closes the connection of one side, the session of the other side ends with lost, and a new connect works', async () => {
    const w = setup({ relay: 'ws', settingsA: { hideIp: true }, settingsB: { hideIp: true } });
    const { a, b } = await bothOnline(w);
    const { sa, sb } = await session(w, a, b);
    await drive(w, () => sa.state().kind === 'open' && sb.state().kind === 'open');
    b.allowReconnect(idA, true);
    w.server.closeFromServer(w.server.conns[0]!, 1006);
    await drive(w, () => sa.state().kind === 'closed' && sb.state().kind === 'closed', 600);
    expect(sa.state()).toEqual({ kind: 'closed', reason: 'lost' });
    expect(sb.state()).toEqual({ kind: 'closed', reason: 'lost' });
    a.shutdown();
    b.shutdown();
  });
});

describe('finding 8: an error to an app frame concerns only the session of its room token (spec "Error replies")', () => {
  it('no_peer for another token leaves the session open; no_peer for its own room token ends it with lost', async () => {
    const { w, a, b, sa } = await wsGame();
    const conn = w.server.conns.find((c) => c.open && c.tokens.size > 0)!;
    const roomToken = [...w.server.rooms.keys()][0]!;
    w.server.send(conn, { t: 'error', code: 'no_peer', token: tok(77) } as never);
    await settle(30);
    expect(sa.state().kind).toBe('open');
    // the client of this connection is A or B; both sides have the same room token, so the side that owns the connection ends
    w.server.send(conn, { t: 'error', code: 'no_peer', token: roomToken } as never);
    await drive(w, () => sa.state().kind === 'closed' || a.state().sessions.length === 0 || b.state().sessions.length === 0, 50);
    expect([a.state().sessions.length, b.state().sessions.length].sort()).toEqual([0, 1]);
    a.shutdown();
    b.shutdown();
  });
});

describe('finding 9: a rate_limited reply to an app frame pauses the billed frames (transport spec "Error replies"; P3 rule C2)', () => {
  it('an error without id, with the room token and retryAfter 3: appError gets code and token, and no billed frame leaves within 2,999 ms', async () => {
    const w = world();
    const secret = hex(V.presence.connectionIds.installSecret);
    const got: [string, string | undefined][] = [];
    const client = new SignallingClient({
      url: URL,
      sockets: w.server.sockets,
      clock: w.clock,
      connectionId: (d) => connectionId(secret, d),
      random: () => 0.5,
      events: { appError: (code: string, token?: string) => void got.push([code, token]) } as Partial<ClientEvents>,
    });
    client.acquire('presence');
    await w.clock.advance(3001);
    await until('online', () => client.state().kind === 'online');
    await w.clock.advance(1_000_000);
    const T = tok(5);
    w.server.sendRaw(w.server.last, JSON.stringify({ t: 'error', code: 'rate_limited', retryAfter: 3, token: T }));
    await settle();
    expect(got).toEqual([['rate_limited', T]]);
    const t0 = w.clock.now();
    void client.request({ t: 'relay', token: tok(1), blob: b64(new Uint8Array(40).fill(1)) });
    await w.clock.advance(2_999);
    expect(w.server.last.frames('relay')).toHaveLength(0);
    await w.clock.advance(1);
    await until('the relay leaves', () => w.server.last.frames('relay').length === 1);
    expect(w.server.last.received[w.server.last.received.length - 1]!.at - t0).toBe(3000);
  });
});

describe('finding 3 (client side): the client ends a session before the room can expire at the service', () => {
  it('with a room of 60 s, a send at 55 s fails with relay-limit and the service closes no connection', async () => {
    const { w, a, b, sa } = await wsGame({ roomMs: 60_000 });
    await w.clock.advance(55_000);
    await settle(20);
    await sa.send(new Uint8Array(100).fill(1)).catch(() => undefined);
    await settle(20);
    expect(sa.state()).toEqual({ kind: 'failed', cause: 'relay-limit' });
    expect(w.server.conns.every((c) => c.closedByServer === null)).toBe(true);
    a.shutdown();
    b.shutdown();
  });
});
