/**
 * Regression tests for the findings PF1 to PF4 of the pairing-abort model and the consent path of `drive` (ledger row B11).
 * Each test holds one step of the runner at a gate, lets the abort run through the gap, then releases the step. No timing, no sleeps: the order is fixed by the gates.
 *
 * Oracle: ADR 0006, "Abort": effect 1 = one delete of the mailbox, effect 2 = the record is deleted before the view shows the end, effect 3 = send nothing else after the end;
 * ADR 0007, "What the app never does" item 1 = after a withdrawal nothing ends. Model: `docs/verification/online-pairing/` (README findings PF1 to PF4, variant `Proposed`;
 * properties T1 view "ended" only when the record is gone, T3 no write after the end, T4 a deleted record stays gone, T5 one delete).
 * Coverage contribution: the guards that PF1 (the frozen view after a failed delete), PF2 (no put after the end), PF3 (no write after the end), PF4 (no second delete) and B11 add.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedInvite } from '../crypto/index.ts';
import { ConsentRequiredError } from '../consent.ts';
import { parsePastedInvite } from './invite.ts';
import { Device, FakeServer, installRouter, until } from './pairing-testkit.ts';
import type { PairingView } from './pairing-runner.ts';

// `capVerifier` is awaited inside `w.auth()`: a gate there is the window of PF3.
const hook = vi.hoisted(() => ({ before: null as null | (() => Promise<void>) }));
vi.mock('../crypto/index.ts', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../crypto/index.ts')>();
  return {
    ...orig,
    capVerifier: async (...args: Parameters<typeof orig.capVerifier>) => {
      const h = hook.before;
      hook.before = null;
      if (h) await h();
      return orig.capVerifier(...args);
    },
  };
});

const T0 = Date.UTC(2026, 11, 8, 10, 0, 0);
let server: FakeServer;
let A: Device;
let B: Device;
beforeEach(async () => {
  hook.before = null;
  installRouter();
  server = new FakeServer();
  A = new Device('A', server, T0);
  B = new Device('B', server, T0);
  server.clockNow = () => A.clock.t;
  await Promise.all([A.boot(), B.boot()]);
}, 60_000);
afterEach(() => {
  vi.restoreAllMocks();
  A.close();
  B.close();
});

const viewOf = (d: Device, id: string): PairingView | undefined => d.pairing.list().find((v) => v.id === id);
const writesOf = (d: Device, slot: string) => d.port.calls.filter((c) => c.fn === 'write' && c.slot === slot);
const deletesOf = (d: Device) => d.port.calls.filter((c) => c.fn === 'delete');

/** A step that waits at `wait()` until the test calls `release()`. */
function gate() {
  let release!: () => void;
  const open = new Promise<void>((r) => (release = r));
  const g = {
    hit: false,
    wait: async (): Promise<void> => {
      g.hit = true;
      await open;
    },
    release: () => release(),
  };
  return g;
}

async function createInviteOnA(): Promise<{ id: string; invite: ParsedInvite }> {
  const view = await A.call(() => A.pairing.createInvite('Bea'));
  if (view === 'contact-limit') throw new Error('limit');
  return { id: view.id, invite: parsePastedInvite(view.link!) as ParsedInvite };
}

describe('PF1: a failed delete of the abort', () => {
  // T1: the view shows "ended" only when the record is gone. A failed delete means the pairing did not end (the comment of `abort`).
  it.each([
    ['consent withdrawn (ConsentRequiredError): the caller learns it', new ConsentRequiredError(), true],
    ['the store is closed: the record stays until the data are deleted', new Error('the database is closing'), false],
  ])('%s: the view does not say "ended" and the record stays', async (_what, failure, rejects) => {
    const { id } = await createInviteOnA();
    vi.spyOn(A.store, 'deletePairing').mockRejectedValue(failure);
    const cancelled = A.call(() => A.pairing.cancel(id));
    if (rejects) await expect(cancelled).rejects.toBeInstanceOf(ConsentRequiredError);
    else await cancelled;
    expect(viewOf(A, id)!.phase, 'the record is stored, so the view must not show the end').not.toBe('ended');
    expect(viewOf(A, id)!.acceptsEntries).toBe(false);
    vi.restoreAllMocks();
    expect(await A.call(() => A.store.pairing(id))).not.toBeNull();
    expect(await A.call(() => A.store.usedSlots())).toBe(1);
  });

  it('a successful delete still shows "ended" with the text (control)', async () => {
    const { id } = await createInviteOnA();
    await A.call(() => A.pairing.cancel(id));
    expect(viewOf(A, id)!.phase).toBe('ended');
    expect(viewOf(A, id)!.text).toBe('C11');
    expect(await A.call(() => A.store.pairing(id))).toBeNull();
  });
});

