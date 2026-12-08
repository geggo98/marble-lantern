/**
 * The mailbox contract cases (rules K2, K3, K4 of the P4 spec; criterion 21 and the integration half of criterion 42) against the REAL
 * local service, through the stand-in `MailboxPort` over the real `SignallingClient`.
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
import { standInMailbox, type StandIn } from './testing/mailbox-port.ts';
import { nodeSockets, realClock, serviceFixture } from './testing/integration.ts';

const svc = serviceFixture();
beforeAll(async () => {
  await svc.start();
}, 90_000);
afterAll(async () => {
  stand?.client.shutdown();
  await svc.stop();
});

const sha = (b: Bytes): Bytes => new Uint8Array(createHash('sha256').update(b).digest());
const rnd = (n: number): Bytes => new Uint8Array(randomBytes(n));
const same = (a: Bytes | null, b: Bytes): boolean => a !== null && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

let stand: StandIn | undefined;
function port(skip: (n: string) => never): MailboxPort {
  const s = svc.get(skip);
  stand ??= standInMailbox({ url: s.url, sockets: nodeSockets(s.origin), clock: realClock, connectionId: async () => rnd(16), random: () => 0.5 });
  return stand.port;
}

describe('one mailbox, the cases of criterion 21 (K2, K3) and the delete rule (D2), in the order of the table', () => {
  const id = rnd(32);
  const capA = rnd(32);
  const capB = rnd(32);
  const blob = { offer: rnd(300), answer: rnd(200), confirm: rnd(120), sasOkB: rnd(90) };
  let release: (() => void) | undefined;

  it('a read of an unknown mailbox is gone (a read costs no RL_MAILBOX token)', async (ctx) => {
    const p = port(ctx.skip);
    release = p.needPairing();
    expect(await p.read(rnd(32))).toEqual({ kind: 'gone' });
  });

  it('offer: ok gives accepted, and a read shows the bytes in `offer` and null in the other four slots', async (ctx) => {
    const p = port(ctx.skip);
    expect(await p.write(id, 'offer', blob.offer, { verifier: sha(capA) })).toEqual({ kind: 'accepted' });
    const r = await p.read(id);
    expect(r.kind).toBe('slots');
    if (r.kind !== 'slots') return;
    expect(same(r.slots.offer, blob.offer)).toBe(true);
    for (const s of ['answer', 'confirm', 'sasOkB', 'sasOkA'] as Slot[]) expect(r.slots[s]).toBeNull();
  });

  it('K2: slot_taken and a read with the same bytes gives accepted; with other bytes, final taken; the slot keeps the first bytes', async (ctx) => {
    const p = port(ctx.skip);
    expect(await p.write(id, 'offer', blob.offer, { verifier: sha(capA) })).toEqual({ kind: 'accepted' });
    expect(await p.write(id, 'offer', rnd(300), { verifier: sha(capA) })).toEqual({ kind: 'final', reason: 'taken' });
    const r = await p.read(id);
    expect(r.kind === 'slots' && same(r.slots.offer, blob.offer)).toBe(true);
  });

  it('answer with the verifier of capB is accepted; confirm with a wrong capability is final bad-capability; sasOkB before confirm is retry (out_of_order)', async (ctx) => {
    const p = port(ctx.skip);
    expect(await p.write(id, 'answer', blob.answer, { verifier: sha(capB) })).toEqual({ kind: 'accepted' });
    expect(await p.write(id, 'confirm', rnd(50), { cap: rnd(32) })).toEqual({ kind: 'final', reason: 'bad-capability' });
    const early = await p.write(id, 'sasOkB', blob.sasOkB, { cap: capB });
    expect(early.kind).toBe('retry'); // out_of_order: every other refusal is retry (K2)
    const r = await p.read(id);
    expect(r.kind === 'slots' && r.slots.confirm === null && r.slots.sasOkB === null).toBe(true); // refusals changed nothing
  });

  it('confirm with capA is accepted', async (ctx) => {
    const p = port(ctx.skip);
    expect(await p.write(id, 'confirm', blob.confirm, { cap: capA })).toEqual({ kind: 'accepted' });
  });

  it('D2: a delete with capB is refused and changes nothing; a delete with capA deletes; then read, write and delete give gone', async (ctx) => {
    const p = port(ctx.skip);
    expect(await p.deleteOnce(id, capB)).toEqual({ kind: 'refused' });
    const r = await p.read(id);
    expect(r.kind === 'slots' && same(r.slots.confirm, blob.confirm)).toBe(true);
    expect(await p.deleteOnce(id, capA)).toEqual({ kind: 'deleted' });
    expect(await p.read(id)).toEqual({ kind: 'gone' });
    expect(await p.write(id, 'sasOkB', blob.sasOkB, { cap: capB })).toEqual({ kind: 'final', reason: 'gone' });
  });

  it('K3 and C2: the 11th write or delete within 60 s meets RL_MAILBOX: retry with notBefore = now + retryAfter x 1,000; the next request waits until then', async (ctx) => {
    const p = port(ctx.skip);
    const t0 = Date.now();
    // writes and deletes so far: offer, offer(same), offer(other), answer, confirm(bad), sasOkB(early), confirm, delete(capB), delete(capA), sasOkB(gone) = 10
    const r = await p.write(rnd(32), 'offer', rnd(10), { verifier: sha(capA) });
    expect(r.kind).toBe('retry');
    if (r.kind !== 'retry') return;
    expect(r.notBefore).toBeGreaterThanOrEqual(t0 + 1000); // retryAfter is a whole number of seconds, at least 1
    expect(r.notBefore).toBeLessThanOrEqual(t0 + 60_000 + 5000); // at most the period of 60 s
    // rule C2: after rate_limited the client sends no billed frame until retryAfter has passed; the delete waits, then finds the mailbox gone (deleted above)
    expect(await p.deleteOnce(id, capA)).toEqual({ kind: 'gone' });
    expect(Date.now()).toBeGreaterThanOrEqual(r.notBefore - 100);
  });

  it('K4: without a need and without a connection a call resolves at once with retry, deleteOnce with unknown, and no socket opens', async (ctx) => {
    const s = svc.get(ctx.skip);
    let opened = 0;
    const sockets = nodeSockets(s.origin, undefined, () => void opened++);
    const idle = standInMailbox({ url: s.url, sockets, clock: realClock, connectionId: async () => rnd(16), random: () => 0.5 });
    const t0 = Date.now();
    expect((await idle.port.write(rnd(32), 'offer', rnd(10), { verifier: sha(capA) })).kind).toBe('retry');
    expect(await idle.port.deleteOnce(rnd(32), capA)).toEqual({ kind: 'unknown' });
    expect(await idle.port.read(rnd(32))).toMatchObject({ kind: 'retry' });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(opened).toBe(0);
    expect(idle.client.state()).toEqual({ kind: 'idle' });
  });
});
