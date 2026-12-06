/**
 * The session handshake as two state machines (ADR 0006, "Session handshake"; spec "Session handshake").
 *
 * Origin: HELLO_I (1,675), HELLO_R (6,464), FINISH_I (4,808); `T0`, the key schedule `TH1` to `TH5`
 * (`KS(label, th, L) = KDF(ss, psk, label, th, L)`), the signature contexts `hs-responder` and `hs-initiator`,
 * the finished MACs `fin_R` and `fin_I`, and the data keys `key_IR` and `key_RI` are those of the ADR.
 * Rationale: the machines return the bytes to send and the earliest send time (`now + 300`), and P4 does the
 * waiting and the DataChannel. Every check runs before the decision; a failure returns no partial result.
 * Limits: after a failure, a call in the wrong state, a timeout or `destroy()` the object is dead. v1 rejects
 * `pskMode` 0x02. The deadline is `openedAt + 15,000` ms and is tested on every call.
 */
import { ascii, concat, equalBytes, u8, type Bytes } from './bytes.ts';
import { compDecaps, compEncapsDerand, compKemKeyGen, COMPKEM_CT, COMPKEM_EK } from './compkem.ts';
import { compSignDerand, compVerify } from './compsig.ts';
import { OnlineCryptoError, fail } from './errors.ts';
import { fingerprint, parseBundle, type Identity } from './identity.ts';
import { pairContext } from './presence.ts';
import { H, PREFIX, kdf, mac, macVerify } from './primitives.ts';
import { random } from './random.ts';
import { RecordChannel } from './record.ts';

export const REPLY_DELAY_MS = 300;
export const HANDSHAKE_TIMEOUT_MS = 15_000;

export const HELLO_I_LENGTH = 1675;
export const HELLO_R_LENGTH = 6464;
export const FINISH_I_LENGTH = 4808;
const SIG = 4741;
const CTX_R = concat(PREFIX, ascii('hs-responder'));
const CTX_I = concat(PREFIX, ascii('hs-initiator'));
const EMPTY = new Uint8Array(0);

export interface SessionParams {
  sessionId: Bytes; // 16, from the signalled 0x01
  self: Identity;
  peerBundle: Bytes; // the contact's stored bundle
  pairSecret: Bytes; // 32
  dtlsI: Bytes; // dtlsFingerprintSet of the 0x01 SDP
  dtlsR: Bytes; // dtlsFingerprintSet of the 0x02 SDP
  openedAt: number; // when the DataChannel opened
  /** 0x01 (pair PSK) is the only mode of version 1; 0x02 is reserved for the three-player mode and rejected. */
  pskMode?: number;
}

interface Context {
  t0: Bytes;
  psk: () => Promise<Bytes>; // derived on first use: KDF is asynchronous
  wipe: () => void;
  peerPk: Bytes;
  openedAt: number;
}

/** Validates the local parameters (RangeError) and builds `T0`. A bad peer bundle or `pskMode` is OnlineCryptoError. */
function context(p: SessionParams, role: 'initiator' | 'responder'): Context {
  if (p.sessionId.length !== 16) throw new RangeError('sessionId must be 16 bytes');
  if (p.pairSecret.length !== 32) throw new RangeError('pairSecret must be 32 bytes');
  if (!Number.isSafeInteger(p.openedAt) || p.openedAt < 0) throw new RangeError('openedAt must be a non-negative safe integer');
  const pskMode = p.pskMode ?? 0x01;
  if (pskMode !== 0x01) throw new OnlineCryptoError(); // v1 rejects the three-player mode
  const peer = parseBundle(p.peerBundle);
  const fpPeer = fingerprint(peer.bytes);
  const fpI = role === 'initiator' ? p.self.fp : fpPeer;
  const fpR = role === 'initiator' ? fpPeer : p.self.fp;
  const t0 = concat(PREFIX, ascii('handshake'), u8(0x01), u8(0x01), u8(pskMode), p.sessionId, fpI, fpR, p.dtlsI, p.dtlsR);
  const pairSecret = Uint8Array.from(p.pairSecret);
  const pairCtx = pairContext(p.self.fp, fpPeer);
  let psk: Promise<Bytes> | null = null;
  let pskValue: Bytes | null = null;
  return {
    t0,
    peerPk: peer.compSigPk,
    openedAt: p.openedAt,
    psk: () => (psk ??= kdf(pairSecret, EMPTY, 'session psk', pairCtx, 64).then((v) => (pskValue = v))),
    wipe: () => {
      pairSecret.fill(0);
      pskValue?.fill(0);
    },
  };
}

const ks = (ss: Bytes, psk: Bytes, label: string, th: Bytes, length: number) => kdf(ss, psk, label, th, length);

