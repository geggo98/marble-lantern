/**
 * Two runners on two stores against the fake mailbox server (P2 spec criteria 22 to 24, 26, 27, 31 to 33).
 * Expected values come from ADR 0006 (steps 1 to 8, "Abort", "Writes and retries", "Errors" texts C6 to C11) and from the P3 mailbox table that the fake
 * server implements; no value is taken from the runner's own output. Costly crypto (ML-DSA signatures in JavaScript) makes each scenario take seconds.
 * Coverage contribution: the runner's happy path on both sides, the mismatch path, one-sided aborts, retries and resends, final refusals, replacement.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedInvite } from '../crypto/index.ts';
import { Device, FakeServer, idOf, installRouter, until } from './pairing-testkit.ts';
import { createPairing } from './pairing-runner.ts';
import { MAX_ACTIVE_PAIRINGS_AND_CONTACTS } from '../contract.ts';
import { ConsentRequiredError } from '../consent.ts';
import { optOut } from './store.ts';
import { contactOf } from './testing.ts';
import { parsePastedInvite } from './invite.ts';
import type { PairingView } from './pairing-runner.ts';

const T0 = Date.UTC(2026, 11, 8, 10, 0, 0);
let server: FakeServer;
let A: Device;
let B: Device;
beforeEach(async () => {
  installRouter();
  server = new FakeServer();
  A = new Device('A', server, T0);
  B = new Device('B', server, T0);
  server.clockNow = () => A.clock.t;
  await Promise.all([A.boot(), B.boot()]);
}, 60_000);
afterEach(() => {
  A.close();
  B.close();
});

const viewOf = (d: Device, id: string): PairingView | undefined => d.pairing.list().find((v) => v.id === id);
/** Advances both clocks in 5 s steps (the poll of a visible screen) until `cond` holds. */
async function pump(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  await until(async () => {
    if (await cond()) return true;
    A.run(() => A.clock.advance(5_000));
    B.run(() => B.clock.advance(5_000));
    return false;
  }, what, 8_000).catch((e) => {
    throw new Error(`${e.message}\nA: ${JSON.stringify(A.pairing.list(), (k, v) => (v instanceof Uint8Array ? "bytes" : v))}\nB: ${JSON.stringify(B.pairing.list(), (k, v) => (v instanceof Uint8Array ? "bytes" : v))}`);
  });
}

/** Steps 1 to 4: A creates the invite, B answers, both reach the comparison. */
async function toComparison() {
  const viewA = await A.call(() => A.pairing.createInvite('Bea'));
  if (viewA === 'contact-limit') throw new Error('limit');
  expect(viewA.phase).toBe('invite-open');
  const invite = parsePastedInvite(viewA.link!) as ParsedInvite;
  const viewB = await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
  if (viewB === 'contact-limit') throw new Error('limit');
  expect(viewB.id).toBe(viewA.id);
  const idA = viewA.id;
  A.run(() => A.pairing.watch(idA));
  B.run(() => B.pairing.watch(idA));
  await pump(() => viewOf(A, idA)?.phase === 'comparing' && viewOf(B, idA)?.phase === 'comparing' && viewOf(A, idA)?.acceptsEntries === true, 'both sides comparing');
  return { id: idA, invite };
}

// Review nit: `answerInvite` checked the slot limit before it looked for a running pairing of the same invite, and the running pairing counts itself in `usedSlots`. Oracle: ADR 0006 / the P2 spec cap
// "active pairings plus contacts" at `MAX_ACTIVE_PAIRINGS_AND_CONTACTS`; a pairing that already runs is no new slot, so the second tap of the same link shows it (the view), not the limit.
describe('answerInvite of an invite that is already running at the limit of slots', () => {
  it('returns the view of the running pairing, and "contact-limit" for an invite that would be new', async () => {
    const viewA = await A.call(() => A.pairing.createInvite('Bea'));
    if (viewA === 'contact-limit') throw new Error('limit');
    const invite = parsePastedInvite(viewA.link!) as ParsedInvite;
    const first = await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    if (first === 'contact-limit') throw new Error('limit');
    const atLimit = vi.spyOn(B.store, 'usedSlots').mockResolvedValue(MAX_ACTIVE_PAIRINGS_AND_CONTACTS);
    const again = await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    expect(again).not.toBe('contact-limit');
    expect((again as PairingView).id).toBe(first.id);
    // the control: with no running pairing of that invite the same limit refuses
    const other = await A.call(() => A.pairing.createInvite('Cleo'));
    if (other === 'contact-limit') throw new Error('limit');
    expect(await B.call(() => B.pairing.answerInvite(parsePastedInvite(other.link!) as ParsedInvite, 'Cleo'))).toBe('contact-limit');
    atLimit.mockRestore();
  });
});

describe('criterion 22 and 23: a full pairing', () => {
  it('ends with one contact on each side; the order of ADR 0006 holds; no pairing record remains; the mailbox is not deleted', async () => {
    const { id } = await toComparison();
    // before activation: no contact on either side, after steps 2, 3 and 4
    expect(await A.call(() => A.store.contacts())).toEqual([]);
    expect(await B.call(() => B.store.contacts())).toEqual([]);
    const codeA = viewOf(A, id)!.code!;
    const codeB = viewOf(B, id)!.code!;
    expect(codeA).toMatch(/^[0-9]{6}$/);
    expect(codeA).not.toBe(codeB);
    // step 5, invitee first: B types A's code; B writes sasOkB only after the match
    expect(server.box(await mailboxOf(id))!.slots.sasOkB).toBeNull();
    expect(await B.call(() => B.pairing.enterCode(id, codeA))).toBe('match');
    await until(() => server.box(mailboxOfSync(id))!.slots.sasOkB !== null, 'sasOkB written');
    // A has not typed yet: A must not write sasOkA, and nothing is a contact
    expect(server.box(mailboxOfSync(id))!.slots.sasOkA).toBeNull();
    expect(await A.call(() => A.store.contacts())).toEqual([]);
    expect(await B.call(() => B.store.contacts())).toEqual([]);
    expect(viewOf(B, id)!.phase).toBe('waiting');
    expect(await A.call(() => A.pairing.enterCode(id, codeB))).toBe('match');
    await pump(() => viewOf(A, id)?.phase === 'added' && viewOf(B, id)?.phase === 'added', 'both added');
    expect(viewOf(A, id)!.text).toBe('C10');
    expect(viewOf(B, id)!.text).toBe('C10');
    const [ca] = await A.call(() => A.store.contacts());
    const [cb] = await B.call(() => B.store.contacts());
    expect(ca!.name).toBe('Bea'); // the pairing name each side typed for the other
    expect(cb!.name).toBe('Anna');
    expect(Array.from(ca!.pairSecret)).toEqual(Array.from(cb!.pairSecret));
    expect(ca!.fp).toEqual((await B.call(() => B.store.identity())).fp); // swapped fingerprints
    expect(cb!.fp).toEqual((await A.call(() => A.store.identity())).fp);
    expect(await A.call(() => A.store.pairings())).toEqual([]);
    expect(await B.call(() => B.store.pairings())).toEqual([]);
    expect(A.port.calls.filter((c) => c.fn === 'delete')).toEqual([]); // the mailbox is not deleted
    expect(B.port.calls.filter((c) => c.fn === 'delete')).toEqual([]);
    expect(server.box(mailboxOfSync(id))).toBeDefined();
  }, 120_000);
});

let mbxCache = new Map<string, Uint8Array>();
async function mailboxOf(id: string): Promise<Uint8Array> {
  return mailboxOfSync(id);
}
function mailboxOfSync(id: string): Uint8Array {
  const c = mbxCache.get(id) ?? Uint8Array.from(Buffer.from(id.replaceAll('-', '+').replaceAll('_', '/') + '=', 'base64'));
  mbxCache.set(id, c);
  return c;
}
void idOf;

// ---------------------------------------------------------------------------------------------------- helpers for the scenarios

const wrongCode = (...not: string[]): string => ['111111', '222222', '333333'].find((c) => !not.includes(c))!;
const writesOf = (d: Device, slot: string) => d.port.calls.filter((c) => c.fn === 'write' && c.slot === slot);
const deletesOf = (d: Device) => d.port.calls.filter((c) => c.fn === 'delete');

