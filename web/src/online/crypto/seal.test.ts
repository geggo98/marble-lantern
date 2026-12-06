/**
 * Byte-exact check of `sealDerand` against the ADR formula (review finding: no test compared `seal` with an independent construction).
 * Source: ADR 0006 "Conventions": `seal` returns `header ‖ salt ‖ AEAD(KDF(root, salt, label, ctx, 32), 0^12, body, header ‖ salt ‖ extraAad)`.
 * Oracle: `oracleSeal` in testkit.ts, node:crypto HKDF-SHA-512 and AES-256-GCM, which share no code with the module.
 * Coverage contribution: none new (regression pin on covered lines of seal.ts); it fixes the AAD, the nonce, the KDF inputs and the layout.
 */
import { describe, expect, it } from 'vitest';
import { concat } from './bytes.ts';
import { openSealed, sealDerand } from './seal.ts';
import { oracleSeal, pattern, toHex } from './testkit.ts';

describe('sealDerand against the formula of the ADR', () => {
  const root = pattern(32, 1);
  const ctx = pattern(20, 2);
  const header = Uint8Array.of(0x01, 0x99);
  const extra = pattern(7, 3);
  const body = pattern(100, 4);
  const salt = pattern(32, 5);
  it('equals the independent construction, byte for byte, with and without extra AAD', async () => {
    for (const e of [extra, new Uint8Array(0)]) {
      expect(toHex(await sealDerand(root, 'some label', ctx, header, e, body, salt))).toBe(toHex(oracleSeal(root, 'some label', ctx, header, e, body, salt)));
    }
  });
  it('openSealed opens the independent construction and rejects it under another extra AAD', async () => {
    const blob = oracleSeal(root, 'some label', ctx, header, extra, body, salt);
    expect(toHex((await openSealed(root, 'some label', ctx, extra, blob)).body)).toBe(toHex(body));
    await expect(openSealed(root, 'some label', ctx, concat(extra, Uint8Array.of(0)), blob)).rejects.toThrow();
  });
});
