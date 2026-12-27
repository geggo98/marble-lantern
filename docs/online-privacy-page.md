# Privacy notice page: text in English and German

**TL;DR:** This file holds the text of the privacy notice page, layer 3 of [ADR 0007](adr/0007-online-consent-and-privacy-notice.md#layers), in English and German. Phase P6 builds the page from it in slice 6 of the [P6 spec](plans/2026-12-15-online-ui.spec.md#build-order) (component `PrivacyNoticePage`, state 2.6): one page per language, reachable from the footer, the About page, the consent screen (layer 1), its details (layer 2, W-DETAILS) and the "Online privacy" settings. The text follows the 16 headings of the ADR's [outline](adr/0007-online-consent-and-privacy-notice.md#outline-of-the-privacy-notice-page) and repeats the facts of W-DETAILS and of the ADR's data inventory, in plain words. It is not legal advice, and no lawyer has checked it: ADR 0007 recommends a check of its points L1 to L6, and on 2026-12-26 the owner decided to go live without it ([owner decisions](adr/0007-online-consent-and-privacy-notice.md#owner-decisions-this-adr-builds-on), row 11). The operator's details are placeholders that the build fills in.

## For maintainers

This section is not part of the page.

- **Sources.** ADR 0007: the sections "Data inventory", "Legal analysis", "Layers", "Controls", "Consent record and versioning", "Outline of the privacy notice page", and the draft texts W-CONSENT, W-DETAILS, W-GLOBAL and W-AGE, as of 2026-12-26. Where this page and ADR 0007 differ, ADR 0007 decides, and this page follows it.
- **Placeholders.** Angle brackets hold the operator's details, which the build fills in from the values file, a JSON file outside the repository that `ML_PRIVACY_VALUES_FILE` names (ADR 0007, open question 3; [runbook](online-deploy-runbook.md#pre-flight-checklist), step 11). Square brackets hold values that the app fills in from the constants of "Consent record and versioning".

| Placeholder | Filled in by | Value |
|---|---|---|
| `<operator name>`, `<postal address>`, `<contact address>` | the build | the operator's name, postal address and contact address (open question 3) |
| `<app origin>`, `<host of the app>` | the build | the web address of the network version and the company that hosts it: Cloudflare (Worker with static assets), owner decision of 2026-12-19 (ADR 0007, row D1). Headings 1, 3, 5, 6 and 7 also name Cloudflare outside this placeholder, so another host needs new texts, not only another value |
| `<supervisory authority>` | the build | the data protection authority of the operator's state, with its address (open question 4) |
| [n].[r], [date] | the app | the consent version, the text revision and the date of the text revision |
| [DPF date] | the app | the date of the last check of Cloudflare's entry in the Data Privacy Framework list |

- **Scope.** The page covers the network version, the build with the online mode, and only that build shows it. The offline build on GitHub Pages has no privacy notice and no imprint (owner's decision of 2026-12-26; ADR 0007, [owner decisions](adr/0007-online-consent-and-privacy-notice.md#owner-decisions-this-adr-builds-on), row 12). The page therefore does not name GitHub.
- **Consent text.** Headings 2 and 4 to 15 are consent text: a change there raises at least the text revision, and a material change raises the consent version (ADR 0007, "Consent record and versioning"). Headings 1, 3 and 16 cover the summary, the static app and the imprint; a change there raises only the text revision. The hash in `web/src/online/consent.ts` covers the `online.consent.` keys and headings 2 and 4 to 15 of this page, so every change of a consent text changes it.
- **Facts that may still change.** One statement rests on a check that has not run, two on the deployed configuration, one on a choice of phase P7, and one on a proposal of phase P6. "The game server writes no logs" (heading 13) holds only if check P7-1 of the [signalling spec](plans/2026-12-06-signal-worker.spec.md#checks-for-phase-p7) passes. "The operator keeps no log" of the page loads (heading 3) holds only while the app Worker runs no code for a page load and its observability, with logs, traces and issues, is off (ADR 0007, row D1). "The app sets no cookies" and "no analytics" (heading 3) hold only while Cloudflare adds nothing to the page: Cloudflare enables Web Analytics by default on domains of the Free plan, and three settings of the zone must be off; all three were off in the owner's dashboard on 2026-12-26 (ADR 0007, [Consequences](adr/0007-online-consent-and-privacy-notice.md#consequences), "Additions of Cloudflare to the page"; [runbook](online-deploy-runbook.md#pre-flight-checklist), step 10). The times of the record of a relayed game (headings 4 and 7) follow the code of commit `d8eebe6` of 2026-12-15 (ADR 0007, rows D3, D4 and D18). An alarm of the Durable Object clears the scrambled address of the room's opener; it is set for at most 300 seconds after the room's end. It deletes the day record at the later of 00:00 UTC (Coordinated Universal Time) at the end of its day and the room's end, once no connection holds the pair's code. Cloudflare runs an alarm "at or after the scheduled time" and names no longest delay ([alarms](https://developers.cloudflare.com/durable-objects/api/alarms/), read on 2026-12-26), and nobody has measured the delay on the edge. The texts therefore say "about 5 minutes". If the code changes, headings 4 and 7 and W-DETAILS change with it. For finished games (heading 7), the check "when you open the online part of the app" is a proposal: state 12.5 of the [P6 spec](plans/2026-12-15-online-ui.spec.md#flow-12-finished-games). Until P6 builds it, the app checks only when a game ends and when a tab goes online. Phase P7 tries the jurisdiction `eu` for the Durable Object and records the result in [`signal/README.md`](../signal/README.md#decision-jurisdiction-of-the-durable-object); only if it is used may heading 6 add that the stored pairing data stay in the EU, and giving it up later is a material change.
- **Revision of 2026-12-18.** Heading 7 names the code that the server keeps with each invite, the owner tag of [ADR 0007](adr/0007-online-consent-and-privacy-notice.md#data-inventory), rows D3 and D6, after the owner's answer of that day. No text of this page has been released, so the change goes into version 1.0 itself: the consent version stays 1 and the text revision 0, and [date] is the date of the text that ships first.
- **Revision of 2026-12-19.** Heading 7 says that the server makes the code of an invite with a random key of its own, and how long that key stays: the owner's decision of 2026-12-19, built in commit `149dccd` ([ADR 0007](adr/0007-online-consent-and-privacy-notice.md#data-inventory), rows D3 and D6). The consent version stays 1 and the text revision 0, for the reason that the revision of 2026-12-18 gives.
- **Revision of 2026-12-19, host.** Since the owner's decision of 2026-12-19, a Cloudflare Worker serves the network version (ADR 0007, row D1). Heading 3 says that the page load reaches the host before any question, possibly outside the EU. The revision of 2026-12-26 added what is recorded about it.
- **Revision of 2026-12-26.** Seven changes, each in both languages. The consent version stays 1 and the text revision 0, for the reason that the revision of 2026-12-18 gives.
  - **Records of the page load, and the host.** Cloudflare's documentation was checked on 2026-12-26 (ADR 0007, rows D1 and D11). Heading 3 says three things: the operator keeps no log of the page loads; Cloudflare shows the operator a sample of the requests for up to 31 days; Cloudflare names no period for its own records. The sample covers every web address of the operator's zone, the game server included, so headings 1, 4, 7, 10 and 13 name it too. Headings 1, 5, 6 and 7 name Cloudflare as the host of the app.
  - **The rate-limit counters.** Headings 4 and 7 no longer say that the scrambled IP address stays "up to a minute" after the connection. No Cloudflare source says that a counter ends with its 60-second window, so the texts say that Cloudflare names no period (ADR 0007, row D3).
  - **The Data Privacy Framework.** [DPF date] is 2026-12-26: the list showed Cloudflare, Inc. as "Active" on that day (ADR 0007, [Transfers outside the EU](adr/0007-online-consent-and-privacy-notice.md#transfers-outside-the-eu)).
  - **The times that an alarm keeps.** Headings 4 and 7 said "at the latest 5 minutes" for the scrambled address of the player who asked for the relay, and "at most 10 minutes" for the name of a TURN pass. The alarms are set for exactly these times and run at or after them, so the texts now say "about" ("Facts that may still change" above).
  - **The location of the game server.** Headings 1 and 6 say that the game server has one location for all players, which Cloudflare chooses (ADR 0007, row D4). Before, heading 1 named only the location nearest to the player.
  - **Later downloads.** Headings 1, 3 and 5 say that the host also receives the IP address when the app loads more files later, such as another engine or an update ([`docs/web-ui.md`](web-ui.md#what-is-cached), section "What is cached").
  - **What the operator does with IP addresses.** Headings 3 and 4 say that the operator itself does not collect or store any IP addresses, and for which purposes the operator looks at what Cloudflare shows. The owner approved the German wording on 2026-12-26 (ADR 0007, owner decisions, row 12); the English text follows it. The last purpose, an answer to a person who asks about their own data, was added to it, because heading 10 promises that answer. Heading 13 names the first two purposes for the live view of the requests. The legal basis in heading 4 did not change.
- **Revision of 2026-12-27.** Heading 1, row "How long", said that contacts and games stay on the device until the user deletes them. The app itself deletes finished online games (heading 7), and the browser can remove everything, so the row now says so. Heading 1 is not in the hash, so the hash stays. The consent version stays 1 and the text revision 0: no link leads to the network version yet, so its text counts as not released. [date] is 2026-12-27.
- **Relay mode.** The text names the game server as the relay and TURN as the service that the operator can switch to, as W-DETAILS does (ADR 0007, open question 12). A switch back to TURN therefore needs no new text.

Origin of these rules: ADR 0007, sections "Consent record and versioning" and "Consequences", which give phase P8 the task to write layer 3. Rationale: the page is part of the consent text, so its changes must stay traceable to a version. Limits: the rules cover this page only. Layers 1 and 2 live in the catalogs `web/src/online/i18n/en.json` and `web/src/online/i18n/de.json`.

## English

### 1. At a glance

| | |
|---|---|
| What | Without online mode, the app runs in your browser and sends nothing about you, apart from the requests that load the app and its files (section 3). With online mode, you play with your contacts over the internet. |
| Who | `<operator name>` runs the app and is responsible for your data. Cloudflare runs the server that sends you the app, and the servers of online mode. |
| Where | Cloudflare handles your data at the location nearest to you and at the location of the game server, anywhere in the world, and can send it to the USA. |
| How long | The game server does not save your IP address. Cloudflare does not say how long it keeps IP addresses. It shows the operator a sample of the requests, with their IP addresses, for up to 31 days. Your contacts stay on your device until you delete them or your browser removes them. Finished online games stay there for 90 days, at most 200 of them. If the device runs short of storage, the app deletes the oldest ones earlier. |
| Your choices | Online mode is off until you turn it on, and the app starts offline each time you open it. You can hide your IP address, turn online mode off and delete all online data at any time. |

### 2. Who is responsible

`<operator name>`, `<postal address>`, `<contact address>`.

The operator runs the app as a private person. There is no data protection officer. Write to the contact address for every question about your data.

### 3. Using the app without online mode

When you open the app, your browser loads it from `<app origin>`. The host of the app, `<host of the app>`, receives your IP address, your browser type, the page you request and the time. This happens at every page load, also while the online mode is off, before the app can ask you anything. It happens again when the app later loads more files from there, for example another engine or an update. The server of the host that answers can be in another country, also outside the EU. The host can also use these data for the security of its network. Legal basis: the operator's legitimate interest in delivering the app safely (Article 6(1)(f) of the EU's General Data Protection Regulation, GDPR).

What is recorded about these requests:

- **By the operator:** nothing. The operator keeps no log of them.
- **By Cloudflare, for the operator:** a sample of the requests to the operator's web addresses, with their IP addresses. The operator can see it for up to 31 days. If a security feature of Cloudflare acts on a request, for example blocks it, the operator can see that request too, for the same time.
- **By Cloudflare, for itself:** Cloudflare does not say how long it keeps its own records of these requests.

The operator itself does not collect or store any IP addresses. The operator looks at what Cloudflare shows only to investigate a fault or a case of abuse, or to answer you when you ask about your own data (section 10).

Your browser saves your settings and your games against the engine on your device, in its local storage, and keeps the app files in its cache, so that the app works offline. None of this leaves your device.

The app sets no cookies. It contains no tracking, no analytics, no advertising and no content from other websites. It loads no fonts from other servers.

### 4. Online mode: what happens and why

Online mode is off until you turn it on. Even then, the app starts offline each time you open it, and it connects only when you tap "Go online". While you are online, this happens:

- **The game server** is a Cloudflare server. It gets your IP address, the time, and secret codes that let your contacts find you. It does not save your IP address. To stop abuse, it keeps a scrambled form of it while you are connected, and it counts your requests under this form. Cloudflare does not say how long it keeps these counters. When the game server passes a game on, it also keeps the scrambled form of the player who asked for that. It deletes it about 5 minutes after the relay room ends, or earlier (section 7).
- **The connection helper** (STUN) of Cloudflare gets your IP address, so that your device can find a direct path to each other player.
- **When you add a contact,** the game server keeps encrypted pairing data for at most 49 hours. After that, Cloudflare's backups can bring them back for up to 30 days.
- **When the game server passes a game on,** it gets your encrypted moves, when you play and how much data you send. This happens only when a direct path does not work or when one of you hides the IP address. The server cannot read your moves and does not save them. If the operator switches this relay to Cloudflare's TURN service, TURN gets the IP addresses of the players, when you play and how much data you send; the game itself stays encrypted. The game server then keeps the name of each TURN pass it hands out, for about 10 minutes.
- **The operator** itself does not collect or store any IP addresses. But the operator can see a sample of the requests to the game server, with their IP addresses, for up to 31 days. It is the sample of section 3, which covers the game server too. The operator looks at what Cloudflare shows only to investigate a fault or a case of abuse, or to answer you when you ask about your own data (section 10).
- **The other players** of a game get your IP address, unless you hide it. Their apps get it while the game is set up, also if the game then runs through a Cloudflare server. They also get your moves, end-to-end encrypted, and which move help you use (none, targets or AI): with each of your moves, and whenever you change it. It is what your app reports; their apps save it with the game.
- **When three people play,** the same goes to both other players. The player who challenges you chooses the third player. The challenge shows who it is, and before you accept you can hide your IP address from each of the two.
- **Invite links** let anyone who sees the link try to use it for 24 hours. Show the QR code in person when you can.

Why, and on what legal basis:

- **To let you play online with your contacts:** your consent, Article 6(1)(a) GDPR. You give it with "Turn on online mode" and withdraw it by turning online mode off.
- **To stop abuse,** such as floods of requests: the operator's legitimate interest in keeping the service available and safe, Article 6(1)(f) GDPR. For this the server limits requests per IP address, using the scrambled form of the address, and Cloudflare's firewall blocks requests that exceed the limits. The sample and the blocked requests that the operator can see serve the same interest.

### 5. Who receives data

- **Cloudflare, Inc.,** USA, is the host of the app. It receives the data of section 3 each time your browser loads the app or one of its files from `<app origin>`, also while online mode is off. It also processes the data of online mode. It does both for the operator, under a data processing agreement. Cloudflare also uses network data, among them IP addresses, for its own security, as its own controller; its privacy policy describes this.
- **The other players** of your games: one in a game of two, two in a game of three people. They receive what section 4 says. They are private persons; what their browsers do with your IP address is outside the operator's control.
- **Anyone you share a link with:** an invite link gives access to a pairing for 24 hours; a game link shows the moves of a game, without names.
- **Nobody else.** The operator does not sell your data and shows no advertising.

### 6. Data outside the EU

**⚠ Your data can leave your country and the EU**

Cloudflare is a US company with servers all over the world. Your IP address goes to the Cloudflare server nearest to you. That server can be in another country, also outside the EU. Cloudflare can also send data to the USA, where authorities can demand data from US companies.

This is so in online mode, and also when you only load the app. Cloudflare is the host of `<app origin>`, so your IP address goes to a Cloudflare server before you turn anything on (section 3). The game server keeps its data and passes them on at one location for all players. Cloudflare chooses this location, and it need not be the one nearest to you.

The EU has decided that US companies on the "Data Privacy Framework" list protect data well enough (adequacy decision of 10 July 2023). Cloudflare is on that list (checked on [DPF date]). A court case against this decision is open before the Court of Justice of the EU (case C-703/25 P). If the decision falls, Cloudflare's data processing agreement uses the EU's standard contractual clauses instead. You can read them in Cloudflare's data processing addendum, which Cloudflare publishes.

### 7. How long data are kept

| Data | Who keeps it | How long |
|---|---|---|
| Your IP address when you load the app | Cloudflare, as host of the app | Cloudflare does not say |
| Your IP address at Cloudflare's servers, at STUN and, if the operator switches to it, at TURN | Cloudflare | Cloudflare does not say |
| The scrambled form of your IP address | the game server; in the counters of your requests, Cloudflare | the game server: while you are connected. If you asked the server to pass a game on: until the relay room ends, and about 5 minutes after, see the row after next. The counters: Cloudflare does not say |
| The codes that let your contacts find you, and your connection | the game server | until the connection ends; the code of a pair whose game the server passed on stays longer, see the next row |
| A game that the game server passes on | the game server | the game is not saved. In its memory the server keeps a record of the pair of players. The record holds the pair's code for that day, how much data the pair sent through it that day, and the scrambled IP address of the player who asked for the relay. The server deletes the scrambled address about 5 minutes after the relay room ends, or earlier. A room ends at most 2 hours after it was opened or last extended. The server deletes the rest of the record at midnight UTC (Coordinated Universal Time) at the end of that day, or when the room ends if that is later. If one of you is still connected with that day's code then, the record goes when you have both left. A restart of the server, or its need for space, can delete the record earlier |
| Encrypted pairing data | the game server | at most 49 hours; Cloudflare's backups can bring them back for up to 30 days after that |
| When you create an invite: a short code of 8 bytes, made from the scrambled form of your IP address and a random key. The server makes the key itself and keeps it only in its own storage. It uses one key for new invites for at most 49 hours, then makes a new one. While one key is in use, the same internet address gets the same code. The code holds neither your IP address nor its scrambled form. To work out the code of an IP address, one needs the key and a secret of the server together; only someone who controls the server can get both. The server uses the code only to limit each internet address to 20 open invites | the game server | the code: as long as the encrypted pairing data of the invite, at most 49 hours. The key: until no open invite needs it, at most 98 hours (about 4 days) after the server made it. Cloudflare's backups can bring both back for up to 30 days after that |
| A sample of the requests to the app and to the game server, with their IP addresses | Cloudflare; the operator can see it | up to 31 days |
| Requests that the firewall blocked, with their IP address | Cloudflare; the operator can see them | up to 31 days |
| Cloudflare's own network data | Cloudflare | Cloudflare does not say |
| Your online identity, contacts, settings and consent record | your device | until you delete them, or your browser removes them |
| Finished online games | your device | 90 days after their end, at most 200; the oldest go first when the device runs short of storage. The app deletes them at its next check after that. It checks when a game ends, when you go online, and when you open the online part of the app |
| The moves of a game in the page address | your browser history | until you clear your browser history |

### 8. Data on your device

When you turn online mode on, this device saves:

- your online identity (a secret key),
- your contacts, with the names you gave them,
- your online games with all their moves and the move help of each move; finished games for 90 days, at most 200, and the oldest go first when the device runs short of storage,
- your online settings, and a note of what you agreed to.

These data stay on your device and never reach the operator. The app saves nothing for online mode before you turn it on. Saving them needs no separate consent, because they are strictly necessary for the service you asked for (§ 25(2) no. 2 of the German Telekommunikation-Digitale-Dienste-Datenschutz-Gesetz, TDDDG).

The moves of a game also stand in the page address, so your browser history keeps them, without names. "Delete all online data" does not clear your browser history.

Backups of your device can contain these data too. Anyone with such a backup could pretend to be you to your contacts. If you lose a device or a backup, use "Reset online identity". On iPhone and iPad, Safari can delete these data if you do not use the app for a while. Add the app to your Home Screen to keep them.

To delete the data: use "Delete all online data" in Settings › Online privacy, or clear the site data of the app in your browser.

### 9. Your choices

In Settings › Online privacy:

- **Go online and go offline.** The lobby has the same buttons. The app starts offline each time you open it.
- **Turn online mode off.** The app closes every connection at once and sends nothing more. You then choose to keep your data for later or to delete them.
- **Hide your IP address in all games.** Every game then runs through a Cloudflare server, and the other players do not see your address. Games can be a little slower.
- **Show me online only in the lobby.** Your contacts see you online only while the lobby is open, a pairing screen is open, or a game runs.
- **Delete all online data.** This deletes your online identity, your contacts, your open invites, your online games and your online settings on this device. You cannot undo it.
- **Reset online identity.** This creates a new identity and deletes your contacts; your games stay.

On the page of a contact:

- **Hide your IP address in games with this contact.**
- **Hide from this contact.** Neither of you sees the other online, and you cannot play each other.
- **Delete this contact.** The app asks whether your games with this contact go too.

In the list of finished games: delete one game, or all of them.

### 10. Your rights

You have the right to access your data, to have them corrected or deleted, to restrict their processing, and to receive them in a common format (Articles 15 to 18 and 20 GDPR). You can object at any time to the processing for abuse protection (Article 21 GDPR). You can withdraw your consent at any time, without affecting the lawfulness of processing based on consent before its withdrawal (Article 7(3) GDPR): turn online mode off.

The operator cannot identify you: there are no accounts, and the game server keeps no IP address. Most of your data lie only on your device, where the choices of section 9 let you see and delete them. If you give the operator your IP address and a time, the operator can look for your requests in what Cloudflare shows of the last 31 days: the sample and the blocked requests (section 7). The operator can then answer you (Article 11(2) GDPR).

Write to `<contact address>`. You also have the right to complain to a data protection authority, for example `<supervisory authority>`.

### 11. Is it required?

No. You do not have to turn on online mode. Without it, the app works as before: you play against the engine or with others on the same device.

### 12. Children

Online mode is not meant for children under 16 without the agreement of a parent or guardian. The app does not ask for your age and does not save it.

### 13. Security

- Your moves, the challenges and the pairing data are end-to-end encrypted between the players' apps. Neither Cloudflare nor the operator can read them.
- During pairing, both of you type a 6-digit code from the other device. So each device can check that it paired with the other one and not with someone in between.
- The game server writes no logs. While the operator investigates a fault or a case of abuse, the operator can watch the requests live, with their IP addresses; nothing of that is saved. Cloudflare shows the operator a sample of the requests, and the requests that the firewall blocked, for up to 31 days (section 7). Cloudflare also uses network data for its own security.
- What stays visible: your IP address to Cloudflare and, unless you hide it, to the other players; and when you are online and how much data you send.
- Backups of your device can contain your online identity (section 8).

### 14. No automated decisions

The app makes no automated decisions about you and creates no profile of you.

### 15. Changes to this notice

This is text version [n].[r] of [date]. When online mode starts to handle your data differently, for example with a new recipient or a longer storage period, the app asks you again before it connects. Smaller changes, such as clearer wording, get a new text revision without a new question.

Changes:

- 1.0, [date]: first version.

### 16. Imprint

`<operator name>`, `<postal address>`, `<contact address>`.

## Deutsch

### 1. Auf einen Blick

| | |
|---|---|
| Was | Ohne Online-Modus läuft die App in deinem Browser und sendet nichts über dich, abgesehen von den Anfragen, die die App und ihre Dateien laden (Abschnitt 3). Mit Online-Modus spielst du über das Internet mit deinen Kontakten. |
| Wer | `<operator name>` betreibt die App und ist für deine Daten verantwortlich. Cloudflare betreibt den Server, der dir die App schickt, und die Server des Online-Modus. |
| Wo | Cloudflare verarbeitet deine Daten am Standort, der dir am nächsten ist, und am Standort des Spielservers, überall auf der Welt, und kann sie in die USA schicken. |
| Wie lange | Der Spielserver speichert deine IP-Adresse nicht. Cloudflare sagt nicht, wie lange es IP-Adressen speichert. Es zeigt dem Betreiber bis zu 31 Tage lang eine Stichprobe der Anfragen, mit ihren IP-Adressen. Deine Kontakte bleiben auf deinem Gerät, bis du sie löschst oder dein Browser sie entfernt. Beendete Online-Spiele bleiben dort 90 Tage, höchstens 200 davon. Wird der Speicher des Geräts knapp, löscht die App die ältesten früher. |
| Deine Möglichkeiten | Der Online-Modus ist aus, bis du ihn einschaltest, und die App startet jedes Mal offline. Du kannst jederzeit deine IP-Adresse verbergen, den Online-Modus ausschalten und alle Online-Daten löschen. |

### 2. Wer verantwortlich ist

`<operator name>`, `<postal address>`, `<contact address>`.

Der Betreiber betreibt die App als Privatperson. Es gibt keinen Datenschutzbeauftragten. Schreib bei jeder Frage zu deinen Daten an die Kontaktadresse.

### 3. Die App ohne Online-Modus

Wenn du die App öffnest, lädt dein Browser sie von `<app origin>`. Der Hoster der App, `<host of the app>`, bekommt dabei deine IP-Adresse, deinen Browsertyp, die aufgerufene Seite und die Uhrzeit. Das geschieht bei jedem Laden der Seite, auch wenn der Online-Modus aus ist, also bevor die App dich etwas fragen kann. Es geschieht wieder, wenn die App später weitere Dateien von dort lädt, zum Beispiel eine andere Engine oder eine Aktualisierung. Der Server des Hosters, der antwortet, kann in einem anderen Land stehen, auch außerhalb der EU. Der Hoster kann diese Daten auch für die Sicherheit seines Netzes nutzen. Rechtsgrundlage: das berechtigte Interesse des Betreibers, die App sicher auszuliefern (Art. 6 Abs. 1 Buchstabe f der Datenschutz-Grundverordnung, DSGVO).

Was über diese Anfragen aufgezeichnet wird:

- **Vom Betreiber:** nichts. Der Betreiber führt kein Protokoll darüber.
- **Von Cloudflare, für den Betreiber:** eine Stichprobe der Anfragen an die Webadressen des Betreibers, mit ihren IP-Adressen. Der Betreiber kann sie bis zu 31 Tage lang sehen. Wenn eine Sicherheitsfunktion von Cloudflare in eine Anfrage eingreift, sie zum Beispiel blockiert, kann der Betreiber auch diese Anfrage sehen, ebenso lange.
- **Von Cloudflare, für sich selbst:** Cloudflare sagt nicht, wie lange es seine eigenen Aufzeichnungen über diese Anfragen speichert.

Der Betreiber erhebt und speichert selbst keine IP-Adressen. Was Cloudflare ihm anzeigt, sieht er sich nur an, um eine Störung oder einen Missbrauch zu untersuchen oder um dir zu antworten, wenn du nach deinen eigenen Daten fragst (Abschnitt 10).

Dein Browser speichert deine Einstellungen und deine Spiele gegen die Engine auf deinem Gerät, in seinem lokalen Speicher, und hält die Dateien der App in seinem Cache, damit die App offline funktioniert. Nichts davon verlässt dein Gerät.

Die App setzt keine Cookies. Sie enthält kein Tracking, keine Analyse, keine Werbung und keine Inhalte anderer Websites. Sie lädt keine Schriften von anderen Servern.

### 4. Online-Modus: was passiert und warum

Der Online-Modus ist aus, bis du ihn einschaltest. Auch danach startet die App jedes Mal offline und verbindet sich erst, wenn du auf „Online gehen“ tippst. Solange du online bist, passiert Folgendes:

- **Der Spielserver** ist ein Server von Cloudflare. Er bekommt deine IP-Adresse, die Uhrzeit und geheime Codes, über die dich deine Kontakte finden. Er speichert deine IP-Adresse nicht. Um Missbrauch zu stoppen, behält er eine unkenntlich gemachte Form davon, solange du verbunden bist, und zählt deine Anfragen unter dieser Form. Cloudflare sagt nicht, wie lange es diese Zähler speichert. Wenn der Spielserver ein Spiel weiterleitet, behält er auch die unkenntlich gemachte Form des Spielers, der darum gebeten hat. Er löscht sie etwa 5 Minuten, nachdem der Weiterleitungsraum endet, oder früher (Abschnitt 7).
- **Der Verbindungshelfer** (STUN) von Cloudflare bekommt deine IP-Adresse. So findet dein Gerät einen direkten Weg zu jedem Mitspieler.
- **Wenn du einen Kontakt hinzufügst,** hält der Spielserver verschlüsselte Daten dafür höchstens 49 Stunden. Danach können Sicherungen von Cloudflare sie noch bis zu 30 Tage lang zurückholen.
- **Wenn der Spielserver ein Spiel weiterleitet,** bekommt er deine verschlüsselten Züge, wann ihr spielt und wie viele Daten ihr sendet. Das passiert nur, wenn kein direkter Weg klappt oder wenn einer von euch seine IP-Adresse verbirgt. Der Server kann deine Züge nicht lesen und speichert sie nicht. Stellt der Betreiber diese Weiterleitung auf den TURN-Dienst von Cloudflare um, bekommt TURN die IP-Adressen der Spieler, wann ihr spielt und wie viele Daten ihr sendet; das Spiel selbst bleibt verschlüsselt. Der Spielserver behält dann den Namen jedes TURN-Zugangs, den er ausgibt, etwa 10 Minuten lang.
- **Der Betreiber** erhebt und speichert selbst keine IP-Adressen. Er kann aber bis zu 31 Tage lang eine Stichprobe der Anfragen an den Spielserver sehen, mit ihren IP-Adressen. Es ist die Stichprobe aus Abschnitt 3; sie umfasst auch den Spielserver. Was Cloudflare ihm anzeigt, sieht er sich nur an, um eine Störung oder einen Missbrauch zu untersuchen oder um dir zu antworten, wenn du nach deinen eigenen Daten fragst (Abschnitt 10).
- **Deine Mitspieler** bekommen deine IP-Adresse, wenn du sie nicht verbirgst. Ihre Apps bekommen sie, während das Spiel aufgebaut wird, auch wenn das Spiel dann über einen Server von Cloudflare läuft. Sie bekommen außerdem deine Züge, Ende-zu-Ende-verschlüsselt, und welche Zughilfe du nutzt (keine, Zielfelder oder KI): mit jedem deiner Züge und bei jeder Änderung. Das meldet deine App; die Apps deiner Mitspieler speichern es mit dem Spiel.
- **Spielen drei Menschen,** geht dasselbe an beide anderen. Wer dich herausfordert, wählt den dritten Spieler aus. Die Herausforderung zeigt, wer es ist, und vor dem Annehmen kannst du deine IP-Adresse vor jedem der beiden verbergen.
- **Einladungslinks:** Wer deinen Link sieht, kann ihn 24 Stunden lang ausprobieren. Zeig lieber den QR-Code, wenn ihr euch trefft.

Warum, und auf welcher Rechtsgrundlage:

- **Damit du online mit deinen Kontakten spielen kannst:** deine Einwilligung, Art. 6 Abs. 1 Buchstabe a DSGVO. Du gibst sie mit „Online-Modus einschalten“ und widerrufst sie, indem du den Online-Modus ausschaltest.
- **Um Missbrauch zu stoppen,** etwa eine Flut von Anfragen: das berechtigte Interesse des Betreibers, den Dienst verfügbar und sicher zu halten, Art. 6 Abs. 1 Buchstabe f DSGVO. Dafür begrenzt der Server die Anfragen je IP-Adresse, mit der unkenntlich gemachten Form der Adresse, und die Firewall von Cloudflare blockiert Anfragen über diesen Grenzen. Demselben Interesse dienen die Stichprobe und die blockierten Anfragen, die der Betreiber sehen kann.

### 5. Wer Daten erhält

- **Cloudflare, Inc.,** USA, ist der Hoster der App. Es bekommt die Daten aus Abschnitt 3 jedes Mal, wenn dein Browser die App oder eine ihrer Dateien von `<app origin>` lädt, auch wenn der Online-Modus aus ist. Außerdem verarbeitet es die Daten des Online-Modus. Beides tut es im Auftrag des Betreibers, auf Grundlage eines Vertrags zur Auftragsverarbeitung. Cloudflare nutzt Netzwerkdaten, darunter IP-Adressen, außerdem für seine eigene Sicherheit, als eigener Verantwortlicher; das beschreibt seine Datenschutzerklärung.
- **Die Mitspieler** deiner Spiele: einer in einem Spiel zu zweit, zwei in einem Spiel zu dritt. Sie bekommen, was Abschnitt 4 nennt. Sie sind Privatpersonen; was ihre Browser mit deiner IP-Adresse tun, liegt außerhalb der Kontrolle des Betreibers.
- **Alle, mit denen du einen Link teilst:** Ein Einladungslink öffnet 24 Stunden lang den Zugang zu einer Kopplung; ein Spiel-Link zeigt die Züge eines Spiels, ohne Namen.
- **Sonst niemand.** Der Betreiber verkauft deine Daten nicht und zeigt keine Werbung.

### 6. Daten außerhalb der EU

**⚠ Deine Daten können dein Land und die EU verlassen**

Cloudflare ist eine Firma aus den USA mit Servern auf der ganzen Welt. Deine IP-Adresse geht an den Cloudflare-Server, der dir am nächsten ist. Dieser Server kann in einem anderen Land stehen, auch außerhalb der EU. Cloudflare kann Daten auch in die USA schicken. Dort können Behörden Daten von US-Firmen verlangen.

Das gilt im Online-Modus und auch, wenn du nur die App lädst. Cloudflare ist der Hoster von `<app origin>`, deshalb geht deine IP-Adresse an einen Cloudflare-Server, bevor du etwas einschaltest (Abschnitt 3). Der Spielserver hält seine Daten an einem einzigen Standort für alle Spieler und leitet sie dort weiter. Diesen Standort wählt Cloudflare aus, und er muss nicht der sein, der dir am nächsten ist.

Die EU hat entschieden: US-Firmen auf der Liste des „Data Privacy Framework“ schützen Daten ausreichend (Angemessenheitsbeschluss vom 10. Juli 2023). Cloudflare steht auf dieser Liste (geprüft am [DPF date]). Gegen diese Entscheidung läuft ein Verfahren vor dem Gerichtshof der EU (Rechtssache C-703/25 P). Fällt die Entscheidung, gelten in Cloudflares Vertrag zur Auftragsverarbeitung stattdessen die Standardvertragsklauseln der EU. Du kannst sie in Cloudflares Zusatzvereinbarung zur Auftragsverarbeitung nachlesen, die Cloudflare veröffentlicht.

### 7. Wie lange Daten gespeichert werden

| Daten | Wer sie speichert | Wie lange |
|---|---|---|
| Deine IP-Adresse beim Laden der App | Cloudflare, als Hoster der App | Cloudflare sagt es nicht |
| Deine IP-Adresse bei den Servern von Cloudflare, bei STUN und, wenn der Betreiber darauf umstellt, bei TURN | Cloudflare | Cloudflare sagt es nicht |
| Die unkenntlich gemachte Form deiner IP-Adresse | der Spielserver; in den Zählern deiner Anfragen Cloudflare | der Spielserver: solange du verbunden bist. Wenn du den Server gebeten hast, ein Spiel weiterzuleiten: bis der Weiterleitungsraum endet, und etwa 5 Minuten danach, siehe die übernächste Zeile. Die Zähler: Cloudflare sagt es nicht |
| Die Codes, über die dich deine Kontakte finden, und deine Verbindung | der Spielserver | bis die Verbindung endet; der Code eines Paares, dessen Spiel der Server weitergeleitet hat, bleibt länger, siehe die nächste Zeile |
| Ein Spiel, das der Spielserver weiterleitet | der Spielserver | Das Spiel wird nicht gespeichert. In seinem Arbeitsspeicher behält der Server einen Eintrag zum Spielerpaar. Der Eintrag enthält den Code des Paares für diesen Tag, wie viele Daten das Paar an diesem Tag über ihn gesendet hat, und die unkenntlich gemachte IP-Adresse des Spielers, der die Weiterleitung angefragt hat. Die unkenntlich gemachte Adresse löscht der Server etwa 5 Minuten, nachdem der Weiterleitungsraum endet, oder früher. Ein Raum endet höchstens 2 Stunden, nachdem er geöffnet oder zuletzt verlängert wurde. Den Rest des Eintrags löscht der Server um Mitternacht UTC (koordinierte Weltzeit) am Ende dieses Tages, oder wenn der Raum endet, falls das später ist. Ist dann noch einer von euch mit dem Code dieses Tages verbunden, verschwindet der Eintrag, sobald ihr beide gegangen seid. Startet der Server neu oder braucht er den Platz, kann der Eintrag früher verschwinden |
| Verschlüsselte Daten einer Kopplung | der Spielserver | höchstens 49 Stunden; Sicherungen von Cloudflare können sie danach noch bis zu 30 Tage lang zurückholen |
| Wenn du eine Einladung erstellst: ein kurzer Code aus 8 Bytes, gebildet aus der unkenntlich gemachten Form deiner IP-Adresse und einem zufälligen Schlüssel. Den Schlüssel erzeugt der Server selbst und bewahrt ihn nur in seinem eigenen Speicher auf. Einen Schlüssel nutzt er höchstens 49 Stunden lang für neue Einladungen, dann erzeugt er einen neuen. Solange derselbe Schlüssel gilt, bekommt dieselbe Internetadresse denselben Code. Der Code enthält weder deine IP-Adresse noch ihre unkenntlich gemachte Form. Um den Code einer IP-Adresse auszurechnen, braucht man den Schlüssel und ein Geheimnis des Servers zusammen; beides bekommt nur, wer den Server kontrolliert. Der Server nutzt den Code nur, um jede Internetadresse auf 20 offene Einladungen zu begrenzen | der Spielserver | der Code: so lange wie die verschlüsselten Daten der Einladung, höchstens 49 Stunden. Der Schlüssel: bis keine offene Einladung ihn mehr braucht, höchstens 98 Stunden (etwa 4 Tage), nachdem der Server ihn erzeugt hat. Sicherungen von Cloudflare können beide danach noch bis zu 30 Tage lang zurückholen |
| Eine Stichprobe der Anfragen an die App und an den Spielserver, mit ihren IP-Adressen | Cloudflare; der Betreiber kann sie sehen | bis zu 31 Tage |
| Anfragen, die die Firewall blockiert hat, mit ihrer IP-Adresse | Cloudflare; der Betreiber kann sie sehen | bis zu 31 Tage |
| Die eigenen Netzwerkdaten von Cloudflare | Cloudflare | Cloudflare sagt es nicht |
| Deine Online-Identität, Kontakte, Einstellungen und dein Einwilligungsvermerk | dein Gerät | bis du sie löschst oder dein Browser sie entfernt |
| Beendete Online-Spiele | dein Gerät | 90 Tage nach ihrem Ende, höchstens 200; die ältesten gehen zuerst, wenn der Speicher des Geräts knapp wird. Die App löscht sie bei ihrer nächsten Prüfung danach. Sie prüft, wenn ein Spiel endet, wenn du online gehst und wenn du den Online-Teil der App öffnest |
| Die Züge eines Spiels in der Adresse der Seite | dein Browserverlauf | bis du deinen Browserverlauf leerst |

### 8. Daten auf deinem Gerät

Wenn du den Online-Modus einschaltest, speichert dieses Gerät:

- deine Online-Identität (einen geheimen Schlüssel),
- deine Kontakte, mit den Namen, die du ihnen gegeben hast,
- deine Online-Spiele mit allen Zügen und der Zughilfe jedes Zuges; beendete Spiele 90 Tage lang, höchstens 200, und die ältesten gehen zuerst, wenn der Speicher des Geräts knapp wird,
- deine Online-Einstellungen und einen Vermerk, wozu du zugestimmt hast.

Diese Daten bleiben auf deinem Gerät und erreichen den Betreiber nie. Bevor du den Online-Modus einschaltest, speichert die App nichts für ihn. Das Speichern braucht keine eigene Einwilligung, weil es für den Dienst, den du ausdrücklich gewünscht hast, unbedingt erforderlich ist (§ 25 Abs. 2 Nr. 2 Telekommunikation-Digitale-Dienste-Datenschutz-Gesetz, TDDDG).

Die Züge eines Spiels stehen auch in der Adresse der Seite, deshalb behält dein Browserverlauf sie, ohne Namen. „Alle Online-Daten löschen“ leert deinen Browserverlauf nicht.

Auch Sicherungskopien deines Geräts können diese Daten enthalten. Wer so eine Sicherung hat, könnte sich bei deinen Kontakten als du ausgeben. Wenn du ein Gerät oder eine Sicherung verlierst, nutze „Online-Identität zurücksetzen“. Auf iPhone und iPad kann Safari diese Daten löschen, wenn du die App eine Weile nicht nutzt. Füge die App zum Home-Bildschirm hinzu, damit sie bleiben.

So löschst du die Daten: mit „Alle Online-Daten löschen“ unter Einstellungen › Online-Privatsphäre, oder indem du in deinem Browser die Website-Daten der App löschst.

### 9. Deine Möglichkeiten

Unter Einstellungen › Online-Privatsphäre:

- **Online gehen und offline gehen.** Die Lobby hat dieselben Knöpfe. Die App startet jedes Mal offline, wenn du sie öffnest.
- **Online-Modus ausschalten.** Die App beendet sofort jede Verbindung und sendet nichts mehr. Danach wählst du, ob du deine Daten für später behältst oder löschst.
- **IP-Adresse in allen Spielen verbergen.** Jedes Spiel läuft dann über einen Server von Cloudflare, und deine Mitspieler sehen deine Adresse nicht. Spiele können etwas langsamer sein.
- **Nur in der Lobby online zeigen.** Deine Kontakte sehen dich nur online, solange die Lobby oder eine Kopplung offen ist oder ein Spiel läuft.
- **Alle Online-Daten löschen.** Das löscht auf diesem Gerät deine Online-Identität, deine Kontakte, deine offenen Einladungen, deine Online-Spiele und deine Online-Einstellungen. Das lässt sich nicht rückgängig machen.
- **Online-Identität zurücksetzen.** Das erzeugt eine neue Identität und löscht deine Kontakte; deine Spiele bleiben.

Auf der Seite eines Kontakts:

- **IP-Adresse in Spielen mit diesem Kontakt verbergen.**
- **Vor diesem Kontakt verbergen.** Ihr seht einander nicht online und könnt nicht miteinander spielen.
- **Diesen Kontakt löschen.** Die App fragt, ob deine Spiele mit diesem Kontakt mitgehen.

In der Liste der beendeten Spiele: ein Spiel löschen oder alle.

### 10. Deine Rechte

Du hast das Recht auf Auskunft über deine Daten, auf Berichtigung, auf Löschung, auf Einschränkung der Verarbeitung und darauf, deine Daten in einem gängigen Format zu bekommen (Art. 15 bis 18 und 20 DSGVO). Du kannst der Verarbeitung zum Schutz vor Missbrauch jederzeit widersprechen (Art. 21 DSGVO). Du kannst deine Einwilligung jederzeit widerrufen, ohne dass die Rechtmäßigkeit der bis zum Widerruf erfolgten Verarbeitung berührt wird (Art. 7 Abs. 3 DSGVO): Schalte den Online-Modus aus.

Der Betreiber kann dich nicht identifizieren: Es gibt keine Konten, und der Spielserver speichert keine IP-Adresse. Die meisten deiner Daten liegen nur auf deinem Gerät; dort kannst du sie mit den Möglichkeiten aus Abschnitt 9 ansehen und löschen. Nennst du dem Betreiber deine IP-Adresse und eine Uhrzeit, kann er nach deinen Anfragen in dem suchen, was Cloudflare ihm über die letzten 31 Tage zeigt: in der Stichprobe und bei den blockierten Anfragen (Abschnitt 7). Dann kann er dir antworten (Art. 11 Abs. 2 DSGVO).

Schreib an `<contact address>`. Du hast außerdem das Recht, dich bei einer Datenschutz-Aufsichtsbehörde zu beschweren, zum Beispiel bei `<supervisory authority>`.

### 11. Musst du das?

Nein. Du musst den Online-Modus nicht einschalten. Ohne ihn funktioniert die App wie bisher: Du spielst gegen die Engine oder mit anderen am selben Gerät.

### 12. Kinder

Der Online-Modus ist nicht für Kinder unter 16 gedacht, wenn kein Elternteil und keine andere sorgeberechtigte Person zugestimmt hat. Die App fragt nicht nach deinem Alter und speichert es nicht.

### 13. Sicherheit

- Deine Züge, die Herausforderungen und die Daten einer Kopplung sind zwischen den Apps der Spieler Ende-zu-Ende-verschlüsselt. Weder Cloudflare noch der Betreiber können sie lesen.
- Beim Koppeln tippt ihr beide einen 6-stelligen Code vom anderen Gerät ab. So kann jedes Gerät prüfen, dass es mit dem anderen gekoppelt ist und nicht mit jemandem dazwischen.
- Der Spielserver schreibt keine Protokolle. Während der Betreiber eine Störung oder einen Missbrauch untersucht, kann er die Anfragen live verfolgen, mit ihren IP-Adressen; davon wird nichts gespeichert. Cloudflare zeigt dem Betreiber bis zu 31 Tage lang eine Stichprobe der Anfragen und die Anfragen, die die Firewall blockiert hat (Abschnitt 7). Cloudflare nutzt Netzwerkdaten außerdem für seine eigene Sicherheit.
- Was sichtbar bleibt: deine IP-Adresse für Cloudflare und, wenn du sie nicht verbirgst, für deine Mitspieler; außerdem, wann du online bist und wie viele Daten du sendest.
- Sicherungskopien deines Geräts können deine Online-Identität enthalten (Abschnitt 8).

### 14. Keine automatisierten Entscheidungen

Die App trifft keine automatisierten Entscheidungen über dich und legt kein Profil von dir an.

### 15. Änderungen

Dies ist die Textversion [n].[r] vom [date]. Wenn der Online-Modus anders mit deinen Daten umgeht, etwa mit einem neuen Empfänger oder einer längeren Speicherdauer, fragt dich die App erneut, bevor sie sich verbindet. Kleinere Änderungen, etwa eine klarere Formulierung, bekommen eine neue Textrevision ohne neue Frage.

Änderungen:

- 1.0, [date]: erste Fassung.

### 16. Impressum

`<operator name>`, `<postal address>`, `<contact address>`.
