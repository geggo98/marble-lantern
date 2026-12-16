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
import { decodeLevels } from '../game/levels.ts';
import { forwardOk } from './forward.ts';
import { MIGRATIONS } from './migrations.ts';
import { b64url, contactIdsOf, validContact, validGame, validPairing, type OnlineGameRecord, type PairingRecord, type StoredSeat } from './records.ts';
import { decodeStoredMoves, gameMoveLimit } from './records.ts';

export const DB_NAME = 'marble-lantern-online';
export const BLOCKED_MS = 5000; // proposal of the spec
const SEEN_MS = 900_000; // ADR 0006, "Signalling blobs": the seen-set keeps a session ID for 15 minutes
const OFFERS_PER_DAY = 50; // ADR 0006, "Signalling blobs"
// P5 spec, "Retention of saved games" (the numbers are proposals there)
export const SAVED_MAX_AGE_MS = 7_776_000_000; // 90 days after `end.at`
export const SAVED_MAX_COUNT = 200;
export const PRESSURE_BATCH = 20; // deleted per transaction under storage pressure and after a quota error
export const PRESSURE_FLOOR = 20; // the newest saved games that storage pressure never deletes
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

// ---- reads and deletes without current consent (UI spec, gaps G1 and G2; ADR 0007, "Controls": "after withdrawal the only change to the kept data is
// deleting them"). None of them creates the database, writes the consent, the settings, the identity, a contact or a game, or opens a connection to anything but
// IndexedDB. The database of a newer app (`too-new`) is left alone, as `openStore` does.

/** Runs `body` on the existing database, then closes it; `missing` is the result where there is none. */
async function onExisting<T>(missing: T, body: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openExisting();
  if (db === null) return missing;
  try {
    if (db.version > MIGRATIONS.length) throw new StoreUnavailableError('too-new');
    return await body(db);
  } finally {
    db.close();
  }
}
const hasGames = (db: IDBDatabase): boolean => db.objectStoreNames.contains('games'); // a database of version 1 has no games yet

/** The valid game records, newest `updatedAt` first, read without current consent; `null` if the database does not exist. */
export function readSavedGames(): Promise<OnlineGameRecord[] | null> {
  return onExisting<OnlineGameRecord[] | null>(null, async (db) => (hasGames(db) ? (await readGames(db)).valid : []));
}
/** The valid contacts, read without current consent; `null` if the database does not exist. */
export function readContacts(): Promise<ContactRecord[] | null> {
  return onExisting<ContactRecord[] | null>(null, async (db) => (await readValidContacts(db)).valid);
}
/** Deletes one saved game without current consent; a running game stays. Does nothing where there is no database. */
export function deleteSavedGame(id: string): Promise<void> {
  return onExisting<void>(undefined, async (db) => (hasGames(db) ? deleteGameIn(db, false, id) : undefined));
}
/** Deletes every saved game without current consent; a running game stays. Does nothing where there is no database. */
export function deleteAllSavedGames(): Promise<void> {
  return onExisting<void>(undefined, async (db) => (hasGames(db) ? deleteAllGamesIn(db, false) : undefined));
}
/** The retention sweep of `GameStorePort.sweepGames`, without current consent. Returns how many records it deleted; 0 where there is no database. */
export function sweepSavedGames(now: number, estimate: (() => Promise<{ usage?: number; quota?: number }>) | null): Promise<number> {
  return onExisting<number>(0, async (db) => (hasGames(db) ? sweepIn(db, false, now, estimate) : 0));
}

/**
 * The only function that creates the database (P2 spec, "Opt-in, withdrawal, delete and reset").
 * `onRecorded` is called once, after the consent record is stored and broadcast and before the request for persistent storage: that request can stay pending (Firefox asks the player), and a
 * caller that goes online on the player's tap must not wait for the answer (UI spec, flow 2; the promise still resolves with the answer, as before).
 */
