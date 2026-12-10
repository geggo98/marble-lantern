"""Writes web/design/online/README.md from the manifest of the generator."""
import json
import pathlib

HERE = pathlib.Path(__file__).parent
OUT = pathlib.Path(__file__).resolve().parents[2] / 'README.md'
manifest = json.loads((HERE / 'manifest.json').read_text())
n = sum(len(f['states']) for f in manifest)
shots = sorted((OUT.parent / 'screenshots').glob('*.png'))
mb = sum(f.stat().st_size for f in shots) / 1e6

head = f'''# Design of the online mode

This directory holds the screen design of the opt-in online mode: {n} states in {len(manifest)} flows, from the offline start to the saved games.
Each state exists in English and German, in the light and the dark theme, and in a phone and a desktop frame.
The design is static HTML and CSS; it uses no framework and loads nothing from the network.
Every state names the spec criterion or the row of an architecture decision record (ADR) that it shows.
The phases, end reasons and draft texts of an online game come from the online-game spec, `docs/plans/2026-12-10-online-game.spec.md`.

Date: 2026-12-10. Status: third draft for the owner's review. It adds the owner decisions R1 to R9 of 2026-12-10.
The relay mode ws is the default (ADR 0008), and a challenge is answered with "Accept" within two minutes of its arrival.
Any position can be continued, and a challenge says whether its game is new or continued.
Finished games keep all their moves, and no engine helps during a live game.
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
| `08-game.html` | Flow 8: the connection strip on the game screen, reconnect, no engine help in a live game, and the ways a game ends |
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
7. **No engine helps during a live game against a person.**
   From the start of a game to its end, the board shows only the legal targets of the selected marble.
   One line takes the place of the advantage strip and says when the help comes back.
   A finished game and a continuation have all the help again.
8. **A challenge says first whether the game is new or continued.**
   A new game has an outlined label with a plus. A continued game has a solid label with a fork and the ply.
   The board of its start position follows. The answer button says "Accept", in German "Annehmen".
9. **A game link holds only moves.**
   "Copy link" and the page address carry the moves and the variant.
   They never carry a name, a contact, a key or an address.
   Every link opens the dialog "Continue this game?", which asks who plays.

Origin: the review of the first draft on 2026-12-10; owner decisions D8, D10 and D11; ADR 0007, rows S14 to S18.
Rules 7 to 9 come from the owner decisions R2, R4, R5 and R9 of 2026-12-10.
The online-game spec details them in "Hints and analysis", "Game URL and continuing a position" and "Draft texts for P6".
Further sources: the P4 spec, "Presence" and "One connection per installation"; the online-game spec, "What each side sees" and "Moves while waiting".
Rationale: the first draft showed contacts as online while nothing was connected, and it read a countdown aloud every second.
It also moved the board when the connection changed, and it clipped the own code at 200 % text.
A player must see before the first tap whether a challenge starts a new game or goes on from someone else's position.
Limits: the rules cover the screens of the online mode. The app's own header navigation still overflows at 200 % text; it is not part of this design.
Some texts of flows 11 and 12 are new in this design and have no source in a spec.
The note under each state says which.

## Checks

Each check ran on all {n} states in the phone frame, in English and in German, on 2026-12-10:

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
All {len(shots)} files together are {mb:.1f} megabytes; each is reduced to 16 colours without dithering. They stay out of Git; section "Change the design" says how to write them.
The other four combinations are not stored, because all eight would need about twice as much.
The gallery shows every combination.

| State | Files start with | What it shows |
|---|---|---|
'''

rows = []
for f in manifest:
    for s in f['states']:
        a, b = s['id'].split('.')
        rows.append(f"| {s['id']} | `{a.zfill(2)}-{b.zfill(2)}_` | {s['name'].replace('|', '/')} |")

OUT.write_text(head + '\n'.join(rows) + '\n', encoding='utf-8')
print(OUT, len(rows))
