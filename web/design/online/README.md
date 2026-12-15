# Design of the online mode

This directory holds the screen design of the opt-in online mode: 148 states in 12 flows, from the offline start to the saved games.
Each state exists in English and German, in the light and the dark theme, and in a phone and a desktop frame.
The design is static HTML and CSS; it uses no framework and loads nothing from the network.
Every state names the spec criterion or the row of an architecture decision record (ADR) that it shows.
The phases, end reasons and draft texts of an online game come from the online-game spec, `docs/plans/2026-12-10-online-game.spec.md`.

Date: 2026-12-10. Status: third draft for the owner's review. It adds the owner decisions R1 to R9 of 2026-12-10.
The relay mode ws is the default (ADR 0008), and a challenge is answered with "Accept" within two minutes of its arrival.
Any position can be continued, and a challenge says whether its game is new or continued.
Finished games keep all their moves.
The drawn states still show the owner decision R9: no engine helps during a live game.
On 2026-12-14 the owner decision R10 replaced R9: move help is allowed, and the co-player sees which help a player uses (R12); see rule 7.
Nobody has built these screens in the app yet.

## Open the design

1. Open `index.html` in a browser, straight from the file system. No server is needed.
2. Use the bar at the top to switch the language between English and German, the theme and the frame.
   The choice stays when you follow a link to another page.
3. Select a state in the list to see it in its flow page.

A URL can also set the three switches, for example `01-start.html?lang=de&theme=dark&view=desktop`.

## Files

| File | Content |
|---|---|
| `index.html` | The list of all flows and states, with the source of each state |
| `01-start.html` | Flow 1: the app starts offline; the "Online" tab; a second tab |
| `02-consent.html` | Flow 2: the iPhone storage warning, consent in three layers, the changed-consent screen, turning the online mode off, deleting all online data |
| `03-connect.html` | Flow 3: going online with the waiting step of the connect delay, also under load |
| `04-contacts.html` | Flow 4: the lobby with presence, the contact page and its controls |
| `05-invite.html` | Flow 5: creating an invite (QR code, link, copy, share), pasting a link, the join page |
| `06-pairing.html` | Flow 6: comparing the two six-digit codes, every outcome |
| `07-challenge.html` | Flow 7: challenging a contact to a new or a continued game, answering a challenge, the IP notice, the relay messages |
| `08-game.html` | Flow 8: the connection strip on the game screen, reconnect, no engine help in a live game (drawn for R9; to be redrawn, rule 7), and the ways a game ends |
| `09-settings.html` | Flow 9: the menu entry and the page "Online privacy", with the costs of both relay modes |
| `10-errors.html` | Flow 10: errors and unavailable states |
| `11-continue.html` | Flow 11: the dialog "Continue this game?" from a finished game, a running game and a link, and the reload |
| `12-saved.html` | Flow 12: the list of finished games: open, copy the link, delete, the storage notice |
| `online.css` | The shared styles. It loads `../tokens.css`, the design tokens of the app |
| `gallery.js` | The three switches of the bar. The screens themselves need no script |
| `_tools/gen/` | The generator: it writes every HTML page, `manifest.json` and this file |
| `_tools/*.mjs`, `_tools/*.cjs` | The screenshot script and the checks |
| `screenshots/` | One PNG per state and combination, listed below. Git ignores this directory |

The classes have three prefixes. `ml-` is an existing component of the app, copied from `web/src/ui` on 2026-12-10.
`ml-ol-` is a new component of the online mode. `mock-` belongs to the gallery only, never to the product.
A comment in `online.css` and in the HTML marks every feature that is not "Baseline Widely available".

The sample contacts are labels that a player would type, such as "Grandma" or "Office".
The web address `game.example` stands for the address of the app, which the owner fills in later.

## Change the design

A script writes every page. Never edit `index.html` or a flow page by hand: the next run overwrites it.

1. Change the generator in `web/design/online/_tools/gen/` or the styles in `online.css`.
   `core.py` holds the shared parts, `flows_a.py` flows 1 to 5, `flows_b.py` flows 6 to 10, `flows_c.py` flows 11 and 12.
2. Write the pages: `python3 web/design/online/_tools/gen/build.py`.
   It needs Python 3 and nothing else, and it finds its paths from its own place.