async function dataKeys(ss: Bytes, psk: Bytes, th5: Bytes): Promise<{ keyIR: Bytes; keyRI: Bytes }> {
  return { keyIR: await ks(ss, psk, 'data i2r', th5, 32), keyRI: await ks(ss, psk, 'data r2i', th5, 32) };
}

type State = 'await-hello-r' | 'await-hello-i' | 'await-finish' | 'busy' | 'done' | 'dead';

// --------------------------------------------------------------------------------------------- initiator

export class InitiatorHandshake {
  #state: State = 'await-hello-r';
  #ctx: Context;
  #self: Identity;
  #ekSeed: Bytes;
  #helloI: Bytes;

  private constructor(ctx: Context, self: Identity, ekSeed: Bytes, helloI: Bytes) {
    this.#ctx = ctx;
    this.#self = self;
    this.#ekSeed = ekSeed;
    this.#helloI = helloI;
  }

  /** Derandomized form: `{ ekSeed (120), nonceI (32) }`. */
  static async startDerand(p: SessionParams, r: { ekSeed: Bytes; nonceI: Bytes }): Promise<{ hs: InitiatorHandshake; helloI: Bytes }> {
    if (r.ekSeed.length !== 120 || r.nonceI.length !== 32) throw new RangeError('handshake randomness has the wrong length');
    const ctx = context(p, 'initiator');
    const { ek } = compKemKeyGen(r.ekSeed);
    const helloI = concat(Uint8Array.of(0x01, 0x01, 0x01), p.sessionId, r.nonceI, ek);
    return { hs: new InitiatorHandshake(ctx, p.self, Uint8Array.from(r.ekSeed), helloI), helloI };
  }

  static start(p: SessionParams): Promise<{ hs: InitiatorHandshake; helloI: Bytes }> {
    return InitiatorHandshake.startDerand(p, { ekSeed: random(120), nonceI: random(32) });
  }

  expired(now: number): boolean {
    return now > this.#ctx.openedAt + HANDSHAKE_TIMEOUT_MS;
  }