export async function optIn(language: 'en' | 'de', clock: Clock = systemClock, options: { onRecorded?: () => void } = {}): Promise<{ persisted: boolean | 'unsupported' }> {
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
  options.onRecorded?.();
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

/**
 * The record without the contact `only` (every contact when it is omitted): the seat's `contactId` becomes `null`, its label stays, and `contactIds` loses the ID. A running
 * game ends as `left`, because nobody can resume it without all its contacts. A record of another layout is left as it is.
 */
function detach(value: Record<string, unknown>, now: number, only?: string): Record<string, unknown> {
  if (!Array.isArray(value.seats)) return value;
  const seats = (value.seats as StoredSeat[]).map((x) => (x.kind === 'contact' && (only === undefined || x.contactId === only) ? { ...x, contactId: null } : x));
  const next: Record<string, unknown> = { ...value, seats, contactIds: contactIdsOf(seats) };
  if (next.status === 'running') Object.assign(next, { status: 'over', end: { reason: 'left', at: now }, updatedAt: now });
  return next;
}

/** A seat of a running game stays the same seat: its kind, its strength and its contact; a contact may go (`null`), and a label may change (a renamed contact). */
function sameSeat(a: StoredSeat, b: StoredSeat): boolean {
  if (a.kind === 'contact') return b.kind === 'contact' && (b.contactId === a.contactId || b.contactId === null);
  if (a.kind === 'ai') return b.kind === 'ai' && b.strength === a.strength;
  return b.kind === 'local';
}

/** The forward-only rule: a running record is replaced by the same game with the same moves or more; an over record never changes. */
function extendsGame(stored: OnlineGameRecord, next: OnlineGameRecord): boolean {
  if (stored.status === 'over') return false;
  const same =
    stored.role === next.role && stored.players === next.players && stored.hostSeat === next.hostSeat && stored.seats.length === next.seats.length && stored.seats.every((x, i) => sameSeat(x, next.seats[i]!)) && stored.kind === next.kind && stored.startPly === next.startPly && stored.createdAt === next.createdAt &&
    stored.variant.jump === next.variant.jump && stored.variant.rows === next.variant.rows && stored.variant.camps === next.variant.camps;
  if (!same) return false;
  const limit = gameMoveLimit(stored.variant, stored.players);
  const a = decodeStoredMoves(stored.moves, limit);
  const b = decodeStoredMoves(next.moves, limit);
  if (b.length < a.length || !a.every((m, i) => b[i] === m)) return false;
  // the levels are forward only too: every stored level stays; `help` and `moves` hold one level per move (validGame checks that)
  const la = decodeLevels(stored.help, a.length);
  const lb = decodeLevels(next.help, b.length);
  return la !== null && lb !== null && la.every((l, i) => lb[i] === l);
}

export type PairingPut = 'stored' | 'exists' | 'refused' | 'limit';
export type Activation = 'added' | 'replaced' | 'needs-replace' | 'gone';

/** The games of P5 (P5 spec, "Storage"). */
export interface GameStorePort {
  getGame(id: string): Promise<OnlineGameRecord | null>;
  /** Valid records, newest `updatedAt` first. */
  listGames(): Promise<OnlineGameRecord[]>;
  putGame(record: OnlineGameRecord): Promise<'stored' | 'refused' | 'quota'>;
  /** Refuses a running game (does nothing for it). */
  deleteGame(id: string): Promise<void>;
  /** Every record that is over; never a running one. */
  deleteAllGames(): Promise<void>;
  /** Retention; `estimate` is `navigator.storage.estimate` where it exists. Returns how many records it deleted. */
  sweepGames(now: number, estimate: (() => Promise<{ usage?: number; quota?: number }>) | null): Promise<number>;
}

const isQuota = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'QuotaExceededError';
const savedOf = (all: OnlineGameRecord[]): OnlineGameRecord[] => all.filter((g) => g.status === 'over').sort((a, b) => a.end!.at - b.end!.at || a.id.localeCompare(b.id));
const validAll = (raw: unknown[]): OnlineGameRecord[] => raw.flatMap((v) => validGame(v) ?? []);

/** A write transaction with the consent check (`guard`) or, for the deletes that ADR 0007 allows after withdrawal, without it. */
function writeTx<T>(db: IDBDatabase, stores: string[], guard: boolean, body: (tx: IDBTransaction, ctl: Ctl<T>) => void): Promise<T> {
  return guard ? guarded<T>(db, stores, (tx, ctl) => body(tx, ctl)) : run<T>(db, stores, 'readwrite', body);
}
async function readGames(db: IDBDatabase): Promise<{ valid: OnlineGameRecord[]; skipped: number }> {
  const raw = await run<unknown[]>(db, ['games'], 'readonly', (tx, ctl) => {
    const r = tx.objectStore('games').getAll();
    r.onsuccess = () => ctl.done(r.result as unknown[]);
  });
  const valid = validAll(raw);
  return { valid: valid.sort((a, b) => b.updatedAt - a.updatedAt), skipped: raw.length - valid.length };
}
async function readValidContacts(db: IDBDatabase): Promise<{ valid: ContactRecord[]; skipped: number }> {
  const all = await run<unknown[]>(db, ['contacts'], 'readonly', (tx, ctl) => {
    const r = tx.objectStore('contacts').getAll();
    r.onsuccess = () => ctl.done(r.result as unknown[]);
  });
  const valid: ContactRecord[] = [];
  for (const v of all) {
    const c = validContact(v);
    if (c) valid.push(c);
  }
  return { valid, skipped: all.length - valid.length };
}
/** Deletes up to `batch` of the oldest saved games, keeping the `floor` newest; returns how many it deleted. */
function deleteOldestSavedIn(db: IDBDatabase, guard: boolean, batch: number, floor: number): Promise<number> {
  return writeTx<number>(db, ['games'], guard, (tx, ctl) => {
    const games = tx.objectStore('games');
    const r = games.getAll();
    r.onsuccess = () => {
      const saved = savedOf(validAll(r.result as unknown[]));
      const doomed = saved.slice(0, Math.max(0, Math.min(batch, saved.length - floor)));
      for (const g of doomed) games.delete(g.id);
      ctl.done(doomed.length);
    };
  });
}
async function deleteGameIn(db: IDBDatabase, guard: boolean, id: string): Promise<void> {
  await writeTx<void>(db, ['games'], guard, (tx, ctl) => {
    const games = tx.objectStore('games');
    const r = games.get(id);
    r.onsuccess = () => {
      if (validGame(r.result)?.status !== 'running') games.delete(id);
      ctl.done(undefined);
    };
  });
}
async function deleteAllGamesIn(db: IDBDatabase, guard: boolean): Promise<void> {
  await writeTx<void>(db, ['games'], guard, (tx, ctl) => {
    const cur = tx.objectStore('games').openCursor();
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c) return ctl.done(undefined);
      if (validGame(c.value)?.status !== 'running') c.delete();
      c.continue();
    };
  });
}
async function sweepIn(db: IDBDatabase, guard: boolean, now: number, estimate: (() => Promise<{ usage?: number; quota?: number }>) | null): Promise<number> {
  let deleted = await writeTx<number>(db, ['games'], guard, (tx, ctl) => {
    const games = tx.objectStore('games');
    const r = games.getAll();
    r.onsuccess = () => {
      const saved = savedOf(validAll(r.result as unknown[]));
      const old = saved.filter((g) => now - g.end!.at >= SAVED_MAX_AGE_MS);
      const rest = saved.filter((g) => !old.includes(g));
      const over = rest.slice(0, Math.max(0, rest.length - SAVED_MAX_COUNT));
      for (const g of [...old, ...over]) games.delete(g.id);
      ctl.done(old.length + over.length);
    };
  });
  while (estimate !== null) {
    let e: { usage?: number; quota?: number };
    try {
      e = await estimate();
    } catch {
      break; // no estimate: the pressure rule is skipped
    }
    if (typeof e?.usage !== 'number' || typeof e.quota !== 'number' || !(e.quota > 0) || e.usage * 5 < e.quota * 4) break;
    const n = await deleteOldestSavedIn(db, guard, PRESSURE_BATCH, PRESSURE_FLOOR);
    if (n === 0) break;
    deleted += n;
  }
  return deleted;
}

