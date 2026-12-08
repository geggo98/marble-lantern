/**
 * One installation for the integration tests of P2's pairing runner over the REAL local service: its own `fake-indexeddb` factory, store,
 * runner, and the PRODUCTION `MailboxPort` of `createOnline` (`online.mailbox`) over the real `SignallingClient` (real clock, real WebSocket,
 * real service). A reload throws the whole online instance away and builds a new one, as a page load followed by the user's click does (owner decision D8).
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
import type { MailboxPort, Slot } from '../../contract.ts';
import { createPairing, type Pairing } from '../../contacts/pairing-runner.ts';
import { localLocks } from '../../contacts/pairing-testkit.ts';
import { openStore, optIn, type ContactsStore } from '../../contacts/store.ts';
import { createOnline, type OnlineCore } from '../index.ts';
import { FakeBrowser } from './fake-tabs.ts';
import type { WebSocketLike } from '../ports.ts';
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

export interface Call { fn: 'write' | 'read' | 'delete'; slot?: Slot; /** Unix ms at which the call was made. */ at: number }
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
      calls.push({ fn: 'write', slot, at: realClock.now() });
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
      calls.push({ fn: 'read', at: realClock.now() });
      return inner.read(mailboxId);
    },
    deleteOnce(mailboxId, capA) {
      calls.push({ fn: 'delete', at: realClock.now() });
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
  online!: OnlineCore;
  /** Every text frame that this device's sockets sent to the service (all instances, across reloads), with the time and the frame type `t`. */
  readonly frames: { at: number; t: string }[] = [];
  /** How many sockets this device opened (the `WebSocket` constructor calls). */
  sockets = 0;
  /** Records the calls of every online instance of this device; its inner port always is the current instance's `mailbox`. */
  readonly port: RecordingPort;
  constructor(readonly name: string, private readonly service: { url: string; origin: string }, private readonly appUrl = 'https://example.test/app/') {
    const current = (): MailboxPort => this.online.mailbox;
    this.port = recording({
      write: (m, s, b, a) => current().write(m, s, b, a),
      read: (m) => current().read(m),
      deleteOnce: (m, c) => current().deleteOnce(m, c),
      needPairing: () => current().needPairing(),
      onAvailable: (l) => current().onAvailable(l),
    });
  }
  run<T>(fn: () => T): T {
    return als.run(this.factory, fn);
  }
  call<T>(fn: () => Promise<T>): Promise<T> {
    return this.run(fn);
  }
  /** The page load and the click on "Go online": consent, the store, an online instance with the real WebSocket and the runner on its mailbox. */
  async boot(): Promise<void> {
    installRouter();
    await this.run(async () => {
      await optIn('en', realClock);
      await this.goOnline();
    });
  }
  private async goOnline(): Promise<void> {
    this.store = await openStore(realClock);
    this.online = await createOnline({ store: this.store, signalUrl: this.service.url, sockets: nodeSockets(this.service.origin, undefined, (ws) => this.watch(ws)), clock: realClock, tabs: new FakeBrowser().tab() });
    this.pairing = createPairing({ store: this.store, mailbox: this.port, clock: realClock, locks: this.locks, appUrl: this.appUrl });
    await this.pairing.start();
  }
  private watch(ws: WebSocketLike): void {
    this.sockets++;
    const send = ws.send.bind(ws);
    ws.send = (data: string): void => {
      let t = '?';
      try {
        t = String((JSON.parse(data) as { t?: unknown }).t);
      } catch {
        // not JSON: keep '?'
      }
      this.frames.push({ at: realClock.now(), t });
      send(data);
    };
  }
  /** Reopens the page: everything in memory is gone, the online instance included; the stored database stays and the click goes online again. */
  async reload(): Promise<void> {
    await this.run(async () => {
      this.pairing.close();
      this.online.shutdown();
      this.store.close();
      await this.goOnline();
    });
  }
  close(): void {
    this.pairing?.close();
    this.online?.shutdown();
    this.store?.close();
  }
}
