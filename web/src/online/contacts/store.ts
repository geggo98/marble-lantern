/**
 * The IndexedDB store of the online mode (P2 spec, "Storage"): the identity, contacts, pairing records, the seen-set, the consent record and the
 * online settings, behind the `StorePort` of the shared contract.
 *
 * Origin: the P2 spec, sections "Storage" and "Store API"; ADR 0006, "Key storage", "Writes and retries", "Stored state across tabs";
 * ADR 0007, "Controls" and "Consent record and versioning".
 * Rationale: every pair of writes that ADR 0006 ties together sits in one transaction. No transaction body awaits anything that is not an
 * IndexedDB request, because an IndexedDB transaction ends when it has no pending request; steps that need WebCrypto compute first.
 * Limits: IndexedDB protects nothing against code of the same origin or a copied profile (ADR 0006, residual risk 3). `health()` never reports
 * `blocked`: a blocked open has no store yet, so `openStore` reports it through its `onBlocked` option.
 */
import { generateIdentity, loadIdentity, serialiseIdentity, type Identity, type NewContact } from '../crypto/index.ts';
import { CONSENT_VERSION, ConsentRequiredError, TEXT_REVISION, isCurrentConsent } from '../consent.ts';
import {
  STORE_CHANNEL, MAX_ACTIVE_PAIRINGS_AND_CONTACTS,
  type Clock, type ConsentRecord, type ContactRecord, type OfferDecision, type OnlineSettings, type StoreChange, type StorePort,
} from '../contract.ts';
import { forwardOk } from './forward.ts';
import { MIGRATIONS } from './migrations.ts';
import { b64url, validContact, validPairing, type PairingRecord } from './records.ts';

export const DB_NAME = 'marble-lantern-online';
export const BLOCKED_MS = 5000; // proposal of the spec
const SEEN_MS = 900_000; // ADR 0006, "Signalling blobs": the seen-set keeps a session ID for 15 minutes
const OFFERS_PER_DAY = 50; // ADR 0006, "Signalling blobs"
const DEFAULT_SETTINGS: OnlineSettings = { onlineMode: false, hideIp: false, lobbyOnly: false, relayNoticeShown: false };
const systemClock: Clock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

/** The database cannot be used: it was written by a newer version of the app, or the store is closed. */
export class StoreUnavailableError extends Error {
  readonly reason: 'too-new' | 'closed';
  constructor(reason: 'too-new' | 'closed') {
    super(`the online store is unavailable: ${reason}`);
    this.reason = reason;
  }
}

// ------------------------------------------------------------------------------------------------ transaction helpers

interface Ctl<T> {
  done(value: T): void;
  fail(error: unknown): void;
}
/** Runs `body` in one transaction. The promise settles when the transaction has committed (value of `done`) or aborted (error of `fail`, or the browser's). */
function run<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, body: (tx: IDBTransaction, ctl: Ctl<T>) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let result: T;
    let failure: { error: unknown } | null = null;
    let tx: IDBTransaction;
    try {
      tx = db.transaction(stores, mode);
    } catch (e) {
      reject(e);
      return;
    }
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ? failure.error : (tx.error ?? new DOMException('the transaction was aborted', 'AbortError')));
    const ctl: Ctl<T> = {
      done: (v) => {
        result = v;
      },
      fail: (error) => {
        failure ??= { error };
        try {
          tx.abort();
        } catch {
          /* already finished */
        }
      },
    };
    try {
      body(tx, ctl);
    } catch (e) {
      ctl.fail(e);
    }
  });
}

/** A write transaction that first reads consent and settings in the same transaction and fails with ConsentRequiredError if the consent is not current. */
function guarded<T>(db: IDBDatabase, stores: string[], body: (tx: IDBTransaction, ctl: Ctl<T>, settings: OnlineSettings) => void): Promise<T> {
  return run<T>(db, [...new Set([...stores, 'meta'])], 'readwrite', (tx, ctl) => {
    const meta = tx.objectStore('meta');
    const c = meta.get('consent');
    const s = meta.get('settings');
    s.onsuccess = () => {
      const settings = (s.result ?? null) as OnlineSettings | null;
      if (!isCurrentConsent((c.result ?? null) as ConsentRecord | null, settings) || settings === null) return ctl.fail(new ConsentRequiredError());
      try {
        body(tx, ctl, settings);
      } catch (e) {
        ctl.fail(e); // an exception inside a request callback would otherwise surface as a bare AbortError
      }
    };
  });
}