3. Write the screenshots, from the directory `web/design/online`.
   The script needs Playwright from `web/node_modules`, so run `npm ci` in `web` first.
   The last command needs ImageMagick. It reduces each file to 16 colours without dithering and drops the metadata.
   So all files together stay below 12 megabytes.

   ```sh
   rm -rf screenshots
   node _tools/shots.mjs screenshots en light phone
   node _tools/shots.mjs screenshots de dark phone
   node _tools/shots.mjs screenshots en dark desktop
   node _tools/shots.mjs screenshots de light desktop
   magick mogrify -strip +dither -colors 16 -define png:exclude-chunks=all -define png:compression-level=9 screenshots/*.png
   ```

   Each run prints the problems it found: console errors, requests that leave the file system, and overflow in a frame.
   The four runs and the reduction take about two minutes together.
4. Write this file: `python3 web/design/online/_tools/gen/readme.py`. It counts the states and measures the screenshots.
5. Run the checks of section "Checks" from the directory `web/design/online`.
   `node _tools/targets.cjs targets en` measures the targets; replace `targets` by `reflow320`, `text200` or `spacing`, and `en` by `de`.
   `node _tools/verify.cjs` lists the buttons, strips and live regions of each state.

## Rules that every screen follows

The rules below use the Web Content Accessibility Guidelines 2.1 (WCAG). A success criterion (SC) is one testable rule of WCAG.

1. **The connection strip stands on every screen that holds the connection.**
   The lobby, "Online privacy" and the join page show its full form.
   The invite screens, the code comparison and the challenge dialogs show its compact form under the title.
   The game screen shows its game form above the board.
   Its button slot is always there. "Reconnect" appears while the tab is online but not connected.
   "Go offline" appears in every state of an activated tab.
2. **Presence is shown only while the tab is connected.**
   While the app waits, has lost the connection or was replaced, no contact shows a presence.
   Each one reads "Not known while you are not connected", and none offers "Challenge".
   A second tab that is online through another tab offers no "Challenge" either; a line above its list says why.
3. **No countdown sits in a live region.**
   The strip is a region named by its title. The page has one polite announcer.
   The announcer gets one sentence per change of state.
   A remaining time, such as the connect delay or the two minutes to answer a challenge, is plain text.
4. **A change of state never moves the board.**
   The game form of the strip has one row of a fixed height. It holds an icon, a short title and one button.
   The explanation of a state stands in a note below the action bar. "End game" is always in the action bar.
   An incoming challenge during another game appears as a notice over the top edge of the screen.
5. **"Stopped" is kept for a game that can go on.**
   A game that waits for the other player can go on, and the player on turn may still move.
   A game that is over "has ended". A board that takes no move carries the `inert` attribute, and the status line says why.
6. **Large text reflows.**
   No part of an online screen leaves the frame at 200 % text or at 320 px width. Wider text spacing (SC 1.4.12) breaks nothing either.
   The two groups of the own code wrap under each other. So do a field and its button, and a switch and its label.
7. **Move help is allowed during a live game, and the co-player sees it.**
   Each player picks a guide level as offline. The co-player sees the help level next to the player's name: no help, targets or help by artificial intelligence (AI).
   Each move carries its level, and the move list marks the moves made with AI help with "AI".
   The advantage strip and "Explain this position" count as AI help: below that level, one line takes the place of the strip.
   A finished game and a continuation have all the help, and nothing is reported.
   History: until 2026-12-14 this rule read "No engine helps during a live game against a person" (owner decision R9), replaced by R10 on 2026-12-14.
   The states 8.1 and 8.10 still show the R9 rule, and 11.4 lacks the confirmation that "Continue from here" counts as AI help.
   The help spec, "Other documents that must follow", lists the states to redraw and the new ones.
8. **A challenge says first whether the game is new or continued.**
   A new game has an outlined label with a plus. A continued game has a solid label with a fork and the ply.
   The board of its start position follows. The answer button says "Accept", in German "Annehmen".
9. **A game link holds only moves.**
   "Copy link" and the page address carry the moves and the variant.
   They never carry a name, a contact, a key or an address.
   Every link opens the dialog "Continue this game?", which asks who plays.

