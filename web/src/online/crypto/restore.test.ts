/**
 * Restore functions for stored pairing state (P2 spec, "Restoring stored pairing state"; criteria 34 to 37).
 *
 * Origin of the expected values: the table of checks in that section of the spec, which derives from ADR 0006 ("Pairing over the
 * mailbox": sizes 9,138 / 9,082 / 146 bytes; "SAS comparison": 0 to 2 wrong entries on a live comparison; "SAS confirmation": 114 bytes;
 * "Stored state across tabs": an ended pairing is never stored; steps 6 to 8: B seals before it opens, A seals after sasOkB verified).
 * The round trip uses the first pairing case of the independent vectors (vectors/protocol-v1.json), never output of the code under test as a
 * source for a length.
 * Method: a valid base object per type, one mutation per case that breaks only the named check, and for each case the control that the
 * unmutated base restores.
 * Coverage contribution: every branch of the three restore functions (each check of the table), criterion 35 and 36 of the P2 spec.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Bytes } from './bytes.ts';
import { confirmAnswerDerand, createInviteDerand, finishPairing, answerOfferDerand, confirmSas, restoreComparison, restoreInviterState, restorePendingPairing, sealSasOkDerand } from './pairing.ts';
import type { InviterState, PendingPairing, SasComparison } from './pairing.ts';
import { OnlineCryptoError } from './errors.ts';
import { generateIdentityDerand } from './identity.ts';
import { parseInvite } from './invite.ts';
import { expectOpaque, hex, pattern } from './testkit.ts';
import * as pkg from './index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const V: any = JSON.parse(readFileSync(new URL('./vectors/protocol-v1.json', import.meta.url), 'utf8'));
const c0 = V.pairing[0];
const i = c0.inputs;
const mk = (who: 'A' | 'B') => {
  const x = V.identities[who].inputs;
  return generateIdentityDerand({ mldsaSeed: hex(x.mldsaSeed), edSK: hex(x.edSK), installSecret: hex(x.installSecret) });
};

interface Fixture {
  inviter: InviterState;
  pending: PendingPairing;
  compA: SasComparison;
  compB: SasComparison;
  compBSealed: SasComparison; // B after its code check and its own confirmation
  compASealed: SasComparison; // A after code check, verified sasOkB and its own confirmation
}
async function build(): Promise<Fixture> {
  const idA = mk('A');
  const idB = mk('B');
  const created = c0.createdAt as number;
  const invite = await createInviteDerand(idA, created, 'Anna', {
    inviteSecret: hex(i.inviteSecret), inviteKemSeed: hex(i.inviteKemSeed), nA: hex(i.nA), capA: hex(i.capA), offerRnd: hex(i['offer.rnd']), offerSalt: hex(i['offer.salt']),
  });
  const answer = await answerOfferDerand(idB, parseInvite(c0.invite.value), hex(c0.offer.blob), created + 1000, 'Bob', {
    capB: hex(i.capB), m: hex(i['answer.m']), e: hex(i['answer.e']), rnd: hex(i['answer.rnd']), salt: hex(i['answer.salt']),
  });
  const confirm = await confirmAnswerDerand(idA, invite.state, hex(c0.answer.blob), created + 2000, { salt: hex(i['confirm.salt']) });
  const fin = await finishPairing(answer.pending, hex(c0.confirm.blob), created + 3000);
  const inviter = structuredClone(invite.state);
  const pending = structuredClone(answer.pending);
  const compA = structuredClone(confirm.comparison);
  const compB = structuredClone(fin.comparison);
  const b = fin.comparison;
  confirmSas(b, c0.sas.shownA, created + 4000);
  await sealSasOkDerand(b, created + 4000, { salt: hex(i['sasOkB.salt']) });
  const compBSealed = structuredClone(b);
  const a = confirm.comparison;
  confirmSas(a, c0.sas.shownB, created + 4000);
  a.peerOkVerified = true; // the state after openSasOk; the blob check itself is covered in pairing tests
  await sealSasOkDerand(a, created + 5000, { salt: hex(i['sasOkA.salt']) });
  const compASealed = structuredClone(a);
  return { inviter, pending, compA, compB, compBSealed, compASealed };
}
const F = await build();

/* a one-field change of a copy */
type Mut<T> = (v: T & Record<string, unknown>) => void;
const set = (k: string, value: unknown) => (v: Record<string, unknown>) => { v[k] = value; };
const del = (k: string) => (v: Record<string, unknown>) => { delete v[k]; };
const len = (k: string, n: number) => (v: Record<string, unknown>) => { v[k] = pattern(n, 5); };