function open(onBlocked?: () => void, mustExist = false): Promise<IDBDatabase | 'too-new'> {
  return new Promise((resolve, reject) => {
    const target = MIGRATIONS.length;
    const r = indexedDB.open(DB_NAME, target);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let refused = false;
    r.onupgradeneeded = (ev) => {
      if (mustExist && ev.oldVersion === 0) {
        refused = true; // the database was deleted after the consent check: abort the first upgrade so nothing is created
        r.transaction!.abort();
        return;
      }
      const tx = r.transaction!;
      for (let v = ev.oldVersion + 1; v <= target; v++) MIGRATIONS[v - 1]!(r.result, tx);
    };
    r.onblocked = () => {
      if (onBlocked && timer === undefined) timer = setTimeout(onBlocked, BLOCKED_MS);
    };
    r.onsuccess = () => {
      if (timer !== undefined) clearTimeout(timer);
      resolve(r.result);
    };
    r.onerror = (ev) => {
      if (timer !== undefined) clearTimeout(timer);
      ev.preventDefault();
      if (refused) reject(new ConsentRequiredError());
      else if (r.error?.name === 'VersionError') resolve('too-new');
      else reject(r.error);
    };
  });
}

/** Opens the database at the version it has, without creating it and without an upgrade; null if it does not exist. */
async function openExisting(): Promise<IDBDatabase | null> {
  if (typeof indexedDB.databases === 'function') {
    const list = await indexedDB.databases();
    if (!list.some((d) => d.name === DB_NAME)) return null;
  }
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME);
    let absent = false;
    r.onupgradeneeded = (ev) => {
      if (ev.oldVersion === 0) {
        absent = true; // W3C Indexed Database API: aborting the first upgrade transaction leaves no database
        r.transaction!.abort();
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = (ev) => {
      ev.preventDefault();
      if (absent) resolve(null);
      else reject(r.error);
    };
  });
}

type Meta = { record: ConsentRecord | null; settings: OnlineSettings | null };
function readMeta(db: IDBDatabase): Promise<Meta> {
  return run<Meta>(db, ['meta'], 'readonly', (tx, ctl) => {
    const meta = tx.objectStore('meta');
    const c = meta.get('consent');
    const s = meta.get('settings');
    s.onsuccess = () => ctl.done({ record: (c.result ?? null) as ConsentRecord | null, settings: (s.result ?? null) as OnlineSettings | null });
  });
}

function broadcast(what: StoreChange[]): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const ch = new BroadcastChannel(STORE_CHANNEL);
  for (const w of what) ch.postMessage(w);
  ch.close();
}

const liveStores = new Set<Store>();

// ------------------------------------------------------------------------------------------------ standalone functions

/** Reads the consent record and the settings without creating the database. `null` if the database does not exist. */
export async function probeConsent(): Promise<Meta | null> {
  const db = await openExisting();
  if (db === null) return null;
  try {
    return await readMeta(db);
  } finally {
    db.close();
  }
}

/** The only function that creates the database (P2 spec, "Opt-in, withdrawal, delete and reset"). */
export async function optIn(language: 'en' | 'de', clock: Clock = systemClock): Promise<{ persisted: boolean | 'unsupported' }> {
  if (language !== 'en' && language !== 'de') throw new RangeError('language must be en or de');
  const db = await open();
  if (db === 'too-new') throw new StoreUnavailableError('too-new');
  try {
    const present = await run<Uint8Array | null>(db, ['meta'], 'readonly', (tx, ctl) => {
      const r = tx.objectStore('meta').get('identity');
      r.onsuccess = () => ctl.done((r.result as { bytes: Uint8Array } | undefined)?.bytes ?? null);
    });
    const fresh = present === null ? serialiseIdentity(await generateIdentity()) : null; // WebCrypto before the transaction
    const now = clock.now();
    await run<void>(db, ['meta'], 'readwrite', (tx, ctl) => {
      const meta = tx.objectStore('meta');
      const id = meta.get('identity');
      const s = meta.get('settings');
      s.onsuccess = () => {
        const record: ConsentRecord = { consentVersion: CONSENT_VERSION, textRevision: TEXT_REVISION, language, acceptedAt: now, withdrawnAt: null };
        meta.put(record, 'consent');
        meta.put({ ...DEFAULT_SETTINGS, ...((s.result as OnlineSettings | undefined) ?? {}), onlineMode: true } satisfies OnlineSettings, 'settings');
        if (id.result === undefined && fresh !== null) meta.put({ bytes: fresh }, 'identity'); // another tab may have stored one meanwhile
        ctl.done(undefined);
      };
    });
  } finally {
    db.close();
  }
  broadcast(['consent', 'settings', 'identity']);
  let persisted: boolean | 'unsupported' = 'unsupported';
  if (typeof navigator !== 'undefined' && typeof navigator.storage?.persist === 'function') {
    try {
      persisted = await navigator.storage.persist();
    } catch {
      persisted = false;
    }
  }
  return { persisted };
}

