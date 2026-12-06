/**
 * The record channel after the handshake (ADR 0006, "Records, limits and close"; spec "Record channel").
 *
 * Origin: record = `01 17 ‖ AEAD(key_dir, nonce(dir, seq), innerType ‖ body, record[0..2))`;
 * `nonce(dir, seq) = u8(dir) ‖ 00 00 00 ‖ u64(seq)` with dir 1 for I to R and 2 for R to I (NIST SP 800-38D, 8.2.1);
 * `seq` is implicit and runs from 0 to 2^24 - 1 per direction; the record at 2^24 - 1 must be a close with reason 1.
 * Rationale: a reliable ordered channel lets the receiver expect exactly the next `seq`, so a replayed, skipped,
 * reordered or reflected record fails to decrypt and ends the session.
 * Limits: `open` must be called in arrival order; calls need not be awaited one by one, they run one after the other. A failed `open` kills the channel. Zeroisation is best effort.
 * Decision of this module: a lifetime failure in `seal` throws without killing the channel, so that `sealClose(2)`
 * can still be sent; `open` past the lifetime kills it like every other failure.
 */
import { bs, concat, u64, type Bytes } from './bytes.ts';
import { OnlineCryptoError } from './errors.ts';

export type CloseReason = 0 | 1 | 2 | 3;
export type OpenResult = { kind: 'app'; body: Bytes } | { kind: 'close'; reason: CloseReason };
export type Role = 'initiator' | 'responder';

export const MAX_RECORD = 16_384;
export const MAX_RECORD_BODY = 16_365;
export const RECORD_OVERHEAD = 19;
export const RECORD_LIMIT = 2 ** 24; // seq runs from 0 to RECORD_LIMIT - 1
export const SESSION_LIFETIME_MS = 86_400_000;
const HEADER = Uint8Array.of(0x01, 0x17);

function nonce(dir: 1 | 2, seq: number): Bytes {
  return concat(Uint8Array.of(dir, 0, 0, 0), u64(seq));
}

export class RecordChannel {
  readonly role: Role;
  #keySend: CryptoKey | null;
  #keyRecv: CryptoKey | null;
  #raw: Bytes[];
  #openedAt: number;
  #sendSeq: number;
  #recvSeq: number;
  #dead = false;
  #closed = false;
  #queue: Promise<unknown> = Promise.resolve(); // serialises `open`: each call checks its state only after the previous one finished

  /** Keys are 32 bytes each: `key_IR` and `key_RI`. Counters start at 0; only the test factory starts elsewhere. */
  constructor(role: Role, keyIR: Bytes, keyRI: Bytes, openedAt: number, sendSeq = 0, recvSeq = 0) {
    if (keyIR.length !== 32 || keyRI.length !== 32) throw new RangeError('record keys must be 32 bytes');
    if (!Number.isSafeInteger(openedAt) || openedAt < 0) throw new RangeError('openedAt must be a non-negative safe integer');
    this.role = role;
    this.#raw = [Uint8Array.from(keyIR), Uint8Array.from(keyRI)];
    this.#keySend = null;
    this.#keyRecv = null;
    this.#openedAt = openedAt;
    this.#sendSeq = sendSeq;
    this.#recvSeq = recvSeq;
  }

