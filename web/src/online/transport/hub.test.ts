/**
 * Tests of the message layer: subscription sets, the token table, presence by encrypted ping and pong, and the routing of
 * accepted blobs (spec "Presence", "Signalling acceptance"; criteria 8, 9, 24, 25, 27, 29).
 * Expected token sets come from the layer C vector file, never from the code under test.
 */
import { describe, expect, it } from 'vitest';
import { openSignal, type Identity, type SignalMessage } from '../crypto/index.ts';
import V from '../crypto/vectors/protocol-v1.json' with { type: 'json' };
import type { ContactRecord } from '../contract.ts';
import { until, settle } from './testing/fake-clock.ts';
import { b64, hex, tok, world, DAY_20793 } from './testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, PAIR_SECRET, contactOf, keysFor, makeNode, sealFrom, tokenFor, type Node } from './testing/node.ts';

const SET8 = V.presence.subscriptionSets.find((s) => s.n === 8)!;
const syntheticOwn = { fp: hex(SET8.ownFp), installSecret: hex(SET8.installSecret), bundle: new Uint8Array(), sk: new Uint8Array() } as Identity;
const syntheticContacts = (): ContactRecord[] =>
  SET8.contacts.map((c, i) => ({ id: b64(hex(c.fp)), fp: hex(c.fp), bundle: new Uint8Array(), pairSecret: hex(c.pairSecret), name: `c${i}`, createdAt: 1, hidePresence: false, ipChoice: null }));

async function started(n: Node, w: ReturnType<typeof world>): Promise<void> {
  await n.hub.setContacts(await n.store.contacts());
  n.hub.setSubscribing(true);
  n.client.acquire('presence');
  await w.clock.advance(3001);
  await until('online', () => n.log.states.some((s) => s.kind === 'online'));
}
const DAY = 86_400_000;

describe('subscription sets (criteria 8 and 9)', () => {
  it('holds exactly the vector set at each of the six instants; subscribes at 23:50:00.000, unsubscribes at 00:10:00.000, nothing at 00:00:00.000', async () => {
    const insts = SET8.instants;
    const w = world(insts[0]!.unixMillis - 3001); // `started` moves the clock by 3,001 ms (the connect delay and 1 ms)
    const n = makeNode(w, syntheticOwn, syntheticContacts());
    await started(n, w);
    const expectSet = (i: number) => [...(insts[i]!.tokens as string[]).map((t) => b64(hex(t)))].sort();
    const held = () => [...w.server.last.tokens].sort();
    await until('first set', () => w.server.last.tokens.size === 8, 10_000);
    const sentBilled = () => w.server.last.frames().filter((m) => m.t === 'subscribe' || m.t === 'unsubscribe').length;
    expect(held()).toEqual(expectSet(0));
    const frames: number[] = [sentBilled()];
    for (let i = 1; i < insts.length; i++) {
      await w.clock.setTo(insts[i]!.unixMillis);
      await until(`set ${i}`, () => JSON.stringify([...w.server.last.tokens].sort()) === JSON.stringify(expectSet(i)), 10_000);
      frames.push(sentBilled());
    }
    // 23:50 subscribes 8 more (one frame), 00:00 sends nothing, 00:10 unsubscribes 8 (one frame)
    expect(frames).toEqual([1, 2, 2, 2, 2, 3]);
    for (const m of w.server.last.frames()) if (m.t === 'subscribe' || m.t === 'unsubscribe') expect(m.tokens.length).toBeLessThanOrEqual(200);
    expect(w.server.last.tokens.size).toBeLessThanOrEqual(200);
  }, 60_000);

  it('a contact with hidePresence has no token in the set and shows hidden', async () => {
    const w = world();
    const contacts = [contactOf(IDENTITY_B, { hidePresence: true })];
    const n = makeNode(w, IDENTITY_A, contacts);
    await started(n, w);
    await settle();
    expect(w.server.last.frames('subscribe')).toHaveLength(0);
    expect(w.server.last.tokens.size).toBe(0);
    expect(n.hub.presenceStates()[contacts[0]!.id]).toBe('hidden');
  });

  it('without a subscribing need no subscribe is sent; with one the full set is sent', async () => {
    const w = world();
    const n = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
    await n.hub.setContacts(await n.store.contacts());
    n.client.acquire('pairing');
    await w.clock.advance(3001);
    await until('online', () => n.log.states.some((s) => s.kind === 'online'));
    await w.clock.advance(5000);
    expect(w.server.last.frames('subscribe')).toHaveLength(0);
    n.hub.setSubscribing(true);
    await until('subscribed', () => w.server.last.tokens.size === 8);
    expect(w.server.last.tokens.has(await tokenFor(IDENTITY_A, IDENTITY_B, 20793))).toBe(true);
    n.hub.setSubscribing(false);
    await until('unsubscribed', () => w.server.last.tokens.size === 0);
  });

  it('with a pending pairing stored and no contact, the set is empty and a blob under the pending pair secret is dropped (P1 57, P4 part)', async () => {
    const w = world();
    const n = makeNode(w, IDENTITY_A, []);
    await started(n, w);
    await settle();
    expect(w.server.last.tokens.size).toBe(0);
    const blob = await sealFrom(IDENTITY_B, IDENTITY_A, { type: 0x01, sessionId: new Uint8Array(16).fill(1), sentAt: w.clock.now(), seq: 0, payload: 'v=0' });
    n.hub.onRelay(await tokenFor(IDENTITY_A, IDENTITY_B, 20793), blob);
    await settle();
    expect(n.log.offers).toHaveLength(0);
  });
});