/** Turns the online mode off and records the withdrawal. Creates no database and changes nothing while the mode is already off. */
export async function optOut(clock: Clock = systemClock): Promise<void> {
  const db = await openExisting();
  if (db === null) return;
  try {
    const now = clock.now();
    const changed = await run<boolean>(db, ['meta'], 'readwrite', (tx, ctl) => {
      const meta = tx.objectStore('meta');
      const c = meta.get('consent');
      const s = meta.get('settings');
      s.onsuccess = () => {
        const settings = s.result as OnlineSettings | undefined;
        if (!settings?.onlineMode) return ctl.done(false);
        meta.put({ ...settings, onlineMode: false }, 'settings');
        const record = c.result as ConsentRecord | undefined;
        if (record) meta.put({ ...record, withdrawnAt: now }, 'consent');
        ctl.done(true);
      };
    });
    if (changed) broadcast(['consent', 'settings']);
  } finally {
    db.close();
  }
}

/** Deletes the database. Every store of this tab and (through the channel) of other tabs closes first. */
export async function deleteAllOnlineData(): Promise<'deleted' | 'blocked'> {
  broadcast(['deleted']);
  for (const s of [...liveStores]) s.handleDeleted();
  return new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    const timer = setTimeout(() => resolve('blocked'), BLOCKED_MS);
    r.onsuccess = () => {
      clearTimeout(timer);
      resolve('deleted');
    };
    r.onerror = () => {
      clearTimeout(timer);
      reject(r.error);
    };
  });
}

/** The online mode's stored consent is not current: set the mode off where the record is missing or newer than this code (ADR 0007). */
async function repairConsent(db: IDBDatabase, meta: Meta): Promise<void> {
  const { record, settings } = meta;
  if (!settings?.onlineMode) return;
  if (record !== null && record.consentVersion <= CONSENT_VERSION) return;
  await run<void>(db, ['meta'], 'readwrite', (tx, ctl) => {
    tx.objectStore('meta').put({ ...settings, onlineMode: false }, 'settings');
    ctl.done(undefined);
  });
  broadcast(['settings']);
}

export async function openStore(clock: Clock = systemClock, options: { onBlocked?: () => void } = {}): Promise<ContactsStore> {
  const existing = await openExisting();
  if (existing === null) throw new ConsentRequiredError();
  let meta: Meta;
  try {
    meta = await readMeta(existing);
    await repairConsent(existing, meta);
  } finally {
    existing.close();
  }
  if (!isCurrentConsent(meta.record, meta.settings)) throw new ConsentRequiredError();
  const db = await open(options.onBlocked, true);
  const store = new Store(db === 'too-new' ? null : db, clock);
  liveStores.add(store);
  return store;
}

// ------------------------------------------------------------------------------------------------ the store

export type PairingPut = 'stored' | 'exists' | 'refused' | 'limit';
export type Activation = 'added' | 'replaced' | 'needs-replace' | 'gone';

