/**
 * Tests of `createOnline` for the decisions of 2026-12-09 (criteria 56, 57, 63, 64, 65 to 67 at the level of the instance): the state `delayed`, a
 * connection that the service ended for idleness and a live session that restarts, the signs of a revoke, the sessions at a time with a pending offer, and a
 * game over the WebSocket relay through two installations and the fake service. Expected values come from the transport spec, the P3 spec and ADR 0006.
 */
import { describe, expect, it } from 'vitest';
import { createOnline, type OnlineCore } from './index.ts';
import type { PeerSession } from './session.ts';
import { FakeBrowser } from './testing/fake-tabs.ts';
import { FakeNet } from './testing/fake-peer.ts';
import { until, settle } from './testing/fake-clock.ts';
import { DEFAULT_SETTINGS, FakeStore } from './testing/fake-store.ts';
import { b64, world } from './testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from './testing/node.ts';
import type { ConnectionState } from './states.ts';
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

describe('the connect delay as a state (criterion 56)', () => {
  it('the state is delayed with the attempt and readyAt = hello + wait until the claim, then online', async () => {
    const w = setup();
    const a = await w.make(w.storeA);
    const t0 = w.clock.now();
    const seen: ConnectionState[] = [];
    a.subscribe((s) => seen.push(s.connection));
    await w.clock.advance(1_000);
    expect(a.state().connection).toEqual({ kind: 'delayed', attempt: 1, readyAt: t0 + 3_000 });
    await drive(w, () => a.state().connection.kind === 'online');
    expect(seen.map((s) => s.kind)).toEqual(['delayed', 'online']); // the listener came after `connecting`
    a.shutdown();
  });
});

describe('sessions at a time (criterion 64)', () => {
  it('with 2 live sessions and one offer whose acceptOffer has not returned, connect() rejects with RangeError; after acceptOffer returns replay, connect() succeeds', async () => {
    const w = setup();
    const fakes = [1, 2, 3].map((n) => ({ ...IDENTITY_B, fp: new Uint8Array(32).fill(0x90 + n), bundle: new Uint8Array(2651).fill(n) }));
    w.storeA.contactList = [contactOf(IDENTITY_B), ...fakes.map((p) => contactOf(p))];
    const { a, b } = await bothOnline(w);
    const ids = fakes.map((p) => b64(p.fp));
    // the service answers no relay to a token that nobody else holds: the sessions to the contacts that are not online stay live without an answer
    const receive = w.server.receive.bind(w.server);
    w.server.receive = (c, text) => {
      const m = JSON.parse(text) as { t: string; token?: string };
      if (m.t === 'relay' && !w.server.conns.some((x) => x !== c && x.open && x.tokens.has(m.token!))) return;
      receive(c, text);
    };
    await a.connect(ids[0]!, new Uint8Array(16).fill(1));
    await a.connect(ids[1]!, new Uint8Array(16).fill(2));
    await drive(w, () => a.state().sessions.length === 2);
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    let held = false;
    w.storeA.acceptOffer = async () => {
      held = true;
      await gate;
      return 'replay';
    };
    const sid = new Uint8Array(16).fill(0x41);
    a.expectOffer(idB, sid, w.clock.now());
    await b.connect(idA, sid);
    await drive(w, () => held);
    await expect(a.connect(ids[2]!, new Uint8Array(16).fill(3))).rejects.toBeInstanceOf(RangeError);
    release();
    for (let i = 0; i < 10; i++) await w.clock.advance(100); // the store answers replay: the place of the pending offer is free again
    await settle(30);
    const third = await a.connect(ids[2]!, new Uint8Array(16).fill(3));
    expect(third.state().kind).not.toBe('closed');
    expect(a.state().sessions.length).toBeLessThanOrEqual(3);
    a.shutdown();
    b.shutdown();
  });
});