describe('criterion 23: the mismatch path', () => {
  it('three wrong entries on each side give C8 on both; A deletes once, B never; neither stores a contact', async () => {
    const { id } = await toComparison();
    const codeA = viewOf(A, id)!.code!;
    const codeB = viewOf(B, id)!.code!;
    const bad = wrongCode(codeA, codeB);
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('wrong');
    expect(viewOf(B, id)!.text).toBe('C7');
    expect(viewOf(B, id)!.triesLeft).toBe(2);
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('wrong');
    expect(viewOf(B, id)!.triesLeft).toBe(1);
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('mismatch');
    expect(viewOf(B, id)!.phase).toBe('ended');
    expect(viewOf(B, id)!.text).toBe('C8');
    for (let k = 0; k < 2; k++) expect(await A.call(() => A.pairing.enterCode(id, bad))).toBe('wrong');
    expect(await A.call(() => A.pairing.enterCode(id, bad))).toBe('mismatch');
    expect(viewOf(A, id)!.text).toBe('C8');
    expect(deletesOf(A).length).toBe(1);
    expect(deletesOf(B).length).toBe(0);
    expect(server.box(mailboxOfSync(id))).toBeUndefined(); // A's capability deleted the mailbox
    expect(await A.call(() => A.store.contacts())).toEqual([]);
    expect(await B.call(() => B.store.contacts())).toEqual([]);
    expect(await A.call(() => A.store.pairings())).toEqual([]);
    expect(await B.call(() => B.store.pairings())).toEqual([]);
    expect(writesOf(A, 'sasOkA')).toEqual([]);
    expect(writesOf(B, 'sasOkB')).toEqual([]);
  }, 60_000);
  it('the code shown on the own device is refused as "own" and does not count', async () => {
    const { id } = await toComparison();
    expect(await B.call(() => B.pairing.enterCode(id, viewOf(B, id)!.code!))).toBe('own');
    expect(viewOf(B, id)!.text).toBe('C6');
    expect(viewOf(B, id)!.triesLeft).toBe(3);
    expect(await B.call(() => B.pairing.enterCode(id, '12 34'))).toBe('format');
  }, 60_000);
  it('A writes sasOkA only after its own code check and a verified sasOkB', async () => {
    const { id } = await toComparison();
    const codeB = viewOf(B, id)!.code!;
    // A types first: the code check passes but sasOkB is not there yet, so A seals and writes nothing
    expect(await A.call(() => A.pairing.enterCode(id, codeB))).toBe('match');
    await new Promise((r) => setTimeout(r, 100));
    expect(writesOf(A, 'sasOkA')).toEqual([]);
    expect(viewOf(A, id)!.text).toBe('C9');
    expect(await B.call(() => B.pairing.enterCode(id, viewOf(A, id)!.code!))).toBe('match');
    await pump(() => viewOf(A, id)?.phase === 'added' && viewOf(B, id)?.phase === 'added', 'both added');
    expect(writesOf(A, 'sasOkA').length).toBeGreaterThanOrEqual(1);
  }, 60_000);
});