/**
 * The instant at which the first ping that `self` relayed reached the server (the fake network adds no delay), i.e. the instant the ping left the
 * device and the probe window of 30 s starts (transport spec, "Presence": a valid pong "within 30 s" of the probe sent). `self` and `peer` stay as
 * parameters of the call sites.
 */
async function pingTime(w: ReturnType<typeof world>, _self: Identity, _peer: Identity): Promise<number> {
  const r = w.server.conns[0]!.received.find((x) => x.msg?.t === 'relay');
  if (!r) throw new Error('no ping reached the server');
  return r.at;
}

describe('presence by encrypted ping and pong (criteria 24 and 25)', () => {
  async function pair() {
    const w = world();
    const a = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
    const b = makeNode(w, IDENTITY_B, [contactOf(IDENTITY_A)]);
    return { w, a, b, idB: b64(IDENTITY_B.fp), idA: b64(IDENTITY_A.fp) };
  }

  it('a contact shows online only after a valid pong; after one probe in each direction both sides show online', async () => {
    const { w, a, b, idA, idB } = await pair();
    await started(a, w);
    expect(a.hub.presenceStates()[idB]).toBe('offline');
    await started(b, w);
    await until('both online', () => a.hub.presenceStates()[idB] === 'online' && b.hub.presenceStates()[idA] === 'online', 10_000);
  });

  it('co-presence alone shows nobody online: a third connection that holds the token but cannot answer leaves the contact probing, then offline', async () => {
    const w = world();
    const a = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
    await started(a, w);
    // a stranger holds the token
    const stranger = makeNode(w, IDENTITY_B, []);
    stranger.client.acquire('presence');
    stranger.client.setDesiredTokens([await tokenFor(IDENTITY_A, IDENTITY_B, 20793)]);
    await w.clock.advance(3001);
    await until('ping sent', () => w.server.conns[0]!.frames('relay').length === 1);
    const sentAt = await pingTime(w, IDENTITY_A, IDENTITY_B);
    expect(a.hub.presenceStates()[b64(IDENTITY_B.fp)]).toBe('probing');
    await w.clock.setTo(sentAt + 30_000);
    expect(a.hub.presenceStates()[b64(IDENTITY_B.fp)]).toBe('probing');
    await w.clock.setTo(sentAt + 30_001);
    expect(a.hub.presenceStates()[b64(IDENTITY_B.fp)]).toBe('offline');
  });

  it('a ping from the own installation (sealed under the own direction) gets no pong and shows nobody online', async () => {
    const w = world();
    const a = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
    await started(a, w);
    const before = w.server.last.received.length;
    const own = await sealFrom(IDENTITY_A, IDENTITY_B, { type: 0x09, sessionId: new Uint8Array(16).fill(7), sentAt: w.clock.now(), seq: 0, payload: '' });
    a.hub.onRelay(await tokenFor(IDENTITY_A, IDENTITY_B, 20793), own);
    await settle();
    await w.clock.advance(1000);
    expect(w.server.last.received.length).toBe(before);
    expect(a.hub.presenceStates()[b64(IDENTITY_B.fp)]).toBe('offline');
  });

  describe('the pong', () => {
    async function probing() {
      const w = world();
      const a = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
      await started(a, w);
      const idB = b64(IDENTITY_B.fp);
      const token = await tokenFor(IDENTITY_A, IDENTITY_B, 20793);
      const stranger = makeNode(w, IDENTITY_B, []);
      stranger.client.acquire('presence');
      stranger.client.setDesiredTokens([token]);
      await w.clock.advance(3001);
      await until('ping sent', () => w.server.conns[0]!.frames('relay').length >= 1);
      const sentAt = await pingTime(w, IDENTITY_A, IDENTITY_B);
      const frame = w.server.conns[0]!.frames('relay')[0] as { blob: string };
      const probe = (await openSignal(keysFor(IDENTITY_B, IDENTITY_A), Uint8Array.from(Buffer.from(frame.blob, 'base64url')), w.clock.now())).sessionId;
      const sendPong = async (p: Uint8Array) => {
        const blob = await sealFrom(IDENTITY_B, IDENTITY_A, { type: 0x0a, sessionId: p, sentAt: w.clock.now(), seq: 0, payload: '' });
        a.hub.onRelay(token, blob);
        await settle();
      };
      return { w, a, idB, probe, sendPong, sentAt };
    }
    it('a pong at 30,000 ms is accepted', async () => {
      const t = await probing();
      await t.w.clock.setTo(t.sentAt + 30_000);
      await t.sendPong(t.probe);
      await until('online', () => t.a.hub.presenceStates()[t.idB] === 'online');
    });
    it('a pong at 30,001 ms is dropped', async () => {
      const t = await probing();
      await t.w.clock.setTo(t.sentAt + 30_001);
      await t.sendPong(t.probe);
      expect(t.a.hub.presenceStates()[t.idB]).toBe('offline');
    });
    it('a pong with an unknown probe is dropped and a second pong for one probe is dropped', async () => {
      const t = await probing();
      await t.sendPong(new Uint8Array(16).fill(0x42));
      expect(t.a.hub.presenceStates()[t.idB]).toBe('probing');
      await t.sendPong(t.probe);
      await until('online', () => t.a.hub.presenceStates()[t.idB] === 'online');
      const second = t.a.hub.probe(t.idB); // a new probe: the state goes back to probing
      await until('probing again', () => t.a.hub.presenceStates()[t.idB] === 'probing');
      await t.sendPong(t.probe); // the first probe again: dropped
      expect(t.a.hub.presenceStates()[t.idB]).toBe('probing');
      await t.w.clock.advance(30_001);
      expect(await second).toBe('offline');
    });
  });

  it('off for the contact token, a failed probe and no_peer on a relay each show the contact offline', async () => {
    const { w, a, b, idA, idB } = await pair();
    await started(a, w);
    await started(b, w);
    await until('online', () => a.hub.presenceStates()[idB] === 'online');
    // off: B leaves
    b.client.shutdown();
    await until('offline by off', () => a.hub.presenceStates()[idB] === 'offline');
    void idA;
    // no_peer: A sends to B while nobody holds the token
    expect(await a.hub.send(idB, 0x10, new Uint8Array(16).fill(1), 'x')).toBe('offline');
    expect(a.hub.presenceStates()[idB]).toBe('offline');
  });

  it('no_peer on a relay shows a contact that still looks online as offline (the server sent no off)', async () => {
    const { w, a, b, idB } = await pair();
    await started(a, w);
    await started(b, w);
    await until('online', () => a.hub.presenceStates()[idB] === 'online');
    // B's connection loses its token without the server telling A: a stale co-presence
    const connB = w.server.conns[1]!;
    connB.tokens.clear();
    expect(a.hub.presenceStates()[idB]).toBe('online');
    expect(await a.hub.send(idB, 0x10, new Uint8Array(16).fill(1), 'x')).toBe('offline');
    expect(a.hub.presenceStates()[idB]).toBe('offline');
  });

  it('probe() waits for the outstanding probe and resolves online or offline', async () => {
    const { w, a, b, idB } = await pair();
    await started(a, w);
    await started(b, w);
    await until('online', () => a.hub.presenceStates()[idB] === 'online');
    const p = a.hub.probe(idB);
    await until('probing', () => a.hub.presenceStates()[idB] === 'probing' || a.hub.presenceStates()[idB] === 'online');
    expect(await p).toBe('online');
    b.client.shutdown();
    await until('off', () => a.hub.presenceStates()[idB] === 'offline');
    expect(await a.hub.probe(idB)).toBe('offline');
  });
});

