/**
 * Layer C (spec criteria 19 to 21): the module reproduces the byte-exact protocol vectors of the independent generator.
 *
 * Origin: `vectors/protocol-v1.json`, written by `scripts/online/gen-protocol-vectors.py` from ADR 0006 alone. Every
 * expected value below is read from that file; none comes from the module. Every input (identities, secrets, salts,
 * `rnd`, `m`, `e`, nonces, session ID, instants) is fed through the `Derand` functions, the module's deterministic
 * random source.
 * Rationale: no outside source exists for the labels, field order, transcripts and key schedule, so this is the one
 * place where the code is compared with a second implementation of the ADR.
 * Limits: `T0`, `TH1` to `TH5`, the finished keys and the data keys are not visible through the package API. They are
 * covered twice: the module's `HELLO_R`, `FINISH_I` and records can only match if they are right, and the section
 * "key schedule" recomputes them from the vector's inputs with the independent `node:crypto` oracles of the testkit
 * and the ADR formulas. `openedAt` is no vector field (it affects no byte); the tests use the first signalling
 * instant. A failing test names the first differing byte.
 */
import { createCipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ascii, concat, u64, type Bytes } from './bytes.ts';
import { compEncapsDerand, compKemKeyGen } from './compkem.ts';
import { InitiatorHandshake, ResponderHandshake, type SessionParams } from './handshake.ts';
import { generateIdentityDerand, fingerprint, type Identity } from './identity.ts';
import { inviteLink, mailboxId, parseInvite } from './invite.ts';
import {
  activateContact, answerOfferDerand, confirmAnswerDerand, confirmSas, createInviteDerand, finishPairing, openSasOk, sasCodes,
  sasCommitment, sealSasOkDerand, type SasComparison,
} from './pairing.ts';
import { connectionId, pairContext, presenceToken, subscriptionSet, utcDay } from './presence.ts';
import { recordChannelAt } from './record.ts';
import { dtlsFingerprintSet, openSignal, sealSignalDerand } from './signalling.ts';
import { hex, oracleHmac, oracleKdf, oracleSeal, oracleSha512, toHex } from './testkit.ts';

/* The vector file is untyped JSON; its schema is the generator's header comment. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const V: any = JSON.parse(readFileSync(new URL('./vectors/protocol-v1.json', import.meta.url), 'utf8'));

/** Compares bytes with the vector's hex text and, on a mismatch, names the first differing byte instead of printing kilobytes. */
function expectHex(label: string, actual: Bytes, expected: string): void {
  const a = toHex(actual);
  if (a === expected) return;
  let i = 0;
  while (i < a.length && i < expected.length && a[i] === expected[i]) i++;
  throw new Error(`${label}: differs from the vector at byte ${Math.floor(i / 2)} (module ${a.length / 2} bytes, vector ${expected.length / 2} bytes)`);
}

const id = (who: 'A' | 'B'): Identity => {
  const i = V.identities[who].inputs;
  return generateIdentityDerand({ mldsaSeed: hex(i.mldsaSeed), edSK: hex(i.edSK), installSecret: hex(i.installSecret) });
};
const idA = id('A');
const idB = id('B');
const T = 120_000; // generous per-test timeout: ML-DSA-87 signing and key generation in pure JavaScript

describe('layer C: identities', () => {
  it.each(['A', 'B'] as const)('identity %s: sk, bundle and fingerprint match the vector', (who) => {
    const own = who === 'A' ? idA : idB;
    expectHex('sk', own.sk, V.identities[who].sk);
    expectHex('bundle', own.bundle, V.identities[who].bundle);
    expectHex('fp', own.fp, V.identities[who].fp);
    expectHex('fp of bundle', fingerprint(own.bundle), V.identities[who].fp);
  });
});

// ---------------------------------------------------------------------------------------------------- criterion 19: pairing

