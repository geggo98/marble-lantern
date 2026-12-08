/**
 * Helpers for the tests of this directory (not production code; no production file imports it).
 * Raw access to the fake IndexedDB, so that tests can plant records and read what is really stored.
 */
import { IDBFactory } from 'fake-indexeddb';
import { b64url } from './records.ts';
import { DB_NAME } from './store.ts';
import type { ContactRecord } from '../contract.ts';
import { testIdentity } from '../crypto/testkit.ts';

/** A fresh, empty IndexedDB in the global scope (every test gets its own). */
export function freshIndexedDb(): void {
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
}

export function rawOpen(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
export async function rawGet<T = unknown>(store: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await rawOpen();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const r = db.transaction(store).objectStore(store).get(key);
      r.onsuccess = () => resolve(r.result as T | undefined);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}
export async function rawAll<T = unknown>(store: string): Promise<T[]> {
  const db = await rawOpen();
  try {
    return await new Promise<T[]>((resolve, reject) => {
      const r = db.transaction(store).objectStore(store).getAll();
      r.onsuccess = () => resolve(r.result as T[]);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}
export async function rawPut(store: string, value: unknown, key?: IDBValidKey): Promise<void> {
  const db = await rawOpen();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export async function rawClear(store: string): Promise<void> {
  const db = await rawOpen();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((d) => d.name ?? '');
}

/** A valid contact record for the deterministic test identity `n`. */
export function contactOf(n: number, name = `Contact ${n}`): ContactRecord {
  const id = testIdentity(n);
  return { id: b64url(id.fp), fp: id.fp, bundle: id.bundle, pairSecret: new Uint8Array(32).fill(n), name, createdAt: 1_000 + n, hidePresence: false, ipChoice: null };
}