function table<T extends object>(name: string, restore: (v: unknown) => T, base: () => T, cases: [string, Mut<T>][]) {
  describe(name, () => {
    it('control: the unmutated base restores', () => {
      expect(() => restore(base())).not.toThrow();
    });
    it.each(cases)('rejects: %s', async (_label, mutate) => {
      const v = structuredClone(base());
      mutate(v as T & Record<string, unknown>);
      await expectOpaque(() => restore(v));
    });
  });
}

const commonCases = <T extends object>(): [string, Mut<T>][] => [
  ['a time that is a float', set('createdAt', 1.5)], // overridden per type below where the field differs
];
void commonCases;

const times = (...keys: string[]): [string, Mut<never>][] =>
  keys.flatMap((k): [string, Mut<never>][] => [
    [`${k} negative`, set(k, -1) as Mut<never>],
    [`${k} fractional`, set(k, 1.5) as Mut<never>],
    [`${k} beyond the safe integers`, set(k, Number.MAX_SAFE_INTEGER + 2) as Mut<never>],
    [`${k} a string`, set(k, '5') as Mut<never>],
    [`${k} missing`, del(k) as Mut<never>],
  ]);
const lengths = (k: string, n: number): [string, Mut<never>][] => [
  [`${k} one byte short`, len(k, n - 1) as Mut<never>],
  [`${k} one byte long`, len(k, n + 1) as Mut<never>],
  [`${k} missing`, del(k) as Mut<never>],
  [`${k} an array instead of bytes`, set(k, Array.from(pattern(n, 5))) as Mut<never>],
];
const nameCases: [string, Mut<never>][] = [
  ['name empty', set('name', '') as Mut<never>],
  ['name a number', set('name', 5) as Mut<never>],
  ['name missing', del('name') as Mut<never>],
];
const extra: [string, Mut<never>][] = [['an own key that the type does not name', set('sasExpectedOld', 'x') as Mut<never>]];

describe('criterion 34: round trip through structuredClone', () => {
  it('InviterState restores to an equal object with its own byte arrays', () => {
    const r = restoreInviterState(structuredClone(F.inviter));
    expect(r).toEqual(F.inviter);
    expect(r.offer).not.toBe(F.inviter.offer);
  });
  it('PendingPairing restores to an equal object', () => expect(restorePendingPairing(structuredClone(F.pending))).toEqual(F.pending));
  it('the inviter comparison restores to an equal object', () => expect(restoreComparison(structuredClone(F.compA))).toEqual(F.compA));
  it('the invitee comparison restores to an equal object', () => expect(restoreComparison(structuredClone(F.compB))).toEqual(F.compB));
  it('sealed comparisons of both roles restore to equal objects', () => {
    expect(restoreComparison(structuredClone(F.compBSealed))).toEqual(F.compBSealed);
    expect(restoreComparison(structuredClone(F.compASealed))).toEqual(F.compASealed);
  });
  it('the restored copy shares no buffer with the input', () => {
    const input = structuredClone(F.compA);
    const r = restoreComparison(input);
    input.tp.fill(7);
    expect(r.tp).toEqual(F.compA.tp);
  });
  it('the sizes the checks rely on come from the ADR: 9,138 / 9,082 / 146 / 114 bytes', () => {
    expect(F.inviter.offer.length).toBe(9138);
    expect(F.pending.answer.length).toBe(9082);
    expect(F.compA.confirmBlob?.length).toBe(146);
    expect(F.compBSealed.ownOkBlob?.length).toBe(114);
  });
});

table<InviterState>('criterion 35: InviterState', restoreInviterState, () => structuredClone(F.inviter), [
  ...(times('createdAt', 'expiresAt') as [string, Mut<InviterState>][]),
  ...(nameCases as [string, Mut<InviterState>][]),
  ...(extra as [string, Mut<InviterState>][]),
  ...(['fpA', 'inviteSecret', 'nA', 'capA', 'mailboxId'].flatMap((k) => lengths(k, 32)) as [string, Mut<InviterState>][]),
  ...(lengths('inviteKemSeed', 120) as [string, Mut<InviterState>][]),
  ...(lengths('offer', 9138) as [string, Mut<InviterState>][]),
  ['expiresAt not createdAt + 86,400,000 (one ms late)', (v) => { v.expiresAt = v.createdAt + 86_400_001; }],
  ['expiresAt not createdAt + 86,400,000 (one ms early)', (v) => { v.expiresAt = v.createdAt + 86_399_999; }],
]);

