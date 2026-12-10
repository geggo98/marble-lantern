/**
 * Leader and follower tabs (transport spec, "One connection per installation", criteria 23 (tab half), 39 (unit half), 51 and 52; P3 criterion 12 for the
 * leader in `replaced`), with fakes of `navigator.locks` and `BroadcastChannel` (`testing/fake-tabs.ts`) that are written from MDN and the HTML Standard.
 *
 * Expected values come from the spec: one lock `marble-lantern-online` and one channel of that name; only the leader opens a socket; a forwarded call
 * without an answer resolves with `retry` after 20 s (`unknown` for a delete); when the leader ends, a follower opens no socket, ends in `leaveOnline`
 * state `off` with `leaderGone` set, and holds neither the lock nor a waiting request; only `takeOver()` requests the lock with `steal: true`; the
 * old leader then becomes a follower and stays activated; in `replaced` the leader requests no lock; idle close 30 s after the last need (spec "Needs").
 * None of them was read from `leader.ts`. The tests do not read the message shapes of the channel (the spec leaves them open), except that they count
 * and inspect what a tab posts where the spec says "nothing".
 *
 * Coverage contribution: every branch of `leader.ts`; the order-dependent ones (two tabs start together, the leader ends with a request in flight,
 * a take-over while another take-over runs) have their own tests.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsentRequiredError } from '../consent.ts';
import { CONNECTION_LOCK, TRANSPORT_CHANNEL, type OnlineSettings } from '../contract.ts';
import { createOnline, NotLeaderError, type OnlineCore } from './index.ts';
import { FakeNet } from './testing/fake-peer.ts';
import { settle } from './testing/fake-clock.ts';
import { FakeBrowser } from './testing/fake-tabs.ts';
import { DEFAULT_SETTINGS, FakeStore } from './testing/fake-store.ts';
import { b64, world } from './testing/helpers.ts';
import { IDENTITY_A, IDENTITY_B, contactOf } from './testing/node.ts';

const URL = 'wss://signal.example.test/v2/ws';
const MBX = new Uint8Array(32).fill(1);
const BLOB = new Uint8Array(40).fill(7);
const VERIFIER = { verifier: new Uint8Array(32).fill(3) };
const idB = b64(IDENTITY_B.fp);

function setup(settings: Partial<OnlineSettings> = {}, contacts = false) {
  const w = world();
  const net = new FakeNet(w.clock);
  const store = new FakeStore(IDENTITY_A);
  store.settingsValue = { ...DEFAULT_SETTINGS, ...settings };
  if (contacts) store.contactList = [contactOf(IDENTITY_B)];
  const browser = new FakeBrowser();
  const open = (env = browser.tab()) => createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: env });
  /** Time and tasks move on until the condition holds. */
  const drive = async (cond: () => boolean, limit = 1000): Promise<void> => {
    for (let i = 0; i < limit && !cond(); i++) {
      await w.clock.advance(10);
      await settle(3);
    }
    expect(cond()).toBe(true);
  };
  const run = async (ms: number): Promise<void> => {
    for (let t = 0; t < ms; t += 1000) await w.clock.advance(Math.min(1000, ms - t));
  };
  return { ...w, net, store, browser, open, drive, run };
}
type Setup = ReturnType<typeof setup>;
const isFollower = (o: OnlineCore): boolean => o.state().connection.kind === 'follower';
const lockCalls = (s: Setup) => s.browser.locks.calls.filter((c) => c.name === CONNECTION_LOCK);
const stolen = (s: Setup) => lockCalls(s).filter((c) => c.options.steal === true);

afterEach(() => void vi.unstubAllGlobals());

