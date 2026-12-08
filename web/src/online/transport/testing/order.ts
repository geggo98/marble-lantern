/** Bytewise comparison for tests: the order that the glare rule uses ("the side with the smaller fingerprint", ADR 0006). */
export function compareBytesForTest(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}
