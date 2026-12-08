/**
 * The production wrappers draw their random values themselves (ADR 0006, "Primitives" and D14, "Randomness"). Every other test
 * calls the Derand forms with fixed values, so none of them sees a wrapper that draws too little or passes zeros on.
 * Method (spec criterion 54): `random.ts` is mocked with a call-through spy, the sinks (`compKemKeyGen`, `compEncapsDerand`,
 * `compSignDerand`, `sealDerand`) are call-through spies too. No production hook is involved.
 * Each test asserts three things for one wrapper call:
 *   1. the drawn sizes are the ones of the ADR table "Randomness" (as a multiset: the ADR leaves the order open),
 *   2. every buffer that reaches a sink, the returned state or the output bytes is one of the drawn buffers (same object, or its
 *      bytes occur in the output), so a constant such as `new Uint8Array(32)` fails,
 *   3. every drawn buffer reaches such a place, so a drawn but unused value fails.
 * Source of the expectation: ADR 0006, "Randomness" (table) and "Primitives" (hedged signing, fresh salt per seal).
 * Coverage contribution: none (the branches are covered elsewhere); these tests close a mutation gap of the wrappers.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./random.ts', async (orig) => {
  const m = await orig<typeof import('./random.ts')>();
  return { ...m, random: vi.fn(m.random) };
});
vi.mock('./compkem.ts', async (orig) => {
  const m = await orig<typeof import('./compkem.ts')>();
  return { ...m, compKemKeyGen: vi.fn(m.compKemKeyGen), compEncapsDerand: vi.fn(m.compEncapsDerand) };
});
vi.mock('./compsig.ts', async (orig) => {
  const m = await orig<typeof import('./compsig.ts')>();
  return { ...m, compSignDerand: vi.fn(m.compSignDerand) };
});
vi.mock('./seal.ts', async (orig) => {
  const m = await orig<typeof import('./seal.ts')>();
  return { ...m, sealDerand: vi.fn(m.sealDerand) };
});

import { compEncapsDerand, compKemKeyGen } from './compkem.ts';
import { compSignDerand } from './compsig.ts';
import { random } from './random.ts';
import { sealDerand } from './seal.ts';
import type { Bytes } from './bytes.ts';
import { InitiatorHandshake, ResponderHandshake } from './handshake.ts';
import { answerOffer, confirmAnswer, createInvite } from './pairing.ts';
import { parseInvite } from './invite.ts';
import { dtlsFingerprintSet } from './signalling.ts';
import { pattern, testIdentity } from './testkit.ts';

const idA = testIdentity(1);
const idB = testIdentity(2);
const T0 = Date.UTC(2026, 11, 6, 12);

const drawn = (): Bytes[] => vi.mocked(random).mock.results.map((r) => r.value as Bytes);
const argOf = (fn: unknown, call: number, arg: number): Bytes => (vi.mocked(fn as (...a: never[]) => unknown).mock.calls[call] as unknown as Bytes[])[arg]!;
const callsOf = (fn: unknown): number => vi.mocked(fn as (...a: never[]) => unknown).mock.calls.length;

function occurs(hay: Bytes, needle: Bytes): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** `reachedByIdentity`: buffers that a sink or a state field holds. `outputs`: byte strings in which the remaining draws must occur. */
function expectDrawsUsed(sizes: number[], reachedByIdentity: Bytes[], outputs: Bytes[] = []): void {
  const d = drawn();
  expect(d.map((b) => b.length).sort((a, b) => a - b)).toEqual([...sizes].sort((a, b) => a - b));
  for (const r of reachedByIdentity) expect(d.some((b) => b === r), `a buffer of ${r.length} bytes reached a sink without being drawn`).toBe(true);
  for (const b of d) {
    const used = reachedByIdentity.includes(b) || outputs.some((o) => occurs(o, b));
    expect(used, `a drawn buffer of ${b.length} bytes reached no sink and no output`).toBe(true);
  }
}

beforeEach(() => {
  for (const f of [random, compKemKeyGen, compEncapsDerand, compSignDerand, sealDerand]) vi.mocked(f as (...a: never[]) => unknown).mockClear();
});