export interface ContactsStore extends StorePort, GameStorePort {
  /** How many stored game records the last `listGames` skipped because they were not valid. */
  skippedGames(): number;
  setSettings(patch: Partial<Pick<OnlineSettings, 'hideIp' | 'lobbyOnly'>>): Promise<void>;
  renameContact(id: string, name: string): Promise<void>;
  /** `games` is the player's answer to the question of owner decision R6; there is no default. */
  deleteContact(id: string, opts: { games: 'keep' | 'delete' }): Promise<void>;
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
  private skippedGameCount = 0;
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
    const { valid, skipped } = await readValidContacts(this.conn());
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
  async deleteContact(id: string, opts: { games: 'keep' | 'delete' }): Promise<void> {
    if (opts?.games !== 'keep' && opts?.games !== 'delete') throw new RangeError("deleteContact needs the player's answer: games 'keep' or 'delete'");
    const now = this.clock.now();
    await guarded<void>(this.conn(), ['contacts', 'offerCounts', 'games'], (tx, ctl) => {
      tx.objectStore('contacts').delete(id);
      tx.objectStore('offerCounts').delete(id);
      const cur = tx.objectStore('games').index('byContacts').openCursor(IDBKeyRange.only(id));
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return ctl.done(undefined);
        if (opts.games === 'delete') c.delete();
        else c.update(detach(c.value, now, id));
        c.continue();
      };
    });
    this.emit('contacts');
  }

  // ---- games (P5 spec, "Storage")
  skippedGames(): number {
    return this.skippedGameCount;
  }
  async getGame(id: string): Promise<OnlineGameRecord | null> {
    const raw = await run<unknown>(this.conn(), ['games'], 'readonly', (tx, ctl) => {
      const r = tx.objectStore('games').get(id);
      r.onsuccess = () => ctl.done(r.result);
    });
    return validGame(raw);
  }
  async listGames(): Promise<OnlineGameRecord[]> {
    const { valid, skipped } = await readGames(this.conn());
    this.skippedGameCount = skipped;
    return valid;
  }
  async putGame(record: OnlineGameRecord): Promise<'stored' | 'refused' | 'quota'> {
    const next = validGame(record);
    if (next === null) throw new RangeError('the game record is not valid');
    try {
      return await this.putGameOnce(next);
    } catch (e) {
      if (!isQuota(e)) throw e;
    }
    await this.deleteOldestSaved(PRESSURE_BATCH, 0).catch(() => 0); // P5 spec: the 20 oldest saved games go, then one more try
    try {
      return await this.putGameOnce(next);
    } catch (e) {
      if (!isQuota(e)) throw e;
    }
    if (next.status === 'over') await this.dropRunning(next.id).catch(() => undefined); // the game must not come back as suspended
    return 'quota';
  }
  /** The forward-only rule and the count bound, in one transaction. */
  private putGameOnce(next: OnlineGameRecord): Promise<'stored' | 'refused'> {
    return guarded<'stored' | 'refused'>(this.conn(), ['games', 'contacts'], (tx, ctl) => {
      const games = tx.objectStore('games');
      // P5 spec, "Storage": a record never names a contact that is gone, whichever of its contacts it is (the deletion may come from another tab); the same transaction decides.
      // The count is requested first: the requests of a transaction finish in the order they were made, so its result is there in `r.onsuccess`.
      const known = next.contactIds.map((id) => tx.objectStore('contacts').count(id));
      const r = games.getAll();
      r.onsuccess = () => {
        try {
          if (known.some((k) => k.result === 0)) return ctl.done('refused'); // a contact is gone: the record must not come back
          const raw = r.result as { id?: unknown }[];
          const all = validAll(raw);
          const stored = all.find((g) => g.id === next.id) ?? null;
          if (stored === null && raw.some((x) => x?.id === next.id)) return ctl.done('refused'); // a damaged record under this ID stays as it is
          if (stored === null) {
            if (next.status === 'running' && all.some((g) => g.status === 'running')) return ctl.done('refused');
          } else if (!extendsGame(stored, next)) {
            return ctl.done('refused');
          }
          games.put(next);
          if (next.status === 'over') {
            const others = savedOf(all.filter((g) => g.id !== next.id));
            for (const g of others.slice(0, Math.max(0, others.length + 1 - SAVED_MAX_COUNT))) games.delete(g.id);
          }
          ctl.done('stored');
        } catch (e) {
          ctl.fail(e); // the browser's QuotaExceededError of a put reaches the caller as it is
        }
      };
    });
  }
  private deleteOldestSaved(batch: number, floor: number): Promise<number> {
    return deleteOldestSavedIn(this.conn(), true, batch, floor);
  }
  private dropRunning(id: string): Promise<void> {
    return guarded<void>(this.conn(), ['games'], (tx, ctl) => {
      const games = tx.objectStore('games');
      const r = games.get(id);
      r.onsuccess = () => {
        if (validGame(r.result)?.status === 'running') games.delete(id);
        ctl.done(undefined);
      };
    });
  }
  async deleteGame(id: string): Promise<void> {
    await deleteGameIn(this.conn(), true, id);
  }
  async deleteAllGames(): Promise<void> {
    await deleteAllGamesIn(this.conn(), true);
  }
  async sweepGames(now: number, estimate: (() => Promise<{ usage?: number; quota?: number }>) | null): Promise<number> {
    return sweepIn(this.conn(), true, now, estimate);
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
    const now = this.clock.now();
    await guarded<void>(this.conn(), ['meta', 'contacts', 'pairings', 'seen', 'offerCounts', 'games'], (tx, ctl) => {
      tx.objectStore('meta').put({ bytes: serialiseIdentity(identity) }, 'identity');
      for (const s of ['contacts', 'pairings', 'seen', 'offerCounts']) tx.objectStore(s).clear();
      // the games stay, without contact IDs; a running game ends as left (P2 spec, "Transactions"; ADR 0007, row "Reset online identity")
      const cur = tx.objectStore('games').openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return ctl.done(undefined);
        c.update(detach(c.value, now));
        c.continue();
      };
    });
    this.cached = null;
    this.emit('identity', 'contacts', 'pairings');
  }
}