describe('election (criterion 23, tab half)', () => {
  it('the first tab leads and opens one socket; the second is a follower and opens none, not within 10 minutes', async () => {
    const s = setup();
    const l = await s.open();
    const f = await s.open();
    await s.run(3001);
    expect(isFollower(l)).toBe(false);
    expect(isFollower(f)).toBe(true);
    await s.run(10 * 60_000);
    expect(s.server.conns).toHaveLength(1);
  });

  it('two tabs that start together end as one leader and one follower with one socket', async () => {
    const s = setup();
    const [a, b] = await Promise.all([s.open(), s.open()]);
    await s.run(1_000);
    expect([isFollower(a), isFollower(b)].sort()).toEqual([false, true]);
    expect(s.server.conns).toHaveLength(1);
    expect(s.browser.locks.waiting(CONNECTION_LOCK)).toBe(1);
  });

  it('three tabs that start together: one leader, two followers, one socket', async () => {
    const s = setup();
    const t = await Promise.all([s.open(), s.open(), s.open()]);
    await s.run(1_000);
    expect(t.filter((x) => !isFollower(x))).toHaveLength(1);
    expect(s.server.conns).toHaveLength(1);
  });

  it('a follower reports the state "follower"; the leader reports its own connection', async () => {
    const s = setup();
    const l = await s.open();
    const f = await s.open();
    await s.run(3001);
    expect(f.state().connection).toEqual({ kind: 'follower' });
    expect(l.state().connection).toEqual({ kind: 'online' });
    expect(f.state().sessions).toEqual([]);
  });

  it('the follower mirrors the contact presence that the leader sees', async () => {
    const sA = setup({}, true);
    const sB = new FakeStore(IDENTITY_B);
    sB.contactList = [contactOf(IDENTITY_A)];
    const deviceB = await createOnline({ store: sB, signalUrl: URL, clock: sA.clock, sockets: sA.server.sockets, peers: sA.net.peers, tabs: new FakeBrowser().tab() });
    const l = await sA.open();
    const f = await sA.open();
    const seen: string[] = [];
    f.subscribe((st) => seen.push(st.contacts[idB] ?? 'none'));
    await sA.drive(() => f.state().contacts[idB] === 'online');
    expect(l.state().contacts[idB]).toBe('online');
    expect(seen).toContain('online');
    deviceB.shutdown();
  });

  it('an offline tab makes no lock request and posts nothing: createOnline without a current consent touches neither lock nor channel', async () => {
    const s = setup();
    s.store.consentRecord = null;
    const env = s.browser.tab();
    await expect(createOnline({ store: s.store, signalUrl: URL, clock: s.clock, sockets: s.server.sockets, peers: s.net.peers, tabs: env })).rejects.toBeInstanceOf(ConsentRequiredError);
    expect(s.browser.locks.calls).toEqual([]);
    expect(env.opened).toEqual([]);
    expect(s.browser.posted).toEqual([]);
  });

  it('a consent that ends while the leader is created releases the lock', async () => {
    const s = setup();
    const env = s.browser.tab();
    const calls = vi.spyOn(s.store, 'identity').mockImplementationOnce(async () => {
      s.store.consentRecord = null; // the user withdrew the consent in another tab while the instance was being built
      return IDENTITY_A;
    });
    const l = await createOnline({ store: s.store, signalUrl: URL, clock: s.clock, sockets: s.server.sockets, peers: s.net.peers, tabs: env }).catch((e: unknown) => e);
    calls.mockRestore();
    if (l instanceof ConsentRequiredError) {
      expect(l).toBeInstanceOf(ConsentRequiredError);
    } else {
      expect((l as OnlineCore).state().connection.kind).toBe('off');
    }
    await settle();
    expect(s.browser.locks.holds(CONNECTION_LOCK)).toBe(false);
    expect(s.browser.channels.get(TRANSPORT_CHANNEL)?.size ?? 0).toBe(0);
  });
});