table<PendingPairing>('criterion 35: PendingPairing', restorePendingPairing, () => structuredClone(F.pending), [
  ...(times('expiresAt') as [string, Mut<PendingPairing>][]),
  ...(nameCases as [string, Mut<PendingPairing>][]),
  ...(extra as [string, Mut<PendingPairing>][]),
  ...(['fpA', 'mailboxId', 'ss', 'pendingPairSecret', 'capB'].flatMap((k) => lengths(k, 32)) as [string, Mut<PendingPairing>][]),
  ...(['tp', 'cA', 'confirmKey', 'sasOkKey'].flatMap((k) => lengths(k, 64)) as [string, Mut<PendingPairing>][]),
  ...(lengths('answer', 9082) as [string, Mut<PendingPairing>][]),
  ['bundleA of the right length that does not match fpA', (v) => { v.fpA = pattern(32, 9); }],
  ['bundleA one byte short', (v) => { v.bundleA = v.bundleA.slice(1); }],
  ['bundleA missing', del('bundleA') as Mut<PendingPairing>],
]);

const sasCases: [string, Mut<SasComparison>][] = [
  ...(times('deadline') as [string, Mut<SasComparison>][]),
  ...(nameCases as [string, Mut<SasComparison>][]),
  ...(extra as [string, Mut<SasComparison>][]),
  ...(['fpPeer', 'mailboxId', 'ss', 'pendingPairSecret', 'cap'].flatMap((k) => lengths(k, 32)) as [string, Mut<SasComparison>][]),
  ...(['tp', 'sasOkKey'].flatMap((k) => lengths(k, 64)) as [string, Mut<SasComparison>][]),
  ['role unknown', set('role', 'observer')],
  ['role missing', del('role')],
  ['bundlePeer does not match fpPeer', (v) => { v.fpPeer = pattern(32, 9); }],
  ['bundlePeer one byte short', (v) => { v.bundlePeer = v.bundlePeer.slice(1); }],
  ...(['sasShown', 'sasExpected'].flatMap((k): [string, Mut<SasComparison>][] => [
    [`${k} of 5 digits`, set(k, '12345')],
    [`${k} of 7 digits`, set(k, '1234567')],
    [`${k} with a letter`, set(k, '12345a')],
    [`${k} with a blank`, set(k, '123 45')],
    [`${k} a number`, set(k, 123456)],
    [`${k} with a non-ASCII digit`, set(k, '12345٣')],
    [`${k} empty`, set(k, '')],
  ])),
  ['wrongEntries 3', set('wrongEntries', 3)],
  ['wrongEntries -1', set('wrongEntries', -1)],
  ['wrongEntries 1.5', set('wrongEntries', 1.5)],
  ['wrongEntries "1"', set('wrongEntries', '1')],
  ['wrongEntries missing', del('wrongEntries')],
  ['ended true', set('ended', true)],
  ['ended missing', del('ended')],
  ['ended a string', set('ended', 'false')],
  ['sasMatched not a boolean', set('sasMatched', 0)],
  ['peerOkVerified not a boolean', set('peerOkVerified', 'no')],
  ['confirmBlob missing', del('confirmBlob')],
];
table<SasComparison>('criterion 35: SasComparison (inviter, fresh)', restoreComparison, () => structuredClone(F.compA), [
  ...sasCases,
  ['inviter confirmBlob 145 bytes', len('confirmBlob', 145)],
  ['inviter confirmBlob 147 bytes', len('confirmBlob', 147)],
  ['inviter confirmBlob null', set('confirmBlob', null)],
  ['ownOkBlob set while sasMatched is false', (v) => { v.ownOkBlob = pattern(114, 1); v.peerOkVerified = true; }],
  ['inviter ownOkBlob set while peerOkVerified is false', (v) => { v.sasMatched = true; v.ownOkBlob = pattern(114, 1); }],
]);
table<SasComparison>('criterion 35: SasComparison (invitee, fresh)', restoreComparison, () => structuredClone(F.compB), [
  ...sasCases.filter(([l]) => !l.startsWith('confirmBlob')),
  ['invitee confirmBlob not null', set('confirmBlob', pattern(146, 1))],
  ['invitee confirmBlob missing', del('confirmBlob')],
  ['ownOkBlob set while sasMatched is false', (v) => { v.ownOkBlob = pattern(114, 1); }],
  ['invitee peerOkVerified true while ownOkBlob is null', set('peerOkVerified', true)],
]);
describe('criterion 35: states that a live comparison may be in', () => {
  it.each([0, 1, 2])('wrongEntries %i restores', (n) => {
    const v = structuredClone(F.compA);
    v.wrongEntries = n as 0 | 1 | 2;
    expect(restoreComparison(v).wrongEntries).toBe(n);
  });
  it('an invitee with peerOkVerified true and its own blob set restores', () => {
    const v = structuredClone(F.compBSealed);
    v.peerOkVerified = true;
    expect(restoreComparison(v).peerOkVerified).toBe(true);
  });
  it('an inviter with a blob, a match and a verified peer confirmation restores (the sealed state)', () => {
    expect(restoreComparison(structuredClone(F.compASealed)).ownOkBlob?.length).toBe(114);
  });
  it('an inviter that has verified sasOkB but not yet sealed restores', () => {
    const v = structuredClone(F.compA);
    v.sasMatched = true;
    v.peerOkVerified = true;
    expect(() => restoreComparison(v)).not.toThrow();
  });
});