Origin: the review of the first draft on 2026-12-10; owner decisions D8, D10 and D11; ADR 0007, rows S14 to S18.
Rules 8 and 9 come from the owner decisions R2, R4 and R5 of 2026-12-10, rule 7 from the owner decisions R10 and R12 of 2026-12-14 (before that, R9 of 2026-12-10).
The online-game spec details them in "Hints and analysis", "Game URL and continuing a position" and "Draft texts for P6".
The help spec, `docs/plans/2026-12-14-online-help-and-three-players.spec.md`, details rule 7 in "Help levels" and "What each side shows".
Further sources: the P4 spec, "Presence" and "One connection per installation"; the online-game spec, "What each side sees" and "Moves while waiting".
Rationale: the first draft showed contacts as online while nothing was connected, and it read a countdown aloud every second.
It also moved the board when the connection changed, and it clipped the own code at 200 % text.
A player must see before the first tap whether a challenge starts a new game or goes on from someone else's position.
Limits: the rules cover the screens of the online mode. The app's own header navigation still overflows at 200 % text; it is not part of this design.
Some texts of flows 11 and 12 are new in this design and have no source in a spec.
The note under each state says which.

## Checks

Each check ran on all 148 states in the phone frame, in English and in German, on 2026-12-10:

| Check | Result |
|---|---|
| Root font size 200 % in a 390 px frame (SC 1.4.4) | no overflow in an online component; the app's header navigation overflows |
| Frame 320 px wide (SC 1.4.10) | no overflow |
| Text spacing of SC 1.4.12 | no overflow |
| Targets below 44 × 44 px | only inline text links: the table of contents of the privacy notice and "Show me how" in the Safari hint |
| Console errors and requests that leave the file system | none |

## Screenshots

Each state has four screenshots, so that every state shows in both frames, both languages and both themes:

| Frame | Language | Theme | File name ends in |
|---|---|---|---|
| Phone, 390 px wide | English | light | `_phone_en_light.png` |
| Phone, 390 px wide | German | dark | `_phone_de_dark.png` |
| Desktop, 1100 px wide | English | dark | `_desktop_en_dark.png` |
| Desktop, 1100 px wide | German | light | `_desktop_de_light.png` |

The file name starts with the state, for example `06-07_phone_en_light.png` for state 6.7.
All 592 files together are 11.3 megabytes; each is reduced to 16 colours without dithering. They stay out of Git; section "Change the design" says how to write them.
The other four combinations are not stored, because all eight would need about twice as much.
The gallery shows every combination.

