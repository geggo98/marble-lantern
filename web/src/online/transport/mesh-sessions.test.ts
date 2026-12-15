/**
 * The sessions of one installation in a game of three people (step 3a of docs/plans/2026-12-14-online-help-and-three-players.spec.md, "The mesh: links, sessions and
 * attempts", item "Sessions per instance"): the host and each guest hold 2 sessions, and the P4 bound of 1 session per contact and 3 in total "stays and leaves one place free".
 * Oracle: transport spec "Sessions at a time" (at most 3 sessions in total, whichever way they start, at most 1 per contact) and the spec text above. The expected values are
 * those numbers; none is read from the code.
 * Contribution: the interleaving that a lead guest meets: the host's offer waits at the store (a reserved place, `#pendingAccepts`) while the lead guest's own `connect()` to the
 * co-guest runs. `proof-obligations.test.ts`, claim B, takes the same interleaving at the bound of 3; this takes it at the 2 that a mesh needs, and the third and fourth place.
 */
import { describe, expect, it } from 'vitest';
import { createOnline } from './index.ts';
import { FakeBrowser } from './testing/fake-tabs.ts';
import { FakeNet } from './testing/fake-peer.ts';
import { until } from './testing/fake-clock.ts';
import { DEFAULT_SETTINGS, FakeStore } from './testing/fake-store.ts';
import { b64, world } from './testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from './testing/node.ts';

const URL = 'wss://signal.example.test/v2/ws';
const idB = b64(IDENTITY_B.fp);
const idA = b64(IDENTITY_A.fp);

describe('a lead guest: the host\'s offer waits at the store while its own connect() to the co-guest runs', () => {
  it('both sessions come: two places, one per contact; the third contact gets the third place and a fourth contact is refused', async () => {
    const w = world();
    const net = new FakeNet(w.clock);
    const others = [1, 2, 3].map((n) => ({ ...IDENTITY_B, fp: new Uint8Array(32).fill(0x90 + n), bundle: new Uint8Array(2651).fill(n) }));
    const storeA = new FakeStore(IDENTITY_A); // the lead guest; B plays its host
    storeA.contactList = [contactOf(IDENTITY_B), ...others.map((p) => contactOf(p))];
    storeA.settingsValue = { ...DEFAULT_SETTINGS };
    const storeB = new FakeStore(IDENTITY_B);
    storeB.contactList = [contactOf(IDENTITY_A)];
    const make = (st: FakeStore) => createOnline({ store: st, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
    const a = await make(storeA);
    const b = await make(storeB);
    await w.clock.advance(3001);
    await until('both online', () => a.state().contacts[idB] === 'online' && b.state().contacts[idA] === 'online', 15_000);
    const coGuest = b64(others[0]!.fp);
    const third = b64(others[1]!.fp);
    const fourth = b64(others[2]!.fp);
    // the service gives no reply to a relay on a token that nobody else holds: sessions to contacts that are not online wait and stay live
    const receive = w.server.receive.bind(w.server);
    w.server.receive = (c, text) => {
      const m = JSON.parse(text) as { t: string; token?: string };
      if (m.t === 'relay' && !w.server.conns.some((x) => x !== c && x.open && x.tokens.has(m.token!))) return;
      receive(c, text);
    };
    // the store of A holds the offer of B back: the offer has its reserved place
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const inner = storeA.acceptOffer.bind(storeA);
    let held = false;
    storeA.acceptOffer = async (...args: Parameters<typeof inner>) => {
      held = true;
      await gate;
      return inner(...args);
    };
    const sid = new Uint8Array(16).fill(0x31);
    a.expectOffer(idB, sid, w.clock.now());
    await b.connect(idA, sid);
    for (let i = 0; i < 30; i++) await w.clock.advance(100);
    expect(held, 'control: the offer waits at the store of A').toBe(true);
    // one session per contact, also while that contact's offer waits: a connect() to the host is refused
    await expect(a.connect(idB, new Uint8Array(16).fill(0x36))).rejects.toThrow(RangeError);
    // the lead guest's own session to the co-guest: no refusal, whatever the offer holds
    await a.connect(coGuest, new Uint8Array(16).fill(0x32));
    release();
    for (let i = 0; i < 30; i++) await w.clock.advance(100);
    expect(a.state().sessions.map((s) => s.contactId).sort()).toEqual([idB, coGuest].sort());
    // a second session with the same contact is refused (one per contact)
    await expect(a.connect(coGuest, new Uint8Array(16).fill(0x33))).rejects.toThrow(RangeError);
    // the third place is free; the fourth session is refused (three in total)
    await a.connect(third, new Uint8Array(16).fill(0x34));
    expect(a.state().sessions).toHaveLength(3);
    await expect(a.connect(fourth, new Uint8Array(16).fill(0x35))).rejects.toThrow(RangeError);
    expect(a.state().sessions).toHaveLength(3);
    a.shutdown();
    b.shutdown();
  });
});

describe('a guest with three live sessions: an offer is dropped, the bound of three holds for offers too', () => {
  it('the host\'s offer reaches no session and never the store', async () => {
    const w = world();
    const net = new FakeNet(w.clock);
    const others = [1, 2, 3].map((n) => ({ ...IDENTITY_B, fp: new Uint8Array(32).fill(0x90 + n), bundle: new Uint8Array(2651).fill(n) }));
    const storeA = new FakeStore(IDENTITY_A);
    storeA.contactList = [contactOf(IDENTITY_B), ...others.map((p) => contactOf(p))];
    storeA.settingsValue = { ...DEFAULT_SETTINGS };
    const storeB = new FakeStore(IDENTITY_B);
    storeB.contactList = [contactOf(IDENTITY_A)];
    const make = (st: FakeStore) => createOnline({ store: st, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
    const a = await make(storeA);
    const b = await make(storeB);
    await w.clock.advance(3001);
    await until('both online', () => a.state().contacts[idB] === 'online' && b.state().contacts[idA] === 'online', 15_000);
    const receive = w.server.receive.bind(w.server);
    w.server.receive = (c, text) => {
      const m = JSON.parse(text) as { t: string; token?: string };
      if (m.t === 'relay' && !w.server.conns.some((x) => x !== c && x.open && x.tokens.has(m.token!))) return;
      receive(c, text);
    };
    for (const [i, p] of others.entries()) await a.connect(b64(p.fp), new Uint8Array(16).fill(0x40 + i));
    expect(a.state().sessions).toHaveLength(3);
    let asked = false;
    const inner = storeA.acceptOffer.bind(storeA);
    storeA.acceptOffer = async (...args: Parameters<typeof inner>) => {
      asked = true;
      return inner(...args);
    };
    const sid = new Uint8Array(16).fill(0x51);
    a.expectOffer(idB, sid, w.clock.now());
    await b.connect(idA, sid);
    for (let i = 0; i < 30; i++) await w.clock.advance(100);
    expect(asked, 'the offer was dropped before the store').toBe(false);
    expect(a.state().sessions.map((s) => s.contactId)).not.toContain(idB);
    expect(a.state().sessions).toHaveLength(3);
    a.shutdown();
    b.shutdown();
  });
});

