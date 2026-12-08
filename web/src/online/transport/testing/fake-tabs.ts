/**
 * Fakes of `navigator.locks` and `BroadcastChannel` for the tab tests of P4, written from the Web Locks API (MDN, "LockManager.request()") and the
 * HTML Standard (BroadcastChannel); not from `leader.ts`.
 *
 * Origin: MDN, `LockManager.request()`: the callback gets the lock, or `null` with `ifAvailable` when the lock is held; the lock is held until the
 * promise that the callback returns settles; `steal` releases every held lock of that name and grants the request ahead of the queue; `steal` or
 * `ifAvailable` together with `signal`, or `steal` together with `ifAvailable`, is a `NotSupportedError`; an abort of `signal` drops a request that is
 * not granted yet and rejects it with `AbortError`. W3C Web Locks, "request a lock": the request of a stolen lock rejects with `AbortError`.
 * HTML Standard: a message reaches every other `BroadcastChannel` object of the same name, as a structured clone, in a later task; never the sender.
 * Rationale: a browser profile is the unit that shares locks and channels, so one `FakeBrowser` serves all its tabs, and two `FakeBrowser` objects
 * are two devices.
 * Limits: one lock mode (exclusive); no `query()`; delivery is one macrotask (`setImmediate`) after `postMessage`.
 */
import type { LockManagerLike, LockOptionsLike, TabsEnv } from '../leader.ts';

interface Held {
  release: () => void;
  reject: (e: unknown, grantNext: boolean) => void;
}
interface Queued {
  options: LockOptionsLike;
  callback: (lock: object | null) => unknown;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}
const abortError = (): DOMException => new DOMException('The lock request is aborted', 'AbortError');

export class FakeLockManager implements LockManagerLike {
  readonly #held = new Map<string, Held>();
  readonly #queue = new Map<string, Queued[]>();
  /** Every call of `request`, in order, with the options as passed. */
  readonly calls: { name: string; options: LockOptionsLike }[] = [];

  request(name: string, options: LockOptionsLike, callback: (lock: object | null) => unknown): Promise<unknown> {
    this.calls.push({ name, options: { ...options, signal: options.signal } });
    if ((options.steal && options.ifAvailable) || (options.signal && (options.steal || options.ifAvailable))) return Promise.reject(new DOMException('invalid options', 'NotSupportedError'));
    if (options.signal?.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const q: Queued = { options, callback, resolve, reject };
      const queue = this.#queue.get(name) ?? [];
      this.#queue.set(name, queue);
      if (options.steal) {
        const h = this.#held.get(name);
        if (h) {
          this.#held.delete(name);
          h.reject(new DOMException('Lock broken by another request with the steal option', 'AbortError'), false); // the stealing request goes ahead of the queue
        }
        queue.unshift(q);
      } else if (options.ifAvailable && (this.#held.has(name) || queue.length > 0)) {
        Promise.resolve()
          .then(() => callback(null))
          .then(resolve, reject);
        return;
      } else {
        queue.push(q);
        options.signal?.addEventListener(
          'abort',
          () => {
            const i = queue.indexOf(q);
            if (i >= 0) {
              queue.splice(i, 1);
              reject(abortError());
            }
          },
          { once: true },
        );
      }
      this.#grant(name);
    });
  }

  #grant(name: string): void {
    const queue = this.#queue.get(name) ?? [];
    if (this.#held.has(name) || queue.length === 0) return;
    const q = queue.shift()!;
    let done = false;
    const held: Held = {
      release: () => {
        if (done) return;
        done = true;
        if (this.#held.get(name) === held) this.#held.delete(name);
        this.#grant(name);
      },
      reject: (e, grantNext) => {
        if (done) return;
        done = true;
        q.reject(e);
        if (grantNext) this.#grant(name);
      },
    };
    this.#held.set(name, held);
    // The callback runs in a later microtask; a lock that was stolen before that does not run its callback; the lock is held until its result settles.
    void Promise.resolve()
      .then(() => (done ? undefined : q.callback({ name })))
      .then(
        (v) => {
          if (!done) {
            held.release();
            q.resolve(v);
          }
        },
        (e: unknown) => {
          if (!done) {
            held.release();
            q.reject(e);
          }
        },
      );
  }

  /** The number of requests that wait for `name` (not granted, not dropped). */
  waiting(name: string): number {
    return (this.#queue.get(name) ?? []).length;
  }
  holds(name: string): boolean {
    return this.#held.has(name);
  }
}

export class FakeChannel {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  closed = false;
  constructor(
    readonly name: string,
    private readonly browser: FakeBrowser,
  ) {}
  postMessage(message: unknown): void {
    if (this.closed) throw new DOMException('channel is closed', 'InvalidStateError');
    this.browser.deliver(this, structuredClone(message));
  }
  close(): void {
    this.closed = true;
    this.browser.channels.get(this.name)?.delete(this);
  }
}

/** One browser profile: its locks and its channels are shared by all its tabs. */
export class FakeBrowser {
  readonly locks = new FakeLockManager();
  readonly channels = new Map<string, Set<FakeChannel>>();
  /** Every message posted on any channel, in order, with the channel name and the sender's channel object. */
  readonly posted: { name: string; data: unknown; from: FakeChannel }[] = [];
  #tabs = 0;

  deliver(from: FakeChannel, data: unknown): void {
    this.posted.push({ name: from.name, data, from });
    for (const c of [...(this.channels.get(from.name) ?? [])]) {
      if (c === from) continue;
      setImmediate(() => {
        if (!c.closed) c.onmessage?.({ data: structuredClone(data) });
      });
    }
  }

  /** The environment of one more tab; `tabId` is fixed so that a test can predict it. */
  tab(tabId = `tab${(this.#tabs++).toString(16).padStart(2, '0')}`.padEnd(32, '0')): TabsEnv & { opened: FakeChannel[] } {
    const opened: FakeChannel[] = [];
    return {
      locks: this.locks,
      channel: (name) => {
        const c = new FakeChannel(name, this);
        (this.channels.get(name) ?? this.channels.set(name, new Set()).get(name)!).add(c);
        opened.push(c);
        return c;
      },
      tabId: () => tabId,
      opened,
    };
  }
  /** Messages that this tab's channel objects posted. */
  postedBy(env: { opened: FakeChannel[] }): unknown[] {
    return this.posted.filter((p) => env.opened.includes(p.from)).map((p) => p.data);
  }
}
