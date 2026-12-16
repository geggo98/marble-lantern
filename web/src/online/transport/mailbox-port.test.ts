/**
 * The production `MailboxPort` (`online.mailbox`) against the fake signalling server (transport spec, contract rules K2, K3, K4, K6; criteria 21
 * and 22; "Mailbox requests"). The fake server is told, request by request, what to answer, so each error code of the P3 spec ("Error codes") is
 * tested without depending on the mailbox logic of the fake.
 *
 * Expected values: K2 (`accepted` after `slot_taken` only when a read shows the same bytes; `final` only for `taken`, `gone`, `bad-capability`; every
 * other refusal, no reply and a closed socket give `retry`), K3 (`notBefore = now + retryAfter x 1,000` after `rate_limited`, otherwise `now`), the
 * `deleteOnce` mapping of "Mailbox requests" (`deleted`, `gone`, `refused`, otherwise `unknown`, exactly one `mailbox.delete`), K4 (no connection and no
 * need: `retry` or `unknown` at once, no socket; with a need the call waits at most 20 s) and K6 (30 s). No value comes from the code under test.
 * Coverage contribution: all branches of `mailbox-port.ts`; the classification is also run against the real service in `mailbox.integration.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { b64urlEncode, type ServerMessage } from '../../../../signal/src/protocol.ts';
import { ConsentRequiredError } from '../consent.ts';
import type { Bytes, MailboxPort, Slot } from '../contract.ts';
import { createOnline, type OnlineCore } from './index.ts';
import { FakeBrowser } from './testing/fake-tabs.ts';
import { FakeNet } from './testing/fake-peer.ts';
import type { FakeConn } from './testing/fake-server.ts';
import { settle } from './testing/fake-clock.ts';
import { DEFAULT_SETTINGS, FakeStore } from './testing/fake-store.ts';
import { world } from './testing/helpers.ts';
import { IDENTITY_A } from './testing/node.ts';

const URL = 'wss://signal.example.test/v2/ws';
const bytes = (n: number, v: number): Bytes => new Uint8Array(n).fill(v);
const MBX = bytes(32, 1);
const BLOB = bytes(40, 7);
const AUTH = { cap: bytes(32, 2) };
const VERIFIER = { verifier: bytes(32, 3) };
type World = ReturnType<typeof world>;

/** An installation without a presence need ("Show me online only in the lobby"): only the needs that the test raises open a connection. */
async function setup(settings: Partial<typeof DEFAULT_SETTINGS> = { lobbyOnly: true }) {
  const w = world();
  w.server.opts.silent = true; // answers claims only; the test answers the mailbox requests
  const net = new FakeNet(w.clock);
  const store = new FakeStore(IDENTITY_A);
  store.settingsValue = { ...DEFAULT_SETTINGS, ...settings };
  const online: OnlineCore = await createOnline({ store, signalUrl: URL, clock: w.clock, sockets: w.server.sockets, peers: net.peers, tabs: new FakeBrowser().tab() });
  return { ...w, store, online, port: online.mailbox };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function drive(w: World, cond: () => boolean, limit = 1000): Promise<void> {
  for (let i = 0; i < limit && !cond(); i++) {
    await w.clock.advance(10);
    await settle(3);
  }
  expect(cond()).toBe(true);
}
/** Waits for the n-th frame of a type on the newest connection and returns its request id. */
async function frame(s: Setup, t: 'mailbox.write' | 'mailbox.get' | 'mailbox.delete', n = 1): Promise<{ conn: FakeConn; id: number }> {
  await drive(s, () => s.server.conns.length > 0 && s.server.last.frames(t).length >= n);
  const conn = s.server.last;
  return { conn, id: (conn.frames(t)[n - 1] as { id: number }).id };
}
const answer = (s: Setup, conn: FakeConn, m: ServerMessage): void => s.server.send(conn, m);
const err = (id: number, code: string, retryAfter?: number): ServerMessage => ({ t: 'error', id, code, ...(retryAfter === undefined ? {} : { retryAfter }) }) as ServerMessage;
const ok = (id: number): ServerMessage => ({ t: 'ok', id });
const slots = (over: Partial<Record<Slot, Bytes>>): Record<Slot, string | null> => ({
  offer: null, answer: null, confirm: null, sasOkB: null, sasOkA: null,
  ...Object.fromEntries(Object.entries(over).map(([k, v]) => [k, b64urlEncode(v)])),
});
const mailboxMsg = (id: number, over: Partial<Record<Slot, Bytes>>): ServerMessage => ({ t: 'mailbox', id, inviteId: b64urlEncode(MBX), slots: slots(over) }) as ServerMessage;
const writeCall = (p: MailboxPort) => p.write(MBX, 'confirm', BLOB, AUTH);

describe('write, criterion 21 (rules K2 and K3)', () => {
  it('ok gives accepted', async () => {
    const s = await setup();
    const rel = s.port.needPairing();
    const r = writeCall(s.port);
    const { conn, id } = await frame(s, 'mailbox.write');
    answer(s, conn, ok(id));
    expect(await r).toEqual({ kind: 'accepted' });
    rel();
  });

  it('slot_taken and a read with the same bytes in that slot gives accepted (two frames: the write, then one get)', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = writeCall(s.port);
    const w = await frame(s, 'mailbox.write');
    answer(s, w.conn, err(w.id, 'slot_taken'));
    const g = await frame(s, 'mailbox.get');
    answer(s, g.conn, mailboxMsg(g.id, { confirm: BLOB }));
    expect(await r).toEqual({ kind: 'accepted' });
    expect(w.conn.frames().filter((m) => m.t.startsWith('mailbox.')).map((m) => m.t)).toEqual(['mailbox.write', 'mailbox.get']);
  });

  it('slot_taken and a read with other bytes gives final taken; one byte of difference is enough', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = writeCall(s.port);
    const w = await frame(s, 'mailbox.write');
    answer(s, w.conn, err(w.id, 'slot_taken'));
    const g = await frame(s, 'mailbox.get');
    const other = new Uint8Array(BLOB);
    other[39] = other[39]! ^ 1;
    answer(s, g.conn, mailboxMsg(g.id, { confirm: other }));
    expect(await r).toEqual({ kind: 'final', reason: 'taken' });
  });

  it('slot_taken and a read of the empty slot (the slot content vanished) is not accepted: retry', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = writeCall(s.port);
    const w = await frame(s, 'mailbox.write');
    answer(s, w.conn, err(w.id, 'slot_taken'));
    const g = await frame(s, 'mailbox.get');
    answer(s, g.conn, mailboxMsg(g.id, {}));
    const out = await r;
    expect(out.kind).toBe('retry');
  });

  it('slot_taken and a read that answers mailbox_gone gives final gone', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = writeCall(s.port);
    const w = await frame(s, 'mailbox.write');
    answer(s, w.conn, err(w.id, 'slot_taken'));
    const g = await frame(s, 'mailbox.get');
    answer(s, g.conn, err(g.id, 'mailbox_gone'));
    expect(await r).toEqual({ kind: 'final', reason: 'gone' });
  });

  it('slot_taken and a read that fails with rate_limited retryAfter 3 gives retry with the read\'s notBefore', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = writeCall(s.port);
    const w = await frame(s, 'mailbox.write');
    answer(s, w.conn, err(w.id, 'slot_taken'));
    const g = await frame(s, 'mailbox.get');
    const now = s.clock.now();
    answer(s, g.conn, err(g.id, 'rate_limited', 3));
    expect(await r).toEqual({ kind: 'retry', notBefore: now + 3000 });
  });

  it.each([
    ['mailbox_gone', { kind: 'final', reason: 'gone' }],
    ['bad_capability', { kind: 'final', reason: 'bad-capability' }],
  ])('%s gives %j', async (code, expected) => {
    const s = await setup();
    s.port.needPairing();
    const r = writeCall(s.port);
    const { conn, id } = await frame(s, 'mailbox.write');
    answer(s, conn, err(id, code));
    expect(await r).toEqual(expected);
  });

  it('rate_limited with retryAfter 7 gives retry with notBefore = now + 7,000 (K3)', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = writeCall(s.port);
    const { conn, id } = await frame(s, 'mailbox.write');
    const now = s.clock.now();
    answer(s, conn, err(id, 'rate_limited', 7));
    expect(await r).toEqual({ kind: 'retry', notBefore: now + 7000 });
  });

  it.each(['bad_request', 'unknown_type', 'too_large', 'out_of_order', 'server_error', 'not_subscribed', 'no_peer', 'turn_unavailable'])(
    '%s gives retry with notBefore = now (K2, K3)',
    async (code) => {
      const s = await setup();
      s.port.needPairing();
      const r = writeCall(s.port);
      const { conn, id } = await frame(s, 'mailbox.write');
      const now = s.clock.now();
      answer(s, conn, err(id, code));
      expect(await r).toEqual({ kind: 'retry', notBefore: now });
    },
  );

  // UI spec, gap G8: the one refusal that says "the server's storage for invites is full" is a retry with `full: true`, so that state 10.3 can show; every other refusal stays a plain retry.
  it('mailbox_full gives retry with notBefore = now and full: true (K2, K3, G8)', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = writeCall(s.port);
    const { conn, id } = await frame(s, 'mailbox.write');
    const now = s.clock.now();
    answer(s, conn, err(id, 'mailbox_full'));
    expect(await r).toEqual({ kind: 'retry', notBefore: now, full: true });
  });

  it('no reply within 15 s gives retry; the write is not sent again on the next connection', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = writeCall(s.port);
    await frame(s, 'mailbox.write'); // leaves after the connect delay of 3 s
    await s.clock.advance(15_000 - 1);
    await settle();
    let early = false;
    void r.then(() => (early = true));
    await settle();
    expect(early).toBe(false); // 14,999 ms after the send: still waiting
    await s.clock.advance(2);
    const out = await r;
    expect(out.kind).toBe('retry');
    await s.clock.advance(120_000); // the client reconnects (a need is held)
    await settle(10);
    expect(s.server.conns.flatMap((c) => c.frames('mailbox.write'))).toHaveLength(1);
  });

  it('a socket that closes while the write waits gives retry, and the write is not sent on the next connection', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = writeCall(s.port);
    const { conn } = await frame(s, 'mailbox.write');
    s.server.closeFromServer(conn, 1006);
    expect((await r).kind).toBe('retry');
    await s.clock.advance(5000);
    await settle(10);
    expect(s.server.conns.length).toBeGreaterThan(1); // it did reconnect
    expect(s.server.conns.flatMap((c) => c.frames('mailbox.write'))).toHaveLength(1);
  });

  it('sends the verifier for offer and answer and the capability for the later slots, and base64url of the blob', async () => {
    const s = await setup();
    s.port.needPairing();
    void s.port.write(MBX, 'offer', BLOB, VERIFIER);
    const w1 = await frame(s, 'mailbox.write', 1);
    answer(s, w1.conn, ok(w1.id));
    void s.port.write(MBX, 'sasOkA', BLOB, AUTH);
    const w2 = await frame(s, 'mailbox.write', 2);
    const [m1, m2] = w1.conn.frames('mailbox.write');
    expect(m1).toMatchObject({ slot: 'offer', verifier: b64urlEncode(VERIFIER.verifier), blob: b64urlEncode(BLOB), inviteId: b64urlEncode(MBX) });
    expect(m1).not.toHaveProperty('cap');
    expect(m2).toMatchObject({ slot: 'sasOkA', cap: b64urlEncode(AUTH.cap) });
    expect(m2).not.toHaveProperty('verifier');
    expect(w2.conn).toBe(w1.conn);
  });
});

