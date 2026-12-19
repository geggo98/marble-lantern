# Spec: online contacts, invites and pairing (`web/src/online/contacts/`, phase P2)

**TL;DR:** `web/src/online/contacts/` keeps the online mode's data on the device and runs the pairing flow, without any network code. One IndexedDB database, `marble-lantern-online`, holds the identity in the crypto module's stored format, the contacts, the open invites and pending pairings with their stored mailbox blobs, the seen-set, the versioned consent record and the online settings. Nothing is stored before consent. The module builds and parses the invite link `<app URL>join/#i=v1.<payload>` through the crypto module. It provides the join page, which removes the fragment before any other script runs. It encodes the QR code with a small hand-written encoder that a reference library checks in the tests. Its share and copy helpers act only on a user's tap. The pairing flow is a pure state machine over the crypto module's pairing functions. Its runner stores every blob before it is sent, works under a Web Lock per pairing, and talks to the mailbox only through the `MailboxPort` that the transport (P4) provides and the user interface (P6) passes in. A pending pairing survives a closed page and becomes a contact only after both code checks and both SAS confirmations. The crypto module gains three restore functions that validate stored pairing state. The interface to P4 and the order of the work are in the [P4 spec](2026-12-08-online-transport.spec.md), sections "Interface contract between P2 and P4" and "Work order of P2 and P4".

## Status