describe('sending and routing', () => {
  it('sends on the token of the own current UTC day, also after midnight', async () => {
    const w = world(DAY_20793 + DAY - 10_000); // two `started` moves of 3,001 ms each stay before midnight
    const a = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
    await started(a, w);
    const holder = makeNode(w, IDENTITY_B, []);
    const t0 = await tokenFor(IDENTITY_A, IDENTITY_B, 20793);
    const t1 = await tokenFor(IDENTITY_A, IDENTITY_B, 20794);
    holder.client.acquire('presence');
    holder.client.setDesiredTokens([t0, t1]);
    await w.clock.advance(3001);
    await until('held', () => holder.client.state().kind === 'online');
    const idB = b64(IDENTITY_B.fp);
    await a.hub.send(idB, 0x10, new Uint8Array(16).fill(1), 'x');
    await until('relay', () => w.server.conns[0]!.frames('relay').some((m) => m.token === t0));
    await w.clock.advance(10_000); // past midnight
    await a.hub.send(idB, 0x10, new Uint8Array(16).fill(1), 'y');
    await until('relay 2', () => w.server.conns[0]!.frames('relay').some((m) => m.token === t1));
  });

  it('maps tokens of the days d-1, d and d+1 to the contact and ignores any other token', async () => {
    const w = world();
    const a = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
    await started(a, w);
    const mk = (seq: number) => sealFrom(IDENTITY_B, IDENTITY_A, { type: 0x10, sessionId: new Uint8Array(16).fill(3), sentAt: w.clock.now(), seq, payload: 'p' });
    a.hub.onRelay(await tokenFor(IDENTITY_A, IDENTITY_B, 20792), await mk(0));
    a.hub.onRelay(await tokenFor(IDENTITY_A, IDENTITY_B, 20793), await mk(1));
    a.hub.onRelay(await tokenFor(IDENTITY_A, IDENTITY_B, 20794), await mk(2));
    a.hub.onRelay(await tokenFor(IDENTITY_A, IDENTITY_B, 20795), await mk(3));
    a.hub.onRelay(tok(9), await mk(4));
    await until('three accepted', () => a.log.appSignals.length >= 3);
    await settle();
    expect(a.log.appSignals.map((x) => x.m.payload)).toEqual(['p', 'p', 'p']);
    expect(a.log.appSignals[0]!.contactId).toBe(b64(IDENTITY_B.fp));
  });

  it('hands an app message 0x10 to the owner with type, session ID, sentAt and payload', async () => {
    const w = world();
    const a = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
    await started(a, w);
    const sentAt = w.clock.now();
    a.hub.onRelay(await tokenFor(IDENTITY_A, IDENTITY_B, 20793), await sealFrom(IDENTITY_B, IDENTITY_A, { type: 0x1f, sessionId: new Uint8Array(16).fill(4), sentAt, seq: 0, payload: 'héllo' }));
    await until('delivered', () => a.log.appSignals.length === 1);
    expect(a.log.appSignals[0]!.m).toEqual({ type: 0x1f, sessionId: new Uint8Array(16).fill(4), sentAt, payload: 'héllo' });
  });

  it('send() reports hidden, not-connected and sent', async () => {
    const w = world();
    const a = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B, { hidePresence: true })]);
    await a.hub.setContacts(await a.store.contacts());
    expect(await a.hub.send(b64(IDENTITY_B.fp), 0x10, new Uint8Array(16), 'x')).toBe('hidden');
    const c = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
    await c.hub.setContacts(await c.store.contacts());
    expect(await c.hub.send(b64(IDENTITY_B.fp), 0x10, new Uint8Array(16), 'x')).toBe('not-connected');
  });

  it('a blob that a rule drops changes no stored state, sends no frame and does not change the presence states (criterion 27)', async () => {
    const w = world();
    const a = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
    await started(a, w);
    await settle();
    const token = await tokenFor(IDENTITY_A, IDENTITY_B, 20793);
    const snap = a.store.snapshot();
    const frames = w.server.last.received.length;
    const states = JSON.stringify(a.hub.presenceStates());
    const sid = new Uint8Array(16).fill(5);
    const t = w.clock.now();
    const bad: SignalMessage[] = [
      { type: 0x01, sessionId: sid, sentAt: t, seq: 0, payload: 'v=0' }, // no challenge, no running game
      { type: 0x03, sessionId: sid, sentAt: t, seq: 1, payload: '{}' }, // no live session
      { type: 0x06, sessionId: sid, sentAt: t, seq: 2, payload: 'v=0' },
      { type: 0x0a, sessionId: sid, sentAt: t, seq: 0, payload: '' }, // pong without probe
    ];
    for (const m of bad) a.hub.onRelay(token, await sealFrom(IDENTITY_B, IDENTITY_A, m));
    a.hub.onRelay(token, await sealFrom(IDENTITY_B, IDENTITY_A, { type: 0x10, sessionId: sid, sentAt: t - 300_001, seq: 0, payload: '' })); // skew
    a.hub.onRelay(token, new Uint8Array(100)); // not a blob
    await settle(20);
    await w.clock.advance(1000);
    expect(a.store.snapshot()).toBe(snap);
    expect(w.server.last.received.length).toBe(frames);
    expect(JSON.stringify(a.hub.presenceStates())).toBe(states);
    expect(a.log.offers).toHaveLength(0);
    expect(a.log.sessionSignals).toHaveLength(0);
    expect(a.log.appSignals).toHaveLength(0);
  });
});
void PAIR_SECRET;
