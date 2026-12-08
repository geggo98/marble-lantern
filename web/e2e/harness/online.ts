/**
 * The harness page of the browser tests of the online transport (docs/plans/2026-12-08-online-transport.spec.md, "Testing strategy",
 * "Browser suite"): it wires the real store, the real pairing runner, the real signalling client and `createOnline` in one page and exposes
 * a small `window.H` that the Playwright test drives with `page.evaluate`. It has no user interface and is no build input.
 *
 * Pairing runs through a stand-in `MailboxPort` over its own `SignallingClient` (the production port of part B does not exist yet). That
 * client and the one inside `createOnline` claim the same connection ID, so the test stops the pairing client before it starts `createOnline`.
 * Limits: one installation per page; sessions are kept by index.
 */
import { connectionId } from '../../src/online/crypto/index.ts';
import { parsePastedInvite } from '../../src/online/contacts/invite.ts';
import { createPairing, type Pairing } from '../../src/online/contacts/pairing-runner.ts';
import { openStore, optIn, type ContactsStore } from '../../src/online/contacts/store.ts';
import { createOnline, type OnlineCore, type PeerSession } from '../../src/online/transport/index.ts';
import { standInMailbox, type StandIn } from '../../src/online/transport/testing/mailbox-port.ts';
import type { Clock } from '../../src/online/contract.ts';
import type { WebSocketLike } from '../../src/online/transport/ports.ts';

const clock: Clock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};
const b64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const unhex = (h: string): Uint8Array => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const enc = new TextEncoder();
const dec = new TextDecoder();

let signalUrl = '';
let store: ContactsStore;
let pairing: Pairing;
let stand: StandIn | null = null;
let online: OnlineCore | null = null;
const sessions: { session: PeerSession; sid: string; received: string[]; openAt: number | null; log: string[] }[] = [];
const emitted: string[] = [];
const incoming: number[] = [];
const sentLog = (): { at: number; t: string }[] => (window as unknown as { __sent: { at: number; t: string }[] }).__sent;

function track(session: PeerSession): number {
  const entry = { session, sid: hex(session.sessionId), received: [] as string[], openAt: null as number | null, log: [] as string[] };
  sessions.push(entry);
  session.onMessage((body) => entry.received.push(dec.decode(body)));
  const note = (s: { kind: string }): void => {
    entry.log.push(JSON.stringify(s));
    if (s.kind === 'open' && entry.openAt === null) entry.openAt = performance.now();
  };
  note(session.state());
  session.onState(note);
  return sessions.length - 1;
}

const H = {
  /** Consent, identity, store and pairing runner; the page's own `WebSocket` is used (the browser sets the `Origin` header). */
  async boot(url: string): Promise<{ fp: string }> {
    signalUrl = url;
    // Firefox may ask the user for permission at persist(); nobody answers in a test
    StorageManager.prototype.persist = async () => false;
    await optIn('en');
    store = await openStore();
    const identity = await store.identity();
    stand = standInMailbox({
      url, clock, sockets: (u) => new WebSocket(u) as unknown as WebSocketLike,
      connectionId: (day) => connectionId(identity.installSecret, day),
    });
    pairing = createPairing({ store, mailbox: stand.port, appUrl: `${location.origin}/` });
    await pairing.start();
    return { fp: b64url(identity.fp) };
  },
  async createInvite(name: string): Promise<{ id: string; link: string }> {
    const v = await pairing.createInvite(name);
    if (v === 'contact-limit') throw new Error('contact limit');
    pairing.watch(v.id);
    for (let i = 0; i < 600; i++) {
      const link = pairing.list().find((x) => x.id === v.id)?.link;
      if (link !== undefined) return { id: v.id, link };
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('no invite link');
  },
  async answerInvite(link: string, name: string): Promise<string> {
    const invite = parsePastedInvite(link);
    if (invite === 'invalid') throw new Error('invalid invite');
    const v = await pairing.answerInvite(invite, name);
    if (v === 'contact-limit') throw new Error('contact limit');
    pairing.watch(v.id);
    return v.id;
  },
  view(id: string): { phase: string; code?: string; acceptsEntries: boolean; text?: string } | null {
    const v = pairing.list().find((x) => x.id === id);
    return v === undefined ? null : { phase: v.phase, ...(v.code !== undefined ? { code: v.code } : {}), acceptsEntries: v.acceptsEntries, ...(v.text !== undefined ? { text: v.text } : {}) };
  },
  enterCode: (id: string, typed: string) => pairing.enterCode(id, typed),
  async contacts(): Promise<{ id: string; name: string }[]> {
    return (await store.contacts()).map((c) => ({ id: c.id, name: c.name }));
  },
  stopPairing(): void {
    pairing.close();
    stand?.client.shutdown();
    stand = null;
  },
  /** The real instance: the consent gate's `createOnline` with the page's `WebSocket` and `RTCPeerConnection`. */
  async startOnline(): Promise<void> {
    online = await createOnline({ store, signalUrl });
    online.subscribe((s) => emitted.push(JSON.stringify(s)));
    online.onIncomingSession((s) => incoming.push(track(s)));
  },
  onlineState: (): unknown => online?.state() ?? null,
  expectOffer(contactId: string, sidHex: string): void {
    online!.expectOffer(contactId, unhex(sidHex), Date.now());
  },
  allowReconnect(contactId: string, allowed: boolean): void {
    online!.allowReconnect(contactId, allowed);
  },
  async connect(contactId: string, sidHex: string): Promise<number> {
    return track(await online!.connect(contactId, unhex(sidHex)));
  },
  sessions: () => sessions.map((e, i) => ({ i, contactId: e.session.contactId, role: e.session.role, sid: e.sid, state: e.session.state(), received: e.received, log: e.log, openAt: e.openAt })),
  incoming: (): number[] => [...incoming],
  async send(i: number, text: string): Promise<void> {
    await sessions[i]!.session.send(enc.encode(text));
  },
  close: (i: number, reason: 'normal' | 'player-left') => sessions[i]!.session.close(reason),
  /** The frames this page sent through its WebSocket since `from` (a `performance.now()` value) up to the first open of session `i`, pings excluded. */
  billedUntilOpen(i: number, from: number): number {
    const e = sessions[i]!;
    if (e.openAt === null) return -1;
    return sentLog().filter((f) => f.at >= from && f.at <= e.openAt! && f.t !== 'ping').length;
  },
  now: (): number => performance.now(),
  emitted: (): string[] => [...emitted],
  /** Closes every RTCPeerConnection of this page at once, without any message: the page's side of the path vanishes. */
  dropTransport(): number {
    const pcs = (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs;
    for (const pc of pcs) pc.close();
    return pcs.length;
  },
  shutdownOnline(): void {
    online?.shutdown();
  },
};
(window as unknown as { H: typeof H }).H = H;
export type Harness = typeof H;
