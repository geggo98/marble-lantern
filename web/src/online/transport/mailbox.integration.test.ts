/**
 * The mailbox contract cases (rules K2, K3, K4 of the P4 spec; criterion 21 and the integration half of criterion 42) against the REAL
 * local service, through the PRODUCTION `MailboxPort` (`online.mailbox` of `createOnline`) over the real `SignallingClient`.
 *
 * Expected values: the mailbox table of the P3 spec ("Invite mailbox": five write-once slots; verifier `SHA-256(cap)` with `offer` and
 * `answer`, capability with the later slots; only `capA` deletes, owner decision D2; `RL_MAILBOX` 10 writes and deletes per 60 s) and the
 * outcome rules K2 and K3 of the P4 spec. The verifiers are computed here with `node:crypto`, not with the crypto module.
 *
 * Budget: one mailbox runs 10 writes and deletes in a row, then an 11th meets `RL_MAILBOX`. The service starts fresh for this file.
 * Coverage contribution: none of the unit-tested branches; this file shows that the client's request layer and the service agree.
 */
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Bytes, MailboxPort, Slot } from '../contract.ts';
import type { WebSocketLike } from './ports.ts';
import { createOnline, type OnlineCore } from './index.ts';
import { FakeBrowser } from './testing/fake-tabs.ts';
import { DEFAULT_SETTINGS, FakeStore } from './testing/fake-store.ts';
import { nodeSockets, realClock, serviceFixture } from './testing/integration.ts';
import { IDENTITY_A, IDENTITY_B } from './testing/node.ts';

const svc = serviceFixture();
const svc2 = serviceFixture();
let pauseOnline: OnlineCore | undefined;
beforeAll(async () => {
  await svc.start();
}, 90_000);
afterAll(async () => {
  online?.shutdown();
  await svc.stop();
});

const sha = (b: Bytes): Bytes => new Uint8Array(createHash('sha256').update(b).digest());
const rnd = (n: number): Bytes => new Uint8Array(randomBytes(n));
const same = (a: Bytes | null, b: Bytes): boolean => a !== null && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

/** An installation without a presence need ("Show me online only in the lobby"): only `needPairing` opens its connection. */
async function install(s: { url: string; origin: string }, identity: typeof IDENTITY_A, opened?: () => void): Promise<OnlineCore> {
  const store = new FakeStore(identity);
  store.settingsValue = { ...DEFAULT_SETTINGS, lobbyOnly: true };
  const record = (ws: WebSocketLike): void => {
    const send = ws.send.bind(ws);
    ws.send = (data: string): void => (sentFrames.push({ at: Date.now(), text: data }), send(data));
    opened?.();
  };
  return createOnline({ store, signalUrl: s.url, sockets: nodeSockets(s.origin, undefined, record), clock: realClock, tabs: new FakeBrowser().tab() });
}
/** Every frame that the clients of this file sent, with the time. */
const sentFrames: { at: number; text: string }[] = [];
let online: OnlineCore | undefined;
async function port(skip: (n: string) => never): Promise<MailboxPort> {
  const s = svc.get(skip);
  online ??= await install(s, IDENTITY_A);
  return online.mailbox;
}

