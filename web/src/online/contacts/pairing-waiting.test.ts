/**
 * Gap G8 of the UI spec (docs/plans/2026-12-15-online-ui.spec.md, "API gaps"): `PairingView` says that the server refused the invite write because its storage is full and the runner
 * keeps trying (`waitingForServer`), so that state 10.3 ("The server is busy. The app keeps trying to create the invite.") can show.
 * Oracle: the P3 spec's error `mailbox_full` (2,000 live mailboxes; the write is retried with the stored bytes until the server accepts it or the deadline passes; gallery 10.3) and the UI
 * spec's G8 ("a `waitingForServer: boolean` on `PairingView`"): true from the refusal of the offer until it is accepted, in no other state, and never for a refusal of another kind.
 * Contribution: the branches of the runner that set and clear the flag and of the view that reports it.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Device, FakeServer, installRouter, until } from './pairing-testkit.ts';
import type { PairingView } from './pairing-runner.ts';

const T0 = Date.UTC(2026, 11, 8, 10, 0, 0);
let A: Device;
beforeEach(async () => {
  installRouter();
  const server = new FakeServer();
  A = new Device('A', server, T0);
  server.clockNow = () => A.clock.t;
  await A.boot();
}, 60_000);
afterEach(() => A.close());

const viewOf = (id: string): PairingView | undefined => A.pairing.list().find((v) => v.id === id);

describe('G8: waitingForServer', () => {
  it('is true while the offer is refused because the server storage is full, and false once it is accepted', async () => {
    A.port.mailboxFull('offer');
    const view = await A.call(() => A.pairing.createInvite('Bea'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(view.phase).toBe('preparing');
    expect(view.waitingForServer).toBe(true);
    A.run(() => A.clock.advance(2_000)); // the first step of the backoff: the resend is accepted
    await until(() => viewOf(view.id)?.phase === 'invite-open', 'the invite is open');
    expect(viewOf(view.id)!.waitingForServer).toBe(false);
  }, 60_000);

  it('is false when the offer is accepted at once', async () => {
    const view = await A.call(() => A.pairing.createInvite('Bea'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(view.phase).toBe('invite-open');
    expect(view.waitingForServer).toBe(false);
  }, 60_000);

  it('is false for a refusal of another kind (a rate limit): the app waits, but the server is not full', async () => {
    A.port.rateLimit('offer', 30);
    const view = await A.call(() => A.pairing.createInvite('Bea'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(view.phase).toBe('preparing');
    expect(view.waitingForServer).toBe(false);
  }, 60_000);

  it('a view of the list tells the same, and the subscribers are told when the flag turns true', async () => {
    const seen: boolean[] = [];
    A.pairing.subscribe((vs) => vs.forEach((v) => seen.push(v.waitingForServer)));
    A.port.mailboxFull('offer');
    const view = await A.call(() => A.pairing.createInvite('Bea'));
    if (view === 'contact-limit') throw new Error('limit');
    expect(viewOf(view.id)!.waitingForServer).toBe(true);
    expect(seen).toContain(true);
  }, 60_000);
});