describe('criterion 35: values that are no plain objects', () => {
  const junk: [string, unknown][] = [
    ['null', null], ['undefined', undefined], ['a number', 5], ['a string', 'x'], ['an array', []], ['a Map', new Map()], ['a class instance', new (class X { name = 'n'; })()],
  ];
  for (const [fn, f] of [['restoreInviterState', restoreInviterState], ['restorePendingPairing', restorePendingPairing], ['restoreComparison', restoreComparison]] as const) {
    it.each(junk)(`${fn} rejects %s`, async (_l, v) => expectOpaque(() => f(v)));
  }
  it('a getter that throws gives the opaque error, not the getter\'s', async () => {
    const hostile = structuredClone(F.compA) as unknown as Record<string, unknown>;
    Object.defineProperty(hostile, 'tp', { get() { throw new TypeError('boom'); }, enumerable: true });
    await expectOpaque(() => restoreComparison(hostile));
  });
});

describe('criterion 36: a restored comparison with two wrong entries ends at the next wrong one', () => {
  it('returns mismatch and ends', () => {
    const v = structuredClone(F.compB);
    v.wrongEntries = 2;
    const restored = restoreComparison(v);
    const wrong = restored.sasShown === '000000' || restored.sasExpected === '000000' ? '111111' : '000000';
    const out = confirmSas(restored, wrong, c0.createdAt + 4000);
    expect(out.result).toBe('mismatch');
    expect(out.comparison.ended).toBe(true);
  });
  it('control: with 0 wrong entries the same entry is only wrong', () => {
    const restored = restoreComparison(structuredClone(F.compB));
    expect(confirmSas(restored, '000000', c0.createdAt + 4000).result).toBe('wrong');
  });
});

describe('criterion 37: restore functions are deterministic and quiet', () => {
  it('draw no random value and read no clock', () => {
    const rnd = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const now = vi.spyOn(Date, 'now');
    restoreInviterState(structuredClone(F.inviter));
    restorePendingPairing(structuredClone(F.pending));
    restoreComparison(structuredClone(F.compA));
    expect(rnd).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
  it('are exported from the package API, in no Derand form', () => {
    expect(pkg.restoreInviterState).toBe(restoreInviterState);
    expect(pkg.restorePendingPairing).toBe(restorePendingPairing);
    expect(pkg.restoreComparison).toBe(restoreComparison);
    expect(Object.keys(pkg).filter((k) => /restore.*Derand/.test(k))).toEqual([]);
  });
  it('throw OnlineCryptoError, no other class, for 200 random corruptions of a valid state', () => {
    let seed = 12345; // a seeded generator of the test
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    const keys = Object.keys(F.compA);
    for (let k = 0; k < 200; k++) {
      const v = structuredClone(F.compA) as unknown as Record<string, unknown>;
      const key = keys[rand(keys.length)]!;
      const value = v[key];
      if (value instanceof Uint8Array) v[key] = value.slice(0, rand(value.length));
      else v[key] = [undefined, null, -1, 'zz', {}, [], NaN][rand(7)];
      try {
        restoreComparison(v);
      } catch (e) {
        expect(e).toBeInstanceOf(OnlineCryptoError);
      }
    }
  });
});
void (null as unknown as Bytes);

for (const [label, base] of [['inviter, sealed', () => structuredClone(F.compASealed)], ['invitee, sealed', () => structuredClone(F.compBSealed)]] as const) {
  table<SasComparison>(`criterion 35: SasComparison (${label}): the own confirmation`, restoreComparison, base, [
    ['ownOkBlob 113 bytes', len('ownOkBlob', 113)],
    ['ownOkBlob 115 bytes', len('ownOkBlob', 115)],
    ['ownOkBlob undefined', set('ownOkBlob', undefined)],
    ['sasMatched false while ownOkBlob is set', set('sasMatched', false)],
  ]);
}
table<SasComparison>('criterion 35: SasComparison (inviter, sealed): the peer confirmation', restoreComparison, () => structuredClone(F.compASealed), [
  ['peerOkVerified false while ownOkBlob is set', set('peerOkVerified', false)],
]);
