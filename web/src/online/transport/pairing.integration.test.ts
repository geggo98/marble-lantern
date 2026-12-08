/**
 * P2's pairing runner over the REAL local service on two `fake-indexeddb` stores (criterion 43; P1 criteria 59 and 60): a full pairing with
 * the five slots, the delete with `capA` after a mismatch, and for each of the five writes a lost acknowledgement with a reload of the page.
 * The runner talks to the service through the stand-in `MailboxPort` over the real `SignallingClient` (testing/mailbox-port.ts).
 *
 * Expected values: ADR 0006, "Pairing over the mailbox" (steps 1 to 8, the order of the slots, the SAS entry rules, "Abort", "Writes and
 * retries") and the P3 mailbox table; the fingerprints come from the stored identities of the two devices, the mailbox ID from the invite
 * link that the test reads, and the slot contents are only checked for presence (they are sealed). Real time: the runner polls every 5 s.
 *
 * Budget: every `describe` starts its own service, so the 10 mailbox writes per 60 s of the local `RL_MAILBOX` are never shared.
 * Coverage contribution: none of the unit-tested branches; this file shows that runner, client and service agree.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ParsedInvite } from '../crypto/index.ts';
import type { Slot } from '../contract.ts';
import { parsePastedInvite } from '../contacts/invite.ts';
import type { PairingView } from '../contacts/pairing-runner.ts';
import { RealDevice } from './testing/real-device-testkit.ts';
import { serviceFixture, until } from './testing/integration.ts';

const SLOTS: Slot[] = ['offer', 'answer', 'confirm', 'sasOkB', 'sasOkA'];
const b64urlToBytes = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, 'base64url'));

class Scenario {
  readonly svc = serviceFixture();
  A!: RealDevice;
  B!: RealDevice;
  async setup(skip: (n: string) => never): Promise<void> {
    await this.svc.start();
    const s = this.svc.get(skip);
    this.A = new RealDevice('A', s);
    this.B = new RealDevice('B', s);
    await Promise.all([this.A.boot(), this.B.boot()]);
  }
  async teardown(): Promise<void> {
    this.A?.close();
    this.B?.close();
    await this.svc.stop();
  }
  view(d: RealDevice, id: string): PairingView | undefined {
    return d.pairing.list().find((v) => v.id === id);
  }
  /** Steps 1 to 4: A creates the invite, B answers, both reach the comparison. */
  async toComparison(): Promise<{ id: string; mailbox: Uint8Array }> {
    const { A, B } = this;
    const viewA = await A.call(() => A.pairing.createInvite('Bea'));
    if (viewA === 'contact-limit') throw new Error('contact limit');
    expect(viewA.phase).toBe('invite-open');
    const invite = parsePastedInvite(viewA.link!) as ParsedInvite;
    const viewB = await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    if (viewB === 'contact-limit') throw new Error('contact limit');
    expect(viewB.id).toBe(viewA.id); // both sides name the pairing by the mailbox ID
    const id = viewA.id;
    A.run(() => A.pairing.watch(id));
    B.run(() => B.pairing.watch(id));
    await until('both sides comparing', () => this.view(A, id)?.phase === 'comparing' && this.view(B, id)?.phase === 'comparing' && this.view(A, id)?.acceptsEntries === true, 90_000);
    return { id, mailbox: b64urlToBytes(id) };
  }
  async bothAdded(id: string): Promise<void> {
    await until('both added', () => this.view(this.A, id)?.phase === 'added' && this.view(this.B, id)?.phase === 'added', 90_000);
  }
}

describe('criterion 43, full pairing with the five slots', () => {
  const sc = new Scenario();
  beforeEach(async (ctx) => sc.setup(ctx.skip), 120_000);
  afterEach(() => sc.teardown());

  it('B types A\'s code first, A types B\'s: each side stores one contact with the other\'s fingerprint and the shared secret; all five slots are filled; the mailbox is not deleted', async () => {
    const { A, B } = sc;
    const { id, mailbox } = await sc.toComparison();
    expect(await A.call(() => A.store.contacts())).toEqual([]); // nothing is a contact before both codes matched
    const codeA = sc.view(A, id)!.code!;
    const codeB = sc.view(B, id)!.code!;
    expect(codeA).toMatch(/^[0-9]{6}$/);
    expect(codeB).toMatch(/^[0-9]{6}$/);
    expect(await B.call(() => B.pairing.enterCode(id, codeA))).toBe('match');
    await until('sasOkB written', async () => {
      const r = await A.port.read(mailbox);
      return r.kind === 'slots' && r.slots.sasOkB !== null;
    });
    const mid = await A.port.read(mailbox);
    expect(mid.kind === 'slots' && mid.slots.sasOkA === null).toBe(true); // A has not typed yet
    expect(await A.call(() => A.pairing.enterCode(id, codeB))).toBe('match');
    await sc.bothAdded(id);

    const [ca] = await A.call(() => A.store.contacts());
    const [cb] = await B.call(() => B.store.contacts());
    expect(ca!.name).toBe('Bea');
    expect(cb!.name).toBe('Anna');
    expect(Array.from(ca!.pairSecret)).toEqual(Array.from(cb!.pairSecret));
    expect(ca!.pairSecret.length).toBe(32);
    expect(Array.from(ca!.fp)).toEqual(Array.from((await B.call(() => B.store.identity())).fp));
    expect(Array.from(cb!.fp)).toEqual(Array.from((await A.call(() => A.store.identity())).fp));
    expect(await A.call(() => A.store.pairings())).toEqual([]);
    expect(await B.call(() => B.store.pairings())).toEqual([]);
    const end = await A.port.read(mailbox);
    expect(end.kind).toBe('slots');
    if (end.kind === 'slots') for (const s of SLOTS) expect(end.slots[s], `slot ${s}`).not.toBeNull();
    expect(A.port.calls.filter((c) => c.fn === 'delete')).toEqual([]);
    expect(B.port.calls.filter((c) => c.fn === 'delete')).toEqual([]);
    expect(A.port.calls.filter((c) => c.fn === 'write').map((c) => c.slot)).toEqual(expect.arrayContaining(['offer', 'confirm', 'sasOkA']));
    expect(B.port.calls.filter((c) => c.fn === 'write').map((c) => c.slot)).toEqual(expect.arrayContaining(['answer', 'sasOkB']));
  }, 180_000);
});

