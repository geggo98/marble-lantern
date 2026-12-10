/**
 * Obligations of claim B for the message layer: a forged relay blob (C-L11 and "forged blob") and the memory of the seq table (G-7).
 * Every test has an "Oracle:" line and a "Contribution:" line. Determinism: fake clock; the forged bytes come from a seeded generator whose seed is logged.
 * Not observable without a test-only hook, and so not asserted: that Hub #chains holds no entry after the blob settles (a private field). The observable half is
 * asserted: no state change, no frame, no event, and a valid blob afterwards still works (a stuck chain would block it).
 */
import { describe, expect, it, vi } from 'vitest';
import type { SignalMessage } from '../crypto/index.ts';
import { Acceptance } from './acceptance.ts';
import { until, settle } from './testing/fake-clock.ts';
import { FakeStore } from './testing/fake-store.ts';
import { DAY_20793, world } from './testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf, makeNode, sealFrom, tokenFor } from './testing/node.ts';

const SEED = 20261209;
function prng(seed: number): () => number {
  // mulberry32: a small deterministic generator (public domain), enough for filler bytes
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('a forged relay blob', () => {
  // Oracle: ADR 0006, "Signalling blobs" and "Negative tests" (a blob that does not open under the pair keys is dropped without a trace) and transport spec criterion 27
  // (a dropped blob changes no stored state, sends no frame and changes no presence state). The header 01 51 is the valid header of the signalling blob (signalling.ts header comment).
  // Contribution: C-L11 second half (a blob that fails openSignal), for 60 forged blobs of sizes from 2 to 16,384 bytes that start with the valid header.
  it('60 blobs with the valid header and a random body, on a token that maps to the contact, change no state, send nothing and block no later blob', async () => {
    console.info(`[prop] seed ${SEED}`);
    const rnd = prng(SEED);
    const w = world();
    const a = makeNode(w, IDENTITY_A, [contactOf(IDENTITY_B)]);
    await a.hub.setContacts(await a.store.contacts());
    a.hub.setSubscribing(true);
    a.client.acquire('presence');
    await w.clock.advance(3001);
    await until('online', () => a.log.states.some((s) => s.kind === 'online'));
    await settle();
    const token = await tokenFor(IDENTITY_A, IDENTITY_B, 20793);
    const snap = a.store.snapshot();
    const frames = w.server.last.received.length;
    const states = JSON.stringify(a.hub.presenceStates());
    for (let i = 0; i < 60; i++) {
      const size = i === 0 ? 2 : i === 59 ? 16_384 : 3 + Math.floor(rnd() * 16_000);
      const blob = new Uint8Array(size);
      for (let j = 2; j < size; j++) blob[j] = Math.floor(rnd() * 256);
      blob[0] = 0x01;
      blob[1] = 0x51;
      a.hub.onRelay(token, blob);
    }
    a.hub.onRelay(tokenOfNobody(), new Uint8Array([1, 0x51, 9, 9, 9])); // C-L11 first half: a token that maps to no contact
    await settle(40);
    await w.clock.advance(5000);
    expect(a.store.snapshot()).toBe(snap);
    expect(w.server.last.received.length).toBe(frames);
    expect(JSON.stringify(a.hub.presenceStates())).toBe(states);
    expect([a.log.offers.length, a.log.sessionSignals.length, a.log.appSignals.length]).toEqual([0, 0, 0]);
    // positive control: the chain of the contact is not stuck; a valid app signal after the forgeries arrives
    const m: SignalMessage = { type: 0x10, sessionId: new Uint8Array(16).fill(4), sentAt: w.clock.now(), seq: 0, payload: 'x' };
    a.hub.onRelay(token, await sealFrom(IDENTITY_B, IDENTITY_A, m));
    await until('valid blob handled', () => a.log.appSignals.length === 1);
  });
  const tokenOfNobody = (): string => 'AAAAAAAAAAAAAAAAAAAAAA';
});

describe('the seq table of Acceptance', () => {
  // Oracle: transport spec :520 and :688 (the seq table of a session is dropped 15 minutes after the session's last accepted blob), review finding G-7. The sweep runs at most once a
  // minute, so an entry lives at most 15 min + 1 min = 16 min after its last blob.
  // Contribution: G-7 regression with the exact bound of the obligation: after 30 minutes of one fresh session per second the table holds at most the entries of the last 16 minutes.
  it('after 30 minutes of accepted app signals with fresh session IDs, one per second, the table holds at most the entries of the last 16 minutes (961)', async () => {
    let now = DAY_20793 + 12 * 3_600_000;
    const C = 'contact-1';
    const acc = new Acceptance(
      { now: () => now, session: () => undefined, liveWithContact: () => false, ownPendingOffer: () => undefined, ownFpSmaller: () => true, hidePresence: () => false, sessionCount: () => 0 },
      new FakeStore({} as never),
    );
    const tables = new Set<Map<string, unknown>>();
    const realSet = Map.prototype.set;
    const spy = vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<string, unknown>, k: string, v: unknown) {
      if (typeof k === 'string' && k.startsWith(`${C}:`)) tables.add(this);
      return realSet.call(this, k, v);
    });
    let peak = 0; // the largest size of the table at any step, not only at the end
    try {
      for (let i = 0; i < 1800; i++) {
        const m: SignalMessage = { type: 0x10, sessionId: new Uint8Array(16).fill(0).map((_, j) => (j < 2 ? (i >> (8 * j)) & 255 : 7)), sentAt: 0, seq: 0, payload: '' };
        expect((await acc.check(C, m)).kind).toBe('ok');
        for (const t of tables) peak = Math.max(peak, t.size);
        now += 1000;
      }
    } finally {
      spy.mockRestore();
    }
    expect(tables.size, 'control: the seq table was found').toBe(1);
    const table = [...tables][0]!;
    expect(peak, 'at no step more than the entries of the last 16 minutes').toBeLessThanOrEqual(961);
    expect(table.size).toBeLessThanOrEqual(961);
    // characterised, not derived: the sweep interval of 60 s is the code's own choice (SEQ_SWEEP_MS); with one session a second the table peaks at 960 entries, just before a sweep
    expect(peak).toBe(960);
    expect(table.size).toBeGreaterThan(900); // the entries of the last 15 minutes are still there: the sweep is not a clear-all
  });
});
