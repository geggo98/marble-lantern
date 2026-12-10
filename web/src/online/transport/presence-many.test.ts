/**
 * Many contacts come online at once; every peer answers each ping at once (the best case for the peers: their pongs leave one device that sends
 * nothing else). Expected values: transport spec, "Presence" (Probing to Online: "a valid pong within 30 s"; a probe counts "sent to C at most
 * 30,000 ms ago"), ADR 0006 "Contact limit" (96): every contact whose peer answers is shown online. The window of a probe starts when its ping leaves
 * the device, not when it is created; with the pacing of one billed frame per second a ping can wait longer than the window in the queue.
 * Not covered: both sides with 96 contacts each share one bucket for pings and pongs; that needs a decision of the owner (see the review report).
 * Origin of the case: review of 2026-12-08. Before the fix this gave "online 38, offline 58" for 96 contacts.
 */
import { describe, expect, it } from 'vitest';
import { openSignal, pairContext, presenceToken, sealSignal, connectionId, utcDay } from '../crypto/index.ts';
import type { ContactRecord } from '../contract.ts';
import { SignallingClient } from './signalling-client.ts';
import { until, settle } from './testing/fake-clock.ts';
import { b64, world } from './testing/helpers.ts';
import { IDENTITY_A, makeNode } from './testing/node.ts';

const rnd = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (seed * 131 + i * 17 + 7) & 255);

describe('many contacts online at once', () => {
  for (const N of [40, 96]) {
    it(`${N} contacts: all shown online`, async () => {
      const w = world();
      const contacts: ContactRecord[] = Array.from({ length: N }, (_, k) => {
        const fp = rnd(32, k + 1);
        fp[0] = 0x80 + (k & 0x3f); // distinct, larger than A's fp is irrelevant here
        return { id: b64(fp), fp, bundle: new Uint8Array(0), pairSecret: rnd(32, 1000 + k), name: `c${k}`, createdAt: 1, hidePresence: false, ipChoice: null };
      });
      const day = utcDay(w.clock.now());
      const tokens = await Promise.all(contacts.map(async (c) => b64(await presenceToken(c.pairSecret, pairContext(IDENTITY_A.fp, c.fp), day))));
      const byToken = new Map(tokens.map((t, i) => [t, contacts[i]!]));
      // a connection that holds every contact's token: the peers
      const holder = new SignallingClient({
        url: 'u', sockets: w.server.sockets, clock: w.clock, connectionId: (d) => connectionId(rnd(32, 4242), d), random: () => 0.5,
        events: {
          relay: (token, blob) => {
            const c = byToken.get(token)!;
            const keys = { pairSecret: c.pairSecret, fpSelf: c.fp, fpPeer: IDENTITY_A.fp };
            void (async () => {
              const m = await openSignal(keys, blob, w.clock.now());
              if (m.type !== 0x09) return;
              const pong = await sealSignal(keys, { type: 0x0a, sessionId: m.sessionId, sentAt: w.clock.now(), seq: 0, payload: '' });
              const connA = w.server.conns.find((x) => x.claimed !== null && x.tokens.has(token) && x !== holderConn())!;
              w.server.deliverRelay(connA, token, b64(pong));
            })();
          },
        },
      });
      holder.acquire('presence');
      holder.setDesiredTokens(tokens);
      await w.clock.advance(3001);
      await until('holder subscribed', () => w.server.conns[0]?.tokens.size === N);
      const holderConn = () => w.server.conns[0]!;
      const a = makeNode(w, IDENTITY_A, contacts, { subscribing: true });
      await a.hub.setContacts(contacts);
      a.client.acquire('presence');
      a.hub.setSubscribing(true);
      for (let i = 0; i < 1500; i++) {
        await w.clock.advance(100);
        await settle(4);
      }
      const states = a.hub.presenceStates();
      const online = Object.values(states).filter((s) => s === 'online').length;
      const pings = w.server.conns[1]!.frames('relay').length;
      expect(online).toBe(N);
      expect(pings).toBe(N); // one ping per contact, none wasted
    }, 120_000);
  }
});
