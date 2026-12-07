# Online mode, next waves: review plan

## Summary

This plan finishes the opt-in online mode of the browser Halma game. Two people who know each other play over a direct,
encrypted connection between their browsers. A small Cloudflare service only helps them find each other and set the
connection up. The setup service, the encryption module and six texts that record your decisions are done and
committed on their own branch. Three gaps remain. The setup service and its specification differ from the encryption
decision record in three points. Pairing does not yet ask for the six-digit codes. The independent byte-exact
protocol checks are missing. Wave 1 finishes the review of the texts, closes these gaps and checks the public part of
the setup service for security. Later waves build contacts, the connection, the game seat and the screens, prepare the
Cloudflare setup without deploying it, and end with two reviews. The work stops for you after wave 1, at the design
review in wave 3, and at the end.

## What you will get

- A consent screen before the first connection. It says plainly: data travel over the internet and may leave the
  European Union (EU). At least your Internet Protocol (IP) address is processed and may be stored there, for example in
  logs and rate limits. A direct connection shows your IP address to your opponent.
- Control without overload: one short consent screen first, details on demand and a full privacy page. The controls are
  off by default: withdraw at any time, "hide my IP" (relay only) and delete everything.
- Contacts that you add by invite link or QR code. The link carries the inviter's fingerprint, which identifies the
  person, and a one-time secret, not the keys; the keys travel through an encrypted mailbox. A pairing is only usable
  after both people type the other's six-digit code. Three wrong entries end it.
- A lobby that shows which of your contacts are online, and a full two-player game against one of them. Nobody sees
  anyone who is not a confirmed contact: there is no directory and no search.
- A direct connection first. If that fails within about 8 seconds, the game uses a relay.
- After a dropped connection, the game continues where it stopped.
- A security check of everything an outsider's request can reach at Cloudflare, including deployment settings and
  packages. You get tests of the public code and one written argument for each of five goals:
  - (a) no unnecessary costs and (b) the service stays available;
  - (c) no remote code execution;
  - (d) only allowed information is passed on, and (e) reliably and on time.
- All new screens in English and German.
- The Cloudflare setup in your infrastructure repository, written and previewed but not deployed.
- Updated documentation and a privacy notice page.

## What will be built

| Part | What it does | Size | Built by |
|---|---|---|---|
| Text closing block | Fixes only the blocking findings in the six texts and the setup-service guide, with fresh readers, at most three rounds | M | a careful writer |
| Setup service update | Revises the specification to match the encryption record and the cap of 200 relay passes a day, then makes the service follow it, test first | M | a careful writer, then a careful helper |
| Code comparison | Holds a new pairing back until both people have typed the other's code | M | a careful helper |
| Independent protocol checks | Builds the byte-exact test values from the decision record alone | M | a careful helper |
| Security review | Looks at the public service once per goal and fixes each confirmed finding after a failing test | M | the strongest analysis helper |
| Informal security proof | Argues each goal on the fixed code and then tries to break the argument | M | the strongest analysis helper |
| Tests of the public service | Adds property tests, fuzzing, a coverage report and a mutation check | L | a careful helper |
| Security argument | Writes down per goal what is claimed, on which assumptions, and what is not claimed | S | a careful writer |
| Contacts and invites | Stores contacts on the device and creates and reads invite links and QR codes | M | a careful helper |
| Connection layer | Tries the direct path, falls back to the relay and encrypts the game channel | L | a careful helper |
| Game integration | Adds a remote player seat, checks every move on both sides, resumes after a drop | L | a careful helper |
| Screen design | Designs consent, contacts, invite, code entry, lobby and connection status for your review | M | a careful designer |
| Screens | Builds the reviewed screens in English and German | M | a coding helper |
| Cloudflare setup | Writes and previews the service setup in a separate working copy, without deploying it | S | a careful helper |
| Documentation | Updates the guides and adds the privacy notice page | S | a careful helper |
| Final reviews | Runs one general review with the pull-request review toolkit and one security review, fixes by severity, then one fresh review | M | a careful helper |