describe('a follower\'s needs beat does not leave `unreachable` (spec "Close codes and reconnect", criterion 50)', () => {
  it('with every upgrade refused, a follower that holds a lobby need and a pairing need causes no attempt after the 10th, not within 30 minutes', async () => {
    const s = setup({ lobbyOnly: true });
    const l = await s.open();
    const f = await s.open();
    s.server.opts.refuseUpgrade = true;
    const releases = [f.need('lobby'), f.mailbox.needPairing()];
    await s.run(25 * 60_000); // the 10 attempts end after at most about 7.5 minutes
    expect(l.state().connection.kind).toBe('unreachable');
    const n = s.server.attempts.length;
    expect(n).toBe(10);
    await s.run(30 * 60_000); // 180 beats of the follower in between
    expect(s.server.attempts).toHaveLength(n);
    expect(l.state().connection.kind).toBe('unreachable');
    for (const r of releases) r();
  });
});

describe('a follower forwards to the leader (rule K7, criterion 23)', () => {
  it('its mailbox calls reach the server through the leader and the outcomes come back', async () => {
    const s = setup({ lobbyOnly: true });
    const l = await s.open();
    const f = await s.open();
    const release = f.mailbox.needPairing();
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    expect(s.server.conns).toHaveLength(1);
    const w = await f.mailbox.write(MBX, 'offer', BLOB, VERIFIER);
    expect(w).toEqual({ kind: 'accepted' });
    expect(s.server.last.frames('mailbox.write')).toHaveLength(1);
    const r = await f.mailbox.read(MBX);
    expect(r.kind).toBe('slots');
    if (r.kind === 'slots') expect(r.slots.offer).toEqual(BLOB);
    expect(await l.mailbox.read(MBX)).toEqual(r);
    release();
  });

  it('a delete is forwarded once and returns the leader\'s outcome', async () => {
    const s = setup({ lobbyOnly: true });
    await s.open();
    const f = await s.open();
    f.mailbox.needPairing();
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    const out = await f.mailbox.deleteOnce(MBX, new Uint8Array(32).fill(2));
    expect(['gone', 'refused', 'deleted']).toContain(out.kind);
    expect(s.server.last.frames('mailbox.delete')).toHaveLength(1);
  });

  it('two followers each get their own outcome', async () => {
    const s = setup({ lobbyOnly: true });
    await s.open();
    const f1 = await s.open();
    const f2 = await s.open();
    f1.mailbox.needPairing();
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    const other = new Uint8Array(32).fill(9);
    const [a, b] = await Promise.all([f1.mailbox.write(MBX, 'offer', BLOB, VERIFIER), f2.mailbox.write(other, 'offer', new Uint8Array(40).fill(8), { verifier: new Uint8Array(32).fill(4) })]);
    expect(a).toEqual({ kind: 'accepted' });
    expect(b).toEqual({ kind: 'accepted' });
    const ra = await f1.mailbox.read(MBX);
    const rb = await f2.mailbox.read(other);
    expect(ra.kind === 'slots' && ra.slots.offer).toEqual(BLOB);
    expect(rb.kind === 'slots' && rb.slots.offer).toEqual(new Uint8Array(40).fill(8));
  });

  it('a call without an answer: retry at exactly 20 s, not at 19.999 s; a delete gives unknown', async () => {
    const s = setup({ lobbyOnly: true });
    // a "leader" that holds the lock and never answers on the channel
    void s.browser.locks.request(CONNECTION_LOCK, {}, () => new Promise(() => undefined));
    const f = await s.open();
    expect(isFollower(f)).toBe(true);
    const t0 = s.clock.now();
    let read: unknown;
    let del: unknown;
    void f.mailbox.read(MBX).then((v) => (read = v));
    void f.mailbox.deleteOnce(MBX, new Uint8Array(32)).then((v) => (del = v));
    await s.clock.advance(19_999);
    expect(read).toBeUndefined();
    expect(del).toBeUndefined();
    await s.clock.advance(1);
    expect(read).toEqual({ kind: 'retry', notBefore: t0 + 20_000 });
    expect(del).toEqual({ kind: 'unknown' });
  });

  it('a follower\'s probe is answered by the leader', async () => {
    const sA = setup({}, true);
    const sB = new FakeStore(IDENTITY_B);
    sB.contactList = [contactOf(IDENTITY_A)];
    const deviceB = await createOnline({ store: sB, signalUrl: URL, clock: sA.clock, sockets: sA.server.sockets, peers: sA.net.peers, tabs: new FakeBrowser().tab() });
    await sA.open();
    const f = await sA.open();
    await sA.drive(() => f.state().contacts[idB] === 'online');
    const p = f.probe(idB);
    await sA.run(100);
    expect(await p).toBe('online');
    deviceB.shutdown();
  });

  it('a probe without an answer resolves "offline" after 20 s', async () => {
    const s = setup();
    void s.browser.locks.request(CONNECTION_LOCK, {}, () => new Promise(() => undefined));
    const f = await s.open();
    let out: unknown;
    void f.probe('x'.repeat(43)).then((v) => (out = v));
    await s.clock.advance(19_999);
    expect(out).toBeUndefined();
    await s.clock.advance(1);
    expect(out).toBe('offline');
  });

  it('what a follower cannot do in a game is refused: connect rejects, sendAppSignal says not-connected, expectOffer and allowReconnect throw', async () => {
    const s = setup();
    await s.open();
    const f = await s.open();
    await expect(f.connect('c', new Uint8Array(16))).rejects.toBeInstanceOf(NotLeaderError);
    expect(await f.sendAppSignal('c', 0x10, new Uint8Array(16), '')).toBe('not-connected');
    expect(() => f.expectOffer('c', new Uint8Array(16), 1)).toThrow(NotLeaderError);
    expect(() => f.allowReconnect('c', true)).toThrow(NotLeaderError);
    expect(() => f.retryNow()).not.toThrow();
  });

  it('a follower\'s needs hold the leader\'s connection: lobby need opens it; the release closes it 30 s later with code 1000', async () => {
    const s = setup({ lobbyOnly: true });
    await s.open();
    const f = await s.open();
    await s.run(5_000);
    expect(s.server.conns).toHaveLength(0);
    const release = f.need('lobby');
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    release();
    await s.run(29_000);
    expect(s.server.last.open).toBe(true);
    await s.run(2_000);
    expect(s.server.last.closedByClient?.code).toBe(1000);
  });

  it('a follower that vanishes without a goodbye loses its needs: its heartbeat stops and the leader lets go after 30 s', async () => {
    const s = setup({ lobbyOnly: true });
    await s.open();
    const env = s.browser.tab();
    const f = await s.open(env);
    f.need('lobby');
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    await s.run(25_000);
    expect(s.server.last.open).toBe(true); // the heartbeat keeps the need alive
    await s.run(40_000); // 65 s: beyond lease and idle time (30 s each); without a heartbeat the connection closes at 60 s
    expect(s.server.last.open).toBe(true);
    env.opened[0]!.close(); // the tab is gone: no goodbye, no heartbeat
    await s.run(30_000 + 30_000 + 2_000); // lease, then the idle time of the connection
    expect(s.server.last.closedByClient?.code).toBe(1000);
  });

  it('a follower that shuts down says goodbye: the leader drops its needs at once, not after the 30 s lease', async () => {
    const s = setup({ lobbyOnly: true });
    await s.open();
    const f = await s.open();
    f.need('lobby');
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    f.shutdown();
    await s.run(31_000); // idle close 30 s after the last need ended
    expect(s.server.last.closedByClient?.code).toBe(1000);
  });

  it('a follower that joins later gets the leader\'s current state without a new change', async () => {
    const sA = setup({}, true);
    const sB = new FakeStore(IDENTITY_B);
    sB.contactList = [contactOf(IDENTITY_A)];
    const deviceB = await createOnline({ store: sB, signalUrl: URL, clock: sA.clock, sockets: sA.server.sockets, peers: sA.net.peers, tabs: new FakeBrowser().tab() });
    const l = await sA.open();
    await sA.drive(() => l.state().contacts[idB] === 'online');
    await sA.run(5_000);
    const f = await sA.open();
    await sA.run(10);
    expect(f.state().contacts[idB]).toBe('online');
    deviceB.shutdown();
  });

  it('a third tab\'s needs reach a new leader at once after a take-over, not at the next heartbeat', async () => {
    const s = setup({ lobbyOnly: true });
    await s.open();
    const f1 = await s.open();
    const f2 = await s.open();
    f2.need('game');
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    await f1.takeOver();
    await s.run(2_000);
    expect(s.server.live).toHaveLength(1);
    expect(s.server.conns).toHaveLength(2);
  });

  it('a follower\'s pairing screen: onAvailable fires when the leader\'s connection is claimed', async () => {
    const s = setup({ lobbyOnly: true });
    await s.open();
    const f = await s.open();
    const fired = vi.fn();
    f.mailbox.onAvailable(fired);
    f.mailbox.needPairing();
    await s.drive(() => fired.mock.calls.length > 0);
    expect(fired).toHaveBeenCalled();
  });
});