describe('production wrappers draw every random value of the ADR table and pass it on', () => {
  it('createInvite: inviteSecret 32, inviteKemSeed 120, n_A 32, capA 32, rnd 32, salt 32', async () => {
    const inv = await createInvite(idA, T0, 'Anna');
    expect(callsOf(compKemKeyGen)).toBe(1);
    expect(callsOf(compSignDerand)).toBe(1);
    expect(callsOf(sealDerand)).toBe(1);
    expectDrawsUsed([32, 120, 32, 32, 32, 32], [
      argOf(compKemKeyGen, 0, 0),
      argOf(compSignDerand, 0, 3),
      argOf(sealDerand, 0, 6),
      inv.state.inviteSecret,
      inv.state.nA,
      inv.state.capA,
    ]);
  });

  it('answerOffer: capB 32, m 32, e 56, rnd 32, salt 32', async () => {
    const inv = await createInvite(idA, T0, 'Anna');
    for (const f of [random, compKemKeyGen, compEncapsDerand, compSignDerand, sealDerand]) vi.mocked(f as (...a: never[]) => unknown).mockClear();
    const ans = await answerOffer(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert');
    expect(callsOf(compEncapsDerand)).toBe(1);
    expect(callsOf(compSignDerand)).toBe(1);
    expect(callsOf(sealDerand)).toBe(1);
    expectDrawsUsed([32, 32, 56, 32, 32], [
      argOf(compEncapsDerand, 0, 1),
      argOf(compEncapsDerand, 0, 2),
      argOf(compSignDerand, 0, 3),
      argOf(sealDerand, 0, 6),
      ans.pending.capB,
    ]);
  });

  it('confirmAnswer: salt 32', async () => {
    const inv = await createInvite(idA, T0, 'Anna');
    const ans = await answerOffer(idB, parseInvite(inv.invite), inv.offer, T0, 'Bert');
    for (const f of [random, sealDerand]) vi.mocked(f as (...a: never[]) => unknown).mockClear();
    await confirmAnswer(idA, inv.state, ans.answer, T0 + 2000);
    expect(callsOf(sealDerand)).toBe(1);
    expectDrawsUsed([32], [argOf(sealDerand, 0, 6)]);
  });

  describe('handshake', () => {
    const sdp = (b: number) => `a=fingerprint:sha-256 ${Array.from({ length: 32 }, (_, i) => ((i + b) & 255).toString(16).padStart(2, '0')).join(':')}`;
    const base = { sessionId: pattern(16, 80), pairSecret: pattern(32, 70), dtlsI: dtlsFingerprintSet(sdp(1)), dtlsR: dtlsFingerprintSet(sdp(2)), openedAt: 1_000_000 };
    const pi = { ...base, self: idA, peerBundle: idB.bundle };
    const pr = { ...base, self: idB, peerBundle: idA.bundle };

    it('InitiatorHandshake.start: ekSeed_I 120, nonce_I 32', async () => {
      const { helloI } = await InitiatorHandshake.start(pi);
      expect(callsOf(compKemKeyGen)).toBe(1);
      expectDrawsUsed([120, 32], [argOf(compKemKeyGen, 0, 0)], [helloI]);
    });

    it('ResponderHandshake.onHelloI: m 32, e 56, nonce_R 32, rnd 32', async () => {
      const { helloI } = await InitiatorHandshake.start(pi);
      for (const f of [random, compEncapsDerand, compSignDerand]) vi.mocked(f as (...a: never[]) => unknown).mockClear();
      const { helloR } = await ResponderHandshake.create(pr).onHelloI(helloI, 1_000_010);
      expect(callsOf(compEncapsDerand)).toBe(1);
      expect(callsOf(compSignDerand)).toBe(1);
      expectDrawsUsed([32, 56, 32, 32], [argOf(compEncapsDerand, 0, 1), argOf(compEncapsDerand, 0, 2), argOf(compSignDerand, 0, 3)], [helloR]);
    });

    it('InitiatorHandshake.onHelloR: rnd 32', async () => {
      const { hs, helloI } = await InitiatorHandshake.start(pi);
      const { helloR } = await ResponderHandshake.create(pr).onHelloI(helloI, 1_000_010);
      for (const f of [random, compSignDerand]) vi.mocked(f as (...a: never[]) => unknown).mockClear();
      await hs.onHelloR(helloR, 1_000_020);
      expect(callsOf(compSignDerand)).toBe(1);
      expectDrawsUsed([32], [argOf(compSignDerand, 0, 3)]);
    });
  });
});
