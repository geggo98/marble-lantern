/**
 * Criterion 56: no presence token, signalling key or session before activation, at the type level.
 * Source: ADR 0006, D15 ("before that it subscribes no presence token, uses no signalling key and accepts no session for that peer");
 * spec "Pairing" (a pending pairing holds `pendingPairSecret`, has no `pairSecret` and no `pairCtx`).
 *
 * Method: each line under `@ts-expect-error` must be a type error, and `npm run typecheck` fails if it is not (unused directive).
 * The rejected values carry every field that the target type needs except `pairSecret`, so the only reason for the error is the
 * name `pendingPairSecret`. The positive control (`contactLike`) has `pairSecret` and must compile without a directive.
 * The runtime tests check the shape of real values.
 *
 * Coverage contribution: none (types only); the runtime test pins that no state object has a field `pairSecret`.
 */
import { describe, expect, it } from 'vitest';
import { InitiatorHandshake, sealSignal, openSignal, subscriptionSet, type PairKeys, type SessionParams } from './index.ts';
import type { Identity } from './identity.ts';
import { answerOfferDerand, confirmAnswerDerand, createInviteDerand, finishPairing, type PendingPairing, type SasComparison } from './pairing.ts';
import { parseInvite } from './invite.ts';
import { pattern, testIdentity } from './testkit.ts';

const bytes = new Uint8Array(32);
const msg = { type: 1, sessionId: new Uint8Array(16), sentAt: 0, seq: 0, payload: '' };

/** Never called: only the compiler looks at it. */
export async function typeChecks(p: PendingPairing, c: SasComparison, self: Identity): Promise<void> {
  const keysRest = { fpSelf: bytes, fpPeer: bytes };
  const sessionRest = { sessionId: bytes, self, peerBundle: bytes, dtlsI: bytes, dtlsR: bytes, openedAt: 0 };

  // positive controls: the same shapes with `pairSecret` compile
  const contactLike = { pairSecret: bytes, pairCtx: bytes };
  await subscriptionSet({ installSecret: bytes }, [contactLike], 0, false);
  const keys: PairKeys = { ...keysRest, pairSecret: bytes };
  await sealSignal(keys, msg);
  await openSignal(keys, bytes, 0);
  const params: SessionParams = { ...sessionRest, pairSecret: bytes };
  await InitiatorHandshake.start(params);

  // a PendingPairing or a SasComparison as the contact of subscriptionSet
  // @ts-expect-error a pending pairing has no pairSecret
  await subscriptionSet({ installSecret: bytes }, [p], 0, false);
  // @ts-expect-error a comparison has no pairSecret
  await subscriptionSet({ installSecret: bytes }, [c], 0, false);
  // @ts-expect-error even with a pairCtx added, the pair secret is named pendingPairSecret
  await subscriptionSet({ installSecret: bytes }, [{ ...p, pairCtx: bytes }], 0, false);
  // @ts-expect-error even with a pairCtx added, the pair secret is named pendingPairSecret
  await subscriptionSet({ installSecret: bytes }, [{ ...c, pairCtx: bytes }], 0, false);

  // as PairKeys of sealSignal and openSignal
  // @ts-expect-error the pair secret of a pending pairing is not a PairKeys.pairSecret
  await sealSignal({ ...p, ...keysRest }, msg);
  // @ts-expect-error the pair secret of a comparison is not a PairKeys.pairSecret
  await sealSignal({ ...c, ...keysRest }, msg);
  // @ts-expect-error the pair secret of a pending pairing is not a PairKeys.pairSecret
  await openSignal({ ...p, ...keysRest }, bytes, 0);
  // @ts-expect-error the pair secret of a comparison is not a PairKeys.pairSecret
  await openSignal({ ...c, ...keysRest }, bytes, 0);

  // as SessionParams
  // @ts-expect-error the pair secret of a pending pairing is not SessionParams.pairSecret
  await InitiatorHandshake.start({ ...p, ...sessionRest });
  // @ts-expect-error the pair secret of a comparison is not SessionParams.pairSecret
  await InitiatorHandshake.start({ ...c, ...sessionRest });
}

describe('criterion 56: a pending pairing and a comparison carry no pairSecret', () => {
  it('no state object of the pairing has a field named pairSecret or pairCtx (runtime shape)', async () => {
    const idA = testIdentity(1);
    const idB = testIdentity(2);
    const rndA = { inviteSecret: pattern(32, 1), inviteKemSeed: pattern(120, 2), nA: pattern(32, 3), capA: pattern(32, 4), offerRnd: pattern(32, 5), offerSalt: pattern(32, 6) };
    const rndB = { capB: pattern(32, 7), m: pattern(32, 8), e: pattern(56, 9), rnd: pattern(32, 10), salt: pattern(32, 11) };
    const inv = await createInviteDerand(idA, 1_000, 'Anna', rndA);
    const ans = await answerOfferDerand(idB, parseInvite(inv.invite), inv.offer, 2_000, 'Bert', rndB);
    const conf = await confirmAnswerDerand(idA, inv.state, ans.answer, 3_000, { salt: pattern(32, 12) });
    const fin = await finishPairing(ans.pending, conf.confirm, 4_000);
    for (const o of [inv.state, ans.pending, conf.comparison, fin.comparison]) {
      expect(Object.keys(o)).not.toContain('pairSecret');
      expect(Object.keys(o)).not.toContain('pairCtx');
    }
    expect(Object.keys(ans.pending)).toContain('pendingPairSecret');
    expect(Object.keys(conf.comparison)).toContain('pendingPairSecret');
    expect(Object.keys(fin.comparison)).toContain('pendingPairSecret');
  });
});
