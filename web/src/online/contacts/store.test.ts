/**
 * The contacts store (P2 spec, "Storage"; criteria 1, 3 to 10).
 *
 * Origin of the expected values: ADR 0007 ("Design rules" rule 5, "Controls", "Consent record and versioning"), ADR 0006 ("Signalling blobs":
 * seen-set of 15 minutes, 50 offers a day; "Contact limit"; "Key storage"), the P2 spec ("Validation on load", "Migrations and versions"),
 * the Indexed Database API (an aborted first upgrade leaves no database). The tests read stored values through a raw connection of their own,
 * never through the store under test.
 * Method: `fake-indexeddb` 6.2.8 in Node, a new factory for every test. Two stores in one process share one BroadcastChannel name, as two tabs do.
 * Coverage contribution: every branch of store.ts except the browser-only path of `indexedDB.databases()` being absent (covered by the fallback test).
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONSENT_VERSION, ConsentRequiredError, TEXT_REVISION, isCurrentConsent } from '../consent.ts';
import type { ConsentRecord, OnlineSettings } from '../contract.ts';
import { loadIdentity } from '../crypto/index.ts';
import { testIdentity } from '../crypto/testkit.ts';
import { DB_NAME, StoreUnavailableError, deleteAllOnlineData, openStore, optIn, optOut, probeConsent, type ContactsStore } from './store.ts';
import { b64url } from './records.ts';
import { MIGRATIONS } from './migrations.ts';
import { contactOf, databaseNames, freshIndexedDb, rawAll, rawGet, rawOpen, rawPut } from './testing.ts';

const open: ContactsStore[] = [];
const track = async (p: Promise<ContactsStore>): Promise<ContactsStore> => {
  const s = await p;
  open.push(s);
  return s;
};
beforeEach(() => freshIndexedDb());
afterEach(() => {
  vi.doUnmock('./migrations.ts');
  vi.doUnmock('../crypto/index.ts');
  vi.resetModules();
  while (open.length) open.pop()!.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const tick = () => new Promise((r) => setTimeout(r, 20));
const settingsRaw = () => rawGet<OnlineSettings>('meta', 'settings');
const consentRaw = () => rawGet<ConsentRecord>('meta', 'consent');

describe('criterion 1: nothing before consent', () => {
  it('probeConsent on an empty environment returns null and leaves no database', async () => {
    expect(await probeConsent()).toBeNull();
    expect(await databaseNames()).toEqual([]);
    // a second open sees oldVersion 0: the database really was not created
    const old = await new Promise<number>((resolve) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = (ev) => {
        resolve(ev.oldVersion);
        r.transaction!.abort();
      };
    });
    expect(old).toBe(0);
  });
  it('without indexedDB.databases() the probe still leaves no database (open without a version, abort the first upgrade)', async () => {
    const real = indexedDB.databases;
    // @ts-expect-error simulate a browser without databases()
    indexedDB.databases = undefined;
    expect(await probeConsent()).toBeNull();
    indexedDB.databases = real;
    expect(await databaseNames()).toEqual([]);
  });
  it('openStore before consent rejects with ConsentRequiredError', async () => {
    await expect(openStore()).rejects.toBeInstanceOf(ConsentRequiredError);
    expect(await databaseNames()).toEqual([]);
  });
  it('optOut on an empty environment creates no database', async () => {
    await optOut();
    expect(await databaseNames()).toEqual([]);
  });
  it('writes of an open store reject with ConsentRequiredError after withdrawal; deleteAllOnlineData still works', async () => {
    await optIn('en');
    const store = await track(openStore());
    const c = contactOf(3);
    await rawPut('contacts', c);
    await optOut();
    await expect(store.setSettings({ hideIp: true })).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(store.renameContact(c.id, 'X')).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(store.setContactSettings(c.id, { hidePresence: true })).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(store.deleteContact(c.id, { games: 'keep' })).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(store.setRelayNoticeShown()).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(store.acceptOffer(new Uint8Array(16), c.id, 1, 1)).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(store.deletePairing('x')).rejects.toBeInstanceOf(ConsentRequiredError);
    await expect(store.resetIdentity(testIdentity(9))).rejects.toBeInstanceOf(ConsentRequiredError);
    expect((await settingsRaw())?.hideIp).toBe(false); // nothing was written
    expect((await rawGet<{ name: string }>('contacts', c.id))?.name).toBe(c.name);
    await expect(openStore()).rejects.toBeInstanceOf(ConsentRequiredError);
    expect(await deleteAllOnlineData()).toBe('deleted');
    expect(await databaseNames()).toEqual([]);
  });
});

describe('criterion 3: opt-in', () => {
  it('stores consent, settings and an identity that loadIdentity accepts, in one go, and calls persist once', async () => {
    const persist = vi.fn(async () => true);
    vi.stubGlobal('navigator', { ...globalThis.navigator, storage: { persist } });
    const clock = { now: () => 1_700_000_000_000, setTimer: () => () => {} };
    const out = await optIn('de', clock);
    expect(out).toEqual({ persisted: true });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(await consentRaw()).toEqual({ consentVersion: CONSENT_VERSION, textRevision: TEXT_REVISION, language: 'de', acceptedAt: 1_700_000_000_000, withdrawnAt: null });
    expect(await settingsRaw()).toEqual({ onlineMode: true, hideIp: false, lobbyOnly: false, relayNoticeShown: false });
    const stored = await rawGet<{ bytes: Uint8Array }>('meta', 'identity');
    expect(stored!.bytes.length).toBe(2773); // ADR 0006, "Sizes at a glance"
    expect(() => loadIdentity(stored!.bytes)).not.toThrow();
    vi.unstubAllGlobals();
  });
  it('reports unsupported without a Storage API and false when persist refuses or throws', async () => {
    vi.stubGlobal('navigator', {});
    expect((await optIn('en')).persisted).toBe('unsupported');
    vi.stubGlobal('navigator', { storage: { persist: async () => false } });
    expect((await optIn('en')).persisted).toBe(false);
    vi.stubGlobal('navigator', { storage: { persist: async () => { throw new Error('x'); } } });
    expect((await optIn('en')).persisted).toBe(false);
    vi.unstubAllGlobals();
  });
  it('a second opt-in after withdrawal keeps the identity and clears withdrawnAt', async () => {
    await optIn('en');
    const before = (await rawGet<{ bytes: Uint8Array }>('meta', 'identity'))!.bytes;
    await optOut({ now: () => 5, setTimer: () => () => {} });
    expect((await consentRaw())!.withdrawnAt).toBe(5);
    await optIn('de');
    const after = (await rawGet<{ bytes: Uint8Array }>('meta', 'identity'))!.bytes;
    expect(Array.from(after)).toEqual(Array.from(before));
    expect(loadIdentity(after).fp).toEqual(loadIdentity(before).fp);
    expect((await consentRaw())!.withdrawnAt).toBeNull();
    expect((await consentRaw())!.language).toBe('de');
  });
  it('rejects an unknown language and a database that is too new', async () => {
    await expect(optIn('fr' as 'en')).rejects.toBeInstanceOf(RangeError);
    await rawFutureVersion();
    await expect(optIn('en')).rejects.toBeInstanceOf(StoreUnavailableError);
  });
  it('keeps the other settings of a stored record', async () => {
    await optIn('en');
    await rawPut('meta', { onlineMode: false, hideIp: true, lobbyOnly: true, relayNoticeShown: true }, 'settings');
    await optIn('en');
    expect(await settingsRaw()).toEqual({ onlineMode: true, hideIp: true, lobbyOnly: true, relayNoticeShown: true });
  });
});

async function rawFutureVersion(): Promise<void> {
  // the version after this code's: created with a raw connection, as a newer app would have done
  const v = (await indexedDB.databases()).find((d) => d.name === DB_NAME)?.version ?? 0;
  if (v === 0) {
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        for (const s of ['meta', 'contacts', 'pairings', 'seen', 'offerCounts']) r.result.createObjectStore(s, s === 'meta' ? undefined : { keyPath: s === 'offerCounts' ? 'contactId' : 'id' });
      };
      r.onsuccess = () => { r.result.close(); resolve(); };
      r.onerror = () => reject(r.error);
    });
  }
  const now = (await indexedDB.databases()).find((d) => d.name === DB_NAME)!.version!;
  await new Promise<void>((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, Math.max(now, MIGRATIONS.length) + 1); // one above the code's version
    r.onsuccess = () => { r.result.close(); resolve(); };
    r.onerror = () => reject(r.error);
  });
}

describe('criterion 4: withdrawal', () => {
  it('sets onlineMode false and withdrawnAt, keeps every other record, and the consent is no longer current', async () => {
    await optIn('en');
    const c = contactOf(2);
    await rawPut('contacts', c);
    const identityBefore = await rawGet('meta', 'identity');
    await optOut({ now: () => 777, setTimer: () => () => {} });
    const settings = (await settingsRaw())!;
    const record = (await consentRaw())!;
    expect(settings.onlineMode).toBe(false);
    expect(record.withdrawnAt).toBe(777);
    expect(isCurrentConsent(record, settings)).toBe(false);
    expect(await rawGet('contacts', c.id)).toEqual(c);
    expect(await rawGet('meta', 'identity')).toEqual(identityBefore);
  });
  it('a StoreChange consent reaches a second store instance through the store channel', async () => {
    await optIn('en');
    const a = await track(openStore());
    const b = await track(openStore());
    const seen: string[] = [];
    b.onChange((w) => seen.push(w));
    await optOut();
    await tick();
    expect(seen).toContain('consent');
    void a;
  });
  it('the paused state (consent version one lower, mode on): optOut works and openStore rejects', async () => {
    await optIn('en');
    await rawPut('meta', { ...(await consentRaw())!, consentVersion: CONSENT_VERSION - 1 }, 'consent');
    await expect(openStore()).rejects.toBeInstanceOf(ConsentRequiredError);
    expect((await settingsRaw())!.onlineMode).toBe(true); // see criterion 5: a lower version changes nothing
    await optOut({ now: () => 9, setTimer: () => () => {} });
    expect((await settingsRaw())!.onlineMode).toBe(false);
    expect((await consentRaw())!.withdrawnAt).toBe(9);
    expect((await consentRaw())!.consentVersion).toBe(CONSENT_VERSION - 1);
  });
  it('with onlineMode false it changes no record', async () => {
    await optIn('en');
    await optOut({ now: () => 1, setTimer: () => () => {} });
    const before = [await settingsRaw(), await consentRaw()];
    await optOut({ now: () => 99, setTimer: () => () => {} });
    expect([await settingsRaw(), await consentRaw()]).toEqual(before);
  });
  it('when no consent record exists, the mode is set off and nothing else is invented', async () => {
    await optIn('en');
    const db = await rawOpen();
    await new Promise<void>((res) => { const tx = db.transaction('meta', 'readwrite'); tx.objectStore('meta').delete('consent'); tx.oncomplete = () => res(); });
    db.close();
    await optOut();
    expect(await consentRaw()).toBeUndefined();
    expect((await settingsRaw())!.onlineMode).toBe(false);
  });
});

describe('criterion 5: consent that changed under the store', () => {
  it.each([
    ['a higher consent version', { consentVersion: CONSENT_VERSION + 1 }],
    ['no record', null],
  ])('%s: openStore sets onlineMode false and rejects', async (_l, change) => {
    await optIn('en');
    if (change === null) {
      const db = await rawOpen();
      await new Promise<void>((res) => { const tx = db.transaction('meta', 'readwrite'); tx.objectStore('meta').delete('consent'); tx.oncomplete = () => res(); });
      db.close();
    } else await rawPut('meta', { ...(await consentRaw())!, ...change }, 'consent');
    await expect(openStore()).rejects.toBeInstanceOf(ConsentRequiredError);
    expect((await settingsRaw())!.onlineMode).toBe(false);
  });
  it('a lower consent version: nothing is changed', async () => {
    await optIn('en');
    await rawPut('meta', { ...(await consentRaw())!, consentVersion: CONSENT_VERSION - 1 }, 'consent');
    const before = [await settingsRaw(), await consentRaw()];
    await expect(openStore()).rejects.toBeInstanceOf(ConsentRequiredError);
    expect([await settingsRaw(), await consentRaw()]).toEqual(before);
  });
});

describe('criterion 6: delete all online data', () => {
  // G-4; expected value: contacts spec "Store API" (optIn is the only function that creates the database) and "Before consent", ADR 0007 R17; contribution: the create-guard branch of open() in openStore.
  it('a deletion that lands between the consent check and the versioned open leaves no database and openStore rejects', async () => {
    await optIn('en');
    const realOpen = indexedDB.open.bind(indexedDB);
    // the versioned open of openStore is the one with a version argument; the deletion is queued before it, as another tab would
    vi.spyOn(indexedDB, 'open').mockImplementation(((name: string, version?: number) => {
      if (version === undefined) return realOpen(name);
      indexedDB.deleteDatabase(name);
      return realOpen(name, version);
    }) as typeof indexedDB.open);
    await expect(openStore()).rejects.toBeInstanceOf(ConsentRequiredError);
    vi.restoreAllMocks();
    expect(await databaseNames()).toEqual([]);
    expect(await probeConsent()).toBeNull();
  });
  it('removes the database, tells a second store, and sends nothing to a mailbox', async () => {
    await optIn('en');
    const a = await track(openStore());
    const b = await track(openStore());
    const seen: string[] = [];
    b.onChange((w) => seen.push(w));
    const own: string[] = [];
    a.onChange((w) => own.push(w));
    expect(await deleteAllOnlineData()).toBe('deleted');
    await tick();
    expect(await databaseNames()).toEqual([]);
    expect(seen).toContain('deleted');
    expect(own).toContain('deleted');
    await expect(b.settings()).rejects.toBeInstanceOf(StoreUnavailableError); // its connection is closed
  });
  it('with a connection that ignores versionchange: blocked after 5,000 ms, deleted when that connection closes', async () => {
    await optIn('en');
    const stubborn = await rawOpen(); // ignores versionchange
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = deleteAllOnlineData();
    await vi.advanceTimersByTimeAsync(4_999);
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBe('blocked');
    expect(await databaseNames()).toContain(DB_NAME); // still there while the other connection is open
    stubborn.close();
    vi.useRealTimers();
    await vi.waitFor(async () => expect(await databaseNames()).toEqual([]));
  });
});

describe('opt-in races and deletion without a broadcast channel', () => {
  it('two opt-ins in a race keep the identity that was stored first (another tab may store one while this one generates)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    vi.resetModules();
    vi.doMock('../crypto/index.ts', async (orig) => {
      const real = await orig<typeof import('../crypto/index.ts')>();
      return {
        ...real,
        generateIdentity: async () => {
          calls++;
          if (calls === 1) await gate; // the first opt-in waits inside key generation
          return real.generateIdentity();
        },
      };
    });
    const fresh = await import('./store.ts');
    const first = fresh.optIn('en');
    for (let k = 0; k < 20 && calls === 0; k++) await new Promise((r) => setTimeout(r, 10));
    await fresh.optIn('en'); // the second opt-in stores its identity meanwhile
    const stored = Array.from((await rawGet<{ bytes: Uint8Array }>('meta', 'identity'))!.bytes);
    release();
    await first;
    expect(calls).toBe(2);
    expect(Array.from((await rawGet<{ bytes: Uint8Array }>('meta', 'identity'))!.bytes)).toEqual(stored);
  });
  it('deleteAllOnlineData closes the stores of this tab even where BroadcastChannel does not exist', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    await optIn('en');
    const s = await track(openStore());
    const seen: string[] = [];
    s.onChange((w) => seen.push(w));
    expect(await deleteAllOnlineData()).toBe('deleted');
    expect(seen).toEqual(['deleted']);
    await expect(s.settings()).rejects.toBeInstanceOf(StoreUnavailableError);
    vi.unstubAllGlobals();
  });
});

describe('criterion 8: acceptOffer', () => {
  const sid = (n: number) => new Uint8Array(16).fill(n);
  async function store() {
    await optIn('en');
    return track(openStore());
  }
  it('a new session ID is accepted; the same ID within 900,000 ms is a replay; at 900,001 ms it is accepted again', async () => {
    const s = await store();
    expect(await s.acceptOffer(sid(1), 'c', 10, 1_000_000)).toBe('accepted');
    expect(await s.acceptOffer(sid(1), 'c', 10, 1_000_000 + 900_000)).toBe('replay');
    expect(await s.acceptOffer(sid(1), 'c', 10, 1_000_000 + 900_001)).toBe('accepted');
  });
  it('the 50th offer of a contact on one UTC day is accepted, the 51st is a limit, the first of the next day is accepted', async () => {
    const s = await store();
    for (let k = 1; k <= 50; k++) expect(await s.acceptOffer(sid(k), 'c', 7, 5_000 + k)).toBe('accepted');
    expect(await s.acceptOffer(sid(51), 'c', 7, 5_100)).toBe('limit');
    expect(await s.acceptOffer(sid(52), 'other', 7, 5_100)).toBe('accepted'); // another contact has its own count
    expect(await s.acceptOffer(sid(53), 'c', 8, 5_100)).toBe('accepted');
  });
  it('replay and limit leave the seen-set and the counters unchanged', async () => {
    const s = await store();
    for (let k = 1; k <= 50; k++) await s.acceptOffer(sid(k), 'c', 7, 5_000);
    const seenBefore = await rawAll('seen');
    const countsBefore = await rawAll('offerCounts');
    expect(await s.acceptOffer(sid(1), 'c', 7, 5_001)).toBe('replay');
    expect(await s.acceptOffer(sid(99), 'c', 7, 5_001)).toBe('limit');
    expect(await rawAll('seen')).toEqual(seenBefore);
    expect(await rawAll('offerCounts')).toEqual(countsBefore);
    expect(countsBefore).toEqual([{ contactId: 'c', day: 7, count: 50 }]);
  });
  it('drops entries older than 15 minutes in the same transaction and stores the session ID in base64url', async () => {
    const s = await store();
    await s.acceptOffer(sid(1), 'c', 1, 1_000);
    await s.acceptOffer(sid(2), 'c', 1, 1_000 + 900_001);
    const rows = await rawAll<{ id: string; acceptedAt: number }>('seen');
    expect(rows).toEqual([{ id: b64url(sid(2)), acceptedAt: 1_000 + 900_001 }]);
    expect(rows[0]!.id.length).toBe(22);
  });
  it('an offer counts on the day the caller names, with its counter reset on a new day', async () => {
    const s = await store();
    await s.acceptOffer(sid(1), 'c', 1, 10);
    await s.acceptOffer(sid(2), 'c', 2, 20);
    expect(await rawAll('offerCounts')).toEqual([{ contactId: 'c', day: 2, count: 1 }]);
  });
});

describe('criterion 9: migrations and versions', () => {
  it('a database of version 1 with one record in each store opens unchanged', async () => {
    await optIn('en');
    const c = contactOf(4);
    await rawPut('contacts', c);
    await rawPut('seen', { id: 'abc', acceptedAt: Date.now() });
    await rawPut('offerCounts', { contactId: c.id, day: 1, count: 2 });
    const s = await track(openStore());
    expect((await s.health()).state).toBe('ok');
    expect(await rawGet('contacts', c.id)).toEqual(c);
    expect(await rawGet('seen', 'abc')).toBeDefined();
    expect(await rawGet('offerCounts', c.id)).toEqual({ contactId: c.id, day: 1, count: 2 });
  });
  it('a database of version 2 gives too-new and keeps every record; online mode does not start', async () => {
    await optIn('en');
    const c = contactOf(4);
    await rawPut('contacts', c);
    await rawFutureVersion();
    const s = await track(openStore());
    expect(await s.health()).toEqual({ state: 'too-new', skippedContacts: 0 });
    await expect(s.contacts()).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(s.setSettings({ hideIp: true })).rejects.toBeInstanceOf(StoreUnavailableError);
    expect(await rawGet('contacts', c.id)).toEqual(c);
    expect(await deleteAllOnlineData()).toBe('deleted'); // stays available
  });
  it('a connection that receives versionchange closes, and its listeners hear "deleted"', async () => {
    await optIn('en');
    const s = await track(openStore());
    const seen: string[] = [];
    s.onChange((w) => seen.push(w));
    await rawFutureVersion(); // an upgrade from another tab
    await tick();
    expect(seen).toEqual(['deleted']);
    await expect(s.settings()).rejects.toBeInstanceOf(StoreUnavailableError);
  });
  it('a blocked upgrade is reported after 5,000 ms and the open goes on waiting', async () => {
    await optIn('en');
    const blocker = await rawOpen(); // old version, ignores versionchange
    const { MIGRATIONS } = await import('./migrations.ts');
    vi.resetModules();
    vi.doMock('./migrations.ts', () => ({ MIGRATIONS: [...MIGRATIONS, (db: IDBDatabase) => { db.createObjectStore('extra', { keyPath: 'id' }); }] }));
    const fresh = await import('./store.ts');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onBlocked = vi.fn();
    const opening = fresh.openStore(undefined, { onBlocked });
    for (let k = 0; k < 30; k++) await new Promise((r) => setImmediate(r)); // real ticks: the fake factory reports "blocked" from its own task queue
    await vi.advanceTimersByTimeAsync(4_999);
    expect(onBlocked).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onBlocked).toHaveBeenCalledTimes(1);
    blocker.close();
    vi.useRealTimers();
    const store = await opening;
    open.push(store);
    expect(((await rawOpen()).objectStoreNames.contains('extra'))).toBe(true);
    vi.doUnmock('./migrations.ts');
    vi.resetModules();
  });
  it('a further migration step keeps every record of the earlier versions', async () => {
    await optIn('en');
    const c = contactOf(4);
    await rawPut('contacts', c);
    const { MIGRATIONS } = await import('./migrations.ts');
    vi.resetModules();
    vi.doMock('./migrations.ts', () => ({ MIGRATIONS: [...MIGRATIONS, (db: IDBDatabase) => { db.createObjectStore('extra', { keyPath: 'id' }); }] }));
    const fresh = await import('./store.ts');
    const s = await fresh.openStore();
    open.push(s);
    expect((await s.health()).state).toBe('ok');
    expect(await rawGet('contacts', c.id)).toEqual(c);
    const db = await rawOpen();
    expect(db.version).toBe(4); // the code's three steps and this test's fourth
    db.close();
    vi.doUnmock('./migrations.ts');
    vi.resetModules();
  });
});

describe('criterion 10: validation on load', () => {
  it('a damaged identity gives identity-damaged', async () => {
    await optIn('en');
    const s = await track(openStore());
    const stored = (await rawGet<{ bytes: Uint8Array }>('meta', 'identity'))!.bytes.slice();
    stored[5] = stored[5]! ^ 1; // inside sk: the public key derived from sk no longer equals the stored bundle
    await rawPut('meta', { bytes: stored }, 'identity');
    expect((await s.health()).state).toBe('identity-damaged');
    await expect(s.identity()).rejects.toThrow('online crypto failure');
  });
  it('contact records with a wrong id, a mismatching bundle, a 31-byte secret, an empty name or wrong setting types are skipped and counted', async () => {
    await optIn('en');
    const good = contactOf(2);
    const other = contactOf(5);
    await rawPut('contacts', good);
    await rawPut('contacts', { ...other, id: 'x'.repeat(43) });
    await rawPut('contacts', { ...contactOf(6), bundle: contactOf(7).bundle });
    await rawPut('contacts', { ...contactOf(8), pairSecret: new Uint8Array(31) });
    await rawPut('contacts', { ...contactOf(9), name: '' });
    await rawPut('contacts', { ...contactOf(10), hidePresence: 'no' });
    await rawPut('contacts', { ...contactOf(11), ipChoice: 'maybe' });
    await rawPut('contacts', { id: 'z', junk: true });
    const s = await track(openStore());
    expect((await s.contacts()).map((c) => c.id)).toEqual([good.id]);
    expect(await s.health()).toEqual({ state: 'ok', skippedContacts: 7 });
  });
  it('a pairing record with a damaged state is reported with record null', async () => {
    await optIn('en');
    await rawPut('pairings', { id: 'abc', kind: 'comparing', comparison: { role: 'inviter' }, replaceAgreed: false });
    const s = await track(openStore());
    const all = await s.pairings();
    expect(all.map((p) => [p.id, p.record])).toEqual([['abc', null]]);
  });
});

describe('settings and contact controls', () => {
  it('setSettings, renameContact, setContactSettings and deleteContact write and notify', async () => {
    await optIn('en');
    const c = contactOf(2);
    await rawPut('contacts', c);
    await rawPut('offerCounts', { contactId: c.id, day: 1, count: 3 });
    const s = await track(openStore());
    const seen: string[] = [];
    s.onChange((w) => seen.push(w));
    await s.setSettings({ hideIp: true, lobbyOnly: true });
    expect(await s.settings()).toMatchObject({ onlineMode: true, hideIp: true, lobbyOnly: true });
    await s.renameContact(c.id, 'Anna');
    await s.setContactSettings(c.id, { hidePresence: true, ipChoice: 'hidden' });
    expect((await s.contacts())[0]).toMatchObject({ name: 'Anna', hidePresence: true, ipChoice: 'hidden' });
    await s.setContactSettings(c.id, { ipChoice: null });
    expect((await s.contacts())[0]).toMatchObject({ hidePresence: true, ipChoice: null });
    await s.setRelayNoticeShown();
    expect((await s.settings()).relayNoticeShown).toBe(true);
    await s.deleteContact(c.id, { games: 'keep' });
    expect(await s.contacts()).toEqual([]);
    expect(await rawAll('offerCounts')).toEqual([]);
    expect(seen).toEqual(expect.arrayContaining(['settings', 'contacts']));
  });
  it('renaming to an empty name or an unknown contact rejects', async () => {
    await optIn('en');
    const s = await track(openStore());
    await expect(s.renameContact('nobody', 'x')).rejects.toBeInstanceOf(RangeError);
    await expect(s.renameContact('nobody', '')).rejects.toBeInstanceOf(RangeError);
  });
  it('a quota error aborts the transaction and reaches the caller; nothing is half written', async () => {
    await optIn('en');
    const s = await track(openStore());
    const real = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<typeof real>) {
      if (this.name === 'meta') throw new DOMException('full', 'QuotaExceededError');
      return real.apply(this, args);
    });
    await expect(s.setSettings({ hideIp: true })).rejects.toMatchObject({ name: 'QuotaExceededError' }); // the caller sees the error, not a bare AbortError
    vi.restoreAllMocks();
    expect((await settingsRaw())!.hideIp).toBe(false);
  });
});

describe('the identity', () => {
  it('identity() returns what loadIdentity makes of the stored bytes, and caches it', async () => {
    await optIn('en');
    const s = await track(openStore());
    const a = await s.identity();
    expect(await s.identity()).toBe(a);
    expect(a.fp.length).toBe(32);
  });
  it('rejects when no identity is stored', async () => {
    await optIn('en');
    const s = await track(openStore());
    const db = await rawOpen();
    await new Promise<void>((res) => { const tx = db.transaction('meta', 'readwrite'); tx.objectStore('meta').delete('identity'); tx.oncomplete = () => res(); });
    db.close();
    await expect(s.identity()).rejects.toBeInstanceOf(RangeError);
  });
});