describe('read', () => {
  it('a mailbox reply gives the five slots, null for an empty one', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = s.port.read(MBX);
    const { conn, id } = await frame(s, 'mailbox.get');
    answer(s, conn, mailboxMsg(id, { offer: BLOB, sasOkB: bytes(5, 9) }));
    const out = await r;
    expect(out.kind).toBe('slots');
    if (out.kind !== 'slots') return;
    expect(Array.from(out.slots.offer!)).toEqual(Array.from(BLOB));
    expect(Array.from(out.slots.sasOkB!)).toEqual([9, 9, 9, 9, 9]);
    expect([out.slots.answer, out.slots.confirm, out.slots.sasOkA]).toEqual([null, null, null]);
  });
  it('mailbox_gone gives gone; rate_limited retryAfter 2 gives retry now + 2,000; another code gives retry now', async () => {
    const s = await setup();
    s.port.needPairing();
    const a = s.port.read(MBX);
    const f1 = await frame(s, 'mailbox.get', 1);
    answer(s, f1.conn, err(f1.id, 'mailbox_gone'));
    expect(await a).toEqual({ kind: 'gone' });
    const b = s.port.read(MBX);
    const f2 = await frame(s, 'mailbox.get', 2);
    const now = s.clock.now();
    answer(s, f2.conn, err(f2.id, 'rate_limited', 2));
    expect(await b).toEqual({ kind: 'retry', notBefore: now + 2000 });
    await s.clock.advance(2000);
    const c = s.port.read(MBX);
    const f3 = await frame(s, 'mailbox.get', 3);
    answer(s, f3.conn, err(f3.id, 'server_error'));
    expect(await c).toEqual({ kind: 'retry', notBefore: s.clock.now() });
  });
});

