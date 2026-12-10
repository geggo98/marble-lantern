/**
 * A relayed session through two installations (real Hub and Acceptance, fake network) survives the TURN renewals at 540 s and 1,080 s.
 * Source of the expected values: transport spec, "TURN credentials" (a renewal and a restart every 540 s), "Interruptions" (a restart keeps the
 * session) and manual test M3 ("the game goes on past 600 s and 1,200 s"); no value comes from the code under test.
 * Origin of the case: review of 2026-12-08. R cleared `restartPending` only on an ICE state event; a restart that begins in `connected` fires none,
 * so R dropped every later 0x06 and the session ended as `lost` at the second renewal.
 */
import { describe, expect, it } from 'vitest';
import { createOnline } from './index.ts';
import { FakeBrowser } from './testing/fake-tabs.ts';
import { FakeNet } from './testing/fake-peer.ts';
import { until, settle } from './testing/fake-clock.ts';
import { DEFAULT_SETTINGS, FakeStore } from './testing/fake-store.ts';
import { b64, world } from './testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from './testing/node.ts';

const URL = 'wss://signal.example.test/v2/ws';
const idA = b64(IDENTITY_A.fp);
const idB = b64(IDENTITY_B.fp);

describe('TURN renewal of a relayed session', () => {
  it('stays open across two renewals (540 s and 1,080 s) when ICE stays connected', async () => {
    const w = world();
    const net = new FakeNet(w.clock);
    const storeA = new FakeStore(IDENTITY_A);
    const storeB = new FakeStore(IDENTITY_B);
    storeA.contactList = [contactOf(IDENTITY_B)];
    storeB.contactList = [contactOf(IDENTITY_A)];
    storeA.settingsValue = { ...DEFAULT_SETTINGS };
    storeB.settingsValue = { ...DEFAULT_SETTINGS };
    const a = await createOnline({ store: storeA, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
    const b = await createOnline({ store: storeB, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
    await w.clock.advance(3001);
    await until('both online', () => a.state().contacts[idB] === 'online' && b.state().contacts[idA] === 'online', 15_000);
    const sid = new Uint8Array(16).fill(0x31);
    const incoming: import('./session.ts').PeerSession[] = [];
    b.onIncomingSession((s) => incoming.push(s));
    b.expectOffer(idA, sid, w.clock.now());
    const sa = await a.connect(idB, sid);
    await until('incoming', () => incoming.length === 1, 15_000);
    const sb = incoming[0]!;
    await until('answered', () => net.pcs.length >= 2 && net.pcs[0]!.remoteDescriptions.length > 0, 15_000);
    await settle(20);
    // the direct attempt fails: fallback at 8 s, I fetches credentials and restarts
    await w.clock.advance(8_000);
    await until('turn 1', () => w.server.conns[0]!.frames('turn').length === 1, 15_000);
    const credsAt = w.clock.now();
    await until('0x06 answered', () => net.pcs[0]!.remoteDescriptions.length >= 2, 15_000);
    await net.establish(net.pcs[0]!, 'relay');
    for (let i = 0; i < 60 && !(sa.state().kind === 'open' && sb.state().kind === 'open'); i++) {
      await w.clock.advance(100);
      await settle(10);
    }
    expect(sa.state()).toEqual({ kind: 'open', path: 'relay' });
    // first renewal: ICE stays connected (a restart that begins in 'connected' changes no state)
    await w.clock.setTo(credsAt + 539_900);
    for (let i = 0; i < 100 && net.pcs[0]!.remoteDescriptions.length < 3; i++) { await w.clock.advance(100); await settle(10); }
    await until('turn 2', () => w.server.conns[0]!.frames('turn').length >= 2, 15_000);
    await until('0x07 of renewal 1', () => net.pcs[0]!.remoteDescriptions.length >= 3, 15_000);
    expect(sa.state().kind).toBe('open');
    // second renewal
    await w.clock.setTo(credsAt + 1_079_900);
    for (let i = 0; i < 400 && net.pcs[0]!.remoteDescriptions.length < 4 && sa.state().kind === "open"; i++) { await w.clock.advance(100); await settle(10); }
    expect(net.pcs[0]!.remoteDescriptions.length).toBeGreaterThanOrEqual(4); // the second restart was answered
    expect(sa.state()).toEqual({ kind: 'open', path: 'relay' });
    expect(sb.state()).toEqual({ kind: 'open', path: 'relay' });
  });
});