describe('PF2: a cancel while B computes its answer', () => {
  // T4: after the cancel the record stays gone, also after a reload.
  it('stores no answered record after the entry ended, and a reload does not bring the pairing back', async () => {
    const { id, invite } = await createInviteOnA();
    const real = B.store.identity.bind(B.store);
    const g = gate();
    vi.spyOn(B.store, 'identity').mockImplementationOnce(async () => {
      await g.wait();
      return real();
    });
    const answering = B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    await until(() => g.hit, 'stepAnswerOffer at its gate');
    await B.call(() => B.pairing.cancel(id));
    expect(viewOf(B, id)!.phase).toBe('ended');
    g.release();
    await answering;
    expect(await B.call(() => B.store.pairing(id)), 'the cancelled pairing must not be stored').toBeNull();
    expect(await B.call(() => B.store.usedSlots())).toBe(0);
    expect(writesOf(B, 'answer')).toHaveLength(0);
    await B.reload();
    expect(viewOf(B, id)).toBeUndefined();
  });
});

describe('PF3: a cancel while the write waits for its verifier', () => {
  // T3 / ADR 0006 "Abort" effect 3: nothing is sent after the end.
  it('sends no write after the delete', async () => {
    const g = gate();
    hook.before = g.wait;
    const creating = A.call(() => A.pairing.createInvite('Bea'));
    await until(() => g.hit, 'the write at its gate');
    const id = A.pairing.list()[0]!.id;
    await A.call(() => A.pairing.cancel(id));
    g.release();
    await creating;
    expect(writesOf(A, 'offer'), 'no offer write after the end').toHaveLength(0);
    expect(server.boxes.size, 'the server holds no mailbox').toBe(0);
    expect(deletesOf(A)).toHaveLength(1);
  });
});

describe('PF4: a cancel inside the third wrong entry of the inviter', () => {
  // T5 / ADR 0006 "Abort" effect 1: one delete of the mailbox per pairing.
  it('sends one delete, not two', async () => {
    const viewA = await A.call(() => A.pairing.createInvite('Bea'));
    if (viewA === 'contact-limit') throw new Error('limit');
    const id = viewA.id;
    const invite = parsePastedInvite(viewA.link!) as ParsedInvite;
    await B.call(() => B.pairing.answerInvite(invite, 'Anna'));
    A.run(() => A.pairing.watch(id));
    B.run(() => B.pairing.watch(id));
    await until(async () => {
      A.run(() => A.clock.advance(5_000));
      B.run(() => B.clock.advance(5_000));
      return viewOf(A, id)?.phase === 'comparing' && viewOf(A, id)?.acceptsEntries === true;
    }, 'A comparing', 8_000);
    const bad = ['111111', '222222', '333333'].find((c) => c !== viewOf(A, id)!.code && c !== viewOf(B, id)!.code)!;
    for (let k = 0; k < 2; k++) expect(await A.call(() => A.pairing.enterCode(id, bad))).toBe('wrong');
    const before = deletesOf(A).length;
    const real = A.store.pairing.bind(A.store);
    const g = gate();
    vi.spyOn(A.store, 'pairing').mockImplementationOnce(async (pid: string) => {
      await g.wait();
      return real(pid);
    });
    const third = A.call(() => A.pairing.enterCode(id, bad)); // holds the lock, waits in its load
    await until(() => g.hit, 'enterCode at its gate');
    const cancelled = A.call(() => A.pairing.cancel(id)); // decides, reads the record, sends its delete, waits for the lock
    await until(() => deletesOf(A).length === before + 1, 'the abort sent its delete');
    g.release();
    await Promise.all([third, cancelled]);
    expect(deletesOf(A).length - before, 'one delete for the whole pairing').toBe(1);
    expect(viewOf(A, id)!.phase).toBe('ended');
    expect(await A.call(() => A.store.pairing(id))).toBeNull();
  }, 30_000);
});

describe('B11: a pass that throws ConsentRequiredError', () => {
  // Decision: nothing ends after a withdrawal (ADR 0007 "What the app never does" item 1; `abort` says the same). The record stays, so the view must not say "ended": it is frozen
  // without entries, as after a failed delete (PF1). The entry stops (no timers, no reads) until the data are deleted or the page is reloaded.
  it('keeps the record, freezes the view and stops the entry', async () => {
    vi.spyOn(A.store, 'pairing').mockRejectedValueOnce(new ConsentRequiredError());
    const view = await A.call(() => A.pairing.createInvite('Bea'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(view.phase, 'the record is stored, so the view must not show the end').not.toBe('ended');
    expect(viewOf(A, view.id)!.phase).not.toBe('ended');
    expect(viewOf(A, view.id)!.acceptsEntries).toBe(false);
    expect(await A.call(() => A.store.pairing(view.id))).not.toBeNull();
    expect(await A.call(() => A.store.usedSlots())).toBe(1);
    expect(A.port.calls.filter((c) => c.fn !== 'delete').length, 'nothing is sent after the consent error').toBe(0);
  });
});