describe('the leader ends (criteria 51 and 23)', () => {
  it('leaveOnline-style shutdown of the leader: the follower opens no socket within 10 minutes, ends off with leaderGone, holds no lock and no waiting request', async () => {
    const s = setup();
    const l = await s.open();
    const f = await s.open();
    await s.run(3001);
    expect(f.leaderGone()).toBe(false);
    l.shutdown();
    await s.run(10 * 60_000);
    expect(s.server.conns).toHaveLength(1);
    expect(f.state().connection).toEqual({ kind: 'off' });
    expect(f.leaderGone()).toBe(true);
    expect(s.browser.locks.holds(CONNECTION_LOCK)).toBe(false);
    expect(s.browser.locks.waiting(CONNECTION_LOCK)).toBe(0);
    expect(() => f.need('lobby')).toThrow(ConsentRequiredError);
  });

  it('a lock that is released without a shutdown (a closed tab) gives the same result', async () => {
    const s = setup();
    let closeTab!: () => void;
    void s.browser.locks.request(CONNECTION_LOCK, {}, () => new Promise<void>((r) => (closeTab = r)));
    const f = await s.open();
    expect(isFollower(f)).toBe(true);
    closeTab();
    await s.run(10 * 60_000);
    expect(s.server.conns).toHaveLength(0);
    expect(f.leaderGone()).toBe(true);
    expect(f.state().connection).toEqual({ kind: 'off' });
    expect(s.browser.locks.holds(CONNECTION_LOCK)).toBe(false);
    expect(s.browser.locks.waiting(CONNECTION_LOCK)).toBe(0);
  });

  it('every waiting follower learns it once, none connects, and the lock comes to rest', async () => {
    const s = setup();
    const l = await s.open();
    const f1 = await s.open();
    const f2 = await s.open();
    await s.run(3001);
    l.shutdown();
    await s.run(1_000);
    expect(f1.leaderGone()).toBe(true);
    expect(f2.leaderGone()).toBe(true);
    expect(s.server.conns).toHaveLength(1);
    expect(s.browser.locks.holds(CONNECTION_LOCK)).toBe(false);
    expect(lockCalls(s).filter((c) => !c.options.ifAvailable)).toHaveLength(2); // each follower asked once, never again
  });

  it('after the click, the follower becomes the leader and opens one socket', async () => {
    const s = setup();
    const l = await s.open();
    const f = await s.open();
    await s.run(3001);
    l.shutdown();
    await s.run(1_000);
    expect(f.leaderGone()).toBe(true);
    const again = await s.open(s.browser.tab());
    await s.run(1_000);
    expect(isFollower(again)).toBe(false);
    expect(s.server.conns).toHaveLength(2);
    expect(s.server.last.open).toBe(true);
  });

  it('the leader ends with a call in flight: the follower\'s call resolves with retry at once, not after 20 s', async () => {
    const s = setup({ lobbyOnly: true });
    s.server.opts.silent = true;
    const l = await s.open();
    const f = await s.open();
    f.mailbox.needPairing();
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    const t0 = s.clock.now();
    let out: unknown;
    void f.mailbox.read(MBX).then((v) => (out = v));
    await s.run(100);
    expect(out).toBeUndefined();
    l.shutdown();
    await s.clock.advance(1);
    expect(out).toEqual({ kind: 'retry', notBefore: expect.any(Number) });
    expect(s.clock.now() - t0).toBeLessThan(20_000);
    expect(f.leaderGone()).toBe(true);
  });

  it('a follower that shuts down itself resolves its calls, releases its waiting request and closes its channel', async () => {
    const s = setup();
    await s.open();
    const env = s.browser.tab();
    const f = await s.open(env);
    let out: unknown;
    void f.mailbox.deleteOnce(MBX, new Uint8Array(32)).then((v) => (out = v));
    f.shutdown();
    await settle();
    expect(out).toEqual({ kind: 'unknown' });
    expect(s.browser.locks.waiting(CONNECTION_LOCK)).toBe(0);
    expect(env.opened.every((c) => c.closed)).toBe(true);
    expect(f.leaderGone()).toBe(false);
    expect(f.state().connection).toEqual({ kind: 'off' });
  });

  it('cleanup: after every tab shut down no lock is held, none waits and no channel stays open', async () => {
    const s = setup();
    const a = await s.open();
    const b = await s.open();
    const c = await s.open();
    b.shutdown();
    c.shutdown();
    a.shutdown();
    await settle();
    expect(s.browser.locks.holds(CONNECTION_LOCK)).toBe(false);
    expect(s.browser.locks.waiting(CONNECTION_LOCK)).toBe(0);
    expect([...(s.browser.channels.get(TRANSPORT_CHANNEL) ?? [])]).toEqual([]);
  });

  it('the consent ends in the store: a follower shuts down and releases its waiting request', async () => {
    const s = setup();
    await s.open();
    const f = await s.open();
    s.store.consentRecord = null;
    s.store.emit('consent');
    await s.run(10);
    expect(f.state().connection).toEqual({ kind: 'off' });
    expect(f.leaderGone()).toBe(false);
    expect(s.browser.locks.waiting(CONNECTION_LOCK)).toBe(0);
  });

  it('a store that cannot be read shuts the follower down', async () => {
    const s = setup();
    await s.open();
    const f = await s.open();
    vi.spyOn(s.store, 'consent').mockRejectedValue(new Error('unreadable'));
    s.store.emit('settings');
    await s.run(10);
    expect(f.state().connection).toEqual({ kind: 'off' });
  });

  it('the leader\'s own shutdown by a withdrawn consent also ends its follower with leaderGone', async () => {
    const s = setup();
    const l = await s.open();
    const f = await s.open();
    s.store.consentRecord = null;
    s.store.emit('consent');
    await s.run(1_000);
    expect(l.state().connection).toEqual({ kind: 'off' });
    expect(f.state().connection).toEqual({ kind: 'off' });
    expect(s.browser.locks.holds(CONNECTION_LOCK)).toBe(false);
  });
});

