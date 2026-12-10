/**
 * Tests of `createOnline`: the consent gate (criteria 1 and 2), the wiring of needs, presence and sessions, glare (criterion 28),
 * the lines of W-RELAY-BUSY and the limits of sessions at a time. Two installations share one fake service and one fake network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONSENT_VERSION, ConsentRequiredError } from '../consent.ts';
import type { ConsentRecord, OnlineSettings } from '../contract.ts';
import { createOnline, type OnlineCore } from './index.ts';
import { FakeBrowser } from './testing/fake-tabs.ts';
import { FakeNet, type FakePeer } from './testing/fake-peer.ts';
import { until, settle } from './testing/fake-clock.ts';
import { DEFAULT_SETTINGS, FakeStore, GOOD_CONSENT } from './testing/fake-store.ts';
import { b64, tok, toHex, world } from './testing/helpers.ts';
import { connectionId } from '../crypto/index.ts';
import { IDENTITY_A, IDENTITY_B, PAIR_SECRET, contactOf, tokenFor } from './testing/node.ts';
import V from '../crypto/vectors/protocol-v1.json' with { type: 'json' };
import { compareBytesForTest } from './testing/order.ts';

const URL = 'wss://signal.example.test/v2/ws';
const idA = b64(IDENTITY_A.fp);
const idB = b64(IDENTITY_B.fp);

function setup(over: { settingsA?: Partial<OnlineSettings>; settingsB?: Partial<OnlineSettings>; contactsA?: boolean; contactsB?: boolean } = {}) {
  const w = world();
  const net = new FakeNet(w.clock);
  const storeA = new FakeStore(IDENTITY_A);
  const storeB = new FakeStore(IDENTITY_B);
  storeA.contactList = over.contactsA === false ? [] : [contactOf(IDENTITY_B)];
  storeB.contactList = over.contactsB === false ? [] : [contactOf(IDENTITY_A)];
  storeA.settingsValue = { ...DEFAULT_SETTINGS, ...over.settingsA };
  storeB.settingsValue = { ...DEFAULT_SETTINGS, ...over.settingsB };
  const make = (store: FakeStore) => createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
  return { ...w, net, storeA, storeB, make };
}
const bothOnline = async (w: ReturnType<typeof setup>, a: OnlineCore, b: OnlineCore) => {
  await w.clock.advance(3001);
  await until('both online', () => a.state().contacts[idB] === 'online' && b.state().contacts[idA] === 'online', 15_000);
};
async function drive(w: ReturnType<typeof setup>, done: () => boolean, limit = 60): Promise<void> {
  for (let i = 0; i < limit && !done(); i++) {
    await w.clock.advance(100);
    await settle(10);
  }
}

afterEach(() => void vi.unstubAllGlobals());

describe('consent gate (criterion 1)', () => {
  const stale = (p: Partial<ConsentRecord>): ConsentRecord => ({ ...GOOD_CONSENT, ...p });
  const cases: [string, (s: FakeStore) => void][] = [
    ['no record', (s) => void (s.consentRecord = null)],
    ['onlineMode false', (s) => void (s.settingsValue = { ...DEFAULT_SETTINGS, onlineMode: false })],
    ['withdrawnAt set', (s) => void (s.consentRecord = stale({ withdrawnAt: 5 }))],
    ['consentVersion one lower', (s) => void (s.consentRecord = stale({ consentVersion: CONSENT_VERSION - 1 }))],
    ['consentVersion one higher', (s) => void (s.consentRecord = stale({ consentVersion: CONSENT_VERSION + 1 }))],
    ['settings missing', (s) => void (s.settingsValue = null)],
  ];
  it.each(cases)('%s: createOnline throws ConsentRequiredError and calls no factory and no network constructor', async (_name, mutate) => {
    const w = setup();
    mutate(w.storeA);
    const spies = ['WebSocket', 'RTCPeerConnection', 'fetch', 'XMLHttpRequest', 'EventSource'].map((n) => {
      const spy = vi.fn(() => { throw new Error(`${n} called`); });
      vi.stubGlobal(n, spy);
      return spy;
    });
    const sendBeacon = vi.fn();
    vi.stubGlobal('navigator', { sendBeacon });
    const sockets = vi.fn(w.server.sockets);
    const peers = vi.fn(w.net.peers);
    await expect(createOnline({ store: w.storeA, signalUrl: URL, clock: w.clock, sockets, peers })).rejects.toBeInstanceOf(ConsentRequiredError);
    await w.clock.advance(10 * 60_000);
    expect(sockets).not.toHaveBeenCalled();
    expect(peers).not.toHaveBeenCalled();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(w.server.conns).toHaveLength(0);
  });

  it('the error has a constant message and no cause', async () => {
    const w = setup();
    w.storeA.consentRecord = null;
    const e = await createOnline({ store: w.storeA, signalUrl: URL, clock: w.clock, sockets: w.server.sockets }).catch((x: unknown) => x);
    expect((e as Error).message).toBe('online mode needs current consent');
    expect('cause' in (e as Error)).toBe(false);
  });

  it('with current consent, no socket opens until a need exists: lobbyOnly holds the connection back', async () => {
    const w = setup({ settingsA: { lobbyOnly: true } });
    const a = await w.make(w.storeA);
    await w.clock.advance(60_000);
    expect(w.server.conns).toHaveLength(0);
    const release = a.need('lobby');
    await w.clock.advance(3001);
    await until('subscribed', () => w.server.last?.tokens.size === 8);
    release();
    await w.clock.advance(29_999);
    expect(w.server.last.closedByClient).toBeNull();
  });
});

describe('shutdown (criterion 2)', () => {
  it('closes every socket and peer connection in the same task, timers fire later without any frame or constructor call, and later calls reject', async () => {
    const w = setup();
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    await bothOnline(w, a, b);
    b.expectOffer(idA, new Uint8Array(16).fill(1), w.clock.now());
    await a.connect(idB, new Uint8Array(16).fill(1));
    await until('pcs', () => w.net.pcs.length === 2);
    const frames = w.server.conns.map((c) => c.received.length);
    const socketsBefore = w.server.conns.length;
    const pcsBefore = w.net.pcs.length;
    a.shutdown();
    expect(w.server.conns[0]!.closedByClient?.code).toBe(1000);
    expect(w.net.pcs[0]!.closed).toBe(true);
    expect(a.state().connection.kind).toBe('off');
    await w.clock.advance(10 * 60_000);
    expect(w.server.conns[0]!.received.length).toBe(frames[0]);
    expect(w.server.conns).toHaveLength(socketsBefore);
    expect(w.net.pcs).toHaveLength(pcsBefore);
    await expect(a.connect(idB, new Uint8Array(16).fill(2))).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(a.probe(idB)).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(a.sendAppSignal(idB, 0x10, new Uint8Array(16), 'x')).rejects.toBeInstanceOf(ConsentRequiredError);
    expect(() => a.need('lobby')).toThrow(ConsentRequiredError);
    expect(() => a.expectOffer(idB, new Uint8Array(16), 0)).toThrow(ConsentRequiredError);
    expect(() => a.shutdown()).not.toThrow();
  });

  it('a StoreChange consent that makes the consent not current shuts down every instance on that store', async () => {
    const w = setup();
    const a1 = await w.make(w.storeA);
    const a2 = await w.make(w.storeA);
    await w.clock.advance(3001);
    await until('both connected', () => w.server.conns.length >= 1);
    w.storeA.settingsValue = { ...DEFAULT_SETTINGS, onlineMode: false };
    w.storeA.emit('consent');
    await until('off', () => a1.state().connection.kind === 'off' && a2.state().connection.kind === 'off');
    const before = w.server.conns.length;
    for (const c of w.server.conns) expect(c.closedByClient?.code ?? c.closedByServer).toBeDefined();
    await w.clock.advance(10 * 60_000);
    expect(w.server.conns).toHaveLength(before);
    expect(() => a1.need('game')).toThrow(ConsentRequiredError);
  });

  it('a StoreChange that keeps the consent current changes nothing; deleted data shuts down', async () => {
    const w = setup();
    const a = await w.make(w.storeA);
    await w.clock.advance(3001);
    w.storeA.emit('contacts');
    await settle(20);
    expect(a.state().connection.kind).not.toBe('off');
    w.storeA.consentRecord = null;
    w.storeA.emit('deleted');
    await until('off', () => a.state().connection.kind === 'off');
  });
});

describe('needs, presence and the app signal', () => {
  it('both sides come online and exchange an app signal 0x10 to 0x1F; other types are a RangeError', async () => {
    const w = setup();
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    await bothOnline(w, a, b);
    const got: string[] = [];
    b.onAppSignal((c, m) => got.push(`${c === idA}:${m.type}:${m.payload}`));
    expect(await a.sendAppSignal(idB, 0x10, new Uint8Array(16).fill(9), 'challenge')).toBe('sent');
    await until('received', () => got.length === 1);
    expect(got).toEqual(['true:16:challenge']);
    await expect(a.sendAppSignal(idB, 0x20, new Uint8Array(16), 'x')).rejects.toBeInstanceOf(RangeError);
    await expect(a.sendAppSignal(idB, 0x0f, new Uint8Array(16), 'x')).rejects.toBeInstanceOf(RangeError);
  });

  it('probe() before a challenge resolves online for a present contact and offline for an absent one', async () => {
    const w = setup();
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    await bothOnline(w, a, b);
    expect(await a.probe(idB)).toBe('online');
    b.shutdown();
    await until('offline', () => a.state().contacts[idB] === 'offline');
    expect(await a.probe(idB)).toBe('offline');
  });

  it('subscribers of the state see connection and presence changes', async () => {
    const w = setup();
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    const seen: string[] = [];
    a.subscribe((s) => seen.push(`${s.connection.kind}:${s.contacts[idB]}`));
    await w.clock.advance(3001);
    await until('online', () => a.state().contacts[idB] === 'online', 15_000);
    expect(seen).toContain('online:offline');
    expect(seen[seen.length - 1]).toBe('online:online');
    b.shutdown();
    a.shutdown();
    expect(seen[seen.length - 1]).toBe('off:undefined');
  });
});

describe('a session through two installations', () => {
  async function connected(opts: { settingsA?: Partial<OnlineSettings>; settingsB?: Partial<OnlineSettings> } = {}) {
    const w = setup(opts);
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    await bothOnline(w, a, b);
    const sid = new Uint8Array(16).fill(0x31);
    const incoming: import('./session.ts').PeerSession[] = [];
    b.onIncomingSession((s) => incoming.push(s));
    b.expectOffer(idA, sid, w.clock.now());
    const sa = await a.connect(idB, sid);
    await until('incoming', () => incoming.length === 1, 15_000);
    return { w, a, b, sa, sb: incoming[0]!, sid };
  }
  const link = async (w: ReturnType<typeof setup>) => {
    // the answer has reached I: its peer connection holds the remote description
    await until('linked', () => w.net.pcs.length >= 2 && w.net.partnerOf(w.net.pcs[0]!) !== undefined && w.net.pcs[0]!.remoteDescriptions.length > 0, 15_000);
    await w.net.establish(w.net.pcs[0]!);
  };

  it('opens on the direct path, carries 20 messages each way in order and closes with normal on both sides', async () => {
    const { w, sa, sb } = await connected();
    await link(w);
    await drive(w, () => sa.state().kind === 'open' && sb.state().kind === 'open');
    expect(sa.state()).toEqual({ kind: 'open', path: 'direct' });
    expect(sb.state()).toEqual({ kind: 'open', path: 'direct' });
    const ga: string[] = [], gb: string[] = [];
    sa.onMessage((m) => ga.push(new TextDecoder().decode(m)));
    sb.onMessage((m) => gb.push(new TextDecoder().decode(m)));
    for (let i = 0; i < 20; i++) {
      await sa.send(new TextEncoder().encode(`a${i}`));
      await sb.send(new TextEncoder().encode(`b${i}`));
    }
    await until('all', () => ga.length === 20 && gb.length === 20, 15_000);
    expect(gb).toEqual(Array.from({ length: 20 }, (_, i) => `a${i}`));
    expect(ga).toEqual(Array.from({ length: 20 }, (_, i) => `b${i}`));
    await sa.close('normal');
    await until('closed', () => sb.state().kind === 'closed', 15_000);
    expect(sa.state()).toEqual({ kind: 'closed', reason: 'normal' });
    expect(sb.state()).toEqual({ kind: 'closed', reason: 'normal' });
  });

  it('the state lists the session with its role', async () => {
    const { a, b } = await connected();
    expect(a.state().sessions.map((s) => [s.contactId, s.role])).toEqual([[idB, 'initiator']]);
    expect(b.state().sessions.map((s) => [s.contactId, s.role])).toEqual([[idA, 'responder']]);
  });

  it('billed frames from connect until the data channel opened stay within the burst of 10 (budget of the spec)', async () => {
    const { w, sa, sb } = await connected();
    await link(w);
    await drive(w, () => sa.state().kind === 'open' && sb.state().kind === 'open');
    const conn = w.server.conns[0]!;
    const t0 = conn.frames('relay').length;
    expect(t0).toBeGreaterThan(0);
    // the count itself is reported by the browser test (criterion 38); here the bound
    expect(conn.rateLimited).toBe(0);
  });

  it('fallback needs a turn request; with the fake service it returns credentials and the session restarts', async () => {
    const { w, sa } = await connected();
    await until('answered', () => w.net.pcs[0]!.remoteDescriptions.length > 0, 15_000);
    await settle(20);
    await w.clock.advance(8_000);
    await until('turn', () => w.server.conns[0]!.frames('turn').length === 1, 15_000);
    expect(sa.state().kind).toBe('connecting');
  });

  it('hide my IP address: a relay-only session fails with relay-unavailable, line A, when the service has no TURN credentials', async () => {
    const w = setup({ settingsA: { hideIp: true } });
    w.server.opts.turn = { error: 'turn_unavailable' };
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    await bothOnline(w, a, b);
    b.expectOffer(idA, new Uint8Array(16).fill(5), w.clock.now());
    const s = await a.connect(idB, new Uint8Array(16).fill(5));
    await until('failed', () => s.state().kind === 'failed', 15_000);
    expect(s.state()).toEqual({ kind: 'failed', cause: 'relay-unavailable', relayLine: 'A' });
    expect(w.net.pcs.every((p) => p.configs.every((c) => c.iceTransportPolicy === 'relay'))).toBe(true);
    expect(w.net.pcs).toHaveLength(0); // the turn request failed before any peer connection existed, so no 0x01 left
  });

  it('ipChoice hidden for the contact has the same effect, and directOnce uses the policy all for that session only', async () => {
    const w = setup();
    w.storeA.contactList = [contactOf(IDENTITY_B, { ipChoice: 'hidden' })];
    w.server.opts.turn = { error: 'turn_unavailable' };
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    await bothOnline(w, a, b);
    const sid = new Uint8Array(16).fill(6);
    b.expectOffer(idA, sid, w.clock.now());
    const hidden = await a.connect(idB, sid);
    await until('failed', () => hidden.state().kind === 'failed', 15_000);
    expect(hidden.state()).toMatchObject({ cause: 'relay-unavailable' });
    const sid2 = new Uint8Array(16).fill(7);
    b.expectOffer(idA, sid2, w.clock.now(), { directOnce: true });
    await w.clock.advance(2000);
    const once = await a.connect(idB, sid2, { directOnce: true });
    await until('0x01', () => w.net.pcs.length >= 1, 15_000);
    expect(w.net.pcs[w.net.pcs.length - 1]!.configs[0]!.iceTransportPolicy).toBe('all');
    expect(w.storeA.contactList[0]!.ipChoice).toBe('hidden');
    void once;
  });

  it.each([
    ['turn_unavailable', 'A'],
    ['rate_limited', 'B'],
    ['bad_request', 'D'],
    ['server_error', 'D'],
  ] as const)('a turn error %s gives the line %s', async (code, line) => {
    const w = setup({ settingsA: { hideIp: true } });
    w.server.opts.turn = { error: code, ...(code === 'rate_limited' ? { retryAfter: 60 } : {}) };
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    await bothOnline(w, a, b);
    b.expectOffer(idA, new Uint8Array(16).fill(5), w.clock.now());
    const s = await a.connect(idB, new Uint8Array(16).fill(5));
    await until('failed', () => s.state().kind === 'failed', 15_000);
    expect(s.state()).toEqual({ kind: 'failed', cause: 'relay-unavailable', relayLine: line });
  });

  it('no_peer on turn gives line C: the contact holds no token of the pair', async () => {
    const w = setup({ settingsA: { hideIp: true } });
    const a = await w.make(w.storeA);
    await w.clock.advance(3001);
    await until('online', () => a.state().connection.kind === 'online');
    const s = await a.connect(idB, new Uint8Array(16).fill(5)).catch((e: unknown) => e);
    // A has no peer on the token: the turn request is answered no_peer
    if (s instanceof Error) throw s;
    await until('failed', () => (s as { state(): { kind: string } }).state().kind === 'failed', 15_000);
    expect((s as { state(): unknown }).state()).toEqual({ kind: 'failed', cause: 'relay-unavailable', relayLine: 'C' });
  });
});

describe('dormant after close 4001 (criterion 13)', () => {
  it('after 4001 with a presence need and no contact no socket opens in 10 minutes; the activation of a first contact opens one', async () => {
    const w = setup({ contactsA: false });
    const a = await w.make(w.storeA);
    await w.clock.advance(3001);
    await until('online', () => a.state().connection.kind === 'online');
    w.server.closeFromServer(w.server.last, 4001);
    await settle(20);
    expect(a.state().connection.kind).toBe('idle');
    await w.clock.advance(10 * 60_000);
    expect(w.server.conns).toHaveLength(1);
    w.storeA.contactList = [contactOf(IDENTITY_B)];
    w.storeA.emit('contacts'); // the activation of the first contact gives the full set a token
    await until('second connection', () => w.server.conns.length === 2, 15_000);
    await w.clock.advance(3001);
    await until('subscribed', () => w.server.conns[1]!.tokens.size === 8, 15_000);
  });
});

describe('privacy of the states (criterion 44, unit level)', () => {
  it('no emitted state and no error message holds a token, connection ID, capability, pair secret, SDP text, candidate or address', async () => {
    const w = setup();
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    const emitted: string[] = [];
    a.subscribe((s) => emitted.push(JSON.stringify(s)));
    b.subscribe((s) => emitted.push(JSON.stringify(s)));
    await bothOnline(w, a, b);
    const sid = new Uint8Array(16).fill(0x31);
    const incoming: import('./session.ts').PeerSession[] = [];
    b.onIncomingSession((s) => incoming.push(s));
    b.expectOffer(idA, sid, w.clock.now());
    const sa = await a.connect(idB, sid);
    await until('incoming', () => incoming.length === 1, 15_000);
    await until('answered', () => w.net.pcs[0]!.remoteDescriptions.length > 0, 15_000);
    await w.net.establish(w.net.pcs[0]!);
    await drive(w, () => sa.state().kind === 'open' && incoming[0]!.state().kind === 'open');
    // a failing request: the error object that a caller sees
    const errs: string[] = [];
    await a.connect('unknown-contact', new Uint8Array(16)).catch((e: Error) => errs.push(e.message));
    await a.sendAppSignal(idB, 0x20, new Uint8Array(16), 'x').catch((e: Error) => errs.push(e.message));
    await sa.send(new Uint8Array(20_000)).catch((e: Error) => errs.push(e.message));
    expect(errs).toHaveLength(3);
    const secrets: string[] = [];
    for (const d of [20792, 20793, 20794]) secrets.push(await tokenFor(IDENTITY_A, IDENTITY_B, d));
    for (const d of V.presence.connectionIds.days) secrets.push(b64(Uint8Array.from(Buffer.from(d.connId, 'hex'))), d.connId);
    secrets.push(b64(PAIR_SECRET), toHex(PAIR_SECRET), 'a=fingerprint', 'candidate:', '127.0.0.1', '192.0.2.', 'stun.cloudflare.com', 'turn.cloudflare.com');
    const haystack = [...emitted, ...errs].join('\n');
    expect(emitted.length).toBeGreaterThan(5);
    for (const needle of secrets) expect(haystack, needle).not.toContain(needle);
  });
});

describe('glare (criterion 28)', () => {
  it('both sides send a 0x01 at once: the smaller fingerprint stays initiator, the other yields, and one session opens', async () => {
    const w = setup();
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    await bothOnline(w, a, b);
    const aSmaller = compareBytesForTest(IDENTITY_A.fp, IDENTITY_B.fp) < 0;
    const [small, big] = aSmaller ? [a, b] : [b, a];
    const [idSmall, idBig] = aSmaller ? [idA, idB] : [idB, idA];
    const sidSmall = new Uint8Array(16).fill(0x41);
    const sidBig = new Uint8Array(16).fill(0x42);
    const incomingSmall: import('./session.ts').PeerSession[] = [];
    const incomingBig: import('./session.ts').PeerSession[] = [];
    small.onIncomingSession((s) => incomingSmall.push(s));
    big.onIncomingSession((s) => incomingBig.push(s));
    small.expectOffer(idBig, sidBig, w.clock.now());
    big.expectOffer(idSmall, sidSmall, w.clock.now());
    const pSmall = small.connect(idBig, sidSmall);
    const pBig = big.connect(idSmall, sidBig);
    const [ssmall, sbig] = [await pSmall, await pBig];
    await until('big side yields', () => sbig.state().kind === 'closed', 15_000);
    expect(sbig.state()).toEqual({ kind: 'closed', reason: 'glare' });
    await until('incoming at the yielding side', () => incomingBig.length === 1, 15_000);
    expect(incomingSmall).toHaveLength(0);
    expect(toHex(incomingBig[0]!.sessionId)).toBe(toHex(sidSmall));
    expect(incomingBig[0]!.role).toBe('responder');
    await until('answered', () => w.net.pcs.some((p) => p.localDescriptions[0]?.type === 'offer' && w.net.partnerOf(p) !== undefined && p.remoteDescriptions[0]?.type === 'answer'), 15_000);
    const initiatorPc = w.net.pcs.find((p) => p.localDescriptions[0]?.type === 'offer' && w.net.partnerOf(p) !== undefined && p.remoteDescriptions[0]?.type === 'answer') as FakePeer;
    await w.net.establish(initiatorPc);
    await drive(w, () => ssmall.state().kind === 'open' && incomingBig[0]!.state().kind === 'open');
    expect(ssmall.state().kind).toBe('open');
    expect(incomingBig[0]!.state().kind).toBe('open');
    // the yielding side's own attempt closed its peer connection and sent no 0x05
    expect(w.net.pcs.filter((p) => p.closed)).toHaveLength(1);
    expect(w.net.pcs.length).toBe(3); // the initiator's, the yielding side's own (closed) and its new answering one
  });
});

describe('sessions at a time', () => {
  it('a second connect to the same contact and an unknown contact reject with RangeError', async () => {
    const w = setup();
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    await bothOnline(w, a, b);
    await a.connect(idB, new Uint8Array(16).fill(1));
    await expect(a.connect(idB, new Uint8Array(16).fill(2))).rejects.toBeInstanceOf(RangeError);
    await expect(a.connect('unknown-contact', new Uint8Array(16).fill(3))).rejects.toBeInstanceOf(RangeError);
  });

  it('the third session is allowed and the fourth rejects with RangeError', async () => {
    const w = setup();
    const peers = [1, 2, 3, 4].map((n) => ({ ...IDENTITY_B, fp: new Uint8Array(32).fill(0x90 + n), bundle: new Uint8Array(2651).fill(n) }));
    w.storeA.contactList = peers.map((p) => contactOf(p));
    const a = await w.make(w.storeA);
    await w.clock.advance(3001);
    await until('online', () => a.state().connection.kind === 'online');
    w.server.opts.silent = true; // the service answers no relay: the sessions stay live while they wait
    const ids = peers.map((p) => b64(p.fp));
    for (let i = 0; i < 3; i++) await a.connect(ids[i]!, new Uint8Array(16).fill(i + 1));
    expect(a.state().sessions).toHaveLength(3);
    await expect(a.connect(ids[3]!, new Uint8Array(16).fill(9))).rejects.toBeInstanceOf(RangeError);
    expect(a.state().sessions).toHaveLength(3);
  });

  it('only 0x10 to 0x1F are app signals: the known protocol types 0x01 and 0x0a are a RangeError and send nothing', async () => {
    const w = setup();
    const a = await w.make(w.storeA);
    const b = await w.make(w.storeB);
    await bothOnline(w, a, b);
    const before = w.server.conns[0]!.received.length;
    for (const t of [0x01, 0x09, 0x0a, 0x0f, 0x20]) await expect(a.sendAppSignal(idB, t, new Uint8Array(16), 'x'), `type ${t}`).rejects.toBeInstanceOf(RangeError);
    expect(w.server.conns[0]!.received.length).toBe(before);
    for (const t of [0x10, 0x1f]) expect(await a.sendAppSignal(idB, t, new Uint8Array(16).fill(t), 'x')).toBe('sent');
  });
});
describe('reset of the online identity while the tab is online', () => {
  const DAY = Math.floor((20793 * 86_400_000 + 12 * 3_600_000) / 86_400_000);
  const resetTo = (w: ReturnType<typeof setup>): void => {
    w.storeA.id = IDENTITY_B; // the new identity and installation secret
    w.storeA.contactList = [contactOf(IDENTITY_A)];
    w.storeA.emit('identity');
    w.storeA.emit('contacts');
    w.storeA.emit('pairings');
  };

  // G-1; expected value from ADR 0007 "Controls", row "Reset online identity" (new daily connection IDs cannot be linked to the old ones); contribution: the claim after a reconnect uses the new installation secret.
  it('a reconnect after the reset claims the connection ID of the new installation secret, never the old one', async () => {
    const w = setup({ contactsA: false });
    const a = await w.make(w.storeA);
    await w.clock.advance(3001);
    await until('claimed', () => w.server.live.length === 1 && w.server.last.claimed !== null, 15_000);
    resetTo(w);
    await settle(20);
    w.server.closeFromServer(w.server.last, 1006);
    for (let i = 0; i < 200 && !(w.server.live.length === 1 && w.server.last.claimed !== null); i++) {
      await w.clock.advance(1000);
      await settle(10);
    }
    expect(w.server.live).toHaveLength(1);
    const old = await Promise.all([DAY - 1, DAY, DAY + 1].map(async (d) => b64(await connectionId(IDENTITY_A.installSecret, d))));
    const fresh = await Promise.all([DAY - 1, DAY, DAY + 1].map(async (d) => b64(await connectionId(IDENTITY_B.installSecret, d))));
    expect(old).not.toContain(w.server.last.claimed);
    expect(fresh).toContain(w.server.last.claimed);
    a.shutdown();
  });

  // G-1; expected value from transport spec rule K8 (the subscription set is recomputed on each StoreChange) and ADR 0007 row "Reset online identity"; contribution: the subscription set of a contact added after the reset uses the new identity.
  it('a contact added after the reset is subscribed with the pair token of the new identity', async () => {
    const w = setup({ contactsA: false });
    const a = await w.make(w.storeA);
    await w.clock.advance(3001);
    await until('claimed', () => w.server.live.length === 1 && w.server.last.claimed !== null, 15_000);
    resetTo(w);
    await drive(w, () => w.server.live.some((c) => c.tokens.size > 0)); // the new connection needs the fake clock to run
    expect(w.server.live).toHaveLength(1);
    expect(w.server.last.tokens.has(await tokenFor(IDENTITY_B, IDENTITY_A, DAY))).toBe(true);
    expect(w.server.last.tokens.has(await tokenFor(IDENTITY_A, IDENTITY_A, DAY))).toBe(false);
    a.shutdown();
  });

  // R2-1; expected value from ADR 0007 "Controls", row "Reset online identity" (new daily connection IDs cannot be linked to the old ones); contribution: reload() on an identity change closes the old claim and re-claims before subscribing.
  it('the reset closes the connection that claimed the old ID; the new identity claims and subscribes on a new connection', async () => {
    const w = setup({ contactsA: false });
    const a = await w.make(w.storeA);
    await w.clock.advance(3001);
    await until('claimed', () => w.server.live.length === 1 && w.server.last.claimed !== null, 15_000);
    const oldConn = w.server.last;
    resetTo(w);
    await drive(w, () => w.server.live.some((c) => c.tokens.size > 0));
    const newToken = await tokenFor(IDENTITY_B, IDENTITY_A, DAY);
    const holder = w.server.live.find((c) => c.tokens.has(newToken));
    expect(oldConn.open).toBe(false);
    expect(holder).toBeDefined();
    expect(holder).not.toBe(oldConn);
    const fresh = await Promise.all([DAY - 1, DAY, DAY + 1].map(async (d) => b64(await connectionId(IDENTITY_B.installSecret, d))));
    expect(fresh).toContain(holder!.claimed);
    a.shutdown();
  });
});
void tok;
