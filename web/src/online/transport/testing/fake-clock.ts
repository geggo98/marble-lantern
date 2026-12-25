/** Fake clock for the tests of P4: time moves only through `advance` and `set`. Written from the `Clock` contract. */
import type { Clock } from '../../contract.ts';

export class FakeClock implements Clock {
  #now: number;
  #seq = 0;
  #timers = new Map<number, { at: number; run: () => void }>();
  constructor(start = 1_796_000_000_000) {
    this.#now = start;
  }
  now(): number {
    return this.#now;
  }
  setTimer(ms: number, run: () => void): () => void {
    const id = this.#seq++;
    this.#timers.set(id, { at: this.#now + Math.max(0, ms), run });
    return () => void this.#timers.delete(id);
  }
  get pending(): number {
    return this.#timers.size;
  }
  /** Moves time forward, runs due timers in order (also timers that they create), and lets promises settle between them. */
  async advance(ms: number): Promise<void> {
    const target = this.#now + ms;
    for (;;) {
      await settle();
      let best: [number, { at: number; run: () => void }] | undefined;
      for (const e of this.#timers) if (e[1].at <= target && (best === undefined || e[1].at < best[1].at || (e[1].at === best[1].at && e[0] < best[0]))) best = e;
      if (!best) break;
      this.#timers.delete(best[0]);
      this.#now = Math.max(this.#now, best[1].at);
      best[1].run();
    }
    this.#now = target;
    await settle();
  }
  async setTo(unixMs: number): Promise<void> {
    await this.advance(unixMs - this.#now);
  }
}

// WebCrypto runs on a thread pool: how many event-loop turns a call needs depends on the machine. A fixed number of turns
// passed on a fast laptop and failed on the CI runner (2026-12-25), where the fake clock then ran past timers whose code
// was still waiting for a digest or a signature. So the calls in flight are counted and settle() waits for them.
let cryptoInFlight = 0;
const subtle = globalThis.crypto.subtle as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
for (const name of ['digest', 'encrypt', 'decrypt', 'sign', 'verify', 'deriveBits', 'deriveKey', 'importKey', 'exportKey', 'generateKey', 'wrapKey', 'unwrapKey']) {
  const original = subtle[name]!.bind(subtle);
  subtle[name] = (...args) => {
    cryptoInFlight++;
    return original(...args).finally(() => cryptoInFlight--);
  };
}

/**
 * Lets the microtask queue and pending WebCrypto work finish: it returns after `rounds` event-loop turns in a row without a
 * WebCrypto call in flight. It gives up after 5 s of real time, so a call that never settles fails the test instead of hanging it.
 */
export async function settle(rounds = 6): Promise<void> {
  const t0 = performance.now();
  for (let quiet = 0; quiet < rounds; quiet++) {
    await new Promise<void>((r) => setImmediate(r));
    if (cryptoInFlight > 0) quiet = -1;
    if (performance.now() - t0 > 5000) throw new Error(`settle: ${cryptoInFlight} WebCrypto calls still in flight after 5 s`);
  }
}

/** Polls (real time) until the condition holds; throws with the label when it does not within `limitMs`. */
export async function until(label: string, cond: () => boolean, limitMs = 5000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > limitMs) throw new Error(`timeout waiting for: ${label}`);
    await new Promise<void>((r) => setImmediate(r));
  }
}