export interface ContactsStore extends StorePort {
  setSettings(patch: Partial<Pick<OnlineSettings, 'hideIp' | 'lobbyOnly'>>): Promise<void>;
  renameContact(id: string, name: string): Promise<void>;
  deleteContact(id: string): Promise<void>;
  setContactSettings(id: string, patch: Partial<Pick<ContactRecord, 'hidePresence' | 'ipChoice'>>): Promise<void>;
  health(): Promise<{ state: 'ok' | 'too-new' | 'identity-damaged' | 'blocked'; skippedContacts: number }>;
  /** Contacts plus pairing records (ADR 0006, "Contact limit"). */
  usedSlots(): Promise<number>;
  /** Every pairing record as stored; `record` is null where the stored value fails validation. */
  pairings(): Promise<{ id: string; raw: unknown; record: PairingRecord | null }[]>;
  pairing(id: string): Promise<{ id: string; raw: unknown; record: PairingRecord | null } | null>;
  /** Stores a record after the forward-only rule and the limit of 96. `exists` for an invite or answer whose id is taken. */
  putPairing(record: PairingRecord): Promise<PairingPut>;
  deletePairing(id: string): Promise<void>;
  /** The activation transaction: put the contact, delete the pairing record. */
  activate(pairingId: string, contact: NewContact, createdAt: number, replaceAgreed: boolean): Promise<Activation>;
  /** One transaction of the reset: replace the identity, clear contacts, pairings, seen-set and offer counters. */
  resetIdentity(identity: Identity): Promise<void>;
  close(): void;
}

class Store implements ContactsStore {
  private closed = false;
  private skipped = 0;
  private cached: { bytes: Uint8Array; identity: Identity } | null = null;
  private readonly listeners = new Set<(w: StoreChange) => void>();
  private readonly channel: BroadcastChannel | null;

  constructor(private db: IDBDatabase | null, readonly clock: Clock) {
    this.channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(STORE_CHANNEL);
    if (this.channel) {
      this.channel.onmessage = (ev: MessageEvent) => {
        if (ev.data === 'deleted') this.handleDeleted();
        else if (typeof ev.data === 'string') this.emitLocal(ev.data as StoreChange);
      };
    }
    if (db) db.onversionchange = () => this.handleDeleted(); // another tab upgrades or deletes: close at once
  }

  /** Closes the connection and tells the listeners (another tab deleted the database, or upgrades it). */
  handleDeleted(): void {
    if (this.closed) return;
    this.close();
    this.emitLocal('deleted');
  }
  close(): void {
    this.closed = true;
    liveStores.delete(this);
    this.db?.close();
    this.db = null;
    this.channel?.close();
  }
  private emitLocal(what: StoreChange): void {
    for (const l of [...this.listeners]) l(what);
  }
  private emit(...what: StoreChange[]): void {
    for (const w of what) {
      this.emitLocal(w);
      this.channel?.postMessage(w);
    }
  }
  private conn(): IDBDatabase {
    if (this.closed) throw new StoreUnavailableError('closed');
    if (this.db === null) throw new StoreUnavailableError('too-new');
    return this.db;
  }

