/**
 * A stand-in `MailboxPort` over one `SignallingClient`, for the integration and browser tests of the pairing runner.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Interface contract between P2 and P4", rules K2, K3, K4, and "Mailbox requests"
 * (the read after `slot_taken`, `deleteOnce`); "Error replies" (the table of codes).
 * Rationale: the production `MailboxPort` of part B (leader and follower tabs, forwarding) is not built yet. The runner of P2 needs a
 * port now, and the tests must show that the client and the real service agree on the mailbox table. This file maps the replies of the
 * client's `request` to the outcomes of the contract, in the plainest way, and nothing else.
 * Limits: it is a test helper, not the production port. It has no leader election, no forwarding and no 30 s bound of rule K6 (the
 * client's own 15 s reply timeout bounds each request). The production port replaces it when part B lands; the same cases then run
 * against that port.
 */
import { b64urlEncode } from '../../../../../signal/src/protocol.ts';
import type { Bytes, Clock, DeleteOutcome, MailboxPort, ReadOutcome, Slot, WriteAuth, WriteOutcome } from '../../contract.ts';
import { SignallingClient, type ClientDeps, type Reply } from '../signalling-client.ts';

const same = (a: Bytes | null, b: Bytes): boolean => a !== null && a.length === b.length && a.every((x, i) => x === b[i]);

export interface StandIn {
  port: MailboxPort;
  client: SignallingClient;
}

/** `wrap` runs every callback that the port gives to the caller (so a test can restore the caller's context). */
export function standInMailbox(deps: ClientDeps & { clock: Clock; wrap?: (f: () => void) => void }): StandIn {
  const wrap = deps.wrap ?? ((f: () => void) => f());
  const listeners = new Set<() => void>();
  const client: SignallingClient = new SignallingClient({
    ...deps,
    events: {
      ...deps.events,
      claimed: (stun) => {
        deps.events?.claimed?.(stun);
        for (const l of [...listeners]) wrap(l);
      },
    },
  });
  const retry = (r: Reply): { kind: 'retry'; notBefore: number } => ({
    kind: 'retry',
    notBefore: r.kind === 'error' && r.code === 'rate_limited' ? deps.clock.now() + (r.retryAfter ?? 0) * 1000 : deps.clock.now(), // rule K3
  });
  const port: MailboxPort = {
    async write(mailboxId: Bytes, slot: Slot, blob: Bytes, auth: WriteAuth): Promise<WriteOutcome> {
      const inviteId = b64urlEncode(mailboxId);
      const common = { t: 'mailbox.write' as const, inviteId, blob: b64urlEncode(blob) };
      const r =
        slot === 'offer' || slot === 'answer'
          ? await client.request({ ...common, slot, verifier: b64urlEncode((auth as { verifier: Bytes }).verifier) })
          : await client.request({ ...common, slot, cap: b64urlEncode((auth as { cap: Bytes }).cap) });
      if (r.kind === 'ok') return { kind: 'accepted' };
      if (r.kind !== 'error') return retry(r);
      switch (r.code) {
        case 'slot_taken': {
          const g = await client.request({ t: 'mailbox.get', inviteId });
          if (g.kind === 'mailbox') return same(g.slots[slot], blob) ? { kind: 'accepted' } : { kind: 'final', reason: 'taken' }; // rule K2
          if (g.kind === 'error' && g.code === 'mailbox_gone') return { kind: 'final', reason: 'gone' };
          return retry(g);
        }
        case 'mailbox_gone':
          return { kind: 'final', reason: 'gone' };
        case 'bad_capability':
          return { kind: 'final', reason: 'bad-capability' };
        default:
          return retry(r);
      }
    },
    async read(mailboxId: Bytes): Promise<ReadOutcome> {
      const r = await client.request({ t: 'mailbox.get', inviteId: b64urlEncode(mailboxId) });
      if (r.kind === 'mailbox') return { kind: 'slots', slots: r.slots };
      if (r.kind === 'error' && r.code === 'mailbox_gone') return { kind: 'gone' };
      return retry(r);
    },
    async deleteOnce(mailboxId: Bytes, capA: Bytes): Promise<DeleteOutcome> {
      const r = await client.request({ t: 'mailbox.delete', inviteId: b64urlEncode(mailboxId), cap: b64urlEncode(capA) });
      if (r.kind === 'ok') return { kind: 'deleted' };
      if (r.kind === 'error' && r.code === 'mailbox_gone') return { kind: 'gone' };
      if (r.kind === 'error' && r.code === 'bad_capability') return { kind: 'refused' };
      return { kind: 'unknown' };
    },
    needPairing: () => client.acquire('pairing'),
    onAvailable(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
  return { port, client };
}