Status on 2026-12-08, after commit `8743127`: `web/src/online/contacts/` holds the store, invites, the join page, the QR encoder, sharing, the pairing machine and its runner, with their tests; the crypto module exports the three restore functions of [Restoring stored pairing state](#restoring-stored-pairing-state); `web/src/online/contract.ts` and `web/src/online/consent.ts` exist. Owner decision D8 of 2026-12-08 (P4 spec, "Terms") adds criterion 39; the code of `8743127` was built before it, and criterion 39 has no test yet. Owner decision R16 of 2026-12-18 (the inviter refuses an invite older than 24 hours) changed the row "the invite is older than 24 hours" of [Transitions](#transitions), [Abort](#abort), the type of `text` and criterion 25; commit `a43920f` built it.

## Terms

- **ADR 0006, ADR 0007, P1 spec, P3 spec, P4 spec:** [ADR 0006](../adr/0006-online-crypto-suite-and-threat-model.md), [ADR 0007](../adr/0007-online-consent-and-privacy-notice.md), the [crypto module spec](2026-12-06-online-crypto.spec.md), the [signalling Worker spec](2026-12-06-signal-worker.spec.md) and the [transport spec](2026-12-08-online-transport.spec.md). This spec uses the terms of ADR 0006, section "Terms", without repeating them: A, B, invite, invite secret, mailbox, slot, capability, pairing name, pending pairing, SAS, SAS screen, SAS confirmation, activation, pairing deadline, seen-set, installation secret. "P1 n" names criterion n of the P1 spec; the same holds for P3 and P4.
- **Abbreviations:** architecture decision record (ADR); Quick Response code (QR); short authentication string (SAS); Internet Protocol (IP); Session Description Protocol (SDP); Coordinated Universal Time (UTC); Content Security Policy (CSP); Scalable Vector Graphics (SVG); International Organization for Standardization (ISO); International Electrotechnical Commission (IEC); World Wide Web Consortium (W3C); Web Hypertext Application Technology Working Group (WHATWG); Open Source Vulnerabilities database (OSV); 1,000 bytes (KB). C1 to C11 name the SAS screen texts of ADR 0006, "What the SAS screen says"; IDs that start with W- and the rows S1 to S12 name texts and rows of ADR 0007.
- **Shared contract:** the section [Interface contract between P2 and P4](2026-12-08-online-transport.spec.md#interface-contract-between-p2-and-p4) of the P4 spec, with its types (`StorePort`, `MailboxPort`, `ConsentRecord`, `OnlineSettings`, `ContactRecord`, `Clock`) and its rules K1 to K8.
- **Store:** the IndexedDB database of this spec and the module `contacts/store.ts` that opens it.
- **Pairing record:** the stored state of one open invite or one pending pairing, keyed by its mailbox ID ([Records](#records)).
- **Pairing machine:** the pure transition function of [Pairing](#pairing). **Runner:** the code that executes the machine's commands against the store, the crypto module, the `MailboxPort` and the clock.
- **Watch:** a handle that P6 holds while the invite screen or the SAS screen of one pairing is visible.
- **Online settings:** the controls of ADR 0007, "Controls", that the store keeps: the online mode switch, "Hide my IP address" globally and per contact, "Show me online only in the lobby" and "Hide my presence from this contact". The task of wave 2 calls the presence controls "invisible mode"; this spec uses ADR 0007's names. The stored online mode switch (`onlineMode`) records that the user consented and has not withdrawn. It never starts a connection: every page load and every tab starts offline, and only the user's click takes a tab online (owner decision D8; P4 spec, "Activation per page load and per tab").
- **Fake, seen red, proposal, measurement build:** as the P4 spec, "Terms", defines them.
- **Oracle:** a source of expected values outside the code under test (skill `testing`).

## Intent

The online mode has no accounts and no server-side state that names a person, so the device is the only place where identities, contacts and half-finished pairings live. They must outlive a closed page, a reload and a second tab, because a pairing by link can take hours: the people must arrange a call to compare codes (ADR 0006, "Deadline and lifetimes"). They must also be gone completely when the player asks, and must not appear at all before the player consents (ADR 0007). The pairing flow decides whether a stranger becomes a contact; every step of ADR 0006 must therefore hold even when a page closes between two steps or two tabs act at once. Keeping this module free of network code lets every rule be tested without a server.

## Goals

1. An IndexedDB store with a fixed schema, versioned migrations and named transactions for every write that ADR 0006 or ADR 0007 ties together.
2. Nothing stored before consent; opt-in, withdrawal, "Delete all online data" and "Reset online identity" as ADR 0007, "Controls", defines them.
3. The request for persistent storage at opt-in and a storage-risk signal for an iOS Safari tab.
4. The invite link: build, share text, paste field and the `join/` page.
5. A QR code for links up to 300 bytes, without a runtime dependency.
6. Share and copy helpers that act only on a user's tap.
7. The pairing flow of ADR 0006, steps 1 to 8, as a pure state machine with an injected `MailboxPort`.
8. Pending pairings that survive a closed page, validated on every load by restore functions of the crypto module.
9. Activation of a contact only after both confirmations, with the replacement of an existing contact only on the user's consent.
10. The `StorePort` of the shared contract for P4.

## Non-goals

- Network code: WebSocket, `RTCPeerConnection`, `fetch`, timers of the signalling connection, the mailbox wire format. That is P4 (rule K1 of the shared contract).
- The game protocol, challenges, online games and their storage format. That is P5. P5 keeps its online games in this database, in an object store that P5 adds with a migration, so that "Delete all online data" deletes them ([Opt-in, withdrawal, delete and reset](#opt-in-withdrawal-delete-and-reset)).
- User interface and texts: the consent screen, the SAS screen, the invite screen, the paste field's markup, the rendering of the QR code, every German and English text. That is P6. This module returns states and outcomes; it names the ADR text that fits each outcome.
- The three-player mode, players who are not contacts, and `pskMode 0x02`.
- Export, backup, several devices per identity, revocation and a passphrase (ADR 0006, D8).
- Cryptography beyond the three restore functions: every key, blob and code comes from the crypto module's package API.

## Constraints

| Rule | Source |
|---|---|
| No network code in `web/src/online/contacts/` and no import of `web/src/online/transport/` | shared contract, rule K1; P4 criterion 3 |
| Nothing written to IndexedDB, `localStorage` or `sessionStorage` for the online mode before the user taps "Turn on online mode" | ADR 0007, "Design rules", rule 5 ("Before consent the app stores nothing for the online mode", R17) |
| B never writes a parsed invite to IndexedDB, `localStorage`, `sessionStorage` or a URL | ADR 0006, D9 and "Invite link" |
| No stored setting, record field or flag turns the online mode on or records that a tab was online; the store holds no "remember my choice" for going online, and no code of this module calls `openOnline()` or imports `web/src/online/gate.ts` | owner decision D8 of 2026-12-08 (P4 spec, "Terms"); ADR 0007, "What the app never does", item 13 |
| Every random value comes from the crypto module's production wrappers; this module draws none | ADR 0006, "Randomness" (D14) |
| Each step from step 2 to step 8 that stores or changes a pairing record holds the Web Lock `marble-lantern-pairing-<mailboxId>` | ADR 0006, "Stored state across tabs" |
| Every blob is stored before its first send, in the transaction of the state it belongs to | ADR 0006, "Writes and retries" |
| No `console` call and no log of any kind | P4 spec, "Logging" |
| No runtime dependency; dev dependencies only under `docs/supply-chain.md` | `docs/supply-chain.md`; ADR 0006, "Actors and trust assumptions" (the npm supply chain is part of the trusted code path) |
| Tests follow the skill `testing` | the owner's standing rule |

## Module layout

| File | Role |
|---|---|
| `contacts/store.ts` | opens the database, migrations, the consent probe, every transaction of [Storage](#storage), `StorePort` |
| `contacts/records.ts` | the record types and their validation on load |
| `contacts/invite.ts` | app URL, invite link, share text, paste field, `takeJoinInvite` |
| `contacts/qr.ts` | the QR encoder |
| `contacts/share.ts` | share and copy helpers |
| `contacts/pairing-machine.ts` | the pure transition function |
| `contacts/pairing-runner.ts` | the runner and the pairing API for P6 |
| `contacts/storage-risk.ts` | persistence request and storage-risk signal |
| `web/join/index.html`, `web/src/join-main.ts` | the join page and its entry module |
| `web/src/online/crypto/pairing.ts` | gains `restoreInviterState`, `restorePendingPairing`, `restoreComparison` |

Names inside `contacts/` may change; the roles and the public functions of this spec may not.

## Storage

### Database and object stores

The database is `marble-lantern-online`. Version 1 has the five object stores of this spec. Version 2 adds the object store `games` of the [P5 spec](2026-12-10-online-game.spec.md), "Storage", through migration step 2.

| Object store | Key | Value | Written by |
|---|---|---|---|
| `meta` | the strings `identity`, `consent`, `settings` | `identity`: `{ bytes }`, the 2,773 bytes of `serialiseIdentity` (P1 spec, "Stored identity"); `consent`: `ConsentRecord`; `settings`: `OnlineSettings` | opt-in, withdrawal, reset, settings changes |
| `contacts` | `id` = base64url(fp), 43 characters | `ContactRecord` of the shared contract | activation; rename, delete and per-contact settings |
| `pairings` | `id` = base64url(mailboxId), 43 characters | `PairingRecord` ([Records](#records)) | the runner |
| `seen` | `id` = base64url(sessionId), 22 characters; index `byTime` on `acceptedAt` | `{ id, acceptedAt }` | `acceptOffer` |
| `offerCounts` | `contactId` | `{ contactId, day, count }` | `acceptOffer`; contact deletion |
| `games` (version 2) | `id` = base64url(gameId), 22 characters; index `byContact` on `contactId` | `OnlineGameRecord` of the P5 spec: the whole move history of one online game, its variant, its seats, its end, the contact ID while the contact exists, and the contact's name as `label` | P5's runner; contact deletion; reset of the identity |

The store holds no invite secret of B, no typed SAS entry, no `sasExpected` outside the crypto module's comparison object, no IP address, no SDP and no token.

### Records

```ts
type PairingRecord =
  | { id: string; kind: 'invite';    invite: InviterState }       // A, from step 1 until step 3
  | { id: string; kind: 'answered';  pending: PendingPairing }    // B, from step 2 until step 4
  | { id: string; kind: 'comparing'; comparison: SasComparison;   // A from step 3, B from step 4
      replaceAgreed: boolean };                                   // the user agreed to replace an existing contact
```

`InviterState`, `PendingPairing` and `SasComparison` are the plain-data states of the P1 spec, "Pairing", stored as they are, by structured clone. Of the three, only `InviterState` holds an invite secret: A stores it in step 1, and step 3 deletes it (ADR 0006, steps 1 and 3). `PendingPairing` and `SasComparison` hold no invite secret, so B's comparison survives a closed page without one (ADR 0006, "Invite link").

### Transactions

| Operation | Stores | Atomic content |
|---|---|---|
| Opt-in | `meta` | the consent record, `settings.onlineMode = true`, and the identity if none exists |
| Withdrawal | `meta` | `settings.onlineMode = false` and `consent.withdrawnAt = now` |
| Step 1 (A) | `pairings` | put the `invite` record with the offer blob |
| Step 2 (B) | `pairings` | put the `answered` record with the answer blob, only if no record has this `id` |
| Step 3 (A) | `pairings` | replace the `invite` record by the `comparing` record with the confirmation blob; this deletes `inviteSecret`, `inviteKemSeed` and `nA` with it |
| Step 4 (B) | `pairings` | replace the `answered` record by the `comparing` record |
| Steps 5 to 7 | `pairings` | put the updated `comparing` record, after the forward check of [Forward-only rule](#forward-only-rule) |
| Activation (A step 7, B step 8) | `contacts`, `pairings` | put the contact (replacing one with the same `id` only if `replaceAgreed`), delete the pairing record |
| Abort | `pairings` | delete the record |
| `acceptOffer` | `seen`, `offerCounts` | the steps of shared contract rule K5 |
| Contact deletion | `contacts`, `offerCounts`, `games` | delete both entries of the contact. For the contact's game records (index `byContact`), the caller's choice decides: `games: 'delete'` deletes them; `games: 'keep'` sets their `contactId` to `null` and keeps everything else, the `label` included. P5 has ended a running game with the contact before ([P5 spec](2026-12-10-online-game.spec.md), "Storage") |
| Reset of the identity | `meta` (key `identity` only), `contacts`, `pairings`, `seen`, `offerCounts`, `games` | replace the identity; clear `contacts`, `pairings`, `seen`, `offerCounts`; in every game record set `contactId` to `null`, and set a record with the status `running` to `over` with the reason `left`; delete no game record |

A step that calls WebCrypto computes first and opens its transaction afterwards, because an IndexedDB transaction ends when it has no pending request (ADR 0006, "Stored state across tabs", which keeps the steps consistent with the Web Lock instead). After each committed transaction, the store notifies its own listeners and broadcasts the `StoreChange` on the BroadcastChannel `marble-lantern-online-store` (shared contract, rule K8).

### Migrations and versions

- The store opens the database with the version of the code. In `upgradeneeded` it runs the migration steps from `oldVersion + 1` to the new version in order. Step 1 creates the five stores and the index. Step 2, defined by the P5 spec, creates the store `games` with its index `byContact` and changes no record of step 1. A released step never changes; a later version appends a step.
- A migration step uses only synchronous IndexedDB calls inside the upgrade transaction; it calls no WebCrypto function.
- If the stored version is higher than the code's (an older app after a newer one), the open fails with `VersionError`. The store reports `too-new`, deletes nothing, and the online mode does not start; "Delete all online data" stays available.
- Every open connection closes itself on `versionchange`, so that another tab can upgrade or delete the database. An open that stays `blocked` for 5,000 ms *(proposal)* is reported as `blocked` to P6, and the open goes on waiting.

### Validation on load

- The identity is loaded with `loadIdentity` (P1 spec). If it throws, the store reports `identity-damaged`; the online mode does not start, and "Reset online identity" is the remedy (ADR 0006, "Key storage").
- A contact record is valid only if `id` equals base64url of `fp`, `pinBundle(bundle, fp)` succeeds, `pairSecret` has 32 bytes, `name` is a non-empty string and the two per-contact settings have their types. The store skips an invalid record, so it is never used for presence or a session, and reports how many it skipped.
- A pairing record is valid only if its state passes the restore function of its kind ([Restoring stored pairing state](#restoring-stored-pairing-state)) and its `id` equals base64url of the state's `mailboxId`. The runner ends a pairing whose record fails, as an abort with the text "pairing failed" (C11). On A's side it sends the delete only if it can read a 32-byte `capA` from the record.

Origin: ADR 0006, "Key storage" (D8), "Writes and retries", "Stored state across tabs" and steps 1 to 8; ADR 0007, "Data inventory", row D14 (what the device stores), and "Consent record and versioning"; the P1 spec, "Stored identity" and "Pairing" (plain-data states). The database name, the store names, the keys and the validation rules are this spec.
Rationale: every pair of writes that ADR 0006 ties together sits in one transaction, so no reload can leave a blob without its state or a contact next to its pending pairing. Validation on load turns a damaged or foreign record into a clean abort instead of a comparison that never ends: a stored comparison without a numeric `wrongEntries` would never reach three wrong entries in `confirmSas`, whose check is `c.wrongEntries + 1` followed by `=== 3` (`web/src/online/crypto/pairing.ts`, read on 2026-12-08).
Limits: IndexedDB protects nothing against code of the same origin or a copied profile (ADR 0006, residual risk 3). Validation catches damage, not a deliberate forgery by a script of the origin, which ADR 0006 trusts.

### Before consent

- `probeConsent()` reads the consent record and the settings without creating the database. If the database does not exist, it returns `null` and leaves no database behind. One way is `indexedDB.databases()` where the browser has it. Another is `open` without a version that aborts the upgrade transaction when `upgradeneeded` reports `oldVersion` 0 (W3C Indexed Database API, <https://w3c.github.io/IndexedDB/>). That an aborted first upgrade leaves no database is general knowledge, not re-read for this spec; criterion 2 checks it in real browsers.
- Before the consent is current, `openStore()` rejects with `ConsentRequiredError` (defined in `web/src/online/consent.ts`, P4 spec, "Files"), and an open store rejects every write with it once the consent ends. Only the three standalone functions `optIn`, `optOut` and `deleteAllOnlineData` write without current consent. `optOut` writes only the off state of the [withdrawal](#opt-in-withdrawal-delete-and-reset). It creates no database and changes nothing while the online mode is already off. So no control can store an online setting before consent, and after withdrawal the only change to the kept data is deleting them (ADR 0007, "Controls", paragraph after the table).
- When the settings say `onlineMode: true` and the record is missing or holds a higher consent version than `CONSENT_VERSION`, the store sets `onlineMode` to `false` in one transaction and reports `not-current` (ADR 0007, "Consent record and versioning").

### Opt-in, withdrawal, delete and reset

| Action (ADR 0007, "Controls") | Order of effects | Kept | Network |
|---|---|---|---|
| Opt-in ("Turn on online mode", or "Keep online mode on" in W-CHANGE) | 1. `generateIdentity()` if no identity is stored. 2. One transaction: the consent record with `CONSENT_VERSION`, `TEXT_REVISION`, the language, `acceptedAt = now`, `withdrawnAt = null`; `onlineMode = true`; the identity. 3. `navigator.storage.persist()`, once ([Persistence](#persistence-request-and-storage-risk)) | everything | none from this module |
| Go online, Go offline (ADR 0007, rows S13 and S14) | P6 calls `openOnline()` or `leaveOnline()` of P4 (P4 spec, "Activation per page load and per tab"). This module writes nothing for either | everything | P4's connection, only after the click |
| Withdrawal (switch off; "Turn it off" in W-CHANGE) | 1. If an online instance runs, the caller calls `leaveOnline()`, which calls its `shutdown()` (P4 spec, "Consent gate"); in the paused state of ADR 0007, row S4, none runs. 2. The caller calls `optOut()`, which writes one transaction: `onlineMode = false`, `withdrawnAt = now` | every record; the user can turn the mode on again, which asks for consent again | none |
| Delete all online data | 1. the caller's `shutdown()`. 2. Broadcast `deleted` on the store channel, so every tab shuts down and closes its database connection. 3. Close the own connection and call `indexedDB.deleteDatabase('marble-lantern-online')`. 4. If the deletion stays `blocked` for 5,000 ms *(proposal)*, report `blocked`; the request goes on and completes when the other connections close | the offline games and the offline settings, which live elsewhere | none: no mailbox delete, no request of any kind (ADR 0007, row D6) |
| Reset online identity | 1. For each pairing record on A's side (`invite`, or `comparing` with role `inviter`), one `MailboxPort.deleteOnce` with its `capA`; the runner waits for these at most 5,000 ms in total and ignores their outcomes. 2. `generateIdentity()`. 3. One transaction of [Transactions](#transactions), row "Reset of the identity". 4. Broadcast `identity`, `contacts` and `pairings` | the consent record, the online mode, the global settings, the flag of row S9, the online games with all their moves and labels, but without contact IDs | the deletes of step 1 only |

Origin:

- ADR 0007, "Controls", rows "Online mode", "Delete all online data" and "Reset online identity"; "Consent record and versioning";
- ADR 0007, row D6: "Neither 'Delete all online data' nor turning the online mode off deletes a mailbox on the server";
- ADR 0006, "Key storage" (the reset deletes contacts, pending invites, pending pairings and the seen-set) and "Abort", item 1 (A sends one delete);
- the deletes before a reset and the 5,000 ms: this spec.
Rationale: a reset ends every open pairing; an ended pairing on A's side sends one delete by ADR 0006's abort rule, and the online mode is on during a reset, so the request is allowed. Withdrawal and deletion send nothing, because the user has just ended the consent.
Limits: a mailbox that the reset's delete does not reach expires 48 hours after its first write and stays restorable by the operator's Cloudflare account for up to 30 days (ADR 0007, row D6). A deletion that another tab blocks finishes only when that tab closes its connection.

### Persistence request and storage risk

- Opt-in calls `navigator.storage.persist()` once, if `navigator.storage?.persist` exists, and reports the result (`true`, `false` or `unsupported`) to the caller; nothing is stored about it (ADR 0006, D8).
- `storageRisk()` returns one of:
  - `ios-safari-tab`, when `isIosSafari(navigator)` is true and `isStandalone({ navigator, matchMedia })` is false. Both functions exist in `web/src/pwa/pwa.ts` and drive the existing iOS install hint (ADR 0007, row S2). P6 shows W-IOS before layer 1 and the one-line hint in the lobby (ADR 0007, rows S2 and S2b).
  - `not-persisted`, when `navigator.storage.persisted()` resolves `false`.
  - `persisted`, when it resolves `true`.
  - `unknown`, when the Storage API is missing or throws.
- `storageRisk()` reads only; it requests nothing and stores nothing, so P6 may call it before consent.

Origin:

- ADR 0006, D8 and "Key storage", "Eviction": Safari deletes script-writable storage after seven days of Safari use without interaction (WebKit blog of 2020-03-24), and WebKit grants `persist()` by heuristics (WebKit blog of 2023-08-10); neither was re-verified for current iOS;
- ADR 0006, decided item 8: recommend the Home Screen install and warn in a Safari tab;
- ADR 0007, rows S2 and S2b and text W-IOS;
- Storage Standard, <https://storage.spec.whatwg.org/> (general knowledge, not re-read for this spec).
Rationale: the identity and the contacts exist only on this device, and their loss means pairing again with everyone.
Limits: Firefox may show a permission prompt for `persist()` (general knowledge, not checked); it then appears right after the user's tap on "Turn on online mode". Browsers other than Safari on iOS get no W-IOS in v1 (ADR 0007, "W-IOS").

### Store API

```ts
// contacts/store.ts
export function probeConsent(): Promise<{ record: ConsentRecord | null; settings: OnlineSettings | null } | null>;
export function optIn(language: 'en' | 'de', clock?: Clock): Promise<{ persisted: boolean | 'unsupported' }>; // creates the database
export function optOut(clock?: Clock): Promise<void>;                     // allowed with or without current consent
export function deleteAllOnlineData(): Promise<'deleted' | 'blocked'>;   // allowed with or without consent
export function openStore(clock?: Clock): Promise<ContactsStore>;         // rejects with ConsentRequiredError before consent
export interface ContactsStore extends StorePort {                        // StorePort: shared contract
  setSettings(patch: Partial<Pick<OnlineSettings, 'hideIp' | 'lobbyOnly'>>): Promise<void>;
  renameContact(id: string, name: string): Promise<void>;
  deleteContact(id: string, opts: { games: 'keep' | 'delete' }): Promise<void>; // the player's answer to the question of ADR 0007, "Controls", row "Delete contact"
  setContactSettings(id: string, patch: Partial<Pick<ContactRecord, 'hidePresence' | 'ipChoice'>>): Promise<void>;
  health(): Promise<{ state: 'ok' | 'too-new' | 'identity-damaged' | 'blocked'; skippedContacts: number }>;
}
export function storageRisk(): Promise<'ios-safari-tab' | 'not-persisted' | 'persisted' | 'unknown'>;
```

`optIn` is the only function that creates the database; P6 calls it from the tap on "Turn on online mode" or "Keep online mode on", and then calls `openOnline()` of P4 in the same handler, because that tap is the activation click of the page load (P4 spec, "Activation per page load and per tab", rule 5). `optIn` itself starts no connection. P6 calls `optOut` from the Online mode switch and from "Turn it off" in W-CHANGE, which acts like the switch (ADR 0007, "Consent record and versioning"). `optOut` is a standalone function and no method of `ContactsStore`, because `openStore()` rejects in the paused state of ADR 0007, row S4. In that state the stored consent version is lower than `CONSENT_VERSION`. `deleteAllOnlineData` works while the online mode is off, because the "Online privacy" page offers it then if online data are stored (ADR 0007, "Controls"). The reset lives in the pairing API, because it needs the `MailboxPort` ([Pairing API](#pairing-api-for-p6)).

`deleteContact` has no default for `games`. P6 asks the player each time before it calls it, with "Keep the games" as the preselected answer (owner decision R6 of 2026-12-10; ADR 0007, "Controls", row "Delete contact"; P5 spec, "Storage"). Origin: owner decision R6 of 2026-12-10, "deleting a contact asks the user whether the games with that contact are deleted too". Rationale: a required argument makes every caller pass the player's answer, so no code path deletes saved games silently. Limits: the store deletes or keeps all games of the contact together; a single game is deleted through P5's `deleteGame`.

## Invites

### Invite link and share text

- The app URL is `location.origin + import.meta.env.BASE_URL`; it ends with `/`. The link is `inviteLink(appUrl, encodeInvite(fpA, inviteSecret))` of the crypto module; it throws `RangeError` above 300 bytes (P1 spec, "Package API").
- The runner builds the link from the stored `InviterState`, so an open invite's link and QR code can be shown again after a reload.
- A shows the link and the QR code only after the server has accepted the offer (ADR 0006, step 1). The pairing view carries `link` only in the phase `invite-open`.
- **Share text.** `shareText(template, host)` replaces the placeholder `{host}` in a text that P6 provides through i18n with `location.host`, and throws `RangeError` if the template has no `{host}`. P6's text must also say that someone who already has the app pastes the link into the app's paste field; criterion 15 checks both in the English and the German text. Reference wording: "This invite opens the game at <app origin>. If you already have the app, paste the link into it." (ADR 0006, "Invite link", "Share text").

### Paste field

`parsePastedInvite(text)` reads only the part of the text that starts with the first `#i=` and ends before the next whitespace or the end of the text, strips the `#i=`, and passes the rest to `parseInvite`. It returns the parsed invite or `invalid`; it never throws for user input. It ignores the origin and path in front of the `#i=`, so the installed app runs the pairing for any link (ADR 0006, "Share text"). The pasted text is never stored, and the module never reads the clipboard: only the user's paste puts text into the field.

### Join page

- `web/join/index.html` is a page of its own, not the app shell (ADR 0006, "The invite page"). Vite builds it as a second HTML entry only when the build has a signal URL (`VITE_ML_SIGNAL_URL`, P4 spec, "Decided"), so a build without the online mode contains no join page (ADR 0006, "Key storage", Limits).
- The first elements of its `<head>` are `<meta charset>`, then `<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'sha256-<hash>'; object-src 'none'; base-uri 'none'">`, then the inline script whose SHA-256 is `<hash>`. The inline script copies `location.hash` into a variable, calls `history.replaceState(null, '', location.pathname)`, and hands the copy to the entry module through one property that the entry module reads once and deletes. No other script or resource loads before it.
- The entry module `web/src/join-main.ts` imports no module under `web/src/online/` statically; it loads `contacts/invite.ts` through a dynamic `import()`. `contacts/invite.ts` reaches `@noble/hashes` through the crypto module's `invite.ts` and `primitives.ts`, and the crypto chunk then loads after the page's first paint (P4 criterion 3).
- `takeJoinInvite()` in `contacts/invite.ts` returns `{ kind: 'invite', invite }` for a fragment `#i=v1.…` that `parseInvite` accepts, `{ kind: 'invalid' }` for any other non-empty fragment, and `{ kind: 'none' }` for an empty one. A second call returns `none`. This holds for the fragment of the first load: one that is no invite shows state 5.10 of the UI spec. A later fragment change is different: the inline script announces a `hashchange` to the entry module only when the new fragment starts with `#i=`, and any other fragment, `#/privacy-notice` or an in-page anchor included, is ignored: the script neither takes it out of the address bar nor announces it, so the shown invite stays (commit `a5645eb` of 2026-12-16). The links to layer 3 on the join page open the app's privacy notice in a new tab, `<app URL>#/privacy-notice` with `rel="noopener noreferrer"`, so they never change the join page's fragment. Each change of the inline script changes its SHA-256; the build writes the new hash into the CSP itself.
- The parsed invite stays in memory only: in the join page's pairing flow until B's `answered` record is stored, or until the flow fails before that ([Pairing](#pairing)). If the user leaves the page first, the invite is gone, and the user opens the link again (ADR 0006, "Invite link").
- The page parses the invite before consent. It sends nothing until the user clicks there: the consent tap of layer 1, or "Go online" when the consent is current. A stored consent alone sends nothing, because the join page starts offline like every page load (ADR 0006, "Invite link"; owner decision D8; P4 spec, "Activation per page load and per tab", rule 6).
- The service worker of the network build sends a navigation to `join/` to the network. `routeRequest` in `web/src/pwa/sw-core.ts` already serves the cached shell only for the scope root and `index.html` (read on 2026-12-08); criterion 13 pins that. The precache manifest should not list `join/index.html`.

Origin: ADR 0006, D9, "Invite link", "The invite page", "Share text", departure 8 and the finding on iOS storage separation ("the installed app therefore needs a field to paste an invite (P2, P6)"); P1 criterion 24. The CSP string, the build condition and the shape of `takeJoinInvite` are this spec.
Rationale: the fragment never reaches a server, and removing it from the address bar before any other script keeps it out of the session history; an older service worker cannot serve a shell that ignores it, because `join/` is no path that it caches.
Limits: whether a browser's global or synced history keeps the original URL was not checked (ADR 0006, residual risk 6). The CSP in a meta element covers only content after it, and the Vite development server injects inline scripts that this CSP blocks, so the join page is tested on a build, not on the development server.

### Sharing and copying

- `shareInvite({ url, text })` calls `navigator.share({ url, text })` only if `navigator.share` exists and `navigator.canShare?.({ url, text })` does not return `false`. P6 calls it only from the handler of a tap on a share control. It returns `shared`, `cancelled` (the browser's `AbortError`), `unsupported` or `failed`.
- `copyInvite(url)` calls `navigator.clipboard.writeText(url)` if it exists and returns `copied`, `unsupported` or `failed`. P6 calls it only from a tap. When both are unsupported, P6 shows the link as selectable text.
- Nothing shares or copies without a tap: creating an invite shares nothing. No helper exists for the SAS code (ADR 0006, "What the SAS screen says", "Controls and markup").

Origin: the task of wave 2 ("Web Share and copy helpers with feature detection and no automatic sharing"); ADR 0006, residual risk 6 (every channel, history and clipboard keeps the invite secret) and R11 (P6 recommends the QR code or a messenger with end-to-end post-quantum key agreement). W3C Web Share API, <https://w3c.github.io/web-share/>, and Clipboard API, <https://w3c.github.io/clipboard-apis/>: both need a user activation in some browsers and a secure context (general knowledge, not re-read for this spec).
Rationale: a share that the app triggers on its own would send the invite secret into a channel that the user did not choose.
Limits: a copied link sits in the clipboard history of some systems; the QR code shown in person is the only path that keeps the invite secret off every network (ADR 0006, residual risk 6).

## QR code

### Decision: a hand-written encoder

The module encodes the QR code itself, in `contacts/qr.ts`, and adds no runtime dependency.

| Option | For | Against |
|---|---|---|
| Hand-written encoder, byte mode, error correction level M, versions 1 to 13 (chosen) | no third-party code in the online chunk, which runs in the origin that holds every key; the scope is small: one mode, one level, 13 versions | about 300 to 500 lines to write and test; the penalty rules for the mask need care |
| A vetted dependency (for example `uqr` 0.1.3, MIT, no dependencies) | less work; widely used | its code runs in the trusted origin, so a compromised release could read every key (ADR 0006, "Actors and trust assumptions": "the npm supply chain"); the review of a foreign file costs about as much as writing the small scope |

**Scope of the encoder.** Input: a string, encoded as UTF-8. Mode: byte. Level: M. Versions: the smallest of 1 to 13 that holds the input; an input above 331 bytes throws `RangeError`. The encoder does these steps:

1. It writes the finder, separator, timing and alignment patterns and the dark module.
2. It writes the format information and, for versions 7 and up, the version information.
3. It interleaves the data and error correction codewords by blocks.
4. It evaluates the 8 masks by the four penalty rules and takes the lowest score; on a tie, the lower mask number. Output: `{ version, size, mask, modules }`, `modules` a `Uint8Array` of `size × size` entries, row by row, 1 for dark. The quiet zone of 4 modules and the drawing (SVG or canvas) are P6's.

Byte capacities at level M, computed from the tables of error correction codewords and blocks that the oracle carries (`ECC_CODEWORDS_PER_BLOCK`, `NUM_ERROR_CORRECTION_BLOCKS` in `uqr` 0.1.3, from Project Nayuki's generator, read on 2026-12-08) and the codeword counts per version:

| Version | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Bytes | 14 | 26 | 42 | 62 | 84 | 106 | 122 | 152 | 180 | 213 | 251 | 287 | 331 |

So the link of an app URL of at most 55 characters (152 bytes) needs version 8, as ADR 0006, "Invite link", says, and the cap of 300 bytes needs version 13 (69 × 69 modules). The tests take their expected capacities from the oracle, not from this table.

### Test oracle

The oracle is the reference library `uqr` 0.1.3, as a dev dependency that never enters the build ([Supply chain](#supply-chain)). It is derived from Project Nayuki's QR Code generator (its `LICENSE` names "Copyright (c) Project Nayuki", and its README says the algorithm "is modified from nayuki/QR-Code-generator"; both read on 2026-12-08). Its `encode(text, options)` takes `ecc`, `maskPattern`, `minVersion`, `maxVersion` and `boostEcc`, and `boostEcc` defaults to `false` (its type definitions and source, read on 2026-12-08).

1. **Forced mask.** For each version 1 to 13 and each mask 0 to 7, for two inputs (one of exactly the version's capacity and one of the previous version's capacity plus 1 byte), the encoder's matrix equals `uqr`'s `data` module for module, with `ecc: 'M'`, `maskPattern` set, `minVersion = maxVersion` = the version, `boostEcc: false` and `border: 0`. This checks every codeword, the interleaving, the format and version information and every function pattern.
2. **Automatic mask.** For 200 invite links of 90 to 300 bytes, built with `inviteLink` from fixed fingerprints and invite secrets of the test, the encoder's version and mask equal `uqr`'s automatic choice with `ecc: 'M'` and `boostEcc: false`.
3. **Mode.** Every test input contains a lowercase letter, so `uqr` uses byte mode too; the test checks that `uqr`'s version equals the encoder's for each input.

If a case of item 2 differs, the builder compares the two penalty computations for that input against Project Nayuki's description of the penalty rules (<https://www.nayuki.io/page/creating-a-qr-code-step-by-step>; the builder reads it and cites it with its date). The builder reports the case and the reading it chose. Without that reading, the test is not changed to copy the oracle's output. ISO/IEC 18004 itself is not freely available, and its example vectors use the numeric mode, so they are not the oracle.

Origin: the task of wave 2 (budget of about 300 bytes; a hand-written encoder or a vetted dependency, with a named oracle); ADR 0006, "Invite link" (300-byte cap, version 8 at level M for 152 bytes), "Actors and trust assumptions". The choice of the hand-written encoder, of level M only and of the oracle are this spec.
Rationale: an oracle in the tests gives the confidence of a library without shipping one.
Limits: an encoder that equals the oracle still depends on the oracle's correctness; the manual test M1 checks that an iPhone camera reads a code from the app.

## Pairing

### States

```mermaid
stateDiagram-v2
  direction LR
  state "A (inviter)" as A {
    [*] --> Preparing: createInvite, step 1 stored
    Preparing --> InviteOpen: offer accepted
    InviteOpen --> ComparingA: answer valid, step 3 stored
    ComparingA --> ComparingA: entries; sasOkB verified; sasOkA sealed and stored
    ComparingA --> AddedA: server accepted sasOkA, contact stored
    Preparing --> EndedA: final refusal, expiry, deadline, cancel
    InviteOpen --> EndedA: failed check, expiry, deadline, cancel
    ComparingA --> EndedA: abort
  }
  state "B (invitee)" as B {
    [*] --> ReadingOffer: invite in memory, consent current
    ReadingOffer --> Answered: offer valid, step 2 stored
    Answered --> ComparingB: confirmation valid, step 4 stored
    ComparingB --> Waiting: sasOkB sealed, stored, accepted
    Waiting --> AddedB: sasOkA verified, contact stored
    ReadingOffer --> EndedB: invalid or expired invite
    Answered --> EndedB: invite already used, abort
    ComparingB --> EndedB: abort
    Waiting --> EndedB: abort
  }
```

The stored record decides the state: `invite` is *Preparing* or *InviteOpen*, `answered` is *Answered*, `comparing` is *ComparingA*, *ComparingB* or *Waiting*. Whether a write was accepted is kept in memory only (ADR 0006, "Writes and retries"). After a reload, the runner writes the stored blob of the current state again; a refusal that finds the same bytes counts as accepted (shared contract, rule K2). *InviteOpen* and *Waiting* are therefore states of one run of the app.

### Transitions

Each row runs under the pairing's Web Lock when it stores or changes a record. "Abort" has the effects of [Abort](#abort).

| Side, state | Event | Guard | Effects | Next |
|---|---|---|---|---|
| A, — | P6 calls `createInvite(name)` | consent current; contacts plus pairing records below 96; `name` not empty | `createInvite(identity, now, name)`; store the `invite` record; write `offer` with `offerVerifier` | Preparing |
| A, Preparing | write `accepted` | — | show the link and the QR code | InviteOpen |
| A, Preparing or InviteOpen | write `final` | — | Abort; text C11 | Ended |
| A, InviteOpen | a read shows an answer | — | `confirmAnswer(identity, invite, answer, now)`; replace the record by `comparing`; write `confirm` with `capA` | ComparingA |
| A, InviteOpen | `confirmAnswer` throws | — | Abort with the `capA` of the invite; text C11 | Ended |
| A, Preparing or InviteOpen | the invite is older than 24 hours: `now > expiresAt` at a load, at a read or when the timer fires, also when an answer waits, which A does not process (owner decision R16 of 2026-12-18) | — | Abort with the text `invite-expired` | Ended |
| A, Preparing or InviteOpen | `now ≥ deadline` at a load, at a read or when the deadline timer fires | — | Abort; no text, because the message table of ADR 0006, "Errors", starts on A's side only at step 3 | Ended |
| A, ComparingA | write of `confirm` `accepted` | — | `acceptsEntries = true` in memory | ComparingA |
| A, ComparingA | a read shows `sasOkB` and `peerOkVerified` is false | — | `openSasOk`; store | ComparingA |
| A, ComparingA | `sasMatched` and `peerOkVerified`, and no contact with `fpPeer` exists or `replaceAgreed` | — | `sealSasOk`; store; write `sasOkA` with `capA` | ComparingA |
| A, ComparingA | write of `sasOkA` `accepted` | — | `activateContact`; activation transaction | AddedA (text C10) |
| B, — | P6 calls `answerInvite(invite, name)` | consent current; contacts plus pairing records below 96; `name` not empty | read the mailbox | ReadingOffer |
| B, ReadingOffer | the read shows an offer | — | `answerOffer(identity, invite, offer, now, name)`; store the `answered` record if none has this `id`, else discard the result and show the stored pairing; forget the invite; write `answer` with `answerVerifier` | Answered |
| B, ReadingOffer | the read shows no offer, `gone`, or `answerOffer` throws | — | forget the invite; text "invalid or expired invite" | Ended |
| B, Answered | write `final` `taken` | — | delete the record; text "invite already used" | Ended |
| B, Answered | write `final` `gone` or `bad-capability`; or a read `gone` before the answer was accepted | — | delete the record; text "invalid or expired invite" | Ended |
| B, Answered | a read shows `confirm` | the answer was accepted in this run, or the read shows B's own answer in the `answer` slot | `finishPairing`; replace the record by `comparing` | ComparingB |
| B, Answered | `finishPairing` throws, or a read `gone` after the answer was accepted, or the deadline | — | Abort; text C11 | Ended |
| B, ComparingB | `sasMatched`, and no contact with `fpPeer` exists or `replaceAgreed` | — | `sealSasOk`; store; write `sasOkB` with `capB` | ComparingB |
| B, ComparingB | write of `sasOkB` `accepted` | — | — | Waiting |
| B, Waiting | a read shows `sasOkA` | — | `openSasOk`; `activateContact`; activation transaction; no delete | AddedB (text C10) |
| A or B, Comparing or Waiting | P6 calls `enterCode(id, typed)` | A: `acceptsEntries`; B: always | `confirmSas`; store; result as [Pairing API](#pairing-api-for-p6) maps it; `mismatch`: Abort, text C8; `collision` and `expired`: Abort, text C11 | — |
| A or B, Comparing | the own code check has passed and a contact with `fpPeer` exists and `replaceAgreed` is false | — | ask P6 for the decision (`needsReplaceDecision`); "yes" stores `replaceAgreed = true`; "no": Abort, text C11 | — |
| A or B, any stored state | a read `gone`, a `final` refusal, a failed check of `openSasOk`, P6 calls `cancel`, or the deadline. This row applies only where no row above matches the same state and event. The rows above therefore decide the deadline of A's `invite` record (in Preparing and InviteOpen, the row "`now ≥ deadline`" decides) and each `final` refusal and read `gone` of B's `answered` record (the rows of B, Answered decide) | — | Abort; text C11 | Ended |

The runner reads `sasOkA` on B's side only after `sasOkB` was accepted (ADR 0006, step 8) and reads `sasOkB` on A's side at any time after step 3 (step 7). A typed entry goes only to the pairing whose SAS screen is open (ADR 0006, step 5).

### Abort

1. On A's side, one `MailboxPort.deleteOnce(mailboxId, capA)`. If no connection is available, the runner keeps the call in memory and sends it at the next `onAvailable`, once; a reload drops it. B sends no delete.
2. Delete the pairing record in one transaction. An existing contact with the peer's fingerprint stays unchanged.
3. Send nothing else: no reason and no message to the peer.
4. Report the text: C8 after the third wrong entry; "invite already used" and "invalid or expired invite" in the cases of [Transitions](#transitions); `invite-expired` when A's invite is older than 24 hours; no text when A's invite ends at its deadline; C11 in every other case, a cancel included.

Origin: ADR 0006, "Abort", "Errors" (message table), "Pairing states", steps 1 to 8, "Deadline and lifetimes"; owner's decision of 2026-12-08, D2 (only `capA` deletes). The deferred delete at the next connection is this spec.
Rationale: no path reaches a contact without a passed code check and a verified SAS confirmation of the peer (ADR 0006, "Abort").
Limits: a contact on one side only remains possible in the two cases of ADR 0006, residual risk 10.

### Pairing runner

- **Ports.** The runner takes a `ContactsStore`, a `MailboxPort` (shared contract), a `Clock` and a lock port whose production form is `navigator.locks.request(PAIRING_LOCK_PREFIX + id, …)`. It imports nothing from `transport/` (rule K1).
- **Under the lock.** Each step that stores or changes a record acquires the pairing's lock, reads the stored record, runs the machine and the crypto call on that record, stores the result after the [forward check](#forward-only-rule), and releases the lock. A copy that the tab loaded earlier is never used (ADR 0006, "Stored state across tabs"). Mailbox calls run after the lock is released.
- **Writes and retries.** The runner sends only stored blobs. After `retry`, it waits until the later of `notBefore` and its own backoff of 2, 4, 8, 16, 32 and then 60 s *(proposal)*, and writes the same bytes again. It stops when the write is accepted, when a refusal is final, or when the pairing deadline passes. It never seals a blob a second time; `sealSasOk` on a sealed comparison returns the stored bytes (P1 spec, "Pairing").
- **Reads.** While a watch is held, the runner reads the pairing's mailbox every 5,000 ms. When the online instance starts and the `MailboxPort` reports `onAvailable` for the first time in this run, it reads each stored pairing once. While "Show me online only in the lobby" is on, these reads wait for the next connection (ADR 0006, "Pairing states"). A watch also holds `MailboxPort.needPairing()`, so a connection exists while the screen is visible (ADR 0007, "Controls", row "Show me online only in the lobby").
- **Deadline.** The runner checks the deadline at each load and use of a record and sets one timer for the earliest deadline among the stored records. At `deadline` the pairing ends; at `deadline − 1` it stays (ADR 0006, "Deadline and lifetimes").
- **Tabs.** Several tabs may run a runner each; the lock and the forward check keep them consistent. Each tab's mailbox calls reach the server through the leader tab (P4 spec, "One connection per installation").

Origin: ADR 0006, "Writes and retries", "Stored state across tabs", "Pairing states" (reads every 5 s while the screen is visible, once at each app start) and "Deadline and lifetimes". Under owner decision D8 the read "at each app start" happens at each activation of a tab, because a page load starts offline. ADR 0006, "Consequences", bullet P4, says that P2's runner issues these reads and P4 carries them. The backoff numbers are this spec.
Rationale: the runner knows the pairing's state and deadline, so it owns the schedule; P4 knows the wire, so it owns the reading of the server's replies.
Limits: a page that is closed reads nothing, and so does a page that the user has not taken online; the deadline then ends the pairing when the runner next loads the record. On A's side the delete of that abort waits for the next connection ([Abort](#abort)).

### Forward-only rule

The store refuses a `put` of a pairing record that moves backwards against the stored one (ADR 0006, "Stored state across tabs"; P1 spec, "Pairing"):

- the kind moves only `invite` → `comparing` (A) and `answered` → `comparing` (B);
- `mailboxId`, `role`, `fpPeer` and `cap` never change;
- `wrongEntries` never decreases; `sasMatched`, `peerOkVerified` and `replaceAgreed` never go from `true` to `false`;
- a stored blob (`offer`, `answer`, `confirmBlob`, `ownOkBlob`) never changes once set;
- an ended comparison is never stored: the runner deletes the record instead;
- a record whose `id` was deleted is not stored again by a stale tab: a `put` of a `comparing` record finds the stored `comparing` or its predecessor, and a `put` without a stored record is allowed only for the kinds `invite` and `answered`.

### Restoring stored pairing state

The crypto module gains three functions, in `web/src/online/crypto/pairing.ts`, exported from `index.ts`:

```ts
export function restoreInviterState(value: unknown): InviterState;
export function restorePendingPairing(value: unknown): PendingPairing;
export function restoreComparison(value: unknown): SasComparison;
```

Each function takes a value read from IndexedDB and returns a new plain object of the type, with copies of its byte arrays, or throws `OnlineCryptoError`, as `loadIdentity` does for damaged stored bytes (P1 spec, "Errors", first row). It draws no random value, reads no clock and keeps no state. It rejects:

| State | Checks |
|---|---|
| all three | a value that is not a plain object; a missing field; a field of the wrong type; an own key that the type does not name; a time that is not a safe integer ≥ 0; a `name` that is not a non-empty string |
| `InviterState` | `fpA`, `inviteSecret`, `nA`, `capA` and `mailboxId` not exactly 32 bytes; `inviteKemSeed` not 120 bytes; `offer` not 9,138 bytes; `expiresAt ≠ createdAt + 86,400,000` |
| `PendingPairing` | `fpA`, `mailboxId`, `ss`, `pendingPairSecret` and `capB` not 32 bytes; `tp`, `cA`, `confirmKey` and `sasOkKey` not 64 bytes; `answer` not 9,082 bytes; `pinBundle(bundleA, fpA)` fails |
| `SasComparison` | `role` not `inviter` or `invitee`; `fpPeer`, `mailboxId`, `ss`, `pendingPairSecret` and `cap` not 32 bytes; `tp` and `sasOkKey` not 64 bytes; `pinBundle(bundlePeer, fpPeer)` fails; `sasShown` or `sasExpected` not exactly six ASCII digits; `wrongEntries` not 0, 1 or 2; `ended` not `false`; for `inviter`, `confirmBlob` not 146 bytes; for `invitee`, `confirmBlob` not `null`; `ownOkBlob` neither `null` nor 114 bytes; `ownOkBlob` set while `sasMatched` is `false`; for `inviter`, `ownOkBlob` set while `peerOkVerified` is `false`; for `invitee`, `peerOkVerified` `true` while `ownOkBlob` is `null` |

ADR 0006 sections that the functions follow:

- "Pairing over the mailbox": the stored values of steps 1 to 3 and the blob sizes (offer 9,138, answer 9,082, confirmation 146 bytes);
- "SAS comparison": step 5 (a live comparison has 0 to 2 wrong entries; the third ends it), "SAS confirmation" (114 bytes), "Stored state across tabs" (an ended pairing is never stored again), the order of steps 6 to 8 (B seals before it opens `sasOkA`; A seals only after `sasOkB` verified);
- "Identity bundle and fingerprint": the bundle rules and the pinning by fingerprint;
- "Conventions": the lengths of keys, MACs and hashes;
- "Randomness": no random input, so no `Derand` form;
- "Errors": a failure is uniform and fails closed; the runner then ends the pairing with "pairing failed".

Origin: the task of wave 2 ("if the crypto module has no serialise and restore for a pending comparison, specify the small addition"); the P1 spec, "Public API" (states are plain data that P2 stores by structured clone) and "Errors". The checks are this spec, derived from the ADR sections above.
Rationale: structured clone stores the states without a converter, so no serialise function is needed; what is missing is a check on the way back. Without it, a record with a missing `wrongEntries` or `deadline` makes `confirmSas` count wrong entries as `NaN` and never end the comparison, and `pastDeadline` never fire: a fail-open path. The crypto module knows the lengths, so the check lives there.
Limits: the functions check shape and internal consistency, not that the codes belong to `tp`: that would need `nA`, which the comparison does not keep. A record forged by a script of the origin passes if it is well formed; ADR 0006 trusts that code.

### Activation and replacement

- A activates when its write of `sasOkA` is accepted (which includes a refusal with its own bytes in the slot); B activates when `openSasOk` of `sasOkA` succeeds (ADR 0006, steps 7 and 8). Each calls `activateContact` and then runs the activation transaction.
- The new `ContactRecord` holds `id`, `fp`, `bundle` and `pairSecret` of `NewContact`, the pairing name as `name`, and `createdAt = now`.
- If a contact with the same fingerprint exists and `replaceAgreed` is true, the new record replaces it and keeps the old record's `hidePresence` and `ipChoice`. If such a contact appeared only after the code check (another pairing with the same person activated in between), the runner asks again before it activates; "no" is an abort.
- No pending pairing subscribes a presence token, uses a signalling key or accepts a session before activation (ADR 0006, D15). The types make this hold: a pending pairing has `pendingPairSecret`, not `pairSecret`, and is no `ContactRecord` (P1 criterion 56); P4 reads only `contacts`.

Origin: ADR 0006, D15, steps 5, 7 and 8, "Activation" (Terms). Keeping the per-contact settings on a replacement and the second question are this spec.
Rationale: the settings describe the player's choices about this person, whose fingerprint stays the same.
Limits: an abort after a late "no" on one side can leave a contact on the other side only, like ADR 0006, residual risk 10.

### Pairing API for P6

```ts
// contacts/pairing-runner.ts
export function createPairing(deps: { store: ContactsStore; mailbox: MailboxPort; clock?: Clock }): Pairing;
export interface Pairing {
  createInvite(name: string): Promise<PairingView | 'contact-limit'>;
  answerInvite(invite: ParsedInvite, name: string): Promise<PairingView | 'contact-limit'>;
  list(): PairingView[];
  watch(id: string): () => void;                          // while the invite or SAS screen is visible
  enterCode(id: string, typed: string): Promise<EntryOutcome>;
  decideReplace(id: string, replace: boolean): Promise<void>;
  cancel(id: string): Promise<void>;
  resetIdentity(): Promise<void>;                         // [Opt-in, withdrawal, delete and reset]
  subscribe(listener: (views: PairingView[]) => void): () => void;
}
export interface PairingView {
  id: string;                                             // base64url(mailboxId); never shown
  side: 'inviter' | 'invitee';
  name: string;
  phase: 'preparing' | 'invite-open' | 'reading-offer' | 'answered' | 'comparing' | 'waiting' | 'added' | 'ended';
  link?: string;                                          // inviter, phase 'invite-open' only
  qr?: { version: number; size: number; modules: Uint8Array };
  code?: string;                                          // sasShown, six digits; never sasExpected
  acceptsEntries: boolean;
  triesLeft?: 1 | 2 | 3;
  needsReplaceDecision: boolean;
  deadline: number;
  text?: 'C6' | 'C7' | 'C8' | 'C9' | 'C10' | 'C11' | 'invalid-invite' | 'invite-used' | 'invite-expired';
}
export type EntryOutcome = 'match' | 'own' | 'wrong' | 'format' | 'mismatch' | 'ended';
```

| `confirmSas` result | `EntryOutcome` | Text for P6 (ADR 0006, "What the SAS screen says") |
|---|---|---|
| `match` | `match` | C9 until activation, then C10 |
| `own` | `own` | C6; the entry does not count |
| `wrong` | `wrong` | C7 with `triesLeft` |
| `format` | `format` | none; the field asks again |
| `mismatch` | `mismatch` | C8 |
| `collision`, `expired` | `ended` | C11 |

A view never carries `sasExpected`, a capability, a key, a blob or the invite secret except inside `link` and `qr` of the inviter's open invite, which P6 shows on purpose.

## Failure modes

| Event | Behaviour |
|---|---|
| The page closes during a pairing | the stored record holds every blob; after the next page load and the user's click on "Go online", the runner writes the stored blob of the current state again and reads the mailbox once |
| The acknowledgement of a write is lost | the next write gets `slot_taken`; the slot holds the same bytes, so the write counts as accepted (rule K2) |
| Two tabs type into the same comparison | the lock and the forward check serialise them; the third wrong entry overall ends the pairing |
| Two tabs of B open the same link | the second finds a stored record, stores nothing, writes no blob of its own and shows the stored pairing (ADR 0006, step 2) |
| A stored record is damaged or comes from another version | the restore function throws; the pairing ends with C11 |
| The identity record is damaged | `identity-damaged`; the online mode does not start; reset is offered |
| Storage is full (`QuotaExceededError`) | the step fails before any blob is sent, because sending follows storing; the pairing view reports C11 for a pairing step, and the store reports the error for other writes |
| The browser evicts the database | the identity and the contacts are gone; the next click on "Go online" finds no consent and shows layer 1 again (ADR 0006, residual risk 7) |
| Another tab deletes the database | this tab's connection closes on `versionchange`; the store reports `deleted`; P4 shuts down |
| The device clock jumps | deadlines and `expiresAt` follow the clock; the crypto module checks the skew of 300 s on the offer (ADR 0006, step 2) |

## Budgets

| Budget | Value | How it is checked | Source |
|---|---|---|---|
| Code of P2 and P4 in the lazy online chunks | at most 30 KB gzip together *(proposal)* | P4 criterion 4 | P4 spec, "Budgets" |
| Eager chunks | no source under `src/online/contacts/` | P4 criterion 3 | review plan of 2026-12-07, "Key code changes" |
| QR encoding of a 300-byte link | median at most 10 ms over 100 runs in Node 24 on a desktop *(proposal)*; reported, not a gate | a bench test, reported in the build report | this spec |
| Stored size | identity 2,773 bytes; a contact about 2,800 bytes; a pairing record at most about 25,000 bytes (two 9 KB blobs, a bundle, keys); at most 96 contacts and pairing records together | arithmetic from ADR 0006, "Sizes at a glance" | ADR 0006 |
| Dev dependencies in the production bundle | none: the measurement build's source maps list no `fake-indexeddb` or `uqr` source | criterion 38 | `docs/supply-chain.md` |

## Supply chain

This phase adds two dev dependencies to `web/` and no runtime dependency.

| Package | Version | Released | Licence | Dependencies | Purpose |
|---|---|---|---|---|---|
| `fake-indexeddb` | 6.2.8 | 2026-11-08 | Apache-2.0 | none | IndexedDB in the Node tests of P2 and P4; Node 24.21.0 has no `indexedDB` (measured on 2026-12-08: `typeof indexedDB` is `undefined`) |
| `uqr` | 0.1.3 | 2026-04-03 | MIT | none | the QR oracle |

The table comes from `npm view` on 2026-12-08. `fake-indexeddb` 6.2.9 (2026-12-04) is younger than 14 days on that day and is excluded. On the day of the install, the builder takes the newest version that is at least 14 days old and runs these steps inside `devenv shell`, in this order:

1. `npm view <package> time versions license dependencies` for each package; record the output. If the chosen version is younger than 14 days, take the newest older one.
2. Query the GitHub security advisories and OSV for each package and version, as the P1 spec, "Supply chain", step 1, shows; an advisory that affects the chosen version stops the install and goes to the owner.
3. `npm config get min-release-age` in `web/` prints `14` (`docs/supply-chain.md`, "Limits").
4. `npm install --save-dev --save-exact fake-indexeddb@<version> uqr@<version>` in `web/`.
5. Check `web/package-lock.json`: the two packages are the only new entries, each with an `integrity` hash and without `"hasInstallScript": true`.
6. `npm audit signatures` in `web/`; record the result.
7. Record the licences in the build report.

Origin: `docs/supply-chain.md`; the P1 spec, "Supply chain" (the same steps for the noble packages). The choice of the two packages is this spec.
Rationale: both run only in tests; neither reaches a player's browser.
Limits: a dev dependency still runs on the developer's machine during the tests; `ignore-scripts=true` stops install scripts, not the code that a test imports.

## Done looks like

Each criterion is a test in `web/` unless it says otherwise. Expected values come from the named source, never from the output of the code under test. Every negative test is seen red. Boundary tests check both sides. Store tests use `fake-indexeddb` in Node; criteria marked "browser" run in Playwright against a build with a signal URL, in Chromium and Firefox as gates.

### Store and consent

| # | Criterion | Source |
|---|---|---|
| 1 | `probeConsent()` on an empty environment returns `null` and leaves no database (`indexedDB.databases()` lists none, and a second `open` sees `oldVersion` 0); `openStore()` before consent rejects with `ConsentRequiredError`; on a store opened before withdrawal, `setSettings`, `renameContact`, `setContactSettings` and every pairing call reject with it after withdrawal; `deleteAllOnlineData()` works after withdrawal | ADR 0007, "Design rules", rule 5, and "Controls", paragraph after the table |
| 2 | Browser: on a fresh profile, loading the harness page and running the consent probe leaves `indexedDB.databases()` without `marble-lantern-online`, and `localStorage` and `sessionStorage` without a new key | ADR 0007, R17 |
| 3 | Opt-in: one transaction stores the record with `CONSENT_VERSION`, `TEXT_REVISION`, the language and `acceptedAt`, `onlineMode: true` and an identity that `loadIdentity` accepts; a second opt-in after withdrawal keeps the identity's fingerprint; `navigator.storage.persist` is called once (spy) and its result returned | ADR 0007, "Consent record and versioning"; ADR 0006, D8 |
| 4 | `optOut()` sets `onlineMode: false` and `withdrawnAt`, and keeps every other record; `isCurrentConsent` is then `false`; a `StoreChange` `consent` reaches a second store instance through the store channel. The same holds when the stored record has a consent version one lower than `CONSENT_VERSION` and `onlineMode: true` (the paused state of row S4), where `openStore()` rejects with `ConsentRequiredError`. On an empty environment `optOut()` leaves no database, and with `onlineMode: false` it changes no record | ADR 0007, "Controls", row "Online mode"; "Consent record and versioning" ("Turn it off" in W-CHANGE acts like the switch); row S4 |
| 5 | With `onlineMode: true` and a record of consent version `CONSENT_VERSION + 1`, and with `onlineMode: true` and no record, the store sets `onlineMode: false`; with version `CONSENT_VERSION − 1` the consent is not current and nothing is changed | ADR 0007, "Consent record and versioning" |
| 6 | `deleteAllOnlineData()`: afterwards the database does not exist; a second store instance received `deleted` and closed its connection; no `MailboxPort` call happened; with a second connection that ignores `versionchange`, the call reports `blocked` after 5,000 ms and completes when that connection closes | ADR 0007, "Controls", row "Delete all online data", row D6 |
| 7 | Reset: the new identity has another fingerprint and another installation secret; `contacts`, `pairings`, `seen` and `offerCounts` are empty; the consent record, the settings and an object store added by a test migration keep their content; `deleteOnce` was called once for each A-side record with its `capA` and never for a B-side record; the reset completes within 5,000 ms when `deleteOnce` never resolves | ADR 0007, "Controls", row "Reset online identity"; ADR 0006, "Key storage", "Abort" |
| 8 | `acceptOffer`: a new session ID gives `accepted`; the same ID within 900,000 ms gives `replay`, at 900,001 ms `accepted` again; the 50th offer of a contact on one UTC day gives `accepted`, the 51st `limit`, and the first of the next day `accepted`; `replay` and `limit` leave `seen` and `offerCounts` unchanged | ADR 0006, "Signalling blobs" (seen-set of 15 minutes, 50 offers a day); shared contract, rule K5 |
| 9 | Migrations: a database of version 1 with one record in each store opens with every record unchanged; a database of a version one above the code's gives `too-new` and keeps every record; a connection that receives `versionchange` closes. Once the P5 spec's step 2 exists, the code's version is 2, and its criterion 30 checks the migration from version 1 | [Migrations and versions](#migrations-and-versions) |
| 10 | Validation: a damaged identity gives `identity-damaged`; contact records with a wrong `id`, a bundle that does not match `fp`, a 31-byte `pairSecret` or an empty name are skipped and counted, and `contacts()` returns only the valid ones | [Validation on load](#validation-on-load) |
| 11 | `storageRisk()` returns `ios-safari-tab` for the iPhone Safari user agent without standalone mode, `persisted` and `not-persisted` from a fake `navigator.storage.persisted`, and `unknown` without `navigator.storage`; it writes nothing | ADR 0006, decided item 8; ADR 0007, rows S2 and S2b |
| 39 | No setting or stored flag turns the online mode on. (a) Schema: after opt-in, each setter, `setContactSettings`, a pairing and withdrawal, the `meta` record `settings` holds exactly the four fields of `OnlineSettings`, `consent` exactly the five of `ConsentRecord`, and each contact exactly the eight of `ContactRecord`; seen red against a store that writes one extra field. (b) Behaviour: with a current consent and `onlineMode: true`, for each of the 8 combinations of `hideIp`, `lobbyOnly` and `relayNoticeShown` and for a contact with each value of `hidePresence` and `ipChoice`, calling `probeConsent()`, `openStore()`, every setter and `optIn()`, and broadcasting each `StoreChange` kind, records no call on spies of `WebSocket`, `RTCPeerConnection`, `fetch`, `XMLHttpRequest`, `EventSource` and `navigator.sendBeacon`, and no call of a fake `MailboxPort`. (c) A runner from `createPairing` with a stored pairing of each phase and a fake `MailboxPort` that never reports `onAvailable` makes no `write`, `read`, `deleteOnce` or `needPairing` call within 10 minutes of fake time while no watch is held. (d) Static: no file under `web/src/online/contacts/` imports `gate.ts` or names `openOnline`; seen red against a planted import | owner decision D8 of 2026-12-08 ("the consent stays a stored, versioned record, but it never switches online by itself"; "there is no 'remember my choice' for going online"); ADR 0007, "What the app never does", item 13 |

Criterion 39 came with owner decision D8 on 2026-12-08. It takes the number after 38, so that the numbers that tests already cite stay valid.

### Invites, join page and sharing

| # | Criterion | Source |
|---|---|---|
| 12 | `parsePastedInvite` accepts a full link of another origin, a link with surrounding spaces and line breaks, and a link followed by text after a space; it returns `invalid` for text without `#i=` and for each invalid payload of P1 criterion 23; it never throws | ADR 0006, "Share text"; P1 criterion 23 |
| 13 | P1 24: `routeRequest` sends a navigation to `<scope>join/` and `<scope>join/index.html` to the network with a precache that holds `index.html`. Browser: after the inline script of the built join page ran, neither `location.href` nor `history.state`, nor the entry after a reload, holds the fragment; a spy on IndexedDB, `localStorage` and `sessionStorage` sees no write that holds the invite string or the 32 bytes of the invite secret | ADR 0006, "The invite page", "Negative tests", "Invite page"; P1 criterion 24 |
| 14 | The built `join/index.html` has the CSP meta element before the inline script, and its `sha256-` value equals the SHA-256, computed by the test with `node:crypto`, of the inline script's text; a build without `VITE_ML_SIGNAL_URL` emits no `join/index.html` | [Join page](#join-page); ADR 0006, "Key storage", Limits |
| 15 | P1 63 (P2 part): `shareText` with the English and the German template of P6 contains `location.host` and the words for the paste field that P6's reference text uses; a template without `{host}` throws `RangeError` | ADR 0006, "Share text"; P1 criterion 63 |
| 16 | `shareInvite` calls `navigator.share` only when it exists and `canShare` does not return `false`, and maps `AbortError` to `cancelled`; `copyInvite` maps a missing clipboard to `unsupported`; `createInvite` calls neither (spies) | the task of wave 2; [Sharing and copying](#sharing-and-copying) |
| 17 | B's invite in memory: after B's `answered` record is stored, no value in any object store, compared byte by byte and as base64url text, contains the invite secret or the invite string | ADR 0006, D9 and "Invite link" |

### QR code

| # | Criterion | Source |
|---|---|---|
| 18 | Forced mask, as [Test oracle](#test-oracle), item 1: for versions 1 to 13, masks 0 to 7 and two inputs each, the matrix equals the oracle's module for module | oracle `uqr` 0.1.3 |
| 19 | Automatic mask, item 2: for 200 invite links of 90 to 300 bytes, version and mask equal the oracle's | oracle `uqr` 0.1.3 |
| 20 | Capacity: for each version 1 to 13, an input of the oracle's capacity for that version gets that version, and one byte more gets the next; an input of 332 bytes throws `RangeError`; a 152-byte link gets version 8 | oracle; ADR 0006, "Invite link" |
| 21 | Manual M1: the owner scans a QR code shown by the app on a desktop with the camera of an iPhone; the join page opens and shows the pairing | [Manual tests](#manual-tests) |

### Pairing

| # | Criterion | Source |
|---|---|---|
| 22 | A full pairing of two runners on two stores, with a fake `MailboxPort` written from the P3 spec's mailbox table and rule K2, ends with one contact on each side: equal `pairSecret`, swapped fingerprints, the pairing names as names; no pairing record remains; the mailbox is not deleted | ADR 0006, steps 1 to 8; P1 criterion 52 |
| 23 | P1 57 (P2 part): before activation, `contacts()` of each side is empty after steps 2, 3, 4, 5 and 6; B writes `sasOkB` only after `match`; A writes `sasOkA` only after `match` and a verified `sasOkB`; A stores the contact only after `sasOkA` was accepted; mismatch path: three wrong entries on each side give text C8 on both, A calls `deleteOnce` once, B never, neither stores a contact | ADR 0006, D15, "Abort"; P1 criterion 57 |
| 24 | One-sided abort: when A cancels, B's next read gets `gone` and B ends with C11; when B cancels, B sends nothing and A keeps its record until its own cancel, its third wrong entry or the deadline | ADR 0006, "Abort"; P1 criterion 57 |
| 25 | Deadline: a record loaded at `deadline − 1` stays and one loaded at `deadline` is deleted with an abort; A's open invite checked at `expiresAt` stays and processes a waiting answer, and at `expiresAt + 1` ends with the text `invite-expired` and one `deleteOnce`, also when an answer waits (owner decision R16 of 2026-12-18; before it, `expiresAt + 300,000` and `+ 300,001` without an answer) | ADR 0006, "Deadline and lifetimes"; P1 criterion 57 |
| 26 | P1 59: at each of the five writes, a new runner on the same store, started between the store of the blob and its acknowledgement, writes byte-identical bytes; the fake mailbox answers `slot_taken`, the read shows the same bytes, the write counts as accepted, and the pairing completes on both sides. A `retry` with `notBefore` is resent with the same bytes no earlier than `notBefore` | ADR 0006, "Writes and retries"; P1 criterion 59 |
| 27 | P1 28 (P2 part): a `confirm` write refused as `final taken` ends A's pairing with C11; B's answer write refused as `final taken` gives "invite already used" and deletes B's record; an existing contact with the peer's fingerprint stays byte-identical after a failed `finishPairing` and after each abort, and after a "no" to the replacement | ADR 0006, "Negative tests", "Pairing"; P1 criterion 28 |
| 28 | P1 61, two tabs: two runners in one process share one store and Node's `navigator.locks`; both load a comparison with 0 wrong entries; two wrong entries in each tab end the pairing at the third entry overall; a stale copy cannot store a lower `wrongEntries`, clear `sasMatched`, `peerOkVerified` or `replaceAgreed`, change a stored blob, or store an ended comparison; a typed entry changes only the pairing given to `enterCode` | ADR 0006, "Stored state across tabs"; P1 criterion 61 |
| 29 | Two tabs of B answer the same invite: the second stores nothing, makes no `write` call with a blob of its own, and shows the stored pairing | ADR 0006, step 2 and "Negative tests", "Pairing" |
| 30 | Contact limit: with 95 contacts and 1 pairing record, `createInvite` and `answerInvite` return `contact-limit`, store nothing and call no `MailboxPort` function; with 94 and 1, they proceed | ADR 0006, "Contact limit" |
| 31 | Replacement: with a contact of the peer's fingerprint, the runner asks after `match` and before sealing; "no" ends the pairing with C11 and keeps the old contact; "yes" stores the new pair secret and name and keeps the old `hidePresence` and `ipChoice` | ADR 0006, step 5; [Activation and replacement](#activation-and-replacement) |
| 32 | A's code entries are refused (`acceptsEntries` false) until the `confirm` write was accepted in this run; after a reload they are refused again until the stored confirmation is written once more and accepted | ADR 0006, step 3; P1 spec, "Pairing" |
| 33 | No view and no `StoreChange` carries `sasExpected`; over a full pairing, every emitted view serialised as JSON contains neither the expected code nor the hex or base64url form of any key, capability or blob, except `link` and `qr` in the inviter's open invite | ADR 0006, step 5; P4 spec, "Logging" |

### Crypto addition

| # | Criterion | Source |
|---|---|---|
| 34 | Round trip: the `InviterState`, `PendingPairing` and the two `SasComparison` objects of the first pairing case of `protocol-v1.json`, run through `structuredClone`, restore to objects equal field by field to the originals | P1 spec, "Public API"; layer C vectors |
| 35 | Each check of the table in [Restoring stored pairing state](#restoring-stored-pairing-state) is tested with one value that breaks only that check (a missing field, a wrong type, a length one byte short and one byte long, `wrongEntries` 3, −1, 1.5 and `"1"`, `ended: true`, `sasShown` of 5 and 7 digits and with a letter, an unknown own key, the cross-field cases), and each throws `OnlineCryptoError`; each check is seen red | ADR 0006 sections of [Restoring stored pairing state](#restoring-stored-pairing-state) |
| 36 | A restored comparison with `wrongEntries` 2 returns `mismatch` at the next wrong entry and ends | ADR 0006, step 5 |
| 37 | P1 criteria 38 and 40 still pass: the restore functions throw only `OnlineCryptoError` for stored input, have no `Derand` form, draw no random value and read no clock | P1 spec, criteria 38 and 40 |

### Build

| # | Criterion | Source |
|---|---|---|
| 38 | The measurement build of P4 criterion 4 lists no `fake-indexeddb` or `uqr` source in any chunk, and `web/package.json` lists both only under `devDependencies`, with exact versions | [Supply chain](#supply-chain); `docs/supply-chain.md` |

### Manual tests

| # | Test | Pass |
|---|---|---|
| M1 | QR scan with an iPhone camera (criterion 21) | the join page opens at the app's origin and shows the pairing |
| M2 | The paste field of the installed iPhone app with a link copied in Safari | the pairing starts in the installed app |
| M3 | The share control on an iPhone and on a desktop browser | the system share sheet opens only after the tap; cancelling it changes nothing |
| M4 | A pairing by link in which the iPhone is locked for 10 minutes during the code comparison | after unlocking, the comparison goes on and both sides show "Contact added" |

The owner runs them on real devices; no simulator is used.

## Decided

| Item | Value |
|---|---|
| Location | `web/src/online/contacts/`; tests next to the code; the join page in `web/join/index.html` with the entry `web/src/join-main.ts` |
| Database | `marble-lantern-online`, the five object stores of [Database and object stores](#database-and-object-stores) in version 1, and the store `games` of the P5 spec in version 2 |
| Contact deletion | deletes or keeps the contact's games by the player's answer, which P6 asks for each time; nothing preselects deleting (owner decision R6 of 2026-12-10) |
| QR | hand-written, byte mode, level M, versions 1 to 13; oracle `uqr` as a dev dependency |
| Dev dependencies | `fake-indexeddb` and `uqr`, under [Supply chain](#supply-chain) |
| Crypto addition | `restoreInviterState`, `restorePendingPairing`, `restoreComparison` |
| Reset | sends one delete per A-side pairing record, waits at most 5,000 ms |
| Replacement | keeps `hidePresence` and `ipChoice` of the replaced contact |
| The 5-second reads | issued by P2's runner, carried by P4 |
| Stored online settings | the four fields of `OnlineSettings`; none of them, and no other stored value, starts a connection (owner decision D8) |

Origin: ADR 0006 and ADR 0007 where the sections above cite them; the rest is this spec. Rationale: P4, P5 and P6 need these names before they are built. Limits: the values marked *(proposal)* wait for the owner.

## Left to the builder

- File names and helpers inside `web/src/online/contacts/`.
- The form of the pure machine (a reducer that returns commands, or a set of pure step functions), as long as it does no I/O and its commands cover the effects of [Transitions](#transitions).
- How the consent probe avoids creating the database in each browser, as long as criteria 1 and 2 hold.
- The mechanism that hands the fragment from the inline script to the entry module, within the rules of [Join page](#join-page).
- How the tests generate random interleavings of two tabs, with a seeded generator in the test code.

## Work order

The order of the work of P2 and P4 is in the [P4 spec, "Work order of P2 and P4"](2026-12-08-online-transport.spec.md#work-order-of-p2-and-p4). This phase does steps 1 (with P4), 2 and 2b; it joins P4 in step 4.

## Other documents that must follow

- **P1 spec:** done on 2026-12-08: "Package API" lists the three restore functions and refers to criteria 34 to 37 of this spec.
- **ADR 0006, "Consequences", bullet P2:** the join page, the paste field, the share text, the limit of 96 and the storage of pending pairings are here. The bullet P4 says since 2026-12-08 that P2's runner issues the 5-second reads.
- **ADR 0007, row D14:** the online data on the device live in IndexedDB only; this module writes no `localStorage` key.
- **`docs/supply-chain.md`:** no table change is needed for two dev dependencies in `web/`; the build report records them.
- **P5 spec:** written on 2026-12-10 ([2026-12-10-online-game.spec.md](2026-12-10-online-game.spec.md)). Its section "Storage" defines migration step 2, the store `games`, `OnlineGameRecord` and `GameStorePort`, which this spec's rows for `games`, "Contact deletion" and "Reset of the identity" follow since the owner's decisions of 2026-12-10.