  onChange(listener: (w: StoreChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---- reads
  async consent(): Promise<Meta> {
    return readMeta(this.conn());
  }
  async settings(): Promise<OnlineSettings> {
    return { ...DEFAULT_SETTINGS, ...((await readMeta(this.conn())).settings ?? {}) };
  }
  async identity(): Promise<Identity> {
    const bytes = await run<Uint8Array | null>(this.conn(), ['meta'], 'readonly', (tx, ctl) => {
      const r = tx.objectStore('meta').get('identity');
      r.onsuccess = () => ctl.done((r.result as { bytes: Uint8Array } | undefined)?.bytes ?? null);
    });
    if (bytes === null) throw new RangeError('no identity is stored');
    const c = this.cached;
    if (c && c.bytes.length === bytes.length && c.bytes.every((b, i) => b === bytes[i])) return c.identity;
    const identity = loadIdentity(bytes); // throws OnlineCryptoError for damaged bytes
    this.cached = { bytes: bytes.slice(), identity };
    return identity;
  }
  async contacts(): Promise<ContactRecord[]> {
    const all = await run<unknown[]>(this.conn(), ['contacts'], 'readonly', (tx, ctl) => {
      const r = tx.objectStore('contacts').getAll();
      r.onsuccess = () => ctl.done(r.result as unknown[]);
    });
    const valid: ContactRecord[] = [];
    let skipped = 0;
    for (const v of all) {
      const c = validContact(v);
      if (c) valid.push(c);
      else skipped++;
    }
    this.skipped = skipped;
    return valid;
  }
  async health(): Promise<{ state: 'ok' | 'too-new' | 'identity-damaged' | 'blocked'; skippedContacts: number }> {
    if (this.db === null && !this.closed) return { state: 'too-new', skippedContacts: 0 };
    try {
      await this.identity();
    } catch (e) {
      if (e instanceof StoreUnavailableError) throw e;
      await this.contacts().catch(() => undefined);
      return { state: 'identity-damaged', skippedContacts: this.skipped };
    }
    await this.contacts();
    return { state: 'ok', skippedContacts: this.skipped };
  }
  async usedSlots(): Promise<number> {
    return run<number>(this.conn(), ['contacts', 'pairings'], 'readonly', (tx, ctl) => {
      const a = tx.objectStore('contacts').count();
      const b = tx.objectStore('pairings').count();
      b.onsuccess = () => ctl.done(a.result + b.result);
    });
  }
  async pairings(): Promise<{ id: string; raw: unknown; record: PairingRecord | null }[]> {
    const all = await run<{ id: string }[]>(this.conn(), ['pairings'], 'readonly', (tx, ctl) => {
      const r = tx.objectStore('pairings').getAll();
      r.onsuccess = () => ctl.done(r.result as { id: string }[]);
    });
    return all.map((raw) => ({ id: raw.id, raw, record: validPairing(raw) }));
  }
  async pairing(id: string): Promise<{ id: string; raw: unknown; record: PairingRecord | null } | null> {
    const raw = await run<unknown>(this.conn(), ['pairings'], 'readonly', (tx, ctl) => {
      const r = tx.objectStore('pairings').get(id);
      r.onsuccess = () => ctl.done(r.result);
    });
    return raw === undefined ? null : { id, raw, record: validPairing(raw) };
  }

  // ---- writes
  async setSettings(patch: Partial<Pick<OnlineSettings, 'hideIp' | 'lobbyOnly'>>): Promise<void> {
    await guarded<void>(this.conn(), ['meta'], (tx, ctl, settings) => {
      const next = { ...settings };
      if (patch.hideIp !== undefined) next.hideIp = patch.hideIp;
      if (patch.lobbyOnly !== undefined) next.lobbyOnly = patch.lobbyOnly;
      tx.objectStore('meta').put(next, 'settings');
      ctl.done(undefined);
    });
    this.emit('settings');
  }
  async setRelayNoticeShown(): Promise<void> {
    await guarded<void>(this.conn(), ['meta'], (tx, ctl, settings) => {
      tx.objectStore('meta').put({ ...settings, relayNoticeShown: true }, 'settings');
      ctl.done(undefined);
    });
    this.emit('settings');
  }
  private changeContact(id: string, change: (c: ContactRecord) => ContactRecord): Promise<void> {
    return guarded<void>(this.conn(), ['contacts'], (tx, ctl) => {
      const store = tx.objectStore('contacts');
      const r = store.get(id);
      r.onsuccess = () => {
        const c = validContact(r.result);
        if (c === null) return ctl.fail(new RangeError('no valid contact with this id'));
        store.put(change(c));
        ctl.done(undefined);
      };
    }).then(() => this.emit('contacts'));
  }
  renameContact(id: string, name: string): Promise<void> {
    if (typeof name !== 'string' || name.length === 0) return Promise.reject(new RangeError('name must be a non-empty string'));
    return this.changeContact(id, (c) => ({ ...c, name }));
  }
  setContactSettings(id: string, patch: Partial<Pick<ContactRecord, 'hidePresence' | 'ipChoice'>>): Promise<void> {
    return this.changeContact(id, (c) => ({
      ...c,
      hidePresence: patch.hidePresence ?? c.hidePresence,
      ipChoice: patch.ipChoice === undefined ? c.ipChoice : patch.ipChoice,
    }));
  }
  async deleteContact(id: string): Promise<void> {
    await guarded<void>(this.conn(), ['contacts', 'offerCounts'], (tx, ctl) => {
      tx.objectStore('contacts').delete(id);
      tx.objectStore('offerCounts').delete(id);
      ctl.done(undefined);
    });
    this.emit('contacts');
  }

  async acceptOffer(sessionId: Uint8Array, contactId: string, day: number, now: number): Promise<OfferDecision> {
    const id = b64url(sessionId);
    return guarded<OfferDecision>(this.conn(), ['seen', 'offerCounts'], (tx, ctl) => {
      const seen = tx.objectStore('seen');
      const counts = tx.objectStore('offerCounts');
      const old = seen.index('byTime').openKeyCursor(IDBKeyRange.upperBound(now - SEEN_MS, true));
      old.onsuccess = () => {
        const cur = old.result;
        if (cur) {
          seen.delete(cur.primaryKey);
          cur.continue();
          return;
        }
        const s = seen.get(id);
        s.onsuccess = () => {
          if (s.result !== undefined) return ctl.done('replay');
          const c = counts.get(contactId);
          c.onsuccess = () => {
            const row = c.result as { contactId: string; day: number; count: number } | undefined;
            const count = row && row.day === day ? row.count : 0;
            if (count >= OFFERS_PER_DAY) return ctl.done('limit');
            counts.put({ contactId, day, count: count + 1 });
            seen.put({ id, acceptedAt: now });
            ctl.done('accepted');
          };
        };
      };
    });
  }

  async putPairing(record: PairingRecord): Promise<PairingPut> {
    const next = validPairing(record);
    if (next === null) throw new RangeError('the pairing record is not valid');
    const outcome = await guarded<PairingPut>(this.conn(), ['pairings', 'contacts'], (tx, ctl) => {
      const pairings = tx.objectStore('pairings');
      const g = pairings.get(next.id);
      g.onsuccess = () => {
        if (g.result === undefined) {
          if (next.kind === 'comparing') return ctl.done('refused'); // a stale tab must not store a comparison whose pairing is gone
          const n1 = pairings.count();
          const n2 = tx.objectStore('contacts').count();
          n2.onsuccess = () => {
            if (n1.result + n2.result >= MAX_ACTIVE_PAIRINGS_AND_CONTACTS) return ctl.done('limit');
            pairings.put(next);
            ctl.done('stored');
          };
          return;
        }
        if (next.kind !== 'comparing') return ctl.done('exists');
        const stored = validPairing(g.result);
        if (stored === null || !forwardOk(stored, next)) return ctl.done('refused');
        pairings.put(next);
        ctl.done('stored');
      };
    });
    if (outcome === 'stored') this.emit('pairings');
    return outcome;
  }
  async deletePairing(id: string): Promise<void> {
    await guarded<void>(this.conn(), ['pairings'], (tx, ctl) => {
      tx.objectStore('pairings').delete(id);
      ctl.done(undefined);
    });
    this.emit('pairings');
  }
  async activate(pairingId: string, contact: NewContact, createdAt: number, replaceAgreed: boolean): Promise<Activation> {
    const id = b64url(contact.fp);
    const outcome = await guarded<Activation>(this.conn(), ['contacts', 'pairings'], (tx, ctl) => {
      const pairings = tx.objectStore('pairings');
      const contacts = tx.objectStore('contacts');
      const p = pairings.get(pairingId);
      p.onsuccess = () => {
        if (p.result === undefined) return ctl.done('gone');
        const c = contacts.get(id);
        c.onsuccess = () => {
          const old = c.result === undefined ? null : validContact(c.result);
          if (c.result !== undefined && !replaceAgreed) return ctl.done('needs-replace');
          contacts.put({
            id, fp: contact.fp, bundle: contact.bundle, pairSecret: contact.pairSecret, name: contact.name, createdAt,
            hidePresence: old?.hidePresence ?? false, ipChoice: old?.ipChoice ?? null,
          } satisfies ContactRecord);
          pairings.delete(pairingId);
          ctl.done(c.result === undefined ? 'added' : 'replaced');
        };
      };
    });
    if (outcome === 'added' || outcome === 'replaced') this.emit('contacts', 'pairings');
    return outcome;
  }
  async resetIdentity(identity: Identity): Promise<void> {
    await guarded<void>(this.conn(), ['meta', 'contacts', 'pairings', 'seen', 'offerCounts'], (tx, ctl) => {
      tx.objectStore('meta').put({ bytes: serialiseIdentity(identity) }, 'identity');
      for (const s of ['contacts', 'pairings', 'seen', 'offerCounts']) tx.objectStore(s).clear();
      ctl.done(undefined);
    });
    this.cached = null;
    this.emit('identity', 'contacts', 'pairings');
  }
}
