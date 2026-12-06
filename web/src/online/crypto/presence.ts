/**
 * Pair context, daily presence tokens, padding tokens, connection IDs and the subscription set
 * (ADR 0006, "Pair keys and presence tokens"; spec "Presence").
 *
 * Origin: `token(d) = KDF(pairSecret, "", "presence", pairCtx ‖ u32(d), 16)`; `pad_j(d) = KDF(installSecret, "",
 * "presence padding", u32(d) ‖ u16(j), 16)`; `connId(d) = KDF(installSecret, "", "connection id", u32(d), 16)`;
 * a client subscribes to `T = 8 × ceil(n / 8)` slots, and to the neighbouring day's token within 10 minutes of midnight.
 * Rationale: rotation limits linking by observers who see tokens only; padding hides the exact number of contacts.
 * Limits: no clock here, `now` is a parameter. Duplicates (a 128-bit collision) are not removed.
 */
import { compareBytes, concat, u16, u32, type Bytes } from './bytes.ts';
import { kdf } from './primitives.ts';

const DAY_MS = 86_400_000;
const WINDOW_MS = 600_000; // 10 minutes
const EMPTY = new Uint8Array(0);

/** UTC day number `floor(now / 86,400,000)`. */
export function utcDay(now: number): number {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError('now must be a non-negative safe integer');
  return Math.floor(now / DAY_MS);
}

/** `min(fpA, fpB) ‖ max(fpA, fpB)`, compared byte by byte. The same value on both sides. */
export function pairContext(fpA: Bytes, fpB: Bytes): Bytes {
  if (fpA.length !== 32 || fpB.length !== 32) throw new RangeError('fingerprints must be 32 bytes');
  return compareBytes(fpA, fpB) <= 0 ? concat(fpA, fpB) : concat(fpB, fpA);
}

export function presenceToken(pairSecret: Bytes, pairCtx: Bytes, day: number): Promise<Bytes> {
  if (pairSecret.length !== 32) throw new RangeError('pairSecret must be 32 bytes');
  if (pairCtx.length !== 64) throw new RangeError('pairCtx must be 64 bytes');
  return kdf(pairSecret, EMPTY, 'presence', concat(pairCtx, u32(day)), 16);
}

export function paddingToken(installSecret: Bytes, day: number, j: number): Promise<Bytes> {
  if (installSecret.length !== 32) throw new RangeError('installSecret must be 32 bytes');
  return kdf(installSecret, EMPTY, 'presence padding', concat(u32(day), u16(j)), 16);
}

export function connectionId(installSecret: Bytes, day: number): Promise<Bytes> {
  if (installSecret.length !== 32) throw new RangeError('installSecret must be 32 bytes');
  return kdf(installSecret, EMPTY, 'connection id', u32(day), 16);
}

/** The complete token set of the ADR at instant `now`, sorted bytewise ascending. Empty for no contacts or "appear offline". */
export async function subscriptionSet(
  self: { installSecret: Bytes },
  contacts: { pairSecret: Bytes; pairCtx: Bytes }[],
  now: number,
  appearOffline: boolean,
): Promise<Bytes[]> {
  const n = contacts.length;
  if (n === 0 || appearOffline) return [];
  const d = utcDay(now);
  const t = now - d * DAY_MS; // time of day in ms
  const days = [d];
  if (t >= DAY_MS - WINDOW_MS) days.push(d + 1);
  if (t < WINDOW_MS) days.push(d - 1);
  const slots = 8 * Math.ceil(n / 8);
  const jobs: Promise<Bytes>[] = [];
  for (const day of days) {
    for (const c of contacts) jobs.push(presenceToken(c.pairSecret, c.pairCtx, day));
    for (let j = 0; j < slots - n; j++) jobs.push(paddingToken(self.installSecret, day, j));
  }
  const out = await Promise.all(jobs);
  return out.sort(compareBytes);
}