describe('criterion 43, the delete with capA after a mismatch', () => {
  const sc = new Scenario();
  beforeEach(async (ctx) => sc.setup(ctx.skip), 120_000);
  afterEach(() => sc.teardown());

  it('three wrong entries on each side end the pairing; A deletes once with capA, B never; the mailbox is gone; neither side has a contact', async () => {
    const { A, B } = sc;
    const { id, mailbox } = await sc.toComparison();
    const codeA = sc.view(A, id)!.code!;
    const codeB = sc.view(B, id)!.code!;
    const bad = ['111111', '222222', '333333'].find((c) => c !== codeA && c !== codeB)!;
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('wrong');
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('wrong');
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('mismatch');
    expect(sc.view(B, id)!.phase).toBe('ended');
    expect(await A.call(() => A.pairing.enterCode(id, bad))).toBe('wrong');
    expect(await A.call(() => A.pairing.enterCode(id, bad))).toBe('wrong');
    expect(await A.call(() => A.pairing.enterCode(id, bad))).toBe('mismatch');
    await until('A deleted the mailbox', async () => (await A.port.read(mailbox)).kind === 'gone');
    expect(A.port.calls.filter((c) => c.fn === 'delete').length).toBe(1);
    expect(B.port.calls.filter((c) => c.fn === 'delete').length).toBe(0);
    expect(await A.call(() => A.store.contacts())).toEqual([]);
    expect(await B.call(() => B.store.contacts())).toEqual([]);
    expect(await A.call(() => A.store.pairings())).toEqual([]);
    expect(await B.call(() => B.store.pairings())).toEqual([]);
    expect(A.port.calls.some((c) => c.fn === 'write' && c.slot === 'sasOkA')).toBe(false);
    expect(B.port.calls.some((c) => c.fn === 'write' && c.slot === 'sasOkB')).toBe(false);
  }, 180_000);
});

describe.each(SLOTS)('criterion 43 (P1 59 and 60): the acknowledgement of the %s write is lost and the page reloads', (slot) => {
  const sc = new Scenario();
  beforeEach(async (ctx) => sc.setup(ctx.skip), 120_000);
  afterEach(() => sc.teardown());

  it('the write took effect on the service; the reloaded runner writes the stored blob again, the service answers slot_taken, the port finds the same bytes and accepts; both sides end with a contact', async () => {
    const { A, B } = sc;
    // offer, confirm and sasOkA are A's writes, answer and sasOkB are B's
    const owner = slot === 'offer' || slot === 'confirm' || slot === 'sasOkA' ? A : B;
    const lost = owner.port.loseAck(slot);
    /** The page reloads after the lost acknowledgement; everything in memory is gone, the stored blob stays. */
    const reloadOwner = async (id: string): Promise<void> => {
      await lost;
      await owner.reload();
      owner.run(() => owner.pairing.watch(id));
    };
    const viewA = await A.call(() => A.pairing.createInvite('Bea'));
    if (viewA === 'contact-limit') throw new Error('contact limit');
    const id = viewA.id;
    const mailbox = b64urlToBytes(id);
    if (slot === 'offer') await reloadOwner(id); // the invite link appears only after the offer was accepted
    await until('invite link shown', () => sc.view(A, id)?.link !== undefined, 60_000);
    const invite = parsePastedInvite(sc.view(A, id)!.link!) as ParsedInvite;
    await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    if (slot === 'answer') await reloadOwner(id);
    A.run(() => A.pairing.watch(id));
    B.run(() => B.pairing.watch(id));
    if (slot === 'confirm') await reloadOwner(id);
    await until('both sides comparing', () => sc.view(A, id)?.phase === 'comparing' && sc.view(B, id)?.phase === 'comparing' && sc.view(A, id)?.acceptsEntries === true, 90_000);
    const codeA = sc.view(A, id)!.code!;
    const codeB = sc.view(B, id)!.code!;
    expect(await B.call(() => B.pairing.enterCode(id, codeA))).toBe('match');
    if (slot === 'sasOkB') await reloadOwner(id);
    await until('sasOkB visible on the service', async () => {
      const r = await A.port.read(mailbox);
      return r.kind === 'slots' && r.slots.sasOkB !== null;
    });
    expect(await A.call(() => A.pairing.enterCode(id, codeB))).toBe('match');
    if (slot === 'sasOkA') await reloadOwner(id);
    await sc.bothAdded(id);
    expect((await A.call(() => A.store.contacts())).length).toBe(1);
    expect((await B.call(() => B.store.contacts())).length).toBe(1);
    const end = await A.port.read(mailbox);
    expect(end.kind).toBe('slots');
    if (end.kind === 'slots') for (const s of SLOTS) expect(end.slots[s], `slot ${s}`).not.toBeNull();
  }, 240_000);
});