describe('one mailbox, the cases of criterion 21 (K2, K3) and the delete rule (D2), in the order of the table', () => {
  const id = rnd(32);
  const capA = rnd(32);
  const capB = rnd(32);
  const blob = { offer: rnd(300), answer: rnd(200), confirm: rnd(120), sasOkB: rnd(90) };
  let release: (() => void) | undefined;

  it('a read of an unknown mailbox is gone (a read costs no RL_MAILBOX token)', async (ctx) => {
    const p = await port(ctx.skip);
    release = p.needPairing();
    expect(await p.read(rnd(32))).toEqual({ kind: 'gone' });
  });

  it('offer: ok gives accepted, and a read shows the bytes in `offer` and null in the other four slots', async (ctx) => {
    const p = await port(ctx.skip);
    expect(await p.write(id, 'offer', blob.offer, { verifier: sha(capA) })).toEqual({ kind: 'accepted' });
    const r = await p.read(id);
    expect(r.kind).toBe('slots');
    if (r.kind !== 'slots') return;
    expect(same(r.slots.offer, blob.offer)).toBe(true);
    for (const s of ['answer', 'confirm', 'sasOkB', 'sasOkA'] as Slot[]) expect(r.slots[s]).toBeNull();
  });

  it('K2: slot_taken and a read with the same bytes gives accepted; with other bytes, final taken; the slot keeps the first bytes', async (ctx) => {
    const p = await port(ctx.skip);
    expect(await p.write(id, 'offer', blob.offer, { verifier: sha(capA) })).toEqual({ kind: 'accepted' });
    expect(await p.write(id, 'offer', rnd(300), { verifier: sha(capA) })).toEqual({ kind: 'final', reason: 'taken' });
    const r = await p.read(id);
    expect(r.kind === 'slots' && same(r.slots.offer, blob.offer)).toBe(true);
  });

  it('answer with the verifier of capB is accepted; confirm with a wrong capability is final bad-capability; sasOkB before confirm is retry (out_of_order)', async (ctx) => {
    const p = await port(ctx.skip);
    expect(await p.write(id, 'answer', blob.answer, { verifier: sha(capB) })).toEqual({ kind: 'accepted' });
    expect(await p.write(id, 'confirm', rnd(50), { cap: rnd(32) })).toEqual({ kind: 'final', reason: 'bad-capability' });
    const early = await p.write(id, 'sasOkB', blob.sasOkB, { cap: capB });
    expect(early.kind).toBe('retry'); // out_of_order: every other refusal is retry (K2)
    const r = await p.read(id);
    expect(r.kind === 'slots' && r.slots.confirm === null && r.slots.sasOkB === null).toBe(true); // refusals changed nothing
  });

  it('confirm with capA is accepted', async (ctx) => {
    const p = await port(ctx.skip);
    expect(await p.write(id, 'confirm', blob.confirm, { cap: capA })).toEqual({ kind: 'accepted' });
  });

  it('D2: a delete with capB is refused and changes nothing; a delete with capA deletes; then read, write and delete give gone', async (ctx) => {
    const p = await port(ctx.skip);
    expect(await p.deleteOnce(id, capB)).toEqual({ kind: 'refused' });
    const r = await p.read(id);
    expect(r.kind === 'slots' && same(r.slots.confirm, blob.confirm)).toBe(true);
    expect(await p.deleteOnce(id, capA)).toEqual({ kind: 'deleted' });
    expect(await p.read(id)).toEqual({ kind: 'gone' });
    expect(await p.write(id, 'sasOkB', blob.sasOkB, { cap: capB })).toEqual({ kind: 'final', reason: 'gone' });
  });

  it('K4: without a need and without a connection a call resolves at once with retry, deleteOnce with unknown, and no socket opens', async (ctx) => {
    const s = svc.get(ctx.skip);
    let opened = 0;
    const idle = await install(s, IDENTITY_B, () => void opened++);
    const t0 = Date.now();
    expect((await idle.mailbox.write(rnd(32), 'offer', rnd(10), { verifier: sha(capA) })).kind).toBe('retry');
    expect(await idle.mailbox.deleteOnce(rnd(32), capA)).toEqual({ kind: 'unknown' });
    expect(await idle.mailbox.read(rnd(32))).toMatchObject({ kind: 'retry' });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(opened).toBe(0);
    expect(idle.state().connection).toEqual({ kind: 'idle' });
    idle.shutdown();
  });
});

describe('the pause after rate_limited (K3, C2, K6) on a service of its own', () => {
  const capA = rnd(32);
  beforeAll(async () => {
    await svc2.start();
  }, 90_000);
  afterAll(async () => {
    pauseOnline?.shutdown();
    await svc2.stop();
  });

  it('K3, C2 and K6: the 11th write or delete within 60 s meets RL_MAILBOX: retry with notBefore = now + retryAfter x 1,000; no billed frame leaves before then, and a delete that waits through the pause ends with unknown at 30 s', async (ctx) => {
    const s = svc2.get(ctx.skip);
    pauseOnline = await install(s, IDENTITY_A);
    const p = pauseOnline.mailbox;
    p.needPairing();
    const t0 = Date.now();
    // a service of its own: RL_MAILBOX lets 10 writes and deletes through in 60 s, so the 11th is the first refusal
    for (let n = 1; n <= 10; n++) expect(await p.write(rnd(32), 'offer', rnd(10), { verifier: sha(capA) }), `write ${n}`).toEqual({ kind: 'accepted' });
    const r = await p.write(rnd(32), 'offer', rnd(10), { verifier: sha(capA) });
    const replyAt = Date.now();
    expect(r.kind).toBe('retry');
    if (r.kind !== 'retry') return;
    expect(r.notBefore).toBeGreaterThanOrEqual(t0 + 1000); // retryAfter is a whole number of seconds, at least 1
    expect(r.notBefore).toBeLessThanOrEqual(replyAt + 60_000 + 1000); // at most the period of 60 s from the reply (the connect delay of the service moved the first write by about 3 s)
    // The pause is longer than the 30 s of rule K6 here (10 writes in the last seconds of a 60 s period), so K6 ends the call first.
    expect(r.notBefore - replyAt, 'precondition of this case: the service pauses for more than 30 s').toBeGreaterThan(30_000);
    const d0 = Date.now();
    expect(await p.deleteOnce(rnd(32), capA)).toEqual({ kind: 'unknown' });
    expect(Date.now() - d0).toBeGreaterThanOrEqual(29_900);
    expect(Date.now() - d0).toBeLessThan(32_000);
    // rule C2: after rate_limited the client sent no billed frame until retryAfter had passed (a ping is no billed frame)
    const billed = sentFrames.filter((f) => f.at > replyAt && f.at < r.notBefore - 200 && f.text !== '{"t":"ping"}');
    expect(billed).toEqual([]);
  });
});