  async onHelloRDerand(msg: Bytes, now: number, r: { rnd: Bytes }): Promise<{ finishI: Bytes; sendNotBefore: number; channel: RecordChannel }> {
    if (r.rnd.length !== 32) throw new RangeError('rnd must be 32 bytes');
    if (this.#state !== 'await-hello-r' || this.expired(now)) return this.#die();
    this.#state = 'busy';
    try {
      // length, version, type, suite
      if (!(msg instanceof Uint8Array) || msg.length !== HELLO_R_LENGTH || msg[0] !== 0x01 || msg[1] !== 0x02 || msg[2] !== 0x01) fail();
      const { t0, peerPk } = this.#ctx;
      const psk = await this.#ctx.psk();
      const ct = msg.subarray(35, 35 + COMPKEM_CT);
      const ss = compDecaps(this.#ekSeed, ct);
      const sigR = msg.subarray(1659, 1659 + SIG);
      const finR = msg.subarray(6400);
      const th1 = H(concat(t0, this.#helloI, msg.subarray(0, 1659)));
      const th2 = H(concat(t0, this.#helloI, msg.subarray(0, 6400)));
      // every check runs, then the decision (spec "Session handshake")
      const finOk = await macVerify(await ks(ss, psk, 'fin responder', th1, 64), finR, th2);
      const sigOk = compVerify(peerPk, th1, sigR, CTX_R);
      if (!finOk || !sigOk) fail();

      const th3 = H(concat(t0, this.#helloI, msg));
      const sigI = compSignDerand(this.#self.sk, th3, CTX_I, r.rnd);
      const finishHead = concat(Uint8Array.of(0x01, 0x03, 0x01), sigI); // FINISH_I[0..4744)
      const th4 = H(concat(t0, this.#helloI, msg, finishHead));
      const finI = await mac(await ks(ss, psk, 'fin initiator', th1, 64), th4);
      const finishI = concat(finishHead, finI);
      const th5 = H(concat(t0, this.#helloI, msg, finishI));
      const keys = await dataKeys(ss, psk, th5);
      const channel = new RecordChannel('initiator', keys.keyIR, keys.keyRI, this.#ctx.openedAt);
      keys.keyIR.fill(0);
      keys.keyRI.fill(0);
      ss.fill(0);
      if (this.#state !== 'busy') fail(); // destroyed or killed while a check was running
      this.#wipe();
      this.#state = 'done';
      return { finishI, sendNotBefore: now + REPLY_DELAY_MS, channel };
    } catch {
      return this.#die();
    }
  }

  onHelloR(msg: Bytes, now: number) {
    return this.onHelloRDerand(msg, now, { rnd: random(32) });
  }

  #wipe(): void {
    this.#ekSeed.fill(0);
    this.#ctx.wipe();
  }

  #die(): never {
    this.destroy();
    throw new OnlineCryptoError();
  }

  destroy(): void {
    this.#state = 'dead';
    this.#wipe();
  }
}

// --------------------------------------------------------------------------------------------- responder

export class ResponderHandshake {
  #state: State = 'await-hello-i';
  #ctx: Context;
  #self: Identity;
  #sessionId: Bytes;
  #helloI: Bytes = EMPTY;
  #helloR: Bytes = EMPTY;
  #ss: Bytes = EMPTY;
  #finIKey: Bytes = EMPTY;

  private constructor(ctx: Context, self: Identity, sessionId: Bytes) {
    this.#ctx = ctx;
    this.#self = self;
    this.#sessionId = sessionId;
  }

  static create(p: SessionParams): ResponderHandshake {
    return new ResponderHandshake(context(p, 'responder'), p.self, p.sessionId.slice());
  }

  expired(now: number): boolean {
    return now > this.#ctx.openedAt + HANDSHAKE_TIMEOUT_MS;
  }

  async onHelloIDerand(msg: Bytes, now: number, r: { m: Bytes; e: Bytes; nonceR: Bytes; rnd: Bytes }): Promise<{ helloR: Bytes; sendNotBefore: number }> {
    if (r.m.length !== 32 || r.e.length !== 56 || r.nonceR.length !== 32 || r.rnd.length !== 32) throw new RangeError('handshake randomness has the wrong length');
    if (this.#state !== 'await-hello-i' || this.expired(now)) return this.#die();
    this.#state = 'busy';
    try {
      if (!(msg instanceof Uint8Array) || msg.length !== HELLO_I_LENGTH || msg[0] !== 0x01 || msg[1] !== 0x01 || msg[2] !== 0x01) fail();
      if (!equalBytes(msg.subarray(3, 19), this.#sessionId)) fail();
      const { t0 } = this.#ctx;
      const psk = await this.#ctx.psk();
      const ek = msg.subarray(51, 51 + COMPKEM_EK);
      const { ct, ss } = compEncapsDerand(ek, r.m, r.e);
      const head = concat(Uint8Array.of(0x01, 0x02, 0x01), r.nonceR, ct); // HELLO_R[0..1659)
      const th1 = H(concat(t0, msg, head));
      const sigR = compSignDerand(this.#self.sk, th1, CTX_R, r.rnd);
      const upToFin = concat(head, sigR); // HELLO_R[0..6400)
      const th2 = H(concat(t0, msg, upToFin));
      const finR = await mac(await ks(ss, psk, 'fin responder', th1, 64), th2);
      const helloR = concat(upToFin, finR);
      this.#helloI = Uint8Array.from(msg);
      this.#helloR = helloR;
      this.#ss = ss;
      this.#finIKey = await ks(ss, psk, 'fin initiator', th1, 64);
      if (this.#state !== 'busy') fail();
      this.#state = 'await-finish';
      return { helloR, sendNotBefore: now + REPLY_DELAY_MS };
    } catch {
      return this.#die();
    }
  }

  onHelloI(msg: Bytes, now: number) {
    return this.onHelloIDerand(msg, now, { m: random(32), e: random(56), nonceR: random(32), rnd: random(32) });
  }

  async onFinishI(msg: Bytes, now: number): Promise<RecordChannel> {
    if (this.#state !== 'await-finish' || this.expired(now)) return this.#die();
    this.#state = 'busy';
    try {
      if (!(msg instanceof Uint8Array) || msg.length !== FINISH_I_LENGTH || msg[0] !== 0x01 || msg[1] !== 0x03 || msg[2] !== 0x01) fail();
      const { t0, peerPk } = this.#ctx;
      const psk = await this.#ctx.psk();
      const sigI = msg.subarray(3, 3 + SIG);
      const finI = msg.subarray(4744);
      const th3 = H(concat(t0, this.#helloI, this.#helloR));
      const th4 = H(concat(t0, this.#helloI, this.#helloR, msg.subarray(0, 4744)));
      const sigOk = compVerify(peerPk, th3, sigI, CTX_I);
      const finOk = await macVerify(this.#finIKey, finI, th4);
      if (!sigOk || !finOk) fail();
      const th5 = H(concat(t0, this.#helloI, this.#helloR, msg));
      const keys = await dataKeys(this.#ss, psk, th5);
      const channel = new RecordChannel('responder', keys.keyIR, keys.keyRI, this.#ctx.openedAt);
      keys.keyIR.fill(0);
      keys.keyRI.fill(0);
      if (this.#state !== 'busy') fail();
      this.#wipe();
      this.#state = 'done';
      return channel;
    } catch {
      return this.#die();
    }
  }

  #wipe(): void {
    this.#ss.fill(0);
    this.#finIKey.fill(0);
    this.#ctx.wipe();
  }

  #die(): never {
    this.destroy();
    throw new OnlineCryptoError();
  }

  destroy(): void {
    this.#state = 'dead';
    this.#wipe();
  }
}