## How it fits together

```mermaid
flowchart LR
  Y["You"] --> C["Consent screen, off by default"]
  C -->|"yes"| O["Online module"]
  K["Contacts and codes on device"] --> O
  O --> G["Game with remote seat"]
  O -->|"encrypted setup messages"| S["Setup service at Cloudflare"]
  S --> P["Opponent's browser"]
  O ==>|"direct, encrypted"| P
  O -.->|"fallback or hide my IP"| R["Relay"]
  R -.-> P
```

## Key code changes

A pairing no longer becomes a contact at once. Both people must confirm the other's code first:

```ts
// Before: finishPairing(handshake): Contact   -- usable at once
// After:  finishPairing(handshake): PendingPairing -- not usable yet
interface PendingPairing {
  myCode: string;        // six digits, shown on this device
  expectedCode: string;  // the code the other device shows
  attemptsLeft: number;  // starts at 3
  theyConfirmed: boolean;
}

function enterTheirCode(p: PendingPairing, typed: string): "ok" | "retry" | "ended" {
  if (typed === p.expectedCode) return "ok";
  p.attemptsLeft -= 1;
  return p.attemptsLeft > 0 ? "retry" : "ended"; // third wrong entry ends it
}

function activateContact(p: PendingPairing, iConfirmed: boolean): Contact | null {
  return iConfirmed && p.theyConfirmed ? toContact(p) : null; // no presence before this
}
```

The setup service closes the three differences that its own specification names before the web app may connect:

```ts
// Before (today's specification): one mailbox that only grows
const MAILBOX = { maxMessages: 8, sharedLifetimeHours: 48 };
const PRESENCE_TOKEN_BYTES = 32;

// After (as the encryption decision record asks)
const MAILBOX = {
  slots: ["offer", "answer", "confirm", "sasOkB", "sasOkA"],
  writeOnce: true,       // a filled slot cannot be overwritten
  secretPerSlot: true,   // each slot is written only with its own secret
  deleteOnRequest: true, // a pairing can delete its mailbox
  sharedLifetimeHours: 48,
};
const PRESENCE_TOKEN_BYTES = 16;
// New: a connection ID per installation; the service closes an older duplicate connection
```

Without a valid, current consent, the online code is never loaded, so no request leaves the page:

```ts
async function openOnlineMode(): Promise<OnlineMode | null> {
  const consent = readStoredConsent();
  if (!consent?.given || consent.version !== CONSENT_VERSION) {
    showConsentScreen(); // off by default
    return null;         // nothing has been sent
  }
  const online = await import("./online-mode"); // first network code loads here
  return online.start(consent);
}
```

## How it gets built

```mermaid
flowchart TD
  T["Wave 1: Text review, closing block"] --> B["Wave 1: Setup spec, then service"]
  T --> C["Wave 1: Code compare and checks"]
  B --> S["Wave 1: Security check, one run"]
  S --> CP1["Checkpoint 1: report to you"]
  C --> CP1
  CP1 --> D["Wave 2: Contacts and connection"]
  D --> F["Wave 3: Game integration"]
  D --> G["Wave 3: Screen design"]
  G --> CP2["Checkpoint 2: you review design"]
  CP2 --> H["Wave 4: Screens EN and DE"]
  F --> I["Wave 4: Cloudflare setup and docs"]
  H --> Z["Final: two reviews, fixes, report"]
  I --> Z
```

Wave 1 starts with the text review. Each part waits for the texts it builds from: the setup service for its
specification and the encryption record, the encryption module for the encryption record and its own specification.
The hosting, language and privacy texts, which nobody builds from, are reviewed in parallel.

Every part gets a written specification before it is built. You stay in charge as the human orchestrator. After your
approval, the work asks you again only at the three checkpoints and before a deploy or a push. A careful designer
designs the screens, and a coding helper builds them.

The security check follows the setup-service update and runs as one workflow. It loads the project's written guides for
tests, coverage, fuzzing and proofs. You approved the strongest analysis helper for this one run only. Four steps:

