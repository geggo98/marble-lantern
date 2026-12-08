/**
 * P2's pairing runner over the REAL local service on two `fake-indexeddb` stores (criterion 43; P1 criteria 59 and 60): a full pairing with
 * the five slots, the delete with `capA` after a mismatch, and for each of the five writes a lost acknowledgement with a reload of the page.
 * The runner talks to the service through the production `MailboxPort` (`online.mailbox` of `createOnline`) over the real `SignallingClient`; a reload builds a new online instance, as a page load and a click do.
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

describe('criterion 45 (P1 62), reads while an SAS screen is shown', () => {
  const sc = new Scenario();
  beforeEach(async (ctx) => sc.setup(ctx.skip), 120_000);
  afterEach(() => sc.teardown());

  it('while the comparison is watched, a read reaches the service every 5 s on each side (ADR 0006, "Pairing states")', async () => {
    const { A, B } = sc;
    await sc.toComparison();
    const from = Date.now();
    await new Promise((r) => setTimeout(r, 17_000));
    for (const d of [A, B]) {
      const reads = d.frames.filter((f) => f.t === 'mailbox.get' && f.at >= from).map((f) => f.at);
      expect(reads.length, `${d.name}: reads in 17 s`).toBeGreaterThanOrEqual(3); // at 5, 10 and 15 s, give or take the pass in flight
      expect(reads.length).toBeLessThanOrEqual(4);
      for (let i = 1; i < reads.length; i++) {
        expect(reads[i]! - reads[i - 1]!, `${d.name}: gap ${i}`).toBeGreaterThanOrEqual(4_900);
        expect(reads[i]! - reads[i - 1]!).toBeLessThanOrEqual(6_500);
      }
    }
  }, 180_000);
});

describe('criterion 45 (P1 62), reads at each activation', () => {
  const sc = new Scenario();
  beforeEach(async (ctx) => sc.setup(ctx.skip), 120_000);
  afterEach(() => sc.teardown());
  /** Reads that the runner asked its port for since `from`. */
  const portReads = (d: RealDevice, from: number): number => d.port.calls.filter((c) => c.fn === 'read' && c.at >= from).length;
  /** Frames of type `mailbox.get` that reached the socket since `from`: the runner's reads and the check after a `slot_taken`. */
  const getFrames = (d: RealDevice, from: number): number => d.frames.filter((f) => f.t === 'mailbox.get' && f.at >= from).length;

  it('after a reload, one read per open invite reaches the service when the page goes online again, and none before', async () => {
    const { A } = sc;
    const viewA = await A.call(() => A.pairing.createInvite('Bea'));
    if (viewA === 'contact-limit') throw new Error('contact limit');
    await until('invite link shown', () => sc.view(A, viewA.id)?.link !== undefined, 60_000);
    await new Promise((r) => setTimeout(r, 1500)); // the passes of the invite itself are over
    const reload = Date.now();
    await A.reload();
    await new Promise((r) => setTimeout(r, 8000)); // no watcher: no poll
    expect(portReads(A, reload)).toBe(1); // start and the first availability share one pass
    expect(getFrames(A, reload)).toBeLessThanOrEqual(2); // that read, and at most the check of the offer that the runner writes again after a reload
  }, 180_000);

  it('with "Show me online only in the lobby" on, the reads of the activation wait until a connection exists: none before, one per open invite after', async () => {
    const { A } = sc;
    const viewA = await A.call(() => A.pairing.createInvite('Bea'));
    if (viewA === 'contact-limit') throw new Error('contact limit');
    await until('invite link shown', () => sc.view(A, viewA.id)?.link !== undefined, 60_000);
    await new Promise((r) => setTimeout(r, 1500)); // the passes of the invite itself are over
    await A.call(() => A.store.setSettings({ lobbyOnly: true }));
    await new Promise((r) => setTimeout(r, 500));
    const reload = Date.now();
    const socketsBefore = A.sockets;
    await A.reload();
    await new Promise((r) => setTimeout(r, 8000));
    expect(A.sockets).toBe(socketsBefore); // no presence need, no pairing screen: no socket
    expect(getFrames(A, reload)).toBe(0); // the runner asked its port, which answered retry at once (rule K4); nothing reached the service
    const release = A.online.need('lobby');
    const lobby = Date.now();
    await until('a read after the connection', () => getFrames(A, lobby) >= 1, 30_000);
    await new Promise((r) => setTimeout(r, 3000));
    expect(portReads(A, lobby)).toBe(1);
    release();
  }, 180_000);
});
