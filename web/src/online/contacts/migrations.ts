/**
 * Migration steps of the contacts database (P2 spec, "Migrations and versions").
 *
 * Origin: the P2 spec: the database version is the number of steps; a released step never changes and a later version appends one.
 * P5 appended its object store for online games as step 2; the games of three people replace its index in step 3.
 * Rationale: a step uses synchronous IndexedDB calls inside the upgrade transaction and no WebCrypto function, because the upgrade
 * transaction ends when a request is not pending.
 * Limits: no data migration exists; version 1 creates the five stores, version 2 the store `games`, version 3 swaps its index.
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
  // version 3 (spec docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Storage for three players"): a game names up to two contacts, so the single-key
  // index goes and a multi-entry index on `contactIds` takes its place; no record is read, changed or deleted (a record of the old layout is skipped as invalid)
  (_db, tx) => {
    const games = tx.objectStore('games');
    games.deleteIndex('byContact');
    games.createIndex('byContacts', 'contactIds', { multiEntry: true });
  },
];
