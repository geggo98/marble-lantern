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

/** Lets the microtask queue and pending WebCrypto work finish. */
export async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

/** Polls (real time) until the condition holds; throws with the label when it does not within `limitMs`. */
export async function until(label: string, cond: () => boolean, limitMs = 5000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > limitMs) throw new Error(`timeout waiting for: ${label}`);
    await new Promise<void>((r) => setImmediate(r));
  }
}
