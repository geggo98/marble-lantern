/** Small helpers for the tests of P4. */
import { b64urlEncode } from '../../../../../signal/src/protocol.ts';
import { FakeClock } from './fake-clock.ts';
import { FakeSignalServer } from './fake-server.ts';

export function hex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}
export function toHex(b: Uint8Array): string {
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
export const b64 = b64urlEncode;
/** A well-formed presence token (B16, 22 characters) that differs per n. */
export function tok(n: number): string {
  const b = new Uint8Array(16);
  b[0] = n & 255;
  b[1] = (n >> 8) & 255;
  b[15] = 0x5a;
  return b64urlEncode(b);
}
/** 00:00:00.000 UTC of day 20,793 (2026-12-06), the day of the layer C vectors. */
export const DAY_20793 = 20793 * 86_400_000;
export function world(start = DAY_20793 + 12 * 3_600_000): { clock: FakeClock; server: FakeSignalServer } {
  const clock = new FakeClock(start);
  return { clock, server: new FakeSignalServer(clock) };
}