| State | Files start with | What it shows |
|---|---|---|
| 1.1 | `01-01_` | App start: offline at every page load |
| 1.2 | `01-02_` | Online tab, consent given, this tab offline |
| 1.3 | `01-03_` | Online tab before the online mode was ever turned on |
| 1.4 | `01-04_` | Second tab: opened while the first tab is online |
| 1.5 | `01-05_` | Second tab after its own "Go online": online through the first tab |
| 1.6 | `01-06_` | Second tab after the first tab closed or went offline |
| 2.1 | `02-01_` | iPhone, Safari tab: storage warning before layer 1 |
| 2.2 | `02-02_` | iPhone: "Show me how" opened |
| 2.3 | `02-03_` | Layer 1: the consent screen |
| 2.4 | `02-04_` | Layer 1, the whole text |
| 2.5 | `02-05_` | Layer 2: "More details" opened |
| 2.6 | `02-06_` | Layer 3: the privacy notice page |
| 2.7 | `02-07_` | After a material change: W-CHANGE |
| 2.8 | `02-08_` | Withdrawal: switch turned off, W-OFF |
| 2.9 | `02-09_` | Delete all online data: confirmation |
| 2.10 | `02-10_` | Online privacy after "Keep for later": online mode off, data kept |
| 2.11 | `02-11_` | Online privacy after "Delete now" |
| 3.1 | `03-01_` | Go online: the waiting step, 2 of 3 seconds left |
| 3.2 | `03-02_` | Busy: the server asks for a longer wait |
| 3.3 | `03-03_` | Online after the wait |
| 3.4 | `03-04_` | Connection dropped: the app waits before the next attempt |
| 3.5 | `03-05_` | Waiting step on the game screen (reconnect during a game) |
| 4.1 | `04-01_` | Lobby, online, with contacts |
| 4.2 | `04-02_` | Lobby, "Show me online only in the lobby" on |
| 4.3 | `04-03_` | Lobby, online, no contacts yet |
| 4.4 | `04-04_` | Contact page |
| 4.5 | `04-05_` | Contact page while "Hide your IP address in all games" is on |
| 4.6 | `04-06_` | Contact page, hidden from this contact |
| 4.7 | `04-07_` | Rename contact |
| 4.8 | `04-08_` | Delete contact: keep or delete the saved games |
| 4.10 | `04-10_` | Delete contact without saved games |
| 4.11 | `04-11_` | Delete contact during a game with this contact |
| 4.9 | `04-09_` | Lobby in a Safari tab on iPhone: the storage hint |
| 5.1 | `05-01_` | Invite a contact: the name |
| 5.2 | `05-02_` | Preparing: the server has not accepted the offer yet |
| 5.3 | `05-03_` | Invite open: QR code, link, copy and share |
| 5.4 | `05-04_` | Link copied |
| 5.5 | `05-05_` | Copy and share not supported |
| 5.6 | `05-06_` | Paste an invite link (installed app), with an error |
| 5.7 | `05-07_` | Join page: first visit, no consent yet |
| 5.8 | `05-08_` | Join page: consent given, page offline |
| 5.9 | `05-09_` | Join page: opening the invite |
| 5.10 | `05-10_` | Join page: invalid or expired invite |
| 5.11 | `05-11_` | Join page: invite already used |
| 5.12 | `05-12_` | Invite open: the server ended the connection |
| 6.1 | `06-01_` | Inviter: compare codes |
| 6.2 | `06-02_` | Invitee in a browser tab: compare codes |
| 6.3 | `06-03_` | Invitee: waiting for the inviter to confirm |
| 6.4 | `06-04_` | "Why compare codes?" opened |
| 6.5 | `06-05_` | The own code typed |
| 6.6 | `06-06_` | Format error: five digits |
| 6.7 | `06-07_` | Wrong code, 2 tries left |
| 6.8 | `06-08_` | Wrong code, 1 try left |
| 6.9 | `06-09_` | Third wrong code: the pairing ended |
| 6.10 | `06-10_` | Code correct, waiting for the other device |
| 6.11 | `06-11_` | Contact added |
| 6.12 | `06-12_` | Replace an existing contact? |
| 6.13 | `06-13_` | Pairing failed: deadline, cancel or a failed check |
| 6.14 | `06-14_` | Compare codes: the connection was lost |
| 7.1 | `07-01_` | Challenge a contact: new game, first game with this contact, W-IP |
| 7.2 | `07-02_` | Challenge with a stored choice: direct |
| 7.3 | `07-03_` | Challenge with a stored choice: hidden |
| 7.4 | `07-04_` | Challenge while "Hide your IP address in all games" is on |
| 7.5 | `07-05_` | Challenge sent, waiting for the answer |
| 7.6 | `07-06_` | Challenge declined |
| 7.7 | `07-07_` | No answer within 2 minutes |
| 7.8 | `07-08_` | The contact went offline meanwhile |
| 7.9 | `07-09_` | Incoming challenge: new game, first game with this contact |
| 7.10 | `07-10_` | Incoming challenge during an offline game |
| 7.11 | `07-11_` | Starting the game |
| 7.12 | `07-12_` | Relay mode turn: relay not available: line A |
| 7.13 | `07-13_` | Relay busy or asked too often: line B |
| 7.14 | `07-14_` | No relay for this pair: line C |
| 7.15 | `07-15_` | Relayed connection failed: line D |
| 7.16 | `07-16_` | Relay mode ws (default): pair budget used up: line E |
| 7.17 | `07-17_` | Relay mode ws (default): time or data limit: line F |
| 7.18 | `07-18_` | Starting: the first try failed, the app keeps trying |
| 7.19 | `07-19_` | Incoming challenge ran out |
| 7.20 | `07-20_` | The contact is playing another game |
| 7.21 | `07-21_` | The contact's app cannot play this game |
| 7.22 | `07-22_` | The game was cancelled before it started |
| 7.23 | `07-23_` | The game could not start |
| 7.24 | `07-24_` | A stopped game ends before a new one |
| 7.25 | `07-25_` | Challenge a contact: continued game from ply 9 |
| 7.26 | `07-26_` | Continued challenge sent, waiting for the answer |
| 7.27 | `07-27_` | Incoming challenge: continued game |
| 7.28 | `07-28_` | Both challenged each other at the same time |
| 8.1 | `08-01_` | Online game, your move, direct connection; no engine help (drawn for R9; to be redrawn with the help badges, rule 7) |
| 8.2 | `08-02_` | Relayed connection, first time on this device: W-RELAY |
| 8.3 | `08-03_` | Relayed connection: the label "Via Cloudflare", in relay mode ws (default) and turn |
| 8.4 | `08-04_` | Connection interrupted, the app restores it; your move is allowed |
| 8.24 | `08-24_` | A move made during the connection restart |
| 8.5 | `08-05_` | Connection to the opponent lost: the app reconnects |
| 8.6 | `08-06_` | Server connection ended after 30 minutes idle; the game goes on directly |
| 8.7 | `08-07_` | Server ended the connection: too much traffic; the game goes on directly |
| 8.8 | `08-08_` | Server ended the connection: the app did not wait; the game goes on directly |
| 8.25 | `08-25_` | Relay mode ws: the server connection ended, so the game waits |
| 8.9 | `08-09_` | Relayed game reached its limit |
| 8.10 | `08-10_` | Opponent resigned: analysis back, continue or copy the link |
| 8.11 | `08-11_` | Opponent left the game |
| 8.12 | `08-12_` | The two apps no longer agree on the moves |
| 8.13 | `08-13_` | Checking that both boards match |
| 8.14 | `08-14_` | Your move is not confirmed yet |
| 8.15 | `08-15_` | Connection lost, the app stopped trying |
| 8.16 | `08-16_` | Game connection ended: too much traffic |
| 8.17 | `08-17_` | You hide from this contact |
| 8.18 | `08-18_` | Relay busy during a game |
| 8.19 | `08-19_` | A stopped game in the lobby: Resume or End game |
| 8.20 | `08-20_` | End the game? Confirmation |
| 8.21 | `08-21_` | You resigned |
| 8.22 | `08-22_` | You left the game |
| 8.23 | `08-23_` | The game ended because of an error in this app |
| 9.1 | `09-01_` | Menu of a phone: the entry "Online privacy" |
| 9.2 | `09-02_` | Online privacy: online mode on, this tab offline |
| 9.3 | `09-03_` | Online privacy: IP address hidden, costs opened, relay mode ws (default) |
| 9.8 | `09-08_` | Online privacy: costs in relay mode turn |
| 9.4 | `09-04_` | Online privacy: online mode paused after a material change |
| 9.5 | `09-05_` | Reset online identity: confirmation |
| 9.6 | `09-06_` | Online privacy in a Safari tab on iPhone: storage warning |
| 9.7 | `09-07_` | Online privacy: online mode off |
| 10.1 | `10-01_` | Service unreachable |
| 10.2 | `10-02_` | Busy: the longest connect delay |
| 10.3 | `10-03_` | Server storage for invites full: the app keeps trying |
| 10.4 | `10-04_` | Contact limit reached |
| 10.5 | `10-05_` | Another device took over the connection |
| 10.6 | `10-06_` | Delete blocked by another tab |
| 10.7 | `10-07_` | Damaged online identity |
| 10.8 | `10-08_` | Online data from a newer app version |
| 10.9 | `10-09_` | Some contacts could not be loaded |
| 10.10 | `10-10_` | Relay mode turn: daily limit for all players used up |
| 11.1 | `11-01_` | From a finished game: "Continue this game?" at the last ply |
| 11.2 | `11-02_` | Stepped back to ply 9: "How could I have won?" |
| 11.3 | `11-03_` | Continued against the engine: all analysis is available |
| 11.4 | `11-04_` | During a live game: the menu offers "Continue from here" in a new tab |
| 11.5 | `11-05_` | A game link opened in a new tab, online mode on |
| 11.6 | `11-06_` | A game link opened while the online mode is off |
| 11.7 | `11-07_` | Challenge a contact from an offline tab: "Go online" first |
| 11.8 | `11-08_` | Challenge a contact from a second tab: the live game in the first tab would stop |
| 11.9 | `11-09_` | Challenge a contact: the contact list, online |
| 11.10 | `11-10_` | After a reload: the board returns from the address |
| 12.1 | `12-01_` | Finished games: the list |
| 12.2 | `12-02_` | Finished games: link copied |
| 12.3 | `12-03_` | Finished games: one game deleted |
| 12.4 | `12-04_` | Delete all finished games: confirmation |
| 12.5 | `12-05_` | Finished games after the storage-pressure sweep |
| 12.6 | `12-06_` | Finished games: none yet |
| 12.7 | `12-07_` | A finished game that could not be saved |
| 12.8 | `12-08_` | Open a saved game: the dialog with every ply |
