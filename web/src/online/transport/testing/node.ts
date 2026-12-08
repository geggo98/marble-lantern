/** A test installation: identity, store, signalling client and hub wired as `createOnline` wires them, without sessions. */
import { connectionId, loadIdentity, presenceToken, pairContext, sealSignal, type Identity, type SignalMessage } from '../../crypto/index.ts';
import V from '../../crypto/vectors/protocol-v1.json' with { type: 'json' };
import type { Bytes, Clock, ContactRecord } from '../../contract.ts';
import type { WebSocketLike } from '../ports.ts';
import { Hub } from '../hub.ts';
import { SignallingClient } from '../signalling-client.ts';
import type { ConnectionState } from '../states.ts';
import { FakeStore } from './fake-store.ts';
import { b64, hex } from './helpers.ts';

function concat(...p: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of p) (out.set(x, o), (o += x.length));
  return out;
}
const idOf = (who: 'A' | 'B'): Identity => {
  const i = V.identities[who];
  return loadIdentity(concat(Uint8Array.of(1), hex(i.sk), hex(i.inputs.installSecret), hex(i.bundle)));
};
export const IDENTITY_A = idOf('A');
export const IDENTITY_B = idOf('B');
export const PAIR_SECRET = hex(V.presence.pairSecret);
export const contactOf = (peer: Identity, over: Partial<ContactRecord> = {}): ContactRecord => ({
  id: b64(peer.fp), fp: peer.fp, bundle: peer.bundle, pairSecret: PAIR_SECRET, name: 'peer', createdAt: 1, hidePresence: false, ipChoice: null, ...over,
});
export const keysFor = (self: Identity, peer: Identity) => ({ pairSecret: PAIR_SECRET, fpSelf: self.fp, fpPeer: peer.fp });
export const tokenFor = async (self: Identity, peer: Identity, day: number): Promise<string> => b64(await presenceToken(PAIR_SECRET, pairContext(self.fp, peer.fp), day));
export const sealFrom = (self: Identity, peer: Identity, m: SignalMessage): Promise<Bytes> => sealSignal(keysFor(self, peer), m);

export interface NodeLog {
  offers: { contactId: string; m: SignalMessage; yieldGlare: boolean }[];
  sessionSignals: { contactId: string; m: SignalMessage }[];
  appSignals: { contactId: string; m: { type: number; sessionId: Bytes; sentAt: number; payload: string } }[];
  presenceChanges: number;
  states: ConnectionState[];
  live: Set<string>;
}

export function makeNode(w: { clock: Clock; server: { sockets: (url: string) => WebSocketLike } }, identity: Identity, contacts: ContactRecord[], opts: { subscribing?: boolean; random?: () => number; url?: string } = {}) {
  const store = new FakeStore(identity);
  store.contactList = contacts;
  const log: NodeLog = { offers: [], sessionSignals: [], appSignals: [], presenceChanges: 0, states: [], live: new Set() };
  const holder: { hub?: Hub } = {};
  const client = new SignallingClient({
    url: opts.url ?? 'wss://signal.example.test/v2/ws',
    sockets: w.server.sockets,
    clock: w.clock,
    connectionId: (d) => connectionId(identity.installSecret, d),
    random: opts.random ?? (() => 0.5),
    events: {
      state: (s) => (log.states.push(s), holder.hub?.setConnected(s.kind === 'online')),
      relay: (t, b) => holder.hub?.onRelay(t, b),
      presence: (on, off) => holder.hub?.onPresence(on, off),
      tokensFull: (t) => holder.hub?.onTokensFull(t),
    },
  });
  const hub = new Hub({
    clock: w.clock, identity, client, store,
    queries: { session: () => undefined, liveWithContact: (c) => log.live.has(c), ownPendingOffer: () => undefined, ownFpSmaller: () => true, sessionCount: () => log.live.size },
    events: {
      presenceChanged: () => void log.presenceChanges++,
      offer: (contactId, m, yieldGlare) => void log.offers.push({ contactId, m, yieldGlare }),
      sessionSignal: (contactId, m) => void log.sessionSignals.push({ contactId, m }),
      appSignal: (contactId, m) => void log.appSignals.push({ contactId, m }),
    },
    setTokens: (t) => client.setDesiredTokens(t),
  });
  holder.hub = hub;
  return { identity, store, client, hub, log };
}
export type Node = ReturnType<typeof makeNode>;