describe('a connection that the service ended for idleness (criterion 57, 4004)', () => {
  it('a live session whose ICE state stays disconnected for 5,000 ms makes the client connect on its own; the 0x06 leaves after the connect delay and the claim', async () => {
    const w = setup();
    const { a, b } = await bothOnline(w);
    const { sa, sb } = await session(w, a, b);
    await until('linked', () => w.net.pcs.length >= 2 && w.net.partnerOf(w.net.pcs[0]!) !== undefined && w.net.pcs[0]!.remoteDescriptions.length > 0, 15_000); // the answer has reached I
    await w.net.establish(w.net.pcs[0]!);
    await drive(w, () => sa.state().kind === 'open' && sb.state().kind === 'open');
    const connA = w.server.conns.find((c) => c.claimed !== null && c.open && c === w.server.conns[0])!;
    w.server.closeFromServer(connA, 4004);
    await drive(w, () => a.state().connection.kind === 'ended');
    expect(a.state().connection).toEqual({ kind: 'ended', cause: 'idle' });
    const before = w.server.conns.length;
    await w.clock.advance(60_000);
    expect(w.server.conns, 'no reconnect on its own while no session needs the service').toHaveLength(before);
    w.net.pcs[0]!.setIceState('disconnected');
    await w.clock.advance(5_000);
    await until('a new socket', () => w.server.conns.length === before + 1, 5_000);
    const t = w.clock.now();
    await w.clock.advance(2_999);
    const fresh = w.server.last;
    expect(fresh.frames().filter((m) => m.t === 'relay'), 'nothing billed before the connect delay has passed').toHaveLength(0);
    expect(fresh.closedByServer).toBeNull();
    await drive(w, () => fresh.frames('relay').length >= 1, 200);
    expect(fresh.closedByServer).toBeNull();
    expect(fresh.received[0]!.msg?.t).toBe('claim');
    expect(fresh.received[0]!.at - t).toBeGreaterThanOrEqual(0);
    a.shutdown();
    b.shutdown();
  });

  it('after 4002, 4003 and 4005 a live session that needs a restart connects nothing', async () => {
    for (const code of [4002, 4003, 4005]) {
      const w = setup();
      const { a, b } = await bothOnline(w);
      const { sa, sb } = await session(w, a, b);
      await until('linked', () => w.net.pcs.length >= 2 && w.net.partnerOf(w.net.pcs[0]!) !== undefined && w.net.pcs[0]!.remoteDescriptions.length > 0, 15_000); // the answer has reached I
      await w.net.establish(w.net.pcs[0]!);
      await drive(w, () => sa.state().kind === 'open' && sb.state().kind === 'open');
      w.server.closeFromServer(w.server.conns[0]!, code);
      await drive(w, () => a.state().connection.kind === 'ended');
      const before = w.server.conns.length;
      w.net.pcs[0]!.setIceState('disconnected');
      await w.clock.advance(60_000);
      expect(w.server.conns, `after ${code}`).toHaveLength(before);
      a.shutdown();
      b.shutdown();
    }
  });
});

describe('signs of a revoke (criterion 63)', () => {
  /** A relays through TURN (relay only, mode turn), the fake service issues credentials; returns the pair and the session. */
  async function relayed() {
    const w = setup({ settingsA: { hideIp: true }, relay: 'turn' });
    const { a, b } = await bothOnline(w);
    const { sa, sb } = await session(w, a, b);
    await until('linked', () => w.net.pcs.length >= 2 && w.net.partnerOf(w.net.pcs[0]!) !== undefined && w.net.pcs[0]!.remoteDescriptions.length > 0, 15_000); // the answer has reached I
    await w.net.establish(w.net.pcs[0]!, 'relay');
    await drive(w, () => sa.state().kind === 'open' && sb.state().kind === 'open');
    return { w, a, b, sa };
  }
  const turnFrames = (w: World) => w.server.conns.flatMap((c) => c.frames('turn')).length;
  const lose = async (w: World) => {
    w.net.pcs[0]!.setIceState('failed');
    await w.clock.advance(1_000);
    await settle(20);
    w.net.pcs[0]!.setIceState('connected');
    await settle(20);
  };

  it('control: 100 s after the credentials arrived, a restart draws no new credentials', async () => {
    const { w, a, b } = await relayed();
    expect(turnFrames(w)).toBe(1);
    await w.clock.advance(100_000);
    await lose(w);
    expect(turnFrames(w)).toBe(1);
    a.shutdown();
    b.shutdown();
  });

  it('a presence off for a token of the contact makes the next restart send one turn', async () => {
    const { w, a, b } = await relayed();
    await w.clock.advance(100_000);
    // B's connection leaves: the service tells A that B's token is off
    const connB = w.server.conns.find((c) => c.open && c !== w.server.conns[0] && c.claimed !== null)!;
    w.server.closeFromServer(connB, 1006);
    await settle(30);
    await lose(w);
    expect(turnFrames(w)).toBe(2);
    a.shutdown();
    b.shutdown();
  });

  it('a close of the own connection and a reconnect make the next restart send one turn', async () => {
    const { w, a, b } = await relayed();
    await w.clock.advance(100_000);
    w.server.closeFromServer(w.server.conns[0]!, 1006);
    await drive(w, () => a.state().connection.kind === 'online');
    await lose(w);
    await drive(w, () => turnFrames(w) === 2);
    expect(turnFrames(w)).toBe(2);
    a.shutdown();
    b.shutdown();
  });
});

