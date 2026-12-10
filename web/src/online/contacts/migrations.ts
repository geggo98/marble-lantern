/**
 * Migration steps of the contacts database (P2 spec, "Migrations and versions").
 *
 * Origin: the P2 spec: the database version is the number of steps; a released step never changes and a later version appends one.
 * P5 appended its object store for online games as step 2.
 * Rationale: a step uses synchronous IndexedDB calls inside the upgrade transaction and no WebCrypto function, because the upgrade
 * transaction ends when a request is not pending.
 * Limits: no data migration exists; version 1 creates the five stores, version 2 the store `games`.
 */
export type MigrationStep = (db: IDBDatabase, tx: IDBTransaction) => void;

export const MIGRATIONS: readonly MigrationStep[] = [
  // version 1
  (db) => {
    db.createObjectStore('meta');
    db.createObjectStore('contacts', { keyPath: 'id' });
    db.createObjectStore('pairings', { keyPath: 'id' });
    db.createObjectStore('seen', { keyPath: 'id' }).createIndex('byTime', 'acceptedAt');
    db.createObjectStore('offerCounts', { keyPath: 'contactId' });
  },
  // version 2 (P5 spec, "Storage"): the online games; changes no record of step 1
  (db) => {
    db.createObjectStore('games', { keyPath: 'id' }).createIndex('byContact', 'contactId');
  },
];