describe('deleteOnce, criterion 21: exactly one mailbox.delete in each case', () => {
  const cases: [string, (s: Setup, conn: FakeConn, id: number) => void, object][] = [
    ['ok', (s, c, id) => answer(s, c, ok(id)), { kind: 'deleted' }],
    ['mailbox_gone', (s, c, id) => answer(s, c, err(id, 'mailbox_gone')), { kind: 'gone' }],
    ['bad_capability', (s, c, id) => answer(s, c, err(id, 'bad_capability')), { kind: 'refused' }],
    ['rate_limited', (s, c, id) => answer(s, c, err(id, 'rate_limited', 4)), { kind: 'unknown' }],
    ['server_error', (s, c, id) => answer(s, c, err(id, 'server_error')), { kind: 'unknown' }],
    ['a closed socket', (s, c) => s.server.closeFromServer(c, 1006), { kind: 'unknown' }],
  ];
  it.each(cases)('%s', async (_name, reply, expected) => {
    const s = await setup();
    s.port.needPairing();
    const r = s.port.deleteOnce(MBX, AUTH.cap);
    const { conn, id } = await frame(s, 'mailbox.delete');
    expect(conn.frames('mailbox.delete')[0]).toMatchObject({ inviteId: b64urlEncode(MBX), cap: b64urlEncode(AUTH.cap) });
    reply(s, conn, id);
    expect(await r).toEqual(expected);
    await s.clock.advance(300_000);
    await settle(10);
    expect(s.server.conns.flatMap((c) => c.frames('mailbox.delete'))).toHaveLength(1); // never sent a second time
  });
  it('no reply within 15 s gives unknown, and the delete is not sent again', async () => {
    const s = await setup();
    s.port.needPairing();
    const r = s.port.deleteOnce(MBX, AUTH.cap);
    await frame(s, 'mailbox.delete');
    await s.clock.advance(15_100);
    expect(await r).toEqual({ kind: 'unknown' });
    await s.clock.advance(300_000);
    await settle(10);
    expect(s.server.conns.flatMap((c) => c.frames('mailbox.delete'))).toHaveLength(1);
  });
});

