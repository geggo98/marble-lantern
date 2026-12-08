/**
 * One installation for the integration tests of P2's pairing runner over the REAL local service: its own `fake-indexeddb` factory, store,
 * runner, and a stand-in `MailboxPort` over a real `SignallingClient` (real clock, real WebSocket, real service).
 *
 * Naming: the file name ends in `testkit.ts` because `contacts/join-build.test.ts` ("no production source under src/online imports fake-indexeddb") skips only files of that name pattern.
 * Origin: docs/plans/2026-12-08-online-transport.spec.md, criterion 43 ("through P2's runner on two `fake-indexeddb` stores"); the pattern of
 * `contacts/pairing-testkit.ts` (`Device`), whose fake clock and fake port do not fit a real service.
 * Rationale: two devices share one process, so the global `indexedDB` is a router that picks the factory of the device whose code runs
 * (AsyncLocalStorage); callbacks that the client gives to a device run in that device's context (`wrap`).
 * Limits: test helper, no production file imports it. It imports the runner and the store of `contacts/`, which the static rules allow for files under `testing/`.
 */
import 'fake-indexeddb/auto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { IDBFactory } from 'fake-indexeddb';
import { connectionId } from '../../crypto/index.ts';
import type { MailboxPort, Slot } from '../../contract.ts';
import { createPairing, type Pairing } from '../../contacts/pairing-runner.ts';
import { localLocks } from '../../contacts/pairing-testkit.ts';
import { openStore, optIn, type ContactsStore } from '../../contacts/store.ts';
import { standInMailbox, type StandIn } from './mailbox-port.ts';
import { nodeSockets, realClock } from './integration.ts';

const als = new AsyncLocalStorage<IDBFactory>();
let installed = false;
function installRouter(): void {
  if (installed) return;
  installed = true;
  const fallback = new IDBFactory();
  (globalThis as unknown as { indexedDB: unknown }).indexedDB = new Proxy({} as object, {
    get(_t, p) {
      const f = (als.getStore() ?? fallback) as unknown as Record<string | symbol, unknown>;
      const v = f[p];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(f) : v;
    },
  });
}

export interface Call { fn: 'write' | 'read' | 'delete'; slot?: Slot }
export interface RecordingPort extends MailboxPort {
  calls: Call[];
  /** The next write of this slot takes effect on the service, but the caller gets `retry` (the acknowledgement is lost). Resolves when that happened. */
  loseAck(slot: Slot): Promise<void>;
}

/** Records every call and can swallow the reply of one write; everything else is forwarded to the real port. */
export function recording(inner: MailboxPort): RecordingPort {
  const lost = new Map<Slot, () => void>();
  const calls: Call[] = [];
  return {
    calls,
    loseAck: (slot) => new Promise<void>((resolve) => void lost.set(slot, resolve)),
    async write(mailboxId, slot, blob, auth) {
      calls.push({ fn: 'write', slot });
      const out = await inner.write(mailboxId, slot, blob, auth);
      const mark = lost.get(slot);
      if (mark !== undefined) {
        lost.delete(slot);
        mark();
        return { kind: 'retry', notBefore: realClock.now() };
      }
      return out;
    },
    read(mailboxId) {
      calls.push({ fn: 'read' });
      return inner.read(mailboxId);
    },
    deleteOnce(mailboxId, capA) {
      calls.push({ fn: 'delete' });
      return inner.deleteOnce(mailboxId, capA);
    },
    needPairing: () => inner.needPairing(),
    onAvailable: (l) => inner.onAvailable(l),
  };
}

export class RealDevice {
  readonly factory = new IDBFactory();
  readonly locks = localLocks();
  store!: ContactsStore;
  pairing!: Pairing;
  stand!: StandIn;
  port!: RecordingPort;
  constructor(readonly name: string, private readonly service: { url: string; origin: string }, private readonly appUrl = 'https://example.test/app/') {}
  run<T>(fn: () => T): T {
    return als.run(this.factory, fn);
  }
  call<T>(fn: () => Promise<T>): Promise<T> {
    return this.run(fn);
  }
  async boot(): Promise<void> {
    installRouter();
    await this.run(async () => {
      await optIn('en', realClock);
      this.store = await openStore(realClock);
      const identity = await this.store.identity();
      this.stand = standInMailbox({
        url: this.service.url, sockets: nodeSockets(this.service.origin), clock: realClock,
        connectionId: (day) => connectionId(identity.installSecret, day), random: () => 0.5,
        wrap: (f) => void this.run(f),
      });
      this.port = recording(this.stand.port);
      this.pairing = createPairing({ store: this.store, mailbox: this.port, clock: realClock, locks: this.locks, appUrl: this.appUrl });
      await this.pairing.start();
    });
  }
  /** Reopens the page: a new store and a new runner on the same database; everything in memory is gone (the connection stays). */
  async reload(): Promise<void> {
    await this.run(async () => {
      this.pairing.close();
      this.store.close();
      this.store = await openStore(realClock);
      this.pairing = createPairing({ store: this.store, mailbox: this.port, clock: realClock, locks: this.locks, appUrl: this.appUrl });
      await this.pairing.start();
    });
  }
  close(): void {
    this.pairing?.close();
    this.store?.close();
    this.stand?.client.shutdown();
  }
}
