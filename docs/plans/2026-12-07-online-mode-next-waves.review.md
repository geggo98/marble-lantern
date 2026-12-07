# Online mode, next waves: review plan

## Summary

This plan finishes the online mode of the browser Halma game. The online mode is opt-in. Two people who know each other
play over a direct, encrypted connection between their browsers. A small Cloudflare service only helps them find each
other and set the connection up. The first part is done and committed on its own branch: the setup service, the
encryption module and six texts that record your decisions. Three gaps remain. The setup service still follows the older
text. Pairing does not yet ask both people to compare their six-digit codes. The independent byte-exact protocol checks
are missing. The work below closes these gaps first. Then it checks the public part of the setup service for security
with a review, an informal proof and tests. Then it builds contacts, the connection, the game seat and the screens, prepares
the Cloudflare setup without deploying it, and ends with two reviews. The work stops for you three times: after wave 1,
at the design review in wave 3, and at the end.

## What you will get

- A consent screen before the first connection. It is off by default and you can withdraw it later. It warns that
  processing is global and may happen outside the EU, that at least your IP address is processed, and that a direct
  connection shows your IP address to your opponent.
- Contacts that you add by invite link or QR code. A pairing is only usable after both people type the other
  person's six-digit code. After three wrong entries the pairing ends.
- A lobby that shows which of your contacts are online, and a full two-player game against one of them.
- A direct connection first. If that fails within about 8 seconds, the game uses a relay. A "hide my IP" switch uses
  the relay only.
- After a dropped connection, the game continues where it stopped.
- A security check of everything an outsider's request can reach at Cloudflare. That is the web socket and web entry,
  rate limits, presence, relayed messages, invite mailbox and relay credentials. It also covers the deployment settings
  and the packages the service uses. You get tests of the public code and one written argument for each of five goals:
  - (a) no unnecessary costs and (b) the service stays available;
  - (c) no remote code execution;
  - (d) only allowed information is passed on, and (e) reliably and on time.
- All new screens in English and German.
- The Cloudflare setup in your infrastructure repository, written and previewed but not deployed.
- Updated documentation and a privacy notice page.

## What will be built

| Part | What it does | Size | Built by |
|---|---|---|---|
| Text closing block | Fixes only the blocking review findings in the six texts, at most three rounds | M | a careful helper |
| Setup service update | Brings the service in line with its updated text (8 messages, one shared 48-hour lifetime) | M | a careful helper |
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
| Screens | Builds the reviewed screens in English and German | M | a careful helper |
| Cloudflare setup | Writes and previews the service setup in a separate working copy, without deploying it | S | a careful helper |
| Documentation | Updates the guides and adds the privacy notice page | S | a careful helper |
| Final reviews | Runs one general and one security review, fixes by severity, then one fresh review | M | a careful helper |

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

The setup service changes its mailbox limits to match the updated text:

```ts
// Before (older text)
const MAILBOX = { maxMessages: 4, lifetimePerMessageHours: 24 };

// After (updated text)
const MAILBOX = {
  maxMessages: 8,
  sharedLifetimeHours: 48, // one lifetime for the whole mailbox
  slots: "write-once",     // a written slot cannot be overwritten
  secretPerSlot: true,     // writing a slot needs that slot's secret
};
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
  A["Wave 1: Texts, code compare, checks"] --> CP1["Checkpoint 1: report to you"]
  B["Wave 1: Setup service update"] --> S1["Wave 1: Security review, then proof"]
  S1 --> S2["Wave 1: Security tests and argument"]
  S2 --> CP1
  CP1 --> D["Wave 2: Contacts and connection"]
  D --> F["Wave 3: Game integration"]
  D --> G["Wave 3: Screen design"]
  G --> CP2["Checkpoint 2: you review design"]
  CP2 --> H["Wave 4: Screens EN and DE"]
  F --> I["Wave 4: Cloudflare setup and docs"]
  H --> Z["Final: two reviews, fixes, report"]
  I --> Z
```

Parts in the same wave run side by side. After your approval, the work asks you again only at the three checkpoints and
before anything leaves this computer, such as a deploy or a push.

The security check starts when the setup service follows its updated text. You approved the strongest analysis helper
for this one run only. The check has four steps:

1. The strongest analysis helper reviews the public service, one independent look per goal. Each confirmed finding gets
   a failing test, then a fix.
2. The same helper writes an informal proof per goal on the fixed code. Each proof gives the claim, its assumptions, the
   argument step by step and the attempts to break it. A failed proof is a finding and goes back to step 1, once.
3. Tests cover the public code as far as possible. Property tests and guided fuzzing check the message parser and the
   state machines. Each uncovered branch gets a test or is shown to be defensive or dead. A mutation check shows that
   the tests notice small deliberate breakages.
4. A writer, not the analyst, writes the security argument. It says what is claimed, on which assumptions, and what is
   not claimed.

## Decisions you can change

- Next step for the text review: closing block, blocking findings only (default) | three more full rounds | stop now
- Cloudflare plan: free plan first (default) | paid plan from the start
- Online games for three players: later (default) | in this round
- Web address of the online app: its own subdomain, chosen at setup (default). You agreed that settings saved at the old
  address may be lost.
- Relay credentials per day: at most 1,000 (default) | another number
- Depth of the security check: all five goals (default) | only cost, availability and remote code execution
- Strongest analysis helper: only for review and proof (default) | also for the tests (not recommended)

## Risks

- **The weekly usage limit can stop the work again**, as it stopped the text review. The strongest analysis helper is
  the most expensive part. Each step is committed, so the work can continue where it stopped.
- **An informal proof can overstate.** It is a structured argument, not a machine-checked guarantee. Its assumptions,
  such as platform behaviour and correct libraries, stay assumptions. Tests show only that the bugs they look for are
  absent. The security argument names every assumption and says what it does not claim.
- **Platform limits and prices can change.** The security argument gives the date and source of each one it relies on.
- **Encryption speed on phones is unknown.** The encryption runs in plain JavaScript and was measured on a desktop only.
  The connection tests will measure it on a phone.
- **iPhone browsers can delete the stored keys** after seven days without use in a normal tab. The app recommends adding
  it to the home screen and shows a warning.
- **Connection tests need two real devices.** You test on iPhones yourself; no simulator is used.
- **Relay traffic is billed by data volume, but the cap counts credentials.** The daily cap, a budget alert and an off
  switch limit the cost.
- **The legal text is research, not legal advice.**
- **Some high findings stay open on purpose.** Review rounds on the long texts did not converge, so the closing block
  fixes only the blocking findings and lists the rest.

## Out of scope

- Deploying anything and pushing to the shared remote repository.
- Online games for three players, voice, chat and user accounts.
- A Java version of the setup service.
- The hosting alternative at the other provider. Only the setting that allows a later switch stays.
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
1.6 hours and 22 million tokens before the weekly limit stopped it. The security check needs about 2 to 4
hours and 8 to 20 million tokens, most of it for the strongest analysis helper. All remaining work needs about 7 to 14
hours of run time and 28 to 65 million tokens. The time you take at the checkpoints is not included.
The weekly limit has already stopped one run, and it can stop this one too.