describe('criterion 22, rule K4: without a need, at once; with a need, it waits for the connection', () => {
  it('without a connection and without a need: retry (notBefore = now), unknown for a delete, and no socket opens', async () => {
    const s = await setup();
    expect(await writeCall(s.port)).toEqual({ kind: 'retry', notBefore: s.clock.now() });
    expect(await s.port.read(MBX)).toEqual({ kind: 'retry', notBefore: s.clock.now() });
    expect(await s.port.deleteOnce(MBX, AUTH.cap)).toEqual({ kind: 'unknown' });
    await s.clock.advance(60_000);
    await settle(10);
    expect(s.server.conns).toHaveLength(0);
    expect(s.server.attempts).toEqual([]);
  });

  it('with needPairing held the call waits for the connection (hello after 3 s) and then succeeds', async () => {
    const s = await setup();
    s.server.opts.helloDelayMs = 3000;
    s.server.opts.silent = false;
    const rel = s.port.needPairing();
    const r = s.port.write(MBX, 'offer', BLOB, VERIFIER);
    await s.clock.advance(3100 + 3000); // the hello after 3 s, then the connect delay of 3 s
    await settle(10);
    expect(await r).toEqual({ kind: 'accepted' });
    expect(s.server.conns).toHaveLength(1);
    rel();
  });

  it('with needPairing held and a service that refuses every upgrade, the call resolves with retry within 20 s and is never sent on a later connection', async () => {
    const s = await setup();
    s.server.opts.refuseUpgrade = true;
    s.port.needPairing();
    const t0 = s.clock.now();
    let outcome: unknown = null;
    void writeCall(s.port).then((o) => (outcome = o));
    let del: unknown = null;
    void s.port.deleteOnce(MBX, AUTH.cap).then((o) => (del = o));
    await s.clock.advance(20_000); // the first attempt failed before its hello: the waiting calls end then, at the latest after 20 s
    await settle(10);
    expect(outcome).toMatchObject({ kind: 'retry' });
    expect((outcome as { notBefore: number }).notBefore).toBeLessThanOrEqual(t0 + 20_000);
    expect(del).toEqual({ kind: 'unknown' });
    s.server.opts.refuseUpgrade = false;
    s.server.opts.silent = false;
    await s.clock.advance(120_000);
    await settle(10);
    expect(s.server.live).toHaveLength(1); // it did connect
    expect(s.server.conns.flatMap((c) => c.frames().filter((m) => m.t.startsWith('mailbox.')))).toEqual([]);
  });
});