describe('a game over the WebSocket relay through two installations (criteria 65 to 67)', () => {
  async function game(over: Parameters<typeof setup>[0], budget?: { roomBytes?: number; roomMs?: number }) {
    const w = setup({ relay: 'ws', ...over });
    if (budget?.roomBytes) w.server.opts.roomBytes = budget.roomBytes;
    if (budget?.roomMs) w.server.opts.roomMs = budget.roomMs;
    const { a, b } = await bothOnline(w);
    const { sa, sb } = await session(w, a, b);
    await drive(w, () => sa.state().kind === 'open' && sb.state().kind === 'open');
    return { w, a, b, sa, sb };
  }

  it('both hide: no peer connection, 20 messages each way in order, path ws, and a close with normal on both sides', async () => {
    const { w, a, b, sa, sb } = await game({ settingsA: { hideIp: true }, settingsB: { hideIp: true } });
    expect(w.net.pcs).toHaveLength(0);
    expect(sa.state()).toEqual({ kind: 'open', path: 'ws' });
    expect(sb.state()).toEqual({ kind: 'open', path: 'ws' });
    const ga: string[] = [], gb: string[] = [];
    sa.onMessage((m) => ga.push(new TextDecoder().decode(m)));
    sb.onMessage((m) => gb.push(new TextDecoder().decode(m)));
    // each app frame takes a token of the pacing bucket (1 a second after the burst of 10), so the clock must run while the sends wait
    const sends: Promise<void>[] = [];
    for (let i = 0; i < 20; i++) {
      sends.push(sa.send(new TextEncoder().encode(`a${i}`)));
      sends.push(sb.send(new TextEncoder().encode(`b${i}`)));
    }
    await drive(w, () => ga.length === 20 && gb.length === 20, 1_000);
    await Promise.all(sends);
    expect(gb).toEqual(Array.from({ length: 20 }, (_, i) => `a${i}`));
    expect(ga).toEqual(Array.from({ length: 20 }, (_, i) => `b${i}`));
    const closing = sa.close('normal');
    await drive(w, () => sb.state().kind === 'closed');
    await closing;
    expect(sa.state()).toEqual({ kind: 'closed', reason: 'normal' });
    expect(sb.state()).toEqual({ kind: 'closed', reason: 'normal' });
    expect(w.server.conns.every((c) => c.closedByServer === null)).toBe(true);
    a.shutdown();
    b.shutdown();
  });

  it('an app frame on a token without a contact, and one for a contact without a live session, change nothing', async () => {
    const { w, a, b, sa, sb } = await game({ settingsA: { hideIp: true }, settingsB: { hideIp: true } });
    const conn = w.server.conns.find((c) => c.open)!;
    w.server.send(conn, { t: 'app', token: b64(new Uint8Array(16).fill(9)), blob: b64(new Uint8Array(100).fill(1)) });
    await settle(30);
    expect(sa.state().kind === 'open' || sb.state().kind === 'open').toBe(true);
    const closing = sa.close('normal');
    await drive(w, () => sb.state().kind === 'closed');
    await closing;
    w.server.send(conn, { t: 'app', token: [...conn.tokens][0]!, blob: b64(new Uint8Array(100).fill(1)) });
    await settle(30);
    expect(a.state().sessions).toHaveLength(0);
    a.shutdown();
    b.shutdown();
  });

  it('the client ends a session at the budget of the room before the service would close the connection with 4005', async () => {
    const { w, a, b, sa, sb } = await game({ settingsA: { hideIp: true }, settingsB: { hideIp: true } }, { roomBytes: 20_000 });
    const body = new Uint8Array(5_000).fill(7);
    let failed = false;
    const sends = Array.from({ length: 20 }, () => sa.send(body).catch(() => void (failed = true)));
    await drive(w, () => failed, 600);
    await Promise.all(sends);
    expect(failed).toBe(true);
    expect(sa.state()).toEqual({ kind: 'failed', cause: 'relay-limit' });
    expect(w.server.conns.every((c) => c.closedByServer === null), 'the service did not close any connection').toBe(true);
    void sb;
    a.shutdown();
    b.shutdown();
  });

  it('a close 4005 by the service ends the connection with the cause relay-limit and the session with relay-limit', async () => {
    const { w, a, b, sa } = await game({ settingsA: { hideIp: true }, settingsB: { hideIp: true } });
    w.server.closeFromServer(w.server.conns[0]!, 4005);
    await drive(w, () => a.state().connection.kind === 'ended');
    expect(a.state().connection).toEqual({ kind: 'ended', cause: 'relay-limit' });
    expect(sa.state()).toEqual({ kind: 'failed', cause: 'relay-limit' });
    await w.clock.advance(10 * 60_000);
    expect(a.state().connection.kind).toBe('ended');
    a.retryNow();
    await drive(w, () => a.state().connection.kind === 'online');
    b.shutdown();
    a.shutdown();
  });

  it('a close of the connection ends a session on the room with lost', async () => {
    const { w, a, b, sa } = await game({ settingsA: { hideIp: true }, settingsB: { hideIp: true } });
    w.server.closeFromServer(w.server.conns[0]!, 1006);
    await drive(w, () => sa.state().kind === 'closed');
    expect(sa.state()).toEqual({ kind: 'closed', reason: 'lost' });
    a.shutdown();
    b.shutdown();
  });

  it('the fallback in mode ws: both sides play direct first, the direct path does not connect, and both continue over the room', async () => {
    const w = setup({ relay: 'ws' });
    const { a, b } = await bothOnline(w);
    const { sa, sb } = await session(w, a, b);
    await w.clock.advance(8_000);
    await drive(w, () => sa.state().kind === 'open' && sb.state().kind === 'open');
    expect(sa.state()).toEqual({ kind: 'open', path: 'ws' });
    expect(sb.state()).toEqual({ kind: 'open', path: 'ws' });
    expect(w.net.pcs.every((p) => p.closed)).toBe(true);
    a.shutdown();
    b.shutdown();
  });
});
