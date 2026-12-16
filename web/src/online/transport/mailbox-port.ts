/**
 * The production `MailboxPort`: the mailbox requests of the pairing flow over the signalling client of the leader tab.
 *
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, "Interface contract between P2 and P4", rules K2, K3, K4 and K6, and "Mailbox requests"
 * (the read after `slot_taken`, `deleteOnce`); "Error replies" (the table of codes); ADR 0006, "Writes and retries" and "Abort", item 1.
 * Rationale: the port turns the replies of the service into the outcomes that P2's runner decides on, so the reading of the P3 error codes stays in
 * one place. `final` only where a retry cannot help (`taken`, `gone`, `bad-capability`); every other refusal, no reply and a closed socket are `retry`,
 * and the caller chooses its own backoff on top of `notBefore`. A delete is sent once and never repeated.
 * Limits: this is the port of the tab that holds the connection (the leader). The forwarding of a follower tab's calls (rule K7) belongs to the tab
 * logic of part B, step 2. After `shutdown()` of the instance a call rejects with `ConsentRequiredError`; `needPairing` and `onAvailable` then do nothing,
 * because a pairing screen that releases its need must not crash. The timeout of rule K6 (30 s) bounds each call; the client's own bounds (15 s for a
 * reply, 20 s for a request that waits for a connection) are shorter and give the same outcomes.
 */
import { b64urlEncode } from '../../../../signal/src/protocol.ts';
import { ConsentRequiredError } from '../consent.ts';
import type { Bytes, Clock, DeleteOutcome, MailboxPort, ReadOutcome, Slot, WriteAuth, WriteOutcome } from '../contract.ts';
import type { Reply, SignallingClient } from './signalling-client.ts';

/** Rule K6: every function of the port resolves or rejects within 30 s. */
export const PORT_CALL_MS = 30_000;

const same = (a: Bytes | null, b: Bytes): boolean => a !== null && a.length === b.length && a.every((x, i) => x === b[i]);

export interface MailboxPortDeps {
  client: Pick<SignallingClient, 'request' | 'acquire'>;
  clock: Clock;
  /** True after `shutdown()` of the instance: calls reject with `ConsentRequiredError`. */
  dead: () => boolean;
}

export interface MailboxPortHandle {
  port: MailboxPort;
  /** The client has claimed a connection that can carry requests: tells every `onAvailable` listener. */
  notifyAvailable(): void;
}

export function createMailboxPort(deps: MailboxPortDeps): MailboxPortHandle {
  const { client, clock } = deps;
  const listeners = new Set<() => void>();

  /** Rule K3: `notBefore` is now plus `retryAfter` seconds after `rate_limited`, otherwise now. */
  const retry = (r: Reply | null): { kind: 'retry'; notBefore: number; full?: true } => ({
    kind: 'retry',
    notBefore: clock.now() + (r !== null && r.kind === 'error' && r.code === 'rate_limited' ? (r.retryAfter ?? 0) * 1000 : 0),
    ...(r !== null && r.kind === 'error' && r.code === 'mailbox_full' ? { full: true as const } : {}), // UI spec, gap G8: the one refusal that says "the server's storage is full"
  });

  /** Rule K6: the call ends within `PORT_CALL_MS`; a late result of the client is dropped. */
  function bounded<T>(run: () => Promise<T>, onTimeout: () => T): Promise<T> {
    if (deps.dead()) return Promise.reject(new ConsentRequiredError());
    return new Promise<T>((resolve, reject) => {
      let cancel: () => void = () => undefined;
      let done = false;
      const finish = (f: () => void): void => {
        if (done) return;
        done = true;
        cancel();
        f();
      };
      cancel = clock.setTimer(PORT_CALL_MS, () => finish(() => resolve(onTimeout())));
      run().then(
        (v) => finish(() => resolve(v)),
        (e: unknown) => finish(() => reject(e)),
      );
    });
  }

  async function write(mailboxId: Bytes, slot: Slot, blob: Bytes, auth: WriteAuth): Promise<WriteOutcome> {
    const inviteId = b64urlEncode(mailboxId);
    const common = { t: 'mailbox.write' as const, inviteId, blob: b64urlEncode(blob) };
    // offer and answer carry a verifier, the later slots a capability (P3 spec, "Invite mailbox")
    const r =
      slot === 'offer' || slot === 'answer'
        ? await client.request({ ...common, slot, verifier: b64urlEncode((auth as { verifier: Bytes }).verifier) })
        : await client.request({ ...common, slot, cap: b64urlEncode((auth as { cap: Bytes }).cap) });
    if (r.kind === 'ok') return { kind: 'accepted' };
    if (r.kind !== 'error') return retry(r);
    switch (r.code) {
      case 'slot_taken': {
        // rule K2: the slot is taken; it counts as written only when it holds these very bytes
        const g = await client.request({ t: 'mailbox.get', inviteId });
        if (g.kind === 'mailbox') {
          const held = g.slots[slot];
          if (held === null) return retry(g); // taken a moment ago and empty now: nothing to decide on, try again
          return same(held, blob) ? { kind: 'accepted' } : { kind: 'final', reason: 'taken' };
        }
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
  }

  async function read(mailboxId: Bytes): Promise<ReadOutcome> {
    const r = await client.request({ t: 'mailbox.get', inviteId: b64urlEncode(mailboxId) });
    if (r.kind === 'mailbox') return { kind: 'slots', slots: r.slots };
    if (r.kind === 'error' && r.code === 'mailbox_gone') return { kind: 'gone' };
    return retry(r);
  }

  async function deleteOnce(mailboxId: Bytes, capA: Bytes): Promise<DeleteOutcome> {
    const r = await client.request({ t: 'mailbox.delete', inviteId: b64urlEncode(mailboxId), cap: b64urlEncode(capA) });
    if (r.kind === 'ok') return { kind: 'deleted' };
    if (r.kind === 'error' && r.code === 'mailbox_gone') return { kind: 'gone' };
    if (r.kind === 'error' && r.code === 'bad_capability') return { kind: 'refused' };
    return { kind: 'unknown' };
  }

  const port: MailboxPort = {
    write: (mailboxId, slot, blob, auth) => bounded(() => write(mailboxId, slot, blob, auth), () => retry(null)),
    read: (mailboxId) => bounded(() => read(mailboxId), () => retry(null)),
    deleteOnce: (mailboxId, capA) => bounded(() => deleteOnce(mailboxId, capA), () => ({ kind: 'unknown' })),
    needPairing: () => (deps.dead() ? () => undefined : client.acquire('pairing')),
    onAvailable(listener) {
      if (deps.dead()) return () => undefined;
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    port,
    notifyAvailable() {
      if (deps.dead()) return;
      for (const l of [...listeners]) l();
    },
  };
}