interface PairingRun {
  invite: Awaited<ReturnType<typeof createInviteDerand>>;
  answer: Awaited<ReturnType<typeof answerOfferDerand>>;
  confirm: Awaited<ReturnType<typeof confirmAnswerDerand>>;
  // copied before activation zeroes the comparison
  pairSecretA: string;
  pairSecretB: string;
  contactA: ReturnType<typeof activateContact>;
  contactB: ReturnType<typeof activateContact>;
  sasOkB: Bytes;
  sasOkA: Bytes;
  shown: { A: string; B: string; expectedA: string; expectedB: string };
  tpA: string;
  ssA: string;
}

const cache = new Map<number, Promise<PairingRun>>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function pairing(c: any): Promise<PairingRun> {
  let run = cache.get(c.case);
  if (run === undefined) {
    run = runPairing(c);
    cache.set(c.case, run);
  }
  return run;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function runPairing(c: any): Promise<PairingRun> {
  const i = c.inputs;
  const created = c.createdAt as number;
  const invite = await createInviteDerand(idA, created, 'Anna', {
    inviteSecret: hex(i.inviteSecret), inviteKemSeed: hex(i.inviteKemSeed), nA: hex(i.nA), capA: hex(i.capA),
    offerRnd: hex(i['offer.rnd']), offerSalt: hex(i['offer.salt']),
  });
  // steps 2 to 4 read the invite and the blobs exactly as the vector spells them, not what the step before returned
  const answer = await answerOfferDerand(idB, parseInvite(c.invite.value), hex(c.offer.blob), created + 1000, 'Bob', {
    capB: hex(i.capB), m: hex(i['answer.m']), e: hex(i['answer.e']), rnd: hex(i['answer.rnd']), salt: hex(i['answer.salt']),
  });
  const confirm = await confirmAnswerDerand(idA, invite.state, hex(c.answer.blob), created + 2000, { salt: hex(i['confirm.salt']) });
  const fin = await finishPairing(answer.pending, hex(c.confirm.blob), created + 3000);
  const cA = confirm.comparison;
  const cB = fin.comparison;
  const shown = { A: cA.sasShown, B: cB.sasShown, expectedA: cA.sasExpected, expectedB: cB.sasExpected };
  const tpA = toHex(cA.tp);
  const ssA = toHex(cA.ss);
  // steps 5 to 8: each side types the code shown on the other device (with the blank of the display), in the ADR's order
  const typeIn = (cmp: SasComparison, text: string) => expect(confirmSas(cmp, text, created + 4000).result).toBe('match');
  typeIn(cB, c.sas.shownA);
  const sasOkB = (await sealSasOkDerand(cB, created + 4000, { salt: hex(i['sasOkB.salt']) })).blob;
  typeIn(cA, c.sas.shownB);
  await openSasOk(cA, hex(c.sasOkB.blob), created + 5000);
  const sasOkA = (await sealSasOkDerand(cA, created + 5000, { salt: hex(i['sasOkA.salt']) })).blob;
  await openSasOk(cB, hex(c.sasOkA.blob), created + 6000);
  const pairSecretA = toHex(cA.pendingPairSecret);
  const pairSecretB = toHex(cB.pendingPairSecret);
  const contactA = activateContact(cA, created + 7000);
  const contactB = activateContact(cB, created + 7000);
  return { invite, answer, confirm, pairSecretA, pairSecretB, contactA, contactB, sasOkB: sasOkB.slice(), sasOkA: sasOkA.slice(), shown, tpA, ssA };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
describe.each(V.pairing as any[])('criterion 19: pairing case $case ($note)', (c) => {
  const i = c.inputs;

  it('invite string, link, mailbox ID, c_A and the offer blob match', async () => {
    const r = await pairing(c);
    expect(r.invite.invite).toBe(c.invite.value);
    expect(inviteLink(c.appUrl, r.invite.invite)).toBe(c.invite.link);
    expectHex('mailboxId', r.invite.mailboxId, c.mailboxId);
    expectHex('mailboxId (direct)', await mailboxId(hex(i.inviteSecret)), c.mailboxId);
    expectHex('c_A', sasCommitment(hex(i.nA)), c.cA);
    expectHex('ek_inv', compKemKeyGen(hex(i.inviteKemSeed)).ek, c.ekInv);
    expectHex('offer blob', r.invite.offer, c.offer.blob);
    expect(r.invite.state.expiresAt).toBe(c.expiresAt);
  }, T);

  it('the answer blob, TP, shared secret, pair secret, confirm key and SAS-ok key match', async () => {
    const r = await pairing(c);
    const enc = compEncapsDerand(hex(c.ekInv), hex(i['answer.m']), hex(i['answer.e']));
    expectHex('ct_B', enc.ct, c.answer.ctB);
    expectHex('ss', enc.ss, c.answer.ss);
    expectHex('ss (state)', r.answer.pending.ss, c.answer.ss);
    expectHex('TP', r.answer.pending.tp, c.answer.tp);
    expectHex('c_A (state)', r.answer.pending.cA, c.cA);
    expectHex('answer blob', r.answer.answer, c.answer.blob);
    expectHex('pair secret', r.answer.pending.pendingPairSecret, c.pairSecret);
    expectHex('confirm key', r.answer.pending.confirmKey, c.confirmKey);
    expectHex('sasOkKey', r.answer.pending.sasOkKey, c.sasOkKey);
    // k_body: the module does not return it; its derivation is the ADR's, computed here with node:crypto
    const kBody = oracleKdf(hex(c.answer.ss), hex(i.inviteSecret), 'answer body', concat(hex(c.mailboxId), oracleSha512(hex(c.answer.ctB))), 32);
    expectHex('k_body', kBody, c.answer.kBody);
  }, T);

  it('the confirmation blob, both sides pair secrets and both SAS codes match', async () => {
    const r = await pairing(c);
    expectHex('confirm blob', r.confirm.confirm, c.confirm.blob);
    expectHex('TP (inviter)', hex(r.tpA), c.answer.tp);
    expectHex('ss (inviter)', hex(r.ssA), c.answer.ss);
    expectHex('pair secret (inviter)', hex(r.pairSecretA), c.pairSecret);
    expectHex('pair secret (invitee)', hex(r.pairSecretB), c.pairSecret);
    // the vector's own MAC value reduces to the vector's codes, and the module reduces the same bytes to the same codes
    expect(sasCodes(hex(c.sas.s))).toEqual({ sasA: String(c.sas.sasA).padStart(6, '0'), sasB: String(c.sas.sasB).padStart(6, '0') });
    expect(BigInt(c.sas.sliceA) % 1_000_000n).toBe(BigInt(c.sas.sasA));
    expect(BigInt(c.sas.sliceB) % 1_000_000n).toBe(BigInt(c.sas.sasB));
    const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
    expect(spaced(r.shown.A)).toBe(c.sas.shownA);
    expect(spaced(r.shown.B)).toBe(c.sas.shownB);
    expect(r.shown.expectedA).toBe(r.shown.B);
    expect(r.shown.expectedB).toBe(r.shown.A);
  }, T);

  it('the two SAS confirmation blobs match, and activation yields the vector pair secret, fingerprint and bundle', async () => {
    const r = await pairing(c);
    expectHex('sasOkB blob', r.sasOkB, c.sasOkB.blob);
    expectHex('sasOkA blob', r.sasOkA, c.sasOkA.blob);
    expectHex('pairSecret A', r.contactA.pairSecret, c.pairSecret);
    expectHex('pairSecret B', r.contactB.pairSecret, c.pairSecret);
    expectHex('contact fp (A sees B)', r.contactA.fp, V.identities.B.fp);
    expectHex('contact fp (B sees A)', r.contactB.fp, V.identities.A.fp);
    expectHex('contact bundle (A sees B)', r.contactA.bundle, V.identities.B.bundle);
    expectHex('contact bundle (B sees A)', r.contactB.bundle, V.identities.A.bundle);
  }, T);
});

describe('criterion 19: the two pairing cases cover the SAS edge cases', () => {
  it('case 1: leading zero in sas_A only; case 2: both 8-byte slices of the SAS MAC are at least 2^53', () => {
    const [one, two] = V.pairing;
    expect(one.sas.shownA.startsWith('0')).toBe(true);
    expect(one.sas.shownB.startsWith('0')).toBe(false);
    expect(BigInt(two.sas.sliceA) >= 2n ** 53n).toBe(true);
    expect(BigInt(two.sas.sliceB) >= 2n ** 53n).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------- criterion 20: presence

describe('criterion 20: presence', () => {
  const P = V.presence;
  const ctx = hex(P.pairCtx);

  it('the pair context is the same from both sides', () => {
    expectHex('pairCtx (A, B)', pairContext(hex(P.fpA), hex(P.fpB)), P.pairCtx);
    expectHex('pairCtx (B, A)', pairContext(hex(P.fpB), hex(P.fpA)), P.pairCtx);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  it.each(P.pairInstants as any[])('tokens and days at $utc', async (inst) => {
    expect(utcDay(inst.unixMillis)).toBe(inst.day);
    expect(inst.subscribedDays.length).toBe(Object.keys(inst.tokens).length);
    for (const day of inst.subscribedDays as number[]) {
      expectHex(`token of day ${day}`, await presenceToken(hex(P.pairSecret), ctx, day), inst.tokens[String(day)]);
    }
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  describe.each(P.subscriptionSets as any[])('subscription set for n = $n', (s) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const contacts = (s.contacts as any[]).map((c) => ({ pairSecret: hex(c.pairSecret), pairCtx: pairContext(hex(s.ownFp), hex(c.fp)) }));
    it('has T = 8 * ceil(n / 8) slots per day, padding included', () => {
      expect(s.T).toBe(8 * Math.ceil(s.n / 8));
      expect(contacts.length).toBe(s.n);
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    it.each(s.instants as any[])('the set at $utc matches, sorted bytewise', async (inst) => {
      const set = await subscriptionSet({ installSecret: hex(s.installSecret) }, contacts, inst.unixMillis, false);
      expect(set.length).toBe(inst.slots * inst.days.length);
      expect(set.map(toHex)).toEqual(inst.tokens);
    }, T);
    it('appear-offline and no contacts give the empty set', async () => {
      expect(await subscriptionSet({ installSecret: hex(s.installSecret) }, contacts, s.instants[0].unixMillis, true)).toEqual([]);
      expect(await subscriptionSet({ installSecret: hex(s.installSecret) }, [], s.instants[0].unixMillis, false)).toEqual([]);
    });
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  it.each(P.connectionIds.days as any[])('connection ID of day $day', async (d) => {
    expectHex('connId', await connectionId(hex(P.connectionIds.installSecret), d.day), d.connId);
  });
});

// ---------------------------------------------------------------------------------------------------- criterion 21: session

describe('criterion 21: session', () => {
  const S = V.session;
  const sin = S.inputs;
  const openedAt: number = S.signalling[0].sentAt;
  const common = {
    sessionId: hex(sin.sessionId), pairSecret: hex(sin.pairSecret), dtlsI: hex(S.dtlsI), dtlsR: hex(S.dtlsR), openedAt, pskMode: sin.pskMode as number,
  };
  const paramsI = (): SessionParams => ({ ...common, self: idA, peerBundle: idB.bundle });
  const paramsR = (): SessionParams => ({ ...common, self: idB, peerBundle: idA.bundle });
  const fp = { I: idA.fp, R: idB.fp };
  const keysOf = (who: 'I' | 'R') => ({ pairSecret: hex(sin.pairSecret), fpSelf: fp[who], fpPeer: fp[who === 'I' ? 'R' : 'I'] });

  it('the roles are identity A as initiator and identity B as responder', () => {
    expectHex('fpI', idA.fp, sin.fpI);
    expectHex('fpR', idB.fp, sin.fpR);
    expectHex('pairCtx', pairContext(idA.fp, idB.fp), S.pairCtx);
  });

  it('the DTLS fingerprint sets of the offer and the answer SDP match', () => {
    expectHex('dtlsI', dtlsFingerprintSet(S.sdp.offer), S.dtlsI);
    expectHex('dtlsR', dtlsFingerprintSet(S.sdp.answer), S.dtlsR);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  describe.each(S.signalling as any[])('signalling blob $index (type $typeHex from $sender)', (m) => {
    it('seals to the vector blob and opens back to the message', async () => {
      const msg = { type: m.type as number, sessionId: hex(m.sessionId), sentAt: m.sentAt as number, seq: m.seq as number, payload: m.payload as string };
      const sender = m.sender as 'I' | 'R';
      const receiver = sender === 'I' ? 'R' : 'I';
      expectHex('blob', await sealSignalDerand(keysOf(sender), msg, hex(m.salt)), m.blob);
      expect(await openSignal(keysOf(receiver), hex(m.blob), m.sentAt)).toEqual(msg);
    }, T);

    it('the vector blob is what the ADR formula gives, computed with node:crypto', () => {
      const oracle = oracleSeal(hex(sin.pairSecret), m.direction, hex(S.pairCtx), Uint8Array.of(0x01, 0x51), new Uint8Array(0), hex(m.body), hex(m.salt));
      expectHex('oracle blob', oracle, m.blob);
    });
  });

  it('the three handshake messages, both finished MACs and the first records match', async () => {
    const { hs: ini, helloI } = await InitiatorHandshake.startDerand(paramsI(), { ekSeed: hex(sin.ekSeed_I), nonceI: hex(sin.nonce_I) });
    expectHex('HELLO_I', helloI, S.helloI);
    expectHex('ek_I', compKemKeyGen(hex(sin.ekSeed_I)).ek, S.ekI);

    const res = ResponderHandshake.create(paramsR());
    const hr = await res.onHelloIDerand(hex(S.helloI), openedAt + 1000, {
      m: hex(sin['helloR.m']), e: hex(sin['helloR.e']), nonceR: hex(sin.nonce_R), rnd: hex(sin['helloR.rnd']),
    });
    expectHex('HELLO_R', hr.helloR, S.helloR);
    expectHex('ct_R', hr.helloR.subarray(35, 35 + 1624), S.ctR);
    expectHex('sig_R', hr.helloR.subarray(1659, 6400), S.sigR);
    expectHex('fin_R', hr.helloR.subarray(6400), S.finR);
    expect(hr.sendNotBefore).toBe(openedAt + 1000 + 300);

    const fi = await ini.onHelloRDerand(hex(S.helloR), openedAt + 2000, { rnd: hex(sin['finishI.rnd']) });
    expectHex('FINISH_I', fi.finishI, S.finishI);
    expectHex('sig_I', fi.finishI.subarray(3, 4744), S.sigI);
    expectHex('fin_I', fi.finishI.subarray(4744), S.finI);
    const chR = await res.onFinishI(hex(S.finishI), openedAt + 3000);
    const chI = fi.channel;

    // first three records per direction, then the close record; each side also opens what the other sealed
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const recs = (dir: 1 | 2) => (S.records as any[]).filter((r) => r.direction === dir);
    for (const r of recs(1)) expectHex(`record I to R, seq ${r.seq}`, await chI.seal(hex(r.body), openedAt + 4000), r.record);
    for (const r of recs(2)) expectHex(`record R to I, seq ${r.seq}`, await chR.seal(hex(r.body), openedAt + 4000), r.record);
    for (const r of recs(1)) expect(await chR.open(hex(r.record), openedAt + 5000)).toEqual({ kind: 'app', body: hex(r.body) });
    for (const r of recs(2)) expect(await chI.open(hex(r.record), openedAt + 5000)).toEqual({ kind: 'app', body: hex(r.body) });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const closeRI = S.closeRecords.find((r: any) => r.direction === 2 && r.seq === 3);
    expect(closeRI.body).toBe('00');
    expectHex('close record R to I, seq 3', await chR.sealClose(0, openedAt + 6000), closeRI.record);
    expect(await chI.open(hex(closeRI.record), openedAt + 7000)).toEqual({ kind: 'close', reason: 0 });
    chI.destroy();
    chR.destroy();
  }, T);

  it('the close record at sequence 2^24 - 1 matches (the keys come from the vector)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = S.closeRecords.find((x: any) => x.direction === 1 && x.seq === 2 ** 24 - 1);
    expect(r.body).toBe('01');
    const ch = recordChannelAt({ keyIR: hex(S.keyIR), keyRI: hex(S.keyRI) }, 'initiator', 2 ** 24 - 1, 0, openedAt);
    expectHex('close record I to R, seq 2^24 - 1', await ch.sealClose(1, openedAt + 1000), r.record);
    ch.destroy();
  });

  describe('key schedule: the vector against the ADR formulas, computed with node:crypto', () => {
    const empty = new Uint8Array(0);
    const t0 = hex(S.t0);
    const helloI = hex(S.helloI);
    const helloR = hex(S.helloR);
    const finishI = hex(S.finishI);
    const ss = hex(S.ss);
    const psk = oracleKdf(hex(sin.pairSecret), empty, 'session psk', hex(S.pairCtx), 64);

    it('T0 is the ADR concatenation of the session parameters', () => {
      const expected = concat(ascii('marble-lantern/online/v1/handshake'), Uint8Array.of(1, 1, sin.pskMode), hex(sin.sessionId), idA.fp, idB.fp, hex(S.dtlsI), hex(S.dtlsR));
      expectHex('T0', expected, S.t0);
    });
    it('psk, TH1 to TH5, the finished keys and the data keys follow from the transcript', () => {
      expectHex('psk', psk, S.psk);
      const th1 = oracleSha512(t0, helloI, helloR.subarray(0, 1659));
      const th2 = oracleSha512(t0, helloI, helloR.subarray(0, 6400));
      const th3 = oracleSha512(t0, helloI, helloR);
      const th4 = oracleSha512(t0, helloI, helloR, finishI.subarray(0, 4744));
      const th5 = oracleSha512(t0, helloI, helloR, finishI);
      expectHex('TH1', th1, S.th1);
      expectHex('TH2', th2, S.th2);
      expectHex('TH3', th3, S.th3);
      expectHex('TH4', th4, S.th4);
      expectHex('TH5', th5, S.th5);
      const finKeyR = oracleKdf(ss, psk, 'fin responder', th1, 64);
      const finKeyI = oracleKdf(ss, psk, 'fin initiator', th1, 64);
      expectHex('finKeyR', finKeyR, S.finKeyR);
      expectHex('finKeyI', finKeyI, S.finKeyI);
      expectHex('fin_R', oracleHmac(finKeyR, th2), S.finR);
      expectHex('fin_I', oracleHmac(finKeyI, th4), S.finI);
      expectHex('key_IR', oracleKdf(ss, psk, 'data i2r', th5, 32), S.keyIR);
      expectHex('key_RI', oracleKdf(ss, psk, 'data r2i', th5, 32), S.keyRI);
    });
    it('every vector record is AES-256-GCM of its inner bytes under the vector key, with nonce u8(dir) 00 00 00 u64(seq)', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const r of [...S.records, ...S.closeRecords] as any[]) {
        expect(r.nonce).toBe(toHex(concat(Uint8Array.of(r.direction, 0, 0, 0), u64(r.seq))));
        const c = createCipheriv('aes-256-gcm', hex(r.direction === 1 ? S.keyIR : S.keyRI), hex(r.nonce));
        c.setAAD(Uint8Array.of(0x01, 0x17));
        const ct = Buffer.concat([c.update(hex(r.inner)), c.final(), c.getAuthTag()]);
        expectHex(`record dir ${r.direction} seq ${r.seq}`, concat(Uint8Array.of(0x01, 0x17), new Uint8Array(ct)), r.record);
      }
    });
  });
});