  get #sendDir(): 1 | 2 {
    return this.role === 'initiator' ? 1 : 2;
  }
  get #recvDir(): 1 | 2 {
    return this.role === 'initiator' ? 2 : 1;
  }

  /** Data records that can still be sent before the record at 2^24 - 1, which must be a close. */
  get dataRecordsLeft(): number {
    return Math.max(0, RECORD_LIMIT - 1 - this.#sendSeq);
  }

  async #keys(): Promise<[CryptoKey, CryptoKey]> {
    if (this.#keySend === null || this.#keyRecv === null) {
      const raw = this.#raw;
      if (raw.length !== 2) throw new OnlineCryptoError();
      const [kIR, kRI] = raw as [Bytes, Bytes];
      const imp = (k: Bytes) => globalThis.crypto.subtle.importKey('raw', bs(k), 'AES-GCM', false, ['encrypt', 'decrypt']);
      const [ir, ri] = await Promise.all([imp(kIR), imp(kRI)]);
      this.#keySend = this.role === 'initiator' ? ir : ri;
      this.#keyRecv = this.role === 'initiator' ? ri : ir;
    }
    return [this.#keySend, this.#keyRecv];
  }

  #kill(): never {
    this.destroy();
    throw new OnlineCryptoError();
  }

  async #encrypt(inner: Bytes, seq: number): Promise<Bytes> {
    try {
      const [send] = await this.#keys();
      const ct = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: bs(nonce(this.#sendDir, seq)), additionalData: bs(HEADER), tagLength: 128 }, send, bs(inner));
      if (this.#dead) throw new OnlineCryptoError(); // destroyed while the encryption was in flight
      return concat(HEADER, new Uint8Array(ct));
    } catch {
      return this.#kill();
    }
  }

  /** Seals an app record (innerType 0x01). RangeError for a body above 16,365 bytes and at the data limit. */
  async seal(body: Bytes, now: number): Promise<Bytes> {
    if (this.#dead || this.#closed) throw new OnlineCryptoError();
    if (body.length > MAX_RECORD_BODY) throw new RangeError('record body longer than 16,365 bytes');
    if (this.#sendSeq >= RECORD_LIMIT - 1) throw new RangeError('record limit reached: send a close record with reason 1');
    if (now > this.#openedAt + SESSION_LIFETIME_MS) throw new OnlineCryptoError();
    const seq = this.#sendSeq++; // reserved before the first await: concurrent calls get distinct counters in call order
    return this.#encrypt(concat(Uint8Array.of(0x01), body), seq);
  }

  /** Seals a close record (innerType 0x02). After it the channel accepts no further call but `destroy()`. */
  async sealClose(reason: CloseReason, now: number): Promise<Bytes> {
    void now; // a close is allowed after the lifetime: reason 2 is exactly that case
    if (this.#dead || this.#closed) throw new OnlineCryptoError();
    if (![0, 1, 2, 3].includes(reason)) throw new RangeError('close reason must be 0 to 3');
    if (this.#sendSeq >= RECORD_LIMIT) throw new RangeError('no sequence number left');
    if (this.#sendSeq === RECORD_LIMIT - 1 && reason !== 1) throw new RangeError('the record at the limit must be a close with reason 1');
    const seq = this.#sendSeq++;
    this.#closed = true;
    return this.#encrypt(Uint8Array.of(0x02, reason), seq);
  }

  /** Opens the next record. Any failure kills the channel. Call in arrival order. */
  open(record: Bytes, now: number): Promise<OpenResult> {
    const run = this.#queue.then(() => this.#open(record, now));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #open(record: Bytes, now: number): Promise<OpenResult> {
    if (this.#dead || this.#closed) return this.#kill();
    if (!(record instanceof Uint8Array) || record.length < RECORD_OVERHEAD || record.length > MAX_RECORD) return this.#kill();
    if (record[0] !== 0x01 || record[1] !== 0x17) return this.#kill();
    if (now > this.#openedAt + SESSION_LIFETIME_MS) return this.#kill();
    if (this.#recvSeq >= RECORD_LIMIT) return this.#kill();
    const seq = this.#recvSeq++;
    let inner: Bytes;
    try {
      const [, recv] = await this.#keys();
      inner = new Uint8Array(await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: bs(nonce(this.#recvDir, seq)), additionalData: bs(HEADER), tagLength: 128 }, recv, bs(record.subarray(2))));
    } catch {
      return this.#kill();
    }
    const type = inner[0];
    if (type === 0x01) {
      if (seq === RECORD_LIMIT - 1) return this.#kill(); // only a close with reason 1 may sit at the limit
      return { kind: 'app', body: inner.slice(1) };
    }
    if (type === 0x02) {
      const reason = inner[1];
      if (inner.length !== 2 || reason === undefined || reason > 3) return this.#kill();
      if (seq === RECORD_LIMIT - 1 && reason !== 1) return this.#kill();
      this.#closed = true;
      return { kind: 'close', reason: reason as CloseReason };
    }
    return this.#kill();
  }

  /** Overwrites the keys with zeros; every later call throws. */
  destroy(): void {
    this.#dead = true;
    for (const k of this.#raw) k.fill(0);
    this.#raw = [];
    this.#keySend = null;
    this.#keyRecv = null;
  }
}

/** Test factory (spec "Module API"): a channel whose counters start near the limit. Only tests may call it (criterion 40). */
export function recordChannelAt(keys: { keyIR: Bytes; keyRI: Bytes }, role: Role, sendSeq: number, recvSeq: number, openedAt: number): RecordChannel {
  return new RecordChannel(role, keys.keyIR, keys.keyRI, openedAt, sendSeq, recvSeq);
}