1. The strongest analysis helper reviews the public service, one look per goal. Each confirmed finding gets a failing
   test, then a fix.
2. The same helper writes an informal proof per goal and tries to break it. A failed proof goes back to step 1, once.
3. Property tests and guided fuzzing check the message parser and the state machines. Each uncovered branch gets a test
   or is shown to be defensive or dead. A mutation check shows that the tests notice small deliberate breakages.
4. A writer, not the analyst, writes the security argument: what is claimed, on which assumptions, and what is not.

## Decisions you can change

- Already decided by you: you accept the audit status of the encryption libraries. Java for the setup service was
  checked, and TypeScript was chosen. Every other open question gets a good guess that the first versions test; the
  defaults below are those guesses.
- Cloudflare plan: free plan first (default) | paid plan from the start
- Online games for three players: later (default) | in this round
- Web address of the online app: its own subdomain, chosen at setup (default). You agreed that settings saved at the old
  address may be lost.
- Relay passes per day: at most 200 (your choice), raised only after the cost alert and the kill switch exist | another
  number
- Depth of the security check: all five goals (default) | only cost, availability and remote code execution
- Strongest analysis helper: only for review and proof (default) | also for the tests (not recommended)

## Risks

- **The weekly usage limit can stop the work again**, as it stopped the text review. Results are committed after each
  workflow run. If this session stays open, Claude Code continues by itself after the limit resets (shown as
  2026-12-08, 09:00 Berlin time). If the session was closed, you restart it, and the committed results stay.
- **An informal proof can overstate.** It is a structured argument, not a machine-checked guarantee, and tests show only
  that the bugs they look for are absent. The security argument names every assumption and what it does not claim.
- **Platform limits and prices can change.** The security argument gives the date and source of each one it relies on.
- **Encryption speed on phones is unknown.** It was measured on a desktop only; the connection tests measure it on a
  phone.
- **iPhone browsers can delete the stored keys** after seven days without use in a normal tab. The app recommends adding
  it to the home screen and shows a warning.
- **Connection tests need two real devices.** You test on iPhones yourself; no simulator is used.
- **Relay traffic is billed by data volume, but the cap counts relay passes.** Under the assumptions of the hosting
  record, one abused pass costs about 0.375 US dollars. In the worst case 200 passes cost about 75 US dollars a day
  until you react. The cap stays at 200 until the cost alert and the kill switch are set up.
- **The legal text is research, not legal advice.**
- **Some high findings stay open on purpose.** Review rounds on the long texts did not converge, so the closing block
  fixes only the blocking findings and lists the rest.

## Out of scope

- Deploying anything and pushing to the shared remote repository.
- Online games for three players, voice, chat and user accounts.
- The hosting alternative, a server at IONOS in Germany. Only the setting that allows a later switch stays.
- The name of your infrastructure repository: this public repository leaves it out on purpose.
- iPhone tests in a simulator.

## How we will know it works

- All test suites pass, and the report gives the number of tests per suite.
- A test proves that without consent no request leaves the page.
- Two browser windows play a full game against a local copy of the setup service, including a dropped and resumed
  connection.
- A pairing fails when the typed codes differ.
- For each of the five security goals there is a written argument with named assumptions.
- Every confirmed security finding has a test that failed before the fix.
- The report gives the branch coverage of the public service, with a reason for each remaining gap, and the result of
  the mutation check.
- Both final reviews are done, and each finding is fixed or listed with a reason.
- A fresh review of the six texts finds no blocking finding.

## Rough time and cost

This estimate is rough. The first batch of code took about 2 hours and 4 million tokens. The text review took about
1.6 hours and 22 million tokens before the weekly limit stopped it. The security check needs about 2 to 4 hours and 8
to 20 million tokens, most of it for the strongest analysis helper. All remaining work needs about 7 to 14 hours of run
time and 28 to 65 million tokens, not counting your time at the checkpoints.
