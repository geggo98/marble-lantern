/**
 * The only caller of `crypto.getRandomValues` in the module (spec "Module boundaries", "Randomness").
 * Only production wrappers call it. There is no setter and no injectable source (ADR 0006, D14).
 */
export function random(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let o = 0; o < n; o += 65536) globalThis.crypto.getRandomValues(out.subarray(o, Math.min(n, o + 65536)));
  return out;
}
