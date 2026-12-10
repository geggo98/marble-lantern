/**
 * The consent gate of the transport instance (transport spec, "Consent gate"; ADR 0007, "Controls", row "Online mode").
 * Expected values: the spec says "Each later step that opens a connection re-reads the consent; on each StoreChange consent, settings or deleted, the
 * instance re-reads it and calls shutdown()"; ADR 0007 says that with the online mode off no further request leaves the device. No value comes from the
 * code under test. Origin of the cases: review of 2026-12-08.
 * Coverage contribution: the consent check before every socket of the client (`need`, a reconnect after a backoff) and the lost StoreChange during
 * `createOnline`.
 */
import { describe, expect, it } from 'vitest';
import { ConsentRequiredError } from '../consent.ts';
import { createOnline } from './index.ts';
import { FakeBrowser } from './testing/fake-tabs.ts';
import { FakeNet } from './testing/fake-peer.ts';
import { settle, until } from './testing/fake-clock.ts';
import { DEFAULT_SETTINGS, FakeStore, GOOD_CONSENT } from './testing/fake-store.ts';
import { world } from './testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from './testing/node.ts';

const URL = 'wss://signal.example.test/v2/ws';
const withdraw = (store: FakeStore): void => {
  store.consentRecord = { ...GOOD_CONSENT, withdrawnAt: 5 };
  store.settingsValue = { ...DEFAULT_SETTINGS, onlineMode: false };
};

class WithdrawDuringIdentity extends FakeStore {
  override async identity() {
    withdraw(this); // another tab turns the online mode off; the store broadcasts the change (rule K8) while createOnline still reads
    this.emit('consent');
    return super.identity();
  }
}

describe('a StoreChange that fires while createOnline reads the store', () => {
  it('leaves no socket open: the instance ends as off', async () => {
    const w = world();
    const net = new FakeNet(w.clock);
    const store = new WithdrawDuringIdentity(IDENTITY_A);
    store.contactList = [contactOf(IDENTITY_B)];
    const a = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
    await w.clock.advance(3001);
    await settle(10);
    expect(w.server.conns).toHaveLength(0);
    expect(a.state().connection.kind).toBe('off');
    expect(() => a.need('lobby')).toThrow(ConsentRequiredError);
  });
});

describe('a step that opens a connection re-reads the consent', () => {
  it('need() after a withdrawal that no StoreChange announced opens no socket and shuts the instance down', async () => {
    const w = world();
    const net = new FakeNet(w.clock);
    const store = new FakeStore(IDENTITY_A);
    store.settingsValue = { ...DEFAULT_SETTINGS, lobbyOnly: true }; // no presence need: the first socket comes from need()
    const a = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
    withdraw(store); // silently: the broadcast is lost
    a.need('lobby');
    await w.clock.advance(3001);
    await settle(10);
    expect(w.server.conns).toHaveLength(0);
    expect(a.state().connection.kind).toBe('off');
  });

  it('a reconnect after a backoff opens no socket after a silent withdrawal', async () => {
    const w = world();
    const net = new FakeNet(w.clock);
    const store = new FakeStore(IDENTITY_A);
    const a = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
    await w.clock.advance(3001);
    await until('online', () => a.state().connection.kind === 'online');
    expect(w.server.conns).toHaveLength(1);
    withdraw(store);
    w.server.closeFromServer(w.server.last, 1006);
    await settle();
    await w.clock.advance(120_000);
    await settle(10);
    expect(w.server.conns).toHaveLength(1);
    expect(a.state().connection.kind).toBe('off');
  });

  it('with a current consent the same steps still connect (OFF point of the gate)', async () => {
    const w = world();
    const net = new FakeNet(w.clock);
    const store = new FakeStore(IDENTITY_A);
    store.settingsValue = { ...DEFAULT_SETTINGS, lobbyOnly: true };
    const a = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
    a.need('lobby');
    await w.clock.advance(3001);
    await until('online', () => a.state().connection.kind === 'online');
    expect(w.server.conns).toHaveLength(1);
  });
});