describe('criterion 24: one-sided abort', () => {
  it('when A cancels, B ends with C11 at its next read, and B sends nothing', async () => {
    const { id } = await toComparison();
    await A.call(() => A.pairing.cancel(id));
    expect(viewOf(A, id)!.phase).toBe('ended');
    expect(viewOf(A, id)!.text).toBe('C11');
    expect(deletesOf(A).length).toBe(1);
    await pump(() => viewOf(B, id)?.phase === 'ended', 'B notices');
    expect(viewOf(B, id)!.text).toBe('C11');
    expect(deletesOf(B)).toEqual([]);
    expect(await B.call(() => B.store.pairings())).toEqual([]);
  }, 60_000);
  // Regression pin of 2026-12-21: the test above failed in 12 of 200 runs under CPU load, because B's view said "ended" while B's abort still had to delete the record
  // (the abort set `ended` before its store read and delete, so `list()` showed the end of a pairing that the store still held and that still counted as a slot).
  // Oracle: ADR 0006, "Abort", effects 2 and 4 (the device deletes the pending pairing; it shows C11), read with the slot cap "active pairings plus contacts" (P2 spec):
  // a pairing that the user sees as ended must no longer be stored. The gate on `deletePairing` forces the interleaving that the load produced by chance.
  // Contribution: the window inside `abort` between its decision to end and the deleted record, on the path "B reads gone" of criterion 24.
  it('B shows the end only after its record is gone: while the delete waits, the view does not say "ended"', async () => {
    const { id } = await toComparison();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let deleting = false;
    const original = B.store.deletePairing.bind(B.store);
    const spy = vi.spyOn(B.store, 'deletePairing').mockImplementation(async (pid: string) => {
      deleting = true;
      await gate;
      return original(pid);
    });
    await A.call(() => A.pairing.cancel(id));
    await pump(() => deleting, 'B starts to delete its record');
    expect((await B.call(() => B.store.pairings())).length).toBe(1); // the record is still stored while the delete waits
    expect(viewOf(B, id)!.phase).not.toBe('ended'); // so the view must not show the end yet (ADR 0006, "Abort", effect 2 before effect 4)
    release();
    await until(() => viewOf(B, id)?.phase === 'ended', 'B ended after the delete');
    expect(viewOf(B, id)!.text).toBe('C11');
    expect(await B.call(() => B.store.pairings())).toEqual([]);
    spy.mockRestore();
  }, 60_000);
  it('when B cancels, A keeps its record until its own cancel', async () => {
    const { id } = await toComparison();
    const writesBefore = B.port.calls.filter((c) => c.fn === 'write').length;
    await B.call(() => B.pairing.cancel(id));
    expect(viewOf(B, id)!.text).toBe('C11');
    expect(B.port.calls.filter((c) => c.fn === 'write' || c.fn === 'delete').length).toBe(writesBefore); // B sends nothing
    for (let k = 0; k < 3; k++) {
      A.run(() => A.clock.advance(5_000));
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(viewOf(A, id)!.phase).toBe('comparing');
    expect((await A.call(() => A.store.pairings())).length).toBe(1);
    await A.call(() => A.pairing.cancel(id));
    expect((await A.call(() => A.store.pairings())).length).toBe(0);
  }, 60_000);
});

describe('criterion 25: deadlines', () => {
  it('a comparison loaded at deadline - 1 stays; one loaded at the deadline ends with C11', async () => {
    const { id } = await toComparison();
    const deadline = viewOf(B, id)!.deadline;
    expect(deadline).toBe(T0 + 2 * 86_400_000); // expiresAt + 24 h, ADR 0006, "Deadline and lifetimes"
    B.clock.set(deadline - 1);
    await B.reload();
    await until(() => B.pairing.list().length === 1, 'B reloaded');
    expect(viewOf(B, id)!.phase).toBe('comparing');
    B.clock.set(deadline);
    await B.reload();
    await until(() => viewOf(B, id)?.phase === 'ended', 'B ended at the deadline');
    expect(viewOf(B, id)!.text).toBe('C11');
    expect(await B.call(() => B.store.pairings())).toEqual([]);
  }, 60_000);
  it('the deadline timer ends a pairing while the page is open', async () => {
    const { id } = await toComparison();
    const deadline = viewOf(A, id)!.deadline;
    A.run(() => A.clock.advance(deadline - A.clock.t));
    await until(() => viewOf(A, id)?.phase === 'ended', 'A ended by the timer');
    expect(viewOf(A, id)!.text).toBe('C11');
    expect(deletesOf(A).length).toBe(1);
  }, 60_000);

});

// Requirement change of 2026-12-18: owner decision R16 replaces "the unanswered invite ends at expiresAt + 300,001" by "the inviter ends an open invite from now > expiresAt on, at a
// load, at a read and when a timer fires, also when an answer waits, and deletes the mailbox with capA" (P6 spec, row R16 and criterion 91; help spec, "Other documents that must
// follow", item "ADR 0006 and the contacts spec (R16)"). Oracle for the whole block: those two texts. ON point: the clock at expiresAt (24 h after the invite). OFF point: expiresAt + 1.
// Contribution: the runner side of the R16 branch of `decide`: the tick of a pass (load), the read, the deadline timer and the delete of the mailbox.
describe('criterion 25 and R16: the inviter ends an open invite older than 24 hours', () => {
  const expiresAt = T0 + 86_400_000;
  async function openInvite() {
    const view = await A.call(() => A.pairing.createInvite('Bea'));
    if (view === 'contact-limit') throw new Error('limit');
    return view;
  }
  /** A reopened page whose clock stands at `at` and that watches the invite, so that the pass reads the mailbox at once. */
  async function reopenAt(id: string, at: number) {
    A.clock.set(at);
    await A.reload();
    await until(() => A.pairing.list().length === 1, 'reloaded');
    A.run(() => A.pairing.watch(id));
    await new Promise((r) => setTimeout(r, 150));
  }

  it('without an answer: still open at expiresAt, ended at expiresAt + 1 with the text "invite-expired" and one delete of the mailbox', async () => {
    const view = await openInvite();
    await reopenAt(view.id, expiresAt);
    expect(viewOf(A, view.id)!.phase).toBe('invite-open');
    expect(deletesOf(A).length).toBe(0);
    await reopenAt(view.id, expiresAt + 1);
    expect(viewOf(A, view.id)!.phase).toBe('ended');
    expect(viewOf(A, view.id)!.text).toBe('invite-expired');
    expect(deletesOf(A).length).toBe(1);
    expect(await A.call(() => A.store.pairings())).toEqual([]);
  }, 60_000);

  it('with an answer waiting at expiresAt: the answer is processed and the pairing goes on to the code comparison', async () => {
    const view = await openInvite();
    const invite = parsePastedInvite(view.link!) as ParsedInvite;
    await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    expect(server.box(mailboxOfSync(view.id))!.slots.answer, 'setup: the answer is on the server').not.toBeNull();
    await reopenAt(view.id, expiresAt);
    await until(() => viewOf(A, view.id)?.phase === 'comparing', 'A took the answer at expiresAt');
    expect(viewOf(A, view.id)!.text).not.toBe('invite-expired');
    expect(deletesOf(A).length).toBe(0);
  }, 60_000);

  it('with an answer waiting at expiresAt + 1: the answer is not processed, the invite ends with "invite-expired", the mailbox is deleted with capA, and no contact comes of it', async () => {
    const view = await openInvite();
    const invite = parsePastedInvite(view.link!) as ParsedInvite;
    await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    expect(server.box(mailboxOfSync(view.id))!.slots.answer, 'setup: the answer is on the server').not.toBeNull();
    await reopenAt(view.id, expiresAt + 1);
    expect(viewOf(A, view.id)!.phase).toBe('ended');
    expect(viewOf(A, view.id)!.text).toBe('invite-expired');
    expect(deletesOf(A).length).toBe(1);
    expect(server.box(mailboxOfSync(view.id)), 'the delete with capA removed the mailbox').toBeUndefined();
    expect(writesOf(A, 'confirm'), 'no confirm was written').toEqual([]);
    expect(await A.call(() => A.store.pairings())).toEqual([]);
    expect(await A.call(() => A.store.contacts())).toEqual([]);
  }, 60_000);

  it('the timer of an open page ends the invite at expiresAt + 1, not at expiresAt (the page needs no read and no reload)', async () => {
    const view = await openInvite();
    A.run(() => A.clock.advance(expiresAt - A.clock.t));
    await new Promise((r) => setTimeout(r, 100));
    expect(viewOf(A, view.id)!.phase, 'at expiresAt').toBe('invite-open');
    A.run(() => A.clock.advance(1));
    await until(() => viewOf(A, view.id)?.phase === 'ended', 'ended by the timer at expiresAt + 1');
    expect(viewOf(A, view.id)!.text).toBe('invite-expired');
    expect(deletesOf(A).length).toBe(1);
  }, 60_000);

  // Regression pin of the R16 change to `armDeadline` (the per-entry due time now looks at the invite's expiry): an entry that was an open invite and became a comparison in the same runner
  // must still get its timer for the pairing deadline, expiresAt + 24 h (ADR 0006, "Deadline and lifetimes"; test above: "the deadline timer ends a pairing while the page is open"), also with no watcher
  // whose poll would end it. Oracle: ADR 0006 as quoted there. Contribution: the reset of `inviteExpiresAt` in `fromRecord` for a stored comparison (a survivor of the manual mutation).
  it('an invite that became a comparison without any watcher still ends at its pairing deadline by the timer', async () => {
    const view = await openInvite();
    const invite = parsePastedInvite(view.link!) as ParsedInvite;
    await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    A.port.setConnected(false);
    A.port.setConnected(true); // a new connection: the runner reads every open invite once, with no watcher
    await until(() => viewOf(A, view.id)?.phase === 'comparing', 'A took the answer without a watcher');
    const deadline = viewOf(A, view.id)!.deadline;
    expect(deadline).toBe(T0 + 2 * 86_400_000);
    A.run(() => A.clock.advance(deadline - 1 - A.clock.t));
    await new Promise((r) => setTimeout(r, 100));
    expect(viewOf(A, view.id)!.phase, 'one millisecond before the deadline').toBe('comparing');
    A.run(() => A.clock.advance(1));
    await until(() => viewOf(A, view.id)?.phase === 'ended', 'ended by the timer at the deadline');
    expect(viewOf(A, view.id)!.text).toBe('C11');
  }, 60_000);

  it('a tab without a connection ends the invite, and the delete of the mailbox is sent at the next connection', async () => {
    const view = await openInvite();
    A.port.setConnected(false);
    A.run(() => A.clock.advance(expiresAt + 1 - A.clock.t));
    await until(() => viewOf(A, view.id)?.phase === 'ended', 'ended without a connection');
    expect(viewOf(A, view.id)!.text).toBe('invite-expired');
    expect(server.box(mailboxOfSync(view.id)), 'offline: the mailbox is still on the server').toBeDefined();
    A.port.setConnected(true);
    await until(() => server.box(mailboxOfSync(view.id)) === undefined, 'the stored delete ran at the next connection');
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------- autopilot and further scenarios

import { rawAll, rawGet, rawPut } from './testing.ts';
import { b64url } from './records.ts';
import type { ContactRecord } from '../contract.ts';

const watched = new WeakMap<object, Set<string>>();
function ensureWatch(d: Device): void {
  const set = watched.get(d.pairing) ?? new Set<string>();
  watched.set(d.pairing, set);
  for (const v of d.pairing.list()) {
    if (v.phase === 'ended' || v.phase === 'added' || set.has(v.id)) continue;
    set.add(v.id);
    d.run(() => d.pairing.watch(v.id));
  }
}
/** Both users type the other's code as soon as their screen accepts it, and the poll runs, until `done`. `hook` runs once per round. */
async function autopilot(done: () => boolean | Promise<boolean>, hook?: () => Promise<void>, what = 'the pairing to finish'): Promise<void> {
  const typed = new Set<string>();
  await until(async () => {
    if (await done()) return true;
    await hook?.();
    for (const [d, other] of [[A, B], [B, A]] as const) {
      ensureWatch(d);
      for (const v of d.pairing.list()) {
        const peer = other.pairing.list().find((p) => p.id === v.id);
        if (v.phase === 'comparing' && v.acceptsEntries && peer?.code && !typed.has(d.name + v.id)) {
          typed.add(d.name + v.id);
          await d.call(() => d.pairing.enterCode(v.id, peer.code!));
        }
      }
    }
    A.run(() => A.clock.advance(5_000));
    B.run(() => B.clock.advance(5_000));
    return false;
  }, what, 30_000);
}
const bothAdded = (id: string) => () => viewOf(A, id)?.phase === 'added' && viewOf(B, id)?.phase === 'added';
const hexOf = (b: Uint8Array | undefined) => Buffer.from(b ?? []).toString('hex');

async function startInvite(): Promise<{ id: string; invite: ParsedInvite }> {
  let view = await A.call(() => A.pairing.createInvite('Bea'));
  if (view === 'contact-limit') throw new Error('limit');
  const id = view.id;
  if (view.phase !== 'invite-open') {
    await A.reload();
    A.run(() => A.pairing.watch(id));
    await pump(() => viewOf(A, id)?.phase === 'invite-open', 'invite open');
    view = viewOf(A, id)!;
  }
  return { id, invite: parsePastedInvite(view.link!) as ParsedInvite };
}

describe('criterion 26: a lost acknowledgement, a new runner, the same bytes', () => {
  it.each([['offer', 'A'], ['answer', 'B'], ['confirm', 'A'], ['sasOkB', 'B'], ['sasOkA', 'A']] as const)('slot %s written by %s', async (slot, who) => {
    const dev = who === 'A' ? A : B;
    dev.port.loseAck(slot);
    const { id, invite } = await startInvite();
    const viewB = await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    if (viewB === 'contact-limit') throw new Error('limit');
    let reloaded = slot === 'offer'; // the offer's reload happened in startInvite
    await autopilot(bothAdded(id), async () => {
      if (!reloaded && writesOf(dev, slot).length >= 1) {
        reloaded = true;
        await dev.reload(); // a new runner between the store of the blob and its acknowledgement
      }
    });
    const writes = writesOf(dev, slot);
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(new Set(writes.map((w) => hexOf(w.blob))).size).toBe(1); // byte-identical every time
    expect(await A.call(() => A.store.contacts())).toHaveLength(1);
    expect(await B.call(() => B.store.contacts())).toHaveLength(1);
    expect(reloaded).toBe(true);
  }, 90_000);

  it('a retry with notBefore is resent with the same bytes no earlier than notBefore', async () => {
    A.port.rateLimit('offer', 30);
    const view = await A.call(() => A.pairing.createInvite('Bea'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(view.phase).toBe('preparing');
    expect(writesOf(A, 'offer')).toHaveLength(1);
    A.run(() => A.clock.advance(29_999));
    await new Promise((r) => setTimeout(r, 80));
    expect(writesOf(A, 'offer')).toHaveLength(1);
    A.run(() => A.clock.advance(1));
    await until(() => writesOf(A, 'offer').length === 2, 'the resend at notBefore');
    expect(hexOf(writesOf(A, 'offer')[1]!.blob)).toBe(hexOf(writesOf(A, 'offer')[0]!.blob));
    await until(() => viewOf(A, view.id)?.phase === 'invite-open', 'accepted');
  }, 60_000);

  it('without a notBefore the backoff of 2, 4 and 8 seconds spaces the resends', async () => {
    A.port.connected = false;
    const view = await A.call(() => A.pairing.createInvite('Bea'));
    if (view === 'contact-limit') throw new Error('limit');
    const count = () => writesOf(A, 'offer').length;
    expect(count()).toBe(1);
    for (const [wait, expected] of [[1_999, 1], [1, 2], [3_999, 2], [1, 3], [7_999, 3], [1, 4]] as const) {
      A.run(() => A.clock.advance(wait));
      await until(() => count() === expected, `${expected} writes after ${wait} ms`);
      await new Promise((r) => setTimeout(r, 30));
      expect(count()).toBe(expected);
    }
  }, 60_000);

  it('onAvailable sends a stored blob that no connection carried', async () => {
    A.port.connected = false;
    const view = await A.call(() => A.pairing.createInvite('Bea'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(viewOf(A, view.id)!.phase).toBe('preparing');
    A.run(() => A.port.setConnected(true));
    await until(() => viewOf(A, view.id)?.phase === 'invite-open', 'offer accepted after the connection came');
  }, 60_000);
});

describe('criterion 27: final refusals and the existing contact', () => {
  const plant = (slot: 'confirm' | 'answer') => {
    server.beforeWrite = (s, mbx) => {
      const b = server.box(mbx);
      if (s !== slot || !b || b.slots[slot]) return;
      b.slots[slot] = new Uint8Array(100).fill(7);
      if (slot === 'answer') b.vB = 'ff'.repeat(32);
    };
  };
  async function existingContactOnB(): Promise<ContactRecord> {
    const idA = await A.call(() => A.store.identity());
    const c: ContactRecord = { id: b64url(idA.fp), fp: idA.fp, bundle: idA.bundle, pairSecret: new Uint8Array(32).fill(9), name: 'Old Bea', createdAt: 5, hidePresence: true, ipChoice: 'direct' };
    await B.call(() => rawPut('contacts', c));
    return (await B.call(() => rawGet<ContactRecord>('contacts', c.id)))!;
  }

  it('a confirm write refused as taken ends A with C11; B fails finishPairing; an existing contact stays byte-identical', async () => {
    const before = await existingContactOnB();
    plant('confirm');
    const { id, invite } = await startInvite();
    await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    A.run(() => A.pairing.watch(id));
    B.run(() => B.pairing.watch(id));
    await pump(() => viewOf(A, id)?.phase === 'ended' && viewOf(B, id)?.phase === 'ended', 'both ended');
    expect(viewOf(A, id)!.text).toBe('C11');
    expect(viewOf(B, id)!.text).toBe('C11'); // the planted bytes are no valid confirmation
    expect(deletesOf(A)).toHaveLength(1);
    expect(deletesOf(B)).toHaveLength(0);
    expect(await B.call(() => rawGet('contacts', before.id))).toEqual(before);
    expect(await A.call(() => A.store.contacts())).toEqual([]);
  }, 60_000);

  it('an answer write refused as taken gives "invite already used" and deletes B\'s record', async () => {
    plant('answer');
    const { id, invite } = await startInvite();
    const view = await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(view.phase).toBe('ended');
    expect(view.text).toBe('invite-used');
    expect(await B.call(() => B.store.pairings())).toEqual([]);
    expect(await B.call(() => B.store.contacts())).toEqual([]);
    expect(deletesOf(B)).toHaveLength(0);
    void id;
  }, 60_000);

  it('a mailbox that is gone before the answer gives "invalid or expired invite"', async () => {
    const { id, invite } = await startInvite();
    server.boxes.delete(Buffer.from(Buffer.from(id.replaceAll('-', '+').replaceAll('_', '/') + '=', 'base64')).toString('hex'));
    const view = await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(view.phase).toBe('ended');
    expect(view.text).toBe('invalid-invite');
    expect(await B.call(() => B.store.pairings())).toEqual([]);
  }, 60_000);

  it('an invite that was tampered with gives "invalid or expired invite" (answerOffer throws) and nothing is stored', async () => {
    const { invite } = await startInvite();
    const wrong = { fp: invite.fp, inviteSecret: invite.inviteSecret.map((x, i) => (i === 0 ? x ^ 1 : x)) }; // another mailbox: no offer there
    const view = await B.call(() => B.pairing.answerInvite(wrong, 'Anna'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(view.text).toBe('invalid-invite');
    expect(await B.call(() => B.store.pairings())).toEqual([]);
  }, 60_000);
});

describe('criterion 30: the contact limit', () => {
  const fill = async (d: Device, n: number) => {
    for (let k = 0; k < n; k++) await d.call(() => rawPut('contacts', { id: `filler-${k}` }));
  };
  it('with 95 contacts and 1 pairing record both calls return contact-limit and touch nothing', async () => {
    const first = await A.call(() => A.pairing.createInvite('Bea'));
    if (first === 'contact-limit') throw new Error('limit');
    await fill(A, 95);
    const callsBefore = A.port.calls.length;
    const needsBefore = A.port.needs;
    const recordsBefore = await A.call(() => rawAll('pairings'));
    expect(await A.call(() => A.pairing.createInvite('Cy'))).toBe('contact-limit');
    expect(await A.call(() => A.pairing.answerInvite({ fp: new Uint8Array(32), inviteSecret: new Uint8Array(32).fill(1) }, 'Cy'))).toBe('contact-limit');
    expect(A.port.calls.length).toBe(callsBefore);
    expect(A.port.needs).toBe(needsBefore);
    expect(await A.call(() => rawAll('pairings'))).toEqual(recordsBefore);
  }, 60_000);
  it('with 94 contacts and 1 pairing record they proceed', async () => {
    const first = await A.call(() => A.pairing.createInvite('Bea'));
    if (first === 'contact-limit') throw new Error('limit');
    await fill(A, 94);
    const second = await A.call(() => A.pairing.createInvite('Cy'));
    expect(second).not.toBe('contact-limit');
  }, 60_000);
});

describe('the reads of a visible screen (ADR 0006, "Pairing states")', () => {
  it('a watch reads the mailbox at once and then every 5,000 ms; without a watch nothing is read; a watch holds a connection need', async () => {
    const view = await A.call(() => A.pairing.createInvite('Bea'));
    if (view === 'contact-limit') throw new Error('limit');
    const reads = () => A.port.calls.filter((c) => c.fn === 'read').length;
    expect(A.port.needs).toBe(0); // createInvite released its need
    A.run(() => A.clock.advance(60_000));
    await new Promise((r) => setTimeout(r, 60));
    expect(reads()).toBe(0);
    const unwatch = A.run(() => A.pairing.watch(view.id));
    expect(A.port.needs).toBe(1);
    await until(() => reads() === 1, 'the read at once');
    A.run(() => A.clock.advance(4_999));
    await new Promise((r) => setTimeout(r, 60));
    expect(reads()).toBe(1);
    A.run(() => A.clock.advance(1));
    await until(() => reads() === 2, 'the read after 5,000 ms');
    A.run(() => A.clock.advance(5_000));
    await until(() => reads() === 3, 'the next read');
    unwatch();
    unwatch(); // a second release changes nothing
    expect(A.port.needs).toBe(0);
    A.run(() => A.clock.advance(30_000));
    await new Promise((r) => setTimeout(r, 60));
    expect(reads()).toBe(3);
  }, 60_000);
});

describe('the limit of 96 inside the store (a second tab cannot slip past the check of the first)', () => {
  it('a new pairing record is stored with 95 contacts and refused with 96', async () => {
    const { createInvite } = await import('../crypto/index.ts');
    const id = await A.call(() => A.store.identity());
    const mk = async () => {
      const { state } = await createInvite(id, A.clock.t, 'X');
      return { id: b64url(state.mailboxId), kind: 'invite' as const, invite: state };
    };
    for (let k = 0; k < 95; k++) await A.call(() => rawPut('contacts', { id: `filler-${k}` }));
    expect(await A.call(async () => A.store.putPairing(await mk()))).toBe('stored'); // 95 + 0: the 96th place
    expect(await A.call(async () => A.store.putPairing(await mk()))).toBe('limit'); // 95 + 1
    expect(await A.call(() => A.store.usedSlots())).toBe(96);
  }, 60_000);
});

describe('criterion 32: A refuses code entries until the confirmation was accepted in this run', () => {
  it('refuses while the confirm write is unconfirmed, also after a reload, and accepts after the write counts', async () => {
    A.port.loseAck('confirm');
    const { id, invite } = await startInvite();
    await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    A.run(() => A.pairing.watch(id));
    B.run(() => B.pairing.watch(id));
    await until(async () => { A.run(() => A.clock.advance(1_000)); return writesOf(A, 'confirm').length >= 1 && viewOf(A, id)?.phase === 'comparing'; }, 'A compared and wrote the confirmation once');
    expect(viewOf(A, id)!.acceptsEntries).toBe(false);
    expect(await A.call(() => A.pairing.enterCode(id, '123456'))).toBe('not-yet');
    await A.reload();
    await until(() => viewOf(A, id)?.phase === 'comparing', 'A reloaded');
    A.port.loseAck('confirm'); // the stored confirmation is written again, and again the reply is lost
    A.run(() => A.pairing.watch(id));
    await until(() => writesOf(A, 'confirm').length >= 2, 'the stored confirmation is written once more');
    expect(viewOf(A, id)!.acceptsEntries).toBe(false);
    expect(await A.call(() => A.pairing.enterCode(id, '123456'))).toBe('not-yet');
    await pump(() => viewOf(A, id)?.acceptsEntries === true, 'accepted');
    expect(['wrong', 'format', 'own']).toContain(await A.call(() => A.pairing.enterCode(id, '123456')));
  }, 60_000);
});

describe('criterion 31: replacement of an existing contact', () => {
  async function firstPairing(): Promise<ContactRecord[]> {
    const { id, invite } = await startInvite();
    await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    await autopilot(bothAdded(id));
    const idB = await B.call(() => B.store.identity());
    await A.call(() => A.store.setContactSettings(b64url(idB.fp), { hidePresence: true, ipChoice: 'hidden' }));
    return A.call(() => A.store.contacts());
  }
  async function secondToCodeCheck() {
    const { id, invite } = await startInvite();
    await B.call(() => B.pairing.answerInvite(invite, 'Anna 2'));
    A.run(() => A.pairing.watch(id));
    B.run(() => B.pairing.watch(id));
    await pump(() => viewOf(A, id)?.acceptsEntries === true && viewOf(B, id)?.phase === 'comparing', 'second comparison');
    const base = writesOf(B, 'sasOkB').length + writesOf(A, 'sasOkA').length;
    const sealedBefore = () => writesOf(B, 'sasOkB').length + writesOf(A, 'sasOkA').length - base;
    expect(await B.call(() => B.pairing.enterCode(id, viewOf(A, id)!.code!))).toBe('match');
    expect(await A.call(() => A.pairing.enterCode(id, viewOf(B, id)!.code!))).toBe('match');
    return { id, sealedBefore };
  }
  it('asks after the match and before sealing; "no" ends the pairing with C11 and keeps the old contact', async () => {
    const [oldA] = await firstPairing();
    const oldB = (await B.call(() => B.store.contacts()))[0]!;
    const rawOldB = await B.call(() => rawGet('contacts', oldB.id));
    const { id, sealedBefore } = await secondToCodeCheck();
    expect(viewOf(B, id)!.needsReplaceDecision).toBe(true);
    expect(viewOf(A, id)!.needsReplaceDecision).toBe(true);
    expect(sealedBefore()).toBe(0); // nothing was sealed or written before the user decided
    await B.call(() => B.pairing.decideReplace(id, false));
    expect(viewOf(B, id)!.phase).toBe('ended');
    expect(viewOf(B, id)!.text).toBe('C11');
    expect(await B.call(() => rawGet('contacts', oldB.id))).toEqual(rawOldB);
    await A.call(() => A.pairing.decideReplace(id, false));
    expect((await A.call(() => A.store.contacts()))[0]).toEqual(oldA);
  }, 60_000);
  it('"yes" stores the new pair secret and name and keeps hidePresence and ipChoice', async () => {
    const [oldA] = await firstPairing();
    const { id } = await secondToCodeCheck();
    await B.call(() => B.pairing.decideReplace(id, true));
    await A.call(() => A.pairing.decideReplace(id, true));
    await pump(bothAdded(id), 'both added');
    const [newA] = await A.call(() => A.store.contacts());
    const all = await A.call(() => A.store.contacts());
    expect(all).toHaveLength(1);
    expect(hexOf(newA!.pairSecret)).not.toBe(hexOf(oldA!.pairSecret));
    expect(newA!.name).toBe('Bea'.length ? 'Bea' : '');
    expect(newA!.hidePresence).toBe(true);
    expect(newA!.ipChoice).toBe('hidden');
    expect((await B.call(() => B.store.contacts()))[0]!.name).toBe('Anna 2');
  }, 90_000);
});

describe('criterion 28: two tabs of one installation', () => {
  it('two runners share one comparison: two wrong entries in each tab end the pairing at the third entry overall', async () => {
    const { id } = await toComparison();
    const tab2 = await B.secondTab();
    await until(() => tab2.list().some((v) => v.id === id), 'the second tab knows the pairing');
    const bad = wrongCode(viewOf(A, id)!.code!, viewOf(B, id)!.code!);
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('wrong'); // overall 1
    expect(await B.call(() => tab2.enterCode(id, bad))).toBe('wrong'); // overall 2: tab 2 saw tab 1's entry
    const stored = (await B.call(() => B.store.pairing(id)))!.record!;
    expect(stored.kind === 'comparing' && stored.comparison.wrongEntries).toBe(2);
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('mismatch'); // overall 3, not 2 + 2
    expect(viewOf(B, id)!.text).toBe('C8');
    expect(await B.call(() => tab2.enterCode(id, bad))).toBe('ended');
    expect(await B.call(() => B.store.pairings())).toEqual([]);
    tab2.close();
  }, 60_000);

  it('simultaneous entries of two tabs serialise under the lock: the count is exact', async () => {
    const { id } = await toComparison();
    const tab2 = await B.secondTab();
    await until(() => tab2.list().some((v) => v.id === id), 'the second tab knows the pairing');
    const bad = wrongCode(viewOf(A, id)!.code!, viewOf(B, id)!.code!);
    const results = await Promise.all([B.call(() => B.pairing.enterCode(id, bad)), B.call(() => tab2.enterCode(id, bad))]);
    expect(results.sort()).toEqual(['wrong', 'wrong']);
    const stored = (await B.call(() => B.store.pairing(id)))!.record!;
    expect(stored.kind === 'comparing' && stored.comparison.wrongEntries).toBe(2);
    tab2.close();
  }, 60_000);

  it('a stale copy cannot store a lower wrongEntries, clear a flag, change a blob or bring a deleted pairing back', async () => {
    const { id } = await toComparison();
    const stale = (await B.call(() => B.store.pairing(id)))!.record!;
    if (stale.kind !== 'comparing') throw new Error('expected a comparison');
    const bad = wrongCode(viewOf(A, id)!.code!, viewOf(B, id)!.code!);
    await B.call(() => B.pairing.enterCode(id, bad)); // wrongEntries 1
    expect(await B.call(() => B.store.putPairing(stale))).toBe('refused'); // lower wrongEntries
    await B.call(() => B.pairing.enterCode(id, viewOf(A, id)!.code!)); // the code check passes: sasMatched true, ownOkBlob sealed
    const fresh = (await B.call(() => B.store.pairing(id)))!.record!;
    if (fresh.kind !== 'comparing') throw new Error('expected a comparison');
    expect(fresh.comparison.sasMatched).toBe(true);
    const cleared = structuredClone(fresh);
    cleared.comparison.sasMatched = false;
    cleared.comparison.ownOkBlob = null;
    expect(await B.call(() => B.store.putPairing(cleared))).toBe('refused'); // a flag goes back
    const changed = structuredClone(fresh);
    changed.comparison.ownOkBlob![5] = changed.comparison.ownOkBlob![5]! ^ 1;
    expect(await B.call(() => B.store.putPairing(changed))).toBe('refused'); // a stored blob changes
    const agreedBack = structuredClone({ ...fresh, replaceAgreed: true });
    expect(await B.call(() => B.store.putPairing(agreedBack))).toBe('stored'); // false to true is forward
    expect(await B.call(() => B.store.putPairing({ ...agreedBack, replaceAgreed: false }))).toBe('refused');
    const ended = structuredClone(fresh);
    ended.comparison.ended = true;
    await expect(B.call(() => B.store.putPairing(ended))).rejects.toBeInstanceOf(RangeError); // an ended comparison is never stored
    await B.call(() => B.pairing.cancel(id));
    expect(await B.call(() => B.store.putPairing(fresh))).toBe('refused'); // the id was deleted: a stale tab cannot bring it back
    expect(await B.call(() => B.store.pairings())).toEqual([]);
  }, 60_000);

  it('a stale copy from before the code check cannot clear sasMatched (A, matched but not yet sealed)', async () => {
    const { id } = await toComparison();
    const before = (await A.call(() => A.store.pairing(id)))!.record!;
    expect(await A.call(() => A.pairing.enterCode(id, viewOf(B, id)!.code!))).toBe('match');
    const now = (await A.call(() => A.store.pairing(id)))!.record!;
    if (now.kind !== 'comparing') throw new Error('expected a comparison');
    expect(now.comparison.sasMatched).toBe(true);
    expect(now.comparison.ownOkBlob).toBeNull(); // A seals only after sasOkB verified: here the flag alone separates the stale copy from the stored one
    expect(await A.call(() => A.store.putPairing(before))).toBe('refused');
  }, 60_000);

  it('a typed entry changes only the pairing that was given to enterCode', async () => {
    const C = new Device('C', server, T0);
    await C.boot();
    try {
      const { id: id1, invite: inv1 } = await startInvite();
      const viewC = await C.call(() => C.pairing.createInvite('Cy'));
      if (viewC === 'contact-limit') throw new Error('limit');
      const inv2 = parsePastedInvite(viewC.link!) as ParsedInvite;
      await B.call(() => B.pairing.answerInvite(inv1, 'Anna'));
      await B.call(() => B.pairing.answerInvite(inv2, 'Anna'));
      for (const d of [A, B, C]) ensureWatch(d);
      await until(async () => {
        for (const d of [A, B, C]) d.run(() => d.clock.advance(5_000));
        return B.pairing.list().filter((v) => v.phase === 'comparing').length === 2;
      }, 'two comparisons on B');
      const bad = wrongCode(...B.pairing.list().map((v) => v.code!));
      await B.call(() => B.pairing.enterCode(id1, bad));
      const wrongs = Object.fromEntries((await B.call(() => B.store.pairings())).map((p) => [p.id, p.record!.kind === 'comparing' ? p.record!.comparison.wrongEntries : -1]));
      expect(wrongs[id1]).toBe(1);
      expect(wrongs[viewC.id]).toBe(0);
    } finally {
      C.close();
    }
  }, 60_000);
});

describe('criterion 29: two tabs of B answer the same invite', () => {
  it('the second stores nothing, writes no blob of its own and shows the stored pairing', async () => {
    const { invite } = await startInvite();
    // the second tab learns nothing from the store's change events, so it takes the whole path of step 2 and meets the stored record at the put
    const deaf = new Proxy(B.store, { get: (t, k) => (k === 'onChange' ? () => () => undefined : (t as never as Record<string | symbol, unknown>)[k] instanceof Function ? ((t as never as Record<string | symbol, (...a: unknown[]) => unknown>)[k] as (...a: unknown[]) => unknown).bind(t) : (t as never as Record<string | symbol, unknown>)[k]) });
    const tab2 = await B.run(async () => {
      const p = createPairing({ store: deaf, mailbox: B.port, clock: B.clock, locks: B.locks, appUrl: B.appUrl });
      await p.start();
      return p;
    });
    const first = await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    if (first === 'contact-limit') throw new Error('limit');
    expect(tab2.list()).toEqual([]); // it does not know the pairing
    const second = await B.call(() => tab2.answerInvite(invite, 'Zed'));
    if (second === 'contact-limit') throw new Error('limit');
    const stored = await B.call(() => B.store.pairings());
    expect(stored).toHaveLength(1);
    const rec = stored[0]!.record!;
    if (rec.kind !== 'answered') throw new Error('expected an answered record');
    expect(rec.pending.name).toBe('Anna');
    expect(second.name).toBe('Anna'); // it shows the stored pairing, not its own name
    const answers = writesOf(B, 'answer');
    expect(answers.length).toBeGreaterThanOrEqual(1);
    for (const w of answers) expect(hexOf(w.blob)).toBe(hexOf(rec.pending.answer)); // no blob of its own
    expect(server.box(Buffer.from(rec.pending.mailboxId))?.slots.answer).not.toBeNull();
    tab2.close();
  }, 60_000);
});

describe('criterion 17: B never stores the invite', () => {
  it('after B\'s answered record is stored, no value of any store holds the invite secret or the invite string', async () => {
    const { invite } = await startInvite();
    const view = await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(view.phase).toBe('answered');
    const secret = invite.inviteSecret;
    const secretB64 = b64url(secret);
    const inviteString = 'v1.' + b64url(Uint8Array.from([...invite.fp, ...secret]));
    const contains = (hay: Uint8Array): boolean => {
      for (let i = 0; i + secret.length <= hay.length; i++) if (secret.every((x, k) => hay[i + k] === x)) return true;
      return false;
    };
    const walk = (v: unknown): string | null => {
      if (v instanceof Uint8Array) return contains(v) ? 'bytes' : null;
      if (typeof v === 'string') return v.includes(secretB64) || v.includes(inviteString) ? 'text' : null;
      if (v && typeof v === 'object') for (const x of Object.values(v)) { const r = walk(x); if (r) return r; }
      return null;
    };
    for (const store of ['meta', 'contacts', 'pairings', 'seen', 'offerCounts']) {
      expect([store, walk(await B.call(() => rawAll(store)))]).toEqual([store, null]);
    }
    // the control: A's side does hold the secret (step 1), so the scan can see it
    expect(walk(await A.call(() => rawAll('pairings')))).toBe('bytes');
    for (const area of [globalThis.localStorage, globalThis.sessionStorage]) expect(area).toBeUndefined();
  }, 60_000);
});

describe('criterion 33: no view and no store change carries a secret', () => {
  it('over a full pairing no emitted view holds the expected code, a key, a capability or a blob, except link and qr of the open invite', async () => {
    const json: string[] = [];
    const changes: unknown[] = [];
    const jsonA: string[] = [];
    const jsonB: string[] = [];
    A.pairing.subscribe((vs) => { json.push(JSON.stringify(vs)); jsonA.push(JSON.stringify(vs)); });
    B.pairing.subscribe((vs) => { json.push(JSON.stringify(vs)); jsonB.push(JSON.stringify(vs)); });
    A.store.onChange((c) => changes.push(c));
    B.store.onChange((c) => changes.push(c));
    const { id } = await toComparison();
    const secrets: [string, Uint8Array][] = [];
    for (const d of [A, B]) {
      const rec = (await d.call(() => d.store.pairing(id)))!.record!;
      if (rec.kind !== 'comparing') throw new Error('expected a comparison');
      const c = rec.comparison;
      secrets.push([`${d.name}.cap`, c.cap], [`${d.name}.ss`, c.ss], [`${d.name}.tp`, c.tp], [`${d.name}.pairSecret`, c.pendingPairSecret], [`${d.name}.sasOkKey`, c.sasOkKey]);
      if (c.confirmBlob) secrets.push([`${d.name}.confirmBlob`, c.confirmBlob]);
    }
    const expected = [viewOf(A, id)!.code!, viewOf(B, id)!.code!]; // each side's shown code; the expected code of one side is the shown code of the other
    await autopilot(bothAdded(id));
    const box = server.box(Buffer.from(id.replaceAll('-', '+').replaceAll('_', '/') + '=', 'base64'))!;
    for (const [slot, blob] of Object.entries(box.slots)) if (blob) secrets.push([`slot ${slot}`, blob]);
    for (const text of json) {
      const views = JSON.parse(text) as Record<string, unknown>[];
      for (const v of views) {
        const stripped = JSON.stringify({ ...v, link: undefined, qr: undefined });
        for (const [name, bytes] of secrets) {
          expect([name, stripped.includes(hexOf(bytes))]).toEqual([name, false]);
          expect([name, stripped.includes(b64url(bytes))]).toEqual([name, false]);
        }
        // a view shows its own code only (sasShown), and only while comparing
        if (v.phase !== 'comparing' && v.phase !== 'waiting') expect(v.code).toBeUndefined();
        if (v.link !== undefined) expect(v.phase).toBe('invite-open');
        // `waitingForServer` joined the list with gap G8 of the UI spec: a plain boolean that carries no secret
        expect(Object.keys(v).sort().every((k) => ['id', 'side', 'name', 'phase', 'link', 'qr', 'code', 'acceptsEntries', 'triesLeft', 'needsReplaceDecision', 'waitingForServer', 'deadline', 'text'].includes(k))).toBe(true);
      }
    }
    expect(expected[0]).not.toBe(expected[1]);
    // the expected code of one side is the shown code of the other: it never appears in the first side's views, as a code or in any other field
    for (const t of jsonA) expect(t.includes(expected[1]!)).toBe(false);
    for (const t of jsonB) expect(t.includes(expected[0]!)).toBe(false);
    for (const c of changes) expect(['consent', 'settings', 'identity', 'contacts', 'pairings', 'deleted']).toContain(c);
    expect(json.length).toBeGreaterThan(5);
  }, 60_000);
});

describe('criterion 7 (runner part): reset of the identity', () => {
  it('sends one delete per A-side record, none for B-side, and finishes within 5,000 ms when a delete never answers', async () => {
    const { id: aSide } = await startInvite(); // A-side invite record
    const other = new Device('C', server, T0);
    await other.boot();
    try {
      const viewC = await other.call(() => other.pairing.createInvite('Cy'));
      if (viewC === 'contact-limit') throw new Error('limit');
      const invC = parsePastedInvite(viewC.link!) as ParsedInvite;
      const bSide = await A.call(() => A.pairing.answerInvite(invC, 'Cy')); // B-side record on device A
      if (bSide === 'contact-limit') throw new Error('limit');
      expect((await A.call(() => A.store.pairings())).length).toBe(2);
      await A.call(() => rawPut('contacts', { id: 'filler' }));
      await A.call(() => rawPut('seen', { id: 'some-session', acceptedAt: 1 }));
      await A.call(() => rawPut('offerCounts', { contactId: 'filler', day: 1, count: 2 }));
      const consentBefore = await A.call(() => rawGet('meta', 'consent'));
      const fpBefore = hexOf((await A.call(() => A.store.identity())).fp);
      const callsBefore = deletesOf(A).length;
      A.port.deleteResult = 'hang';
      let done = false;
      const reset = A.call(() => A.pairing.resetIdentity()).then(() => { done = true; });
      await until(() => deletesOf(A).length === callsBefore + 1, 'the delete of the A-side record');
      await new Promise((r) => setTimeout(r, 50));
      expect(done).toBe(false); // waiting for the hanging delete
      A.run(() => A.clock.advance(4_999));
      await new Promise((r) => setTimeout(r, 50));
      expect(done).toBe(false);
      A.run(() => A.clock.advance(1));
      await reset;
      expect(deletesOf(A)).toHaveLength(callsBefore + 1);
      expect(hexOf(deletesOf(A).at(-1)!.mailboxId)).toBe(Buffer.from(aSide.replaceAll('-', '+').replaceAll('_', '/') + '=', 'base64').toString('hex'));
      expect(hexOf((await A.call(() => A.store.identity())).fp)).not.toBe(fpBefore);
      for (const s of ['contacts', 'pairings', 'seen', 'offerCounts']) expect(await A.call(() => rawAll(s))).toEqual([]);
      expect(await A.call(() => rawGet('meta', 'consent'))).toEqual(consentBefore);
      expect((await A.call(() => A.store.settings())).onlineMode).toBe(true);
    } finally {
      other.close();
    }
  }, 60_000);
});

describe('criterion 16 (runner part): creating an invite shares and copies nothing', () => {
  it('createInvite touches neither navigator.share nor the clipboard', async () => {
    const share = vi.fn(async () => undefined);
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { locks: globalThis.navigator.locks, share, canShare: () => true, clipboard: { writeText } });
    try {
      const view = await A.call(() => A.pairing.createInvite('Bea'));
      if (view === 'contact-limit') throw new Error('limit');
      expect(view.phase).toBe('invite-open');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(share).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------- review findings of 2026-12-08

describe('criterion 28 (end of the comparison): the third wrong entry ends the stored record under the same lock', () => {
  // Source: ADR 0006 step 5 item 4 ("At 3 it ends the pairing"), "A pairing that has ended is never stored again"; P2 spec "Pairing runner"
  // ("Under the lock"), "Forward-only rule" ("an ended comparison is never stored: the runner deletes the record instead").
  // Contribution: the lock section of enterCode for 'mismatch' (the record is deleted before the lock is released).
  async function atTwoWrong() {
    const { id } = await toComparison();
    const bad = wrongCode(viewOf(A, id)!.code!, viewOf(B, id)!.code!);
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('wrong');
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('wrong');
    return { id, bad, right: viewOf(A, id)!.code! };
  }
  it('two tabs: a concurrent (wrong, right) entry at wrongEntries 2 gives (mismatch, ended); no sasOkB follows; no record remains', async () => {
    const { id, bad, right } = await atTwoWrong();
    const tab2 = await B.secondTab();
    await until(() => tab2.list().some((v) => v.id === id), 'the second tab knows the pairing');
    const results = await Promise.all([B.call(() => B.pairing.enterCode(id, bad)), B.call(() => tab2.enterCode(id, right))]);
    expect(results).toEqual(['mismatch', 'ended']);
    expect(await B.call(() => B.store.pairings())).toEqual([]);
    await new Promise((r) => setTimeout(r, 100));
    expect(writesOf(B, 'sasOkB')).toEqual([]);
    expect(viewOf(B, id)!.text).toBe('C8');
    tab2.close();
  }, 60_000);

  it('one tab: a concurrent (wrong, right) entry at wrongEntries 2 gives (mismatch, ended); no sasOkB follows', async () => {
    const { id, bad, right } = await atTwoWrong();
    const results = await Promise.all([B.call(() => B.pairing.enterCode(id, bad)), B.call(() => B.pairing.enterCode(id, right))]);
    expect(results).toEqual(['mismatch', 'ended']);
    expect(await B.call(() => B.store.pairings())).toEqual([]);
    await new Promise((r) => setTimeout(r, 100));
    expect(writesOf(B, 'sasOkB')).toEqual([]);
    expect(viewOf(B, id)!.text).toBe('C8');
  }, 60_000);

  it('the record is gone from the store when enterCode returns mismatch, also when the mailbox delete never answers', async () => {
    const { id, bad } = await atTwoWrong();
    B.port.deleteResult = 'hang';
    expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('mismatch');
    expect(await B.call(() => B.store.pairings())).toEqual([]);
  }, 60_000);
});

describe('criterion 1 (pairing calls): after withdrawal every pairing call rejects with ConsentRequiredError', () => {
  // Source: P2 spec criterion 1 ("every pairing call reject with it after withdrawal"); ADR 0007 "Controls" (after withdrawal the only change to
  // the kept data is deleting them) and "What the app never does" item 1 (no request after the online mode is turned off).
  it('cancel, decideReplace and enterCode reject; the port records no call; the stored records stay as they were', async () => {
    const { id } = await toComparison();
    const bad = wrongCode(viewOf(A, id)!.code!, viewOf(B, id)!.code!);
    for (let k = 0; k < 2; k++) expect(await B.call(() => B.pairing.enterCode(id, bad))).toBe('wrong');
    const before = await B.call(() => rawAll('pairings'));
    const callsBefore = B.port.calls.length;
    await B.call(() => optOut(B.clock));
    await expect(B.call(() => B.pairing.enterCode(id, bad))).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(B.call(() => B.pairing.enterCode(id, '12'))).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(B.call(() => B.pairing.cancel(id))).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(B.call(() => B.pairing.decideReplace(id, false))).rejects.toBeInstanceOf(ConsentRequiredError);
    expect(B.port.calls.length).toBe(callsBefore);
    expect(await B.call(() => rawAll('pairings'))).toEqual(before);
    expect(viewOf(B, id)!.phase).not.toBe('ended');
  }, 60_000);

  it('an invite of A is not "cancelled" by a cancel after withdrawal: no delete request, record kept', async () => {
    const { id } = await startInvite();
    const before = await A.call(() => rawAll('pairings'));
    const callsBefore = A.port.calls.length;
    await A.call(() => optOut(A.clock));
    await expect(A.call(() => A.pairing.cancel(id))).rejects.toBeInstanceOf(ConsentRequiredError);
    expect(A.port.calls.length).toBe(callsBefore);
    expect(await A.call(() => rawAll('pairings'))).toEqual(before);
    expect(viewOf(A, id)!.phase).toBe('invite-open');
  }, 60_000);
});

describe('criterion 31 (activation guard): a contact of the same person that appears after the code check', () => {
  // Source: P2 spec "Activation and replacement" ("If such a contact appeared only after the code check ... the runner asks again before it activates;
  // \"no\" is an abort"), "Transactions" row Activation ("replacing one with the same id only if replaceAgreed"); ADR 0006 steps 5, 7, 8.
  // Contribution: the needs-replace guard of Store.activate and the 'needs-replace' branch of stepActivate.
  async function plantedAfterCodeCheck(hide: boolean) {
    const { id } = await toComparison();
    expect(await B.call(() => B.pairing.enterCode(id, viewOf(A, id)!.code!))).toBe('match');
    await until(() => server.box(mailboxOfSync(id))!.slots.sasOkB !== null, 'sasOkB written');
    const peerFp = (await A.call(() => A.store.identity())).fp;
    const peerId = await A.call(() => A.store.identity());
    const planted = { ...contactOf(5, 'Planted'), id: b64url(peerFp), fp: peerFp, bundle: peerId.bundle, hidePresence: hide, ipChoice: hide ? ('hidden' as const) : null };
    await B.call(() => rawPut('contacts', planted));
    expect(await A.call(() => A.pairing.enterCode(id, viewOf(B, id)!.code!))).toBe('match');
    await pump(() => viewOf(B, id)?.needsReplaceDecision === true || viewOf(B, id)?.phase === 'added', 'B asks or activates');
    return { id, planted, raw: await B.call(() => rawGet('contacts', planted.id)) };
  }
  it('the view asks; "no" gives C11 and the old contact stays byte-identical', async () => {
    const { id, planted, raw } = await plantedAfterCodeCheck(false);
    expect(viewOf(B, id)!.needsReplaceDecision).toBe(true);
    expect(await B.call(() => rawGet('contacts', planted.id))).toEqual(raw);
    await B.call(() => B.pairing.decideReplace(id, false));
    expect(viewOf(B, id)!.text).toBe('C11');
    expect(await B.call(() => rawGet('contacts', planted.id))).toEqual(raw);
  }, 90_000);
  it('"yes" replaces the contact and keeps hidePresence and ipChoice', async () => {
    const { id, planted } = await plantedAfterCodeCheck(true);
    expect(viewOf(B, id)!.needsReplaceDecision).toBe(true);
    await B.call(() => B.pairing.decideReplace(id, true));
    await pump(() => viewOf(B, id)?.phase === 'added', 'B added');
    const now = (await B.call(() => B.store.contacts())).find((c) => c.id === planted.id)!;
    expect(now.name).toBe('Anna');
    expect(hexOf(now.pairSecret)).not.toBe(hexOf(planted.pairSecret));
    expect(now.hidePresence).toBe(true);
    expect(now.ipChoice).toBe('hidden');
  }, 90_000);
  it('Store.activate without replaceAgreed returns needs-replace and changes neither store; with it the contact is replaced', async () => {
    const { id, planted, raw } = await plantedAfterCodeCheck(false);
    const pairingsBefore = await B.call(() => rawAll('pairings'));
    const next = { fp: planted.fp, bundle: planted.bundle, pairSecret: new Uint8Array(32).fill(9), name: 'Other' };
    expect(await B.call(() => B.store.activate(id, next, B.clock.now(), false))).toBe('needs-replace');
    expect(await B.call(() => rawGet('contacts', planted.id))).toEqual(raw);
    expect(await B.call(() => rawAll('pairings'))).toEqual(pairingsBefore);
    expect(await B.call(() => B.store.activate(id, next, B.clock.now(), true))).toBe('replaced');
    expect((await B.call(() => rawGet<{ name: string }>('contacts', planted.id)))!.name).toBe('Other');
  }, 90_000);
});

describe('criterion 45 (P1 62), the reads of an activation', () => {
  /**
   * Expected value: ADR 0006, "Pairing states" with "at each app start" read as "at each activation" (owner decision D8) and the transport spec,
   * criterion 45: one read per open invite at each activation. Coverage contribution: the start of the runner and the first `onAvailable`
   * share one pass (`drive`, `running`).
   */
  const reads = (d: Device): number => d.port.calls.filter((c) => c.fn === 'read').length;

  it('after a reload, with the connection available, the open invite is read once', async () => {
    const viewA = await A.call(() => A.pairing.createInvite('Bea'));
    if (viewA === 'contact-limit') throw new Error('limit');
    await until(() => viewOf(A, viewA.id)?.link !== undefined, 'invite link');
    await new Promise((r) => setTimeout(r, 100)); // the passes of the invite itself are over
    const before = reads(A);
    await A.reload();
    await until(() => reads(A) > before, 'a read after the reload');
    await new Promise((r) => setTimeout(r, 200));
    expect(reads(A) - before).toBe(1);
  }, 60_000);

  it('a connection that becomes available while the first pass waits for a reply does not start a second read', async () => {
    const viewA = await A.call(() => A.pairing.createInvite('Bea'));
    if (viewA === 'contact-limit') throw new Error('limit');
    await until(() => viewOf(A, viewA.id)?.link !== undefined, 'invite link');
    await new Promise((r) => setTimeout(r, 100));
    let asked = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    const read = A.port.read.bind(A.port);
    A.port.read = async (m) => (asked++, await held, read(m)); // the reply of the first read is pending
    await A.reload();
    await until(() => asked > 0, 'the first read of the activation');
    A.port.setConnected(false);
    A.port.setConnected(true); // the connection is claimed: `onAvailable` fires
    await new Promise((r) => setTimeout(r, 200));
    expect(asked).toBe(1);
    release();
    await new Promise((r) => setTimeout(r, 200));
    expect(asked).toBe(1);
  }, 60_000);
});