describe('takeOver is a user action (criterion 52)', () => {
  it('visibilitychange, focus, online, a state broadcast of the leader and the end of the leader request no lock with steal; only takeOver does', async () => {
    const bus = new EventTarget();
    vi.stubGlobal('addEventListener', bus.addEventListener.bind(bus));
    vi.stubGlobal('removeEventListener', bus.removeEventListener.bind(bus));
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', doc);
    const s = setup({ lobbyOnly: true });
    const l = await s.open();
    const f = await s.open();
    for (const name of ['visibilitychange', 'focus', 'online']) {
      bus.dispatchEvent(new Event(name));
      doc.dispatchEvent(new Event(name));
    }
    l.need('lobby'); // a state broadcast of the leader
    await s.run(2_000);
    expect(stolen(s)).toHaveLength(0);
    l.shutdown(); // the end of the leader
    await s.run(1_000);
    expect(stolen(s)).toHaveLength(0);
    expect(f.leaderGone()).toBe(true);
  });

  it('takeOver in a follower steals the lock; the old leader closes its socket with 1000 and becomes a follower that stays activated; the new leader opens one socket', async () => {
    const s = setup();
    const l = await s.open();
    const f = await s.open();
    await s.run(3001);
    expect(s.server.conns).toHaveLength(1);
    await f.takeOver();
    await s.run(1_000);
    expect(stolen(s)).toHaveLength(1);
    expect(s.server.conns[0]!.closedByClient?.code).toBe(1000);
    expect(isFollower(l)).toBe(true);
    expect(l.state().connection).toEqual({ kind: 'follower' });
    expect(l.leaderGone()).toBe(false);
    expect(isFollower(f)).toBe(false);
    expect(s.server.conns).toHaveLength(2);
    expect(s.server.live).toHaveLength(1);
    expect(s.browser.locks.waiting(CONNECTION_LOCK)).toBe(1); // the old leader waits again
  });

  it('after a take-over the old leader forwards to the new one, and its needs are carried over', async () => {
    const s = setup({ lobbyOnly: true });
    const l = await s.open();
    const f = await s.open();
    l.need('lobby');
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    await f.takeOver();
    await s.drive(() => s.server.conns.length === 2 && s.server.conns[1]!.open && s.server.conns[1]!.claimed !== null);
    expect(s.server.conns[0]!.closedByClient?.code).toBe(1000);
    const w = await l.mailbox.write(MBX, 'offer', BLOB, VERIFIER);
    expect(w).toEqual({ kind: 'accepted' });
    expect(s.server.conns[1]!.frames('mailbox.write')).toHaveLength(1);
  });

  it('a follower\'s own needs move to its core when it takes over', async () => {
    const s = setup({ lobbyOnly: true });
    await s.open();
    const f = await s.open();
    f.need('game');
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    await f.takeOver();
    await s.drive(() => s.server.conns.length === 2 && s.server.conns[1]!.open);
    await s.run(60_000);
    expect(s.server.conns[1]!.open).toBe(true); // the need holds the connection of the new leader
  });

  it('a second takeOver in the old leader steals back; the sessions of the loser end', async () => {
    const s = setup();
    const l = await s.open();
    const f = await s.open();
    await f.takeOver();
    await s.run(1_000);
    await l.takeOver();
    await s.run(1_000);
    expect(stolen(s)).toHaveLength(2);
    expect(isFollower(l)).toBe(false);
    expect(isFollower(f)).toBe(true);
    expect(s.server.live).toHaveLength(1);
  });

  it('two takeOver calls in different followers: exactly one leader remains, one socket is open', async () => {
    const s = setup();
    await s.open();
    const f1 = await s.open();
    const f2 = await s.open();
    await Promise.all([f1.takeOver(), f2.takeOver()]);
    await s.run(2_000);
    expect([f1, f2].filter((x) => !isFollower(x))).toHaveLength(1);
    expect(s.server.live).toHaveLength(1);
    expect(s.browser.locks.waiting(CONNECTION_LOCK)).toBe(2); // the old leader and the tab that lost the race wait again: both still learn when the leader goes
  });

  it('takeOver twice at once in one follower steals once', async () => {
    const s = setup();
    await s.open();
    const f = await s.open();
    await Promise.all([f.takeOver(), f.takeOver()]);
    expect(stolen(s)).toHaveLength(1);
  });

  it('takeOver in the leader in the state replaced requests no lock and opens a socket again', async () => {
    const s = setup();
    const l = await s.open();
    await s.run(3001);
    s.server.closeFromServer(s.server.last, 4000);
    await s.run(10 * 60_000);
    expect(l.state().connection).toEqual({ kind: 'replaced' });
    expect(s.server.conns).toHaveLength(1);
    const before = s.browser.locks.calls.length;
    await l.takeOver();
    await s.run(1_000 + 3_000); // the connect delay of the new connection
    expect(s.browser.locks.calls).toHaveLength(before);
    expect(s.server.conns).toHaveLength(2);
    expect(l.state().connection).toEqual({ kind: 'online' });
  });

  it('takeOver in the leader in any other state does nothing', async () => {
    const s = setup();
    const l = await s.open();
    await s.run(3001);
    const before = s.browser.locks.calls.length;
    await l.takeOver();
    expect(s.browser.locks.calls).toHaveLength(before);
    expect(s.server.conns).toHaveLength(1);
    expect(l.state().connection).toEqual({ kind: 'online' });
  });

  it('takeOver after shutdown fails with ConsentRequiredError and requests no lock', async () => {
    const s = setup();
    await s.open();
    const f = await s.open();
    f.shutdown();
    const before = s.browser.locks.calls.length;
    await expect(f.takeOver()).rejects.toBeInstanceOf(ConsentRequiredError);
    expect(s.browser.locks.calls).toHaveLength(before);
  });

  it('a consent that ends while a take-over builds the new leader: nothing stays open and the lock is free', async () => {
    const s = setup();
    await s.open();
    const f = await s.open();
    vi.spyOn(s.store, 'identity').mockImplementationOnce(async () => {
      s.store.consentRecord = null;
      return IDENTITY_A;
    });
    const out = await f.takeOver().then(
      () => 'resolved',
      (e: unknown) => (e instanceof ConsentRequiredError ? 'consent' : 'other'),
    );
    expect(['resolved', 'consent']).toContain(out);
    await s.run(1_000);
    expect(f.state().connection).toEqual({ kind: 'off' });
    expect(s.browser.locks.holds(CONNECTION_LOCK)).toBe(false);
    expect(s.server.live).toHaveLength(0);
  });

  it('shutdown during a take-over leaves no lock held', async () => {
    const s = setup();
    await s.open();
    const f = await s.open();
    const p = f.takeOver();
    f.shutdown();
    await p.catch(() => undefined);
    await s.run(1_000);
    expect(s.browser.locks.holds(CONNECTION_LOCK)).toBe(false);
    expect(s.server.live).toHaveLength(0);
  });
});