describe('rule K6 and the availability signal', () => {
  it('a call resolves within 30 s even when the connection never gets its hello', async () => {
    const s = await setup();
    s.server.opts.helloDelayMs = null; // never
    s.port.needPairing();
    const t0 = s.clock.now();
    let outcome: unknown = null;
    void s.port.read(MBX).then((o) => (outcome = o));
    await s.clock.advance(30_000);
    await settle(10);
    expect(outcome).toEqual({ kind: 'retry', notBefore: expect.any(Number) });
    expect(s.clock.now() - t0).toBeLessThanOrEqual(30_000);
  });

  it('a call that waits behind a rate-limit pause of 60 s (rule C2) ends at 30 s with unknown; the delete leaves no earlier than the pause and at most once', async () => {
    const s = await setup();
    s.port.needPairing();
    const first = writeCall(s.port);
    const w = await frame(s, 'mailbox.write');
    const t0 = s.clock.now();
    answer(s, w.conn, err(w.id, 'rate_limited', 60));
    expect(await first).toEqual({ kind: 'retry', notBefore: t0 + 60_000 });
    let outcome: unknown = null;
    void s.port.deleteOnce(MBX, AUTH.cap).then((o) => (outcome = o));
    await s.clock.advance(29_999);
    await settle(10);
    expect(outcome).toBeNull(); // 29,999 ms: still within the bound
    expect(w.conn.frames('mailbox.delete')).toHaveLength(0); // C2: nothing billed leaves during the pause
    await s.clock.advance(1);
    await settle(10);
    expect(outcome).toEqual({ kind: 'unknown' }); // K6 at 30,000 ms
    await s.clock.advance(29_999);
    expect(w.conn.frames('mailbox.delete')).toHaveLength(0); // 59,999 ms after the pause began
    await s.clock.advance(2000);
    await settle(10);
    expect(w.conn.frames('mailbox.delete').length).toBeLessThanOrEqual(1); // never more than one send
  });

  it('onAvailable fires when a connection has been claimed, not before, and each connection again; the returned function unregisters', async () => {
    const s = await setup();
    let fired = 0;
    const off = s.port.onAvailable(() => void fired++);
    const rel = s.port.needPairing();
    expect(fired).toBe(0);
    await drive(s, () => s.server.live.length === 1 && s.server.last.claimed !== null);
    await drive(s, () => fired === 1);
    s.server.closeFromServer(s.server.last, 1006);
    await drive(s, () => fired === 2, 800);
    off();
    s.server.closeFromServer(s.server.last, 1006);
    await drive(s, () => s.server.live.length === 1 && s.server.last.claimed !== null, 800);
    await s.clock.advance(100);
    expect(fired).toBe(2);
    rel();
  });

  it('needPairing holds the connection while it is held and lets it go 30 s after the release', async () => {
    const s = await setup();
    const rel = s.port.needPairing();
    await drive(s, () => s.online.state().connection.kind === 'online');
    await s.clock.advance(120_000);
    expect(s.online.state().connection.kind).toBe('online');
    rel();
    await s.clock.advance(29_999);
    expect(s.online.state().connection.kind).toBe('online');
    await s.clock.advance(2);
    expect(s.online.state().connection.kind).toBe('idle');
  });

  it('after shutdown() every call rejects with ConsentRequiredError and sends nothing; needPairing and onAvailable do nothing', async () => {
    const s = await setup();
    s.port.needPairing();
    await drive(s, () => s.online.state().connection.kind === 'online');
    const frames = s.server.last.received.length;
    s.online.shutdown();
    await expect(writeCall(s.port)).rejects.toThrow(ConsentRequiredError);
    await expect(s.port.read(MBX)).rejects.toThrow(ConsentRequiredError);
    await expect(s.port.deleteOnce(MBX, AUTH.cap)).rejects.toThrow(ConsentRequiredError);
    const rel = s.port.needPairing();
    expect(typeof rel).toBe('function');
    rel();
    s.port.onAvailable(() => undefined)();
    expect(s.server.last.received.length).toBe(frames);
    expect(s.server.live).toHaveLength(0);
  });
});