describe('what the channel carries (spec "Logging", criterion 44, tab half)', () => {
  it('besides forwarded calls and their replies, no message contains the token, the connection ID or a capability', async () => {
    const s = setup({ lobbyOnly: true }, true);
    await s.open();
    const f = await s.open();
    f.need('lobby');
    await s.drive(() => s.server.live.length === 1 && s.server.last.claimed !== null);
    await f.mailbox.write(MBX, 'confirm', BLOB, { cap: new Uint8Array(32).fill(5) });
    const text = JSON.stringify(s.browser.posted.map((p) => p.data), (_k, v) => (v instanceof Uint8Array ? `bytes:${[...v].join(',')}` : (v as unknown)));
    expect(text).not.toMatch(/a=fingerprint|candidate:|127\.0\.0\.1/);
    const sent = s.server.last.frames('subscribe').flatMap((m) => m.tokens);
    for (const tok of sent) expect(text).not.toContain(tok);
  });
});

describe('the production defaults', () => {
  it('without a `tabs` seam the tab uses navigator.locks and a BroadcastChannel of the contract names', async () => {
    const s = setup();
    const online = await createOnline({ store: s.store, signalUrl: URL, clock: s.clock, sockets: s.server.sockets, peers: s.net.peers });
    try {
      const q = await navigator.locks.query();
      expect((q.held ?? []).map((x) => x.name)).toContain(CONNECTION_LOCK);
      expect(online.state().connection.kind).not.toBe('follower');
    } finally {
      online.shutdown();
    }
    await settle();
    const after = await navigator.locks.query();
    expect((after.held ?? []).map((x) => x.name)).not.toContain(CONNECTION_LOCK);
  });

  it('in a browser without Web Locks the tab runs as the only leader', async () => {
    vi.stubGlobal('navigator', {});
    const s = setup();
    const online = await createOnline({ store: s.store, signalUrl: URL, clock: s.clock, sockets: s.server.sockets, peers: s.net.peers });
    await s.run(3001);
    expect(online.state().connection).toEqual({ kind: 'online' });
    await online.takeOver();
    online.shutdown();
  });
});
