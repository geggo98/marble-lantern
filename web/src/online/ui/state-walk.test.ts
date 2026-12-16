// The walk of all 148 states of the design gallery against the tests (UI spec docs/plans/2026-12-15-online-ui.spec.md, slice 6: "a final walk of all 148 states"; criteria 57 to 59 hold for every state).
// What it proves: every state of `web/design/online/_tools/gen/manifest.json` (the gallery's own list) has a row in the spec's flow tables and at least one test that renders it, named below by file and
// by a line of that test's title. What it does not prove: that the test asserts every detail of the state (the tests themselves, seen red by manual mutation, do that); a name is a pointer, and a
// title that names a range of states ("states 7.6 to 7.8") points at a test that loops over them.
// Oracle: the manifest of the gallery and the flow tables of the spec; the evidence column is a list of tests that were read for this walk on 2026-12-16, not computed from any code under test.
// Contribution: none to branch coverage; the file fails when the gallery gets a state without evidence, when a named test is renamed or deleted, and when a state loses its row in the spec.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (path: string): string => readFileSync(join(WEB, path), 'utf8');
const manifest = JSON.parse(read('design/online/_tools/gen/manifest.json')) as { flow: string; states: { id: string; name: string }[] }[];
const GALLERY_IDS = manifest.flatMap((f) => f.states.map((s) => s.id));

type Layer = 'D' | 'E' | 'U';
interface Evidence {
  id: string;
  layer: Layer;
  file: string;
  /** A piece of the title line of the test, or of the row of its table. */
  needle: string;
}
const UI = 'src/online/ui/';
const SHELL = 'src/online-shell/';
const E2E = 'e2e/';
const rows: Evidence[] = [];
/** One row per test: the state, the layer (D: DOM test, E: browser test, U: unit test), the file and a piece of the title. */
const S = (id: string, layer: Layer, file: string, needle: string): void => void rows.push({ id, layer, file, needle });

// ---- flow 1
S('1.1', 'D', `${SHELL}shell.test.tsx`, 'OnlineChip (criterion 1: the chip says');
S('1.1', 'E', `${E2E}online-ui.spec.ts`, 'criterion 1: after a page load nothing reaches the service for 30 s');
S('1.2', 'E', `${E2E}online-ui.spec.ts`, 'criterion 9: a reload and a new tab start offline');
S('1.2', 'D', `${UI}pages.test.tsx`, 'the lobby (states 1.2, 1.4, 1.5, 1.6 and 4.3)');
S('1.2', 'D', `${UI}ConnectionStrip.test.tsx`, "['1.2 offline'");
S('1.3', 'D', `${UI}pages.test.tsx`, 'the page behind layer 1 (state 1.3)');
S('1.4', 'D', `${UI}pages.test.tsx`, 'the lobby (states 1.2, 1.4, 1.5, 1.6 and 4.3)');
S('1.4', 'E', `${E2E}online-ui.spec.ts`, 'criterion 9: a reload and a new tab start offline');
S('1.5', 'D', `${UI}pages.test.tsx`, 'in a follower tab it shows the presence that the first tab mirrors');
S('1.5', 'E', `${E2E}online-ui.spec.ts`, 'shows the follower line and no "Challenge"');
S('1.6', 'D', `${UI}ConnectionStrip.test.tsx`, "['1.6 leader gone'");
S('1.6', 'E', `${E2E}online-ui.spec.ts`, 'state 1.6: when the other tab that kept the app online is closed');
// ---- flow 2
S('2.1', 'D', `${UI}dialogs.test.tsx`, 'shows the heading and the text, and the two buttons');
S('2.2', 'D', `${UI}dialogs.test.tsx`, 'shows the install instruction of the existing key and keeps the dialog open');
S('2.3', 'D', `${UI}dialogs.test.tsx`, 'is a modal dialog named by its title, in English word for word');
S('2.3', 'E', `${E2E}online-ui.spec.ts`, 'criteria 2, 12 and 56: the Online tab without consent shows layer 1 at once');
S('2.4', 'D', `${UI}dialogs.test.tsx`, 'names the operator and the contact address and the text version');
S('2.5', 'D', `${UI}dialogs.test.tsx`, 'layer 2 says where the DPF check date and the layer 3 link stand');
S('2.6', 'D', `${UI}pages.test.tsx`, 'shows the 16 headings of the file in the language of the app');
S('2.6', 'E', `${E2E}online-ui.spec.ts`, 'criterion 56: layer 3 opens from the footer');
S('2.7', 'D', `${UI}dialogs.test.tsx`, 'says what W-CHANGE says, with two answers of the same component');
S('2.8', 'D', `${UI}dialogs.test.tsx`, 'W-OFF says "Online mode is off." with the two ways on');
S('2.8', 'E', `${E2E}online-ui.spec.ts`, 'criterion 7: turning the switch off closes the connection before W-OFF shows');
S('2.9', 'D', `${UI}OnlineScreens.test.tsx`, 'starts on Cancel; Cancel keeps everything; Delete removes the database');
S('2.9', 'E', `${E2E}online-ui.spec.ts`, 'criterion 8: "Delete all online data" starts on "Cancel"');
S('2.10', 'D', `${UI}pages.test.tsx`, 'mode off with data kept (2.10, 9.7)');
S('2.11', 'D', `${UI}pages.test.tsx`, 'mode nothing (2.11)');
S('2.11', 'E', `${E2E}online-ui.spec.ts`, 'after deleting, "Online privacy" shows state 2.11');
// ---- flow 3
S('3.1', 'D', `${UI}ConnectionStrip.test.tsx`, 'the waiting step (3.1, 3.2, 10.2; criterion 17)');
S('3.1', 'E', `${E2E}online-ui-polish.spec.ts`, 'the real service at its minimum load: 3 s, drawn without dashes (state 3.1)');
S('3.2', 'D', `${UI}ConnectionStrip.test.tsx`, 'the dashed ring starts one second above the usual wait');
S('3.2', 'E', `${E2E}online-ui-polish.spec.ts`, 'a delay of 4 s, one second above the usual wait, is drawn in dashes (state 3.2)');
S('3.3', 'D', `${UI}ConnectionStrip.test.tsx`, "['3.3 online'");
S('3.3', 'E', `${E2E}online-ui-polish.spec.ts`, 'then online (state 3.3)');
S('3.4', 'D', `${UI}ConnectionStrip.test.tsx`, 'the lost state counts to the next try (3.4)');
S('3.4', 'E', `${E2E}online-ui-polish.spec.ts`, 'a lost connection counts to the next try (state 3.4)');
S('3.5', 'D', `${UI}GameScreen.parts.test.tsx`, 'the connect delay: the seconds are plain text that count down');
S('3.5', 'D', `${UI}game-bridge.test.tsx`, 'a connect delay in a loaded game shows the short wait with the seconds (3.5)');
// ---- flow 4
S('4.1', 'D', `${UI}Lobby.contacts.test.tsx`, 'the contact rows (state 4.1)');
S('4.1', 'E', `${E2E}online-ui-contacts.spec.ts`, 'criteria 22 and 25: two browsers pair through the screens');
S('4.2', 'D', `${UI}strip-state.test.ts`, "['online, only in the lobby (4.2)'");
S('4.2', 'D', `${UI}Lobby.contacts.test.tsx`, 'the side column (states 4.1 to 4.3, 4.9)');
S('4.3', 'D', `${UI}pages.test.tsx`, 'an empty list says that there are no contacts yet (4.3)');
S('4.4', 'D', `${UI}ContactPage.test.tsx`, 'the contact page (state 4.4)');
S('4.5', 'D', `${UI}ContactPage.test.tsx`, 'the global setting wins (state 4.5, criterion 26)');
S('4.6', 'D', `${UI}ContactPage.test.tsx`, 'a contact that is hidden (state 4.6)');
S('4.7', 'D', `${UI}ContactPage.test.tsx`, 'rename, inline (state 4.7)');
S('4.8', 'D', `${UI}ContactPage.test.tsx`, 'the question when deleting a contact (states 4.8, 4.10, 4.11; criterion 24)');
S('4.9', 'D', `${UI}Notices.test.tsx`, 'the iPhone hint line (state 4.9)');
S('4.10', 'D', `${UI}ContactPage.test.tsx`, 'without saved games: only the first sentences');
S('4.11', 'D', `${UI}ContactPage.test.tsx`, 'during a game with this contact a line says that the game ends first (state 4.11)');
// ---- flow 5
S('5.1', 'D', `${UI}Invite.test.tsx`, 'the name of an invite (state 5.1)');
S('5.2', 'D', `${UI}Invite.test.tsx`, 'preparing: no QR code, no link, no copy, no share');
S('5.3', 'D', `${UI}Invite.test.tsx`, 'open: the title with the name, the QR code first with its note');
S('5.3', 'E', `${E2E}online-ui-contacts.spec.ts`, 'criteria 22 and 25: two browsers pair through the screens');
S('5.4', 'D', `${UI}Invite.test.tsx`, 'copy acts only on a tap, passes the link, and answers "Link copied" in the announcer');
S('5.5', 'D', `${UI}Invite.test.tsx`, 'a browser that has neither function starts in state 5.5 without a tap');
S('5.6', 'D', `${UI}Invite.test.tsx`, 'the paste field (state 5.6, criterion 21)');
S('5.7', 'D', `${UI}JoinPage.test.tsx`, 'the first visit, without consent (state 5.7, criterion 22)');
S('5.7', 'E', `${E2E}online-ui-contacts.spec.ts`, 'criteria 22 and 25: two browsers pair through the screens');
S('5.8', 'D', `${UI}JoinPage.test.tsx`, 'with consent (state 5.8): the page starts offline like every page');
S('5.8', 'E', `${E2E}online-ui-contacts.spec.ts`, 'criterion 22: with consent the join page is offline until "Go online"');
S('5.9', 'D', `${UI}PairingScreen.test.tsx`, 'opening (5.9): the strip and "Opening the invite');
S('5.10', 'D', `${UI}JoinPage.test.tsx`, 'an invite that the server does not know shows state 5.10');
S('5.11', 'D', `${UI}JoinPage.test.tsx`, 'an invite that the server does not know shows state 5.10; an invite that was used shows state 5.11');
S('5.12', 'D', `${UI}Invite.test.tsx`, 'state 5.12: while this tab is not connected the line says that the invite still works');
// ---- flow 6
S('6.1', 'D', `${UI}CodeCompare.test.tsx`, 'the screen of the inviter (state 6.1');
S('6.1', 'E', `${E2E}online-ui-contacts.spec.ts`, 'criteria 22 and 25: two browsers pair through the screens');
S('6.2', 'D', `${UI}CodeCompare.test.tsx`, 'the screen of the invitee (state 6.2');
S('6.3', 'D', `${UI}CodeCompare.test.tsx`, 'waiting for the inviter (6.3)');
S('6.4', 'D', `${UI}CodeCompare.test.tsx`, 'holds C5 and the reason (state 6.4)');
S('6.5', 'D', `${UI}CodeCompare.test.tsx`, 'own (C6): the text of the view');
S('6.6', 'D', `${UI}CodeCompare.test.tsx`, 'in an alert after the result, the field marked invalid');
S('6.7', 'D', `${UI}CodeCompare.test.tsx`, 'wrong (C7): "2 tries left", then "1 try left", in the right form');
S('6.8', 'D', `${UI}CodeCompare.test.tsx`, 'wrong (C7): "2 tries left", then "1 try left", in the right form');
S('6.9', 'D', `${UI}CodeCompare.test.tsx`, 'ended after three wrong codes (6.9, C8)');
S('6.10', 'D', `${UI}CodeCompare.test.tsx`, 'match, waiting for the other device (C9)');
S('6.11', 'D', `${UI}CodeCompare.test.tsx`, 'contact added (6.11, C10)');
S('6.11', 'E', `${E2E}online-ui-contacts.spec.ts`, 'criteria 22 and 25: two browsers pair through the screens');
S('6.12', 'D', `${UI}CodeCompare.test.tsx`, 'replace an existing contact (6.12)');
S('6.13', 'D', `${UI}CodeCompare.test.tsx`, 'every other end (6.13, C11)');
S('6.14', 'D', `${UI}JoinPage.test.tsx`, 'a connection that drops during the code comparison shows the strip "lost"');
// ---- flow 7
S('7.1', 'D', `${UI}Challenge.test.tsx`, 'the challenge screen of a new game (states 7.1 to 7.4; criteria 27 and 28)');
S('7.1', 'E', `${E2E}online-ui-challenge.spec.ts`, 'two people pair, A challenges B, B declines; A challenges again');
S('7.2', 'D', `${UI}Challenge.test.tsx`, '7.2 to 7.4: with the stored choice %s one line stands instead of the notice');
S('7.3', 'D', `${UI}Challenge.test.tsx`, '7.2 to 7.4: with the stored choice %s one line stands instead of the notice');
S('7.4', 'D', `${UI}Challenge.test.tsx`, '7.2 to 7.4: with the stored choice %s one line stands instead of the notice');
S('7.5', 'D', `${UI}Challenge.test.tsx`, '7.5: says what was sent and how long the challenge lasts');
S('7.6', 'D', `${UI}Challenge.test.tsx`, '%s has one text in both languages and a way back to the lobby (criterion 31)');
S('7.7', 'D', `${UI}Challenge.test.tsx`, '%s has one text in both languages and a way back to the lobby (criterion 31)');
S('7.8', 'D', `${UI}ChallengeHost.test.tsx`, '"offline" closes the dialog and shows state 7.8');
S('7.9', 'D', `${UI}Incoming.test.tsx`, 'an incoming challenge to a new game (state 7.9');
S('7.9', 'E', `${E2E}online-ui-challenge.spec.ts`, 'two people pair, A challenges B, B declines; A challenges again');
S('7.10', 'D', `${UI}Incoming.test.tsx`, 'the notice of an incoming challenge during another screen (state 7.10');
S('7.10', 'E', `${E2E}online-ui-challenge.spec.ts`, 'B sees the notice on another page, answers from the lobby');
S('7.11', 'D', `${UI}Challenge.test.tsx`, 'the steps of a game that is starting (states 7.11 and 7.18)');
for (const line of ['7.12', '7.13', '7.14', '7.15', '7.16', '7.17']) S(line, 'D', `${UI}Challenge.test.tsx`, 'line %s: the first line of ADR 0007, then the offer to play directly');
S('7.18', 'D', `${UI}Challenge.test.tsx`, '7.18: after a first try that failed');
S('7.19', 'D', `${UI}Incoming.test.tsx`, 'a challenge that ran out while the dialog was open (state 7.19)');
for (const id of ['7.20', '7.21', '7.23']) S(id, 'D', `${UI}Challenge.test.tsx`, '%s has one text in both languages and a way back to the lobby (criterion 31)');
S('7.22', 'D', `${UI}Challenge.test.tsx`, '"cancelled" and "opponent-cancelled" show the same text (one text for both details, gallery 7.22)');
S('7.24', 'D', `${UI}Challenge.test.tsx`, 'a stopped game ends before a new one (state 7.24)');
S('7.25', 'D', `${UI}Challenge.test.tsx`, 'the challenge screen of a continued game (state 7.25; criterion 27)');
S('7.25', 'E', `${E2E}online-ui-saved.spec.ts`, 'criteria 58 and 59, rows 11.7 and 11.9');
S('7.26', 'D', `${UI}Challenge.test.tsx`, '7.26: a continued game names its ply and carries the solid label');
S('7.27', 'D', `${UI}Incoming.test.tsx`, 'an incoming challenge to a continued game (state 7.27');
S('7.28', 'D', `${UI}Incoming.test.tsx`, 'two challenges that crossed (state 7.28)');
// ---- flow 8
S('8.1', 'D', `${UI}GameScreen.parts.test.tsx`, 'is one region named by its title, in the fixed game form (gallery 8.1)');
S('8.1', 'E', `${E2E}online-ui-game.spec.ts`, 'two people pair, A challenges B, B accepts; both land on the game screen');
S('8.2', 'D', `${UI}game-bridge.test.tsx`, 'W-RELAY: the notice of the first relayed game (state 8.2)');
S('8.3', 'D', `${UI}game-strip-state.test.ts`, "['playing, relay'");
S('8.4', 'D', `${UI}game-note-state.test.ts`, 'playing, interrupted, the local player on turn (8.4) and after a move was made (8.24)');
S('8.5', 'D', `${UI}game-note-state.test.ts`, 'waiting, lost: the app reconnects (8.5) or has stopped (8.15)');
S('8.6', 'D', `${UI}game-note-state.test.ts`, 'a direct game goes on (%s: 8.6 to 8.8)');
S('8.7', 'D', `${UI}game-note-state.test.ts`, 'a direct game goes on (%s: 8.6 to 8.8)');
S('8.8', 'D', `${UI}game-note-state.test.ts`, 'a direct game goes on (%s: 8.6 to 8.8)');
S('8.9', 'D', `${UI}game-note-state.test.ts`, 'waiting, relay limit (8.9)');
S('8.10', 'E', `${E2E}online-ui-game.spec.ts`, 'two people pair, A challenges B, B accepts; both land on the game screen and make one move each; A rebuilds; B resigns');
S('8.10', 'D', `${UI}GameScreen.parts.test.tsx`, 'OnlineResultCard (states 8.10 to 8.12, 8.21 to 8.23, 12.7; criterion 43)');
S('8.10', 'D', `${UI}GameScreen.parts.test.tsx`, "['opponent-resigned', 'Grandma resigned. You win.']");
S('8.11', 'D', `${UI}GameScreen.parts.test.tsx`, "['opponent-left', 'Grandma left the game.']");
S('8.12', 'D', `${UI}GameScreen.parts.test.tsx`, 'OnlineResultCard after a desync (state 8.12; criterion 50)');
S('8.13', 'D', `${UI}game-bridge.test.tsx`, 'the status line and the strip (criteria 61 and 68, state 8.13)');
S('8.14', 'D', `${UI}game-note-state.test.ts`, 'playing, unconfirmed (8.14)');
S('8.15', 'D', `${UI}game-note-state.test.ts`, 'waiting, lost: the app reconnects (8.5) or has stopped (8.15)');
S('8.16', 'D', `${UI}game-note-state.test.ts`, 'waiting, traffic (8.16) and hidden (8.17)');
S('8.17', 'D', `${UI}GameScreen.parts.test.tsx`, 'a hidden contact: a link to the contact page in the action slot (8.17)');
S('8.18', 'D', `${UI}game-bridge.test.tsx`, 'the relay that does not work during a game (state 8.18)');
S('8.19', 'D', `${UI}OnlineScreens.contacts.test.tsx`, 'a game that stopped when the page closed or reloaded (states 8.19 and 8.20; criterion 52)');
S('8.19', 'E', `${E2E}online-ui-saved.spec.ts`, 'a game that stopped at a reload shows in the lobby after "Go online"');
S('8.20', 'D', `${UI}GameScreen.parts.test.tsx`, 'the question stands on Cancel, names the contact and says that the contact sees it (8.20)');
S('8.21', 'D', `${UI}GameScreen.parts.test.tsx`, "['resigned', 'You resigned. Grandma wins.']");
S('8.22', 'D', `${UI}GameScreen.parts.test.tsx`, "['left', 'You left the game.']");
S('8.23', 'D', `${UI}GameScreen.parts.test.tsx`, 'desync and a local error are an error card with the heading "The game has ended" (gallery 8.12, 8.23)');
S('8.24', 'D', `${UI}game-note-state.test.ts`, 'playing, interrupted, the local player on turn (8.4) and after a move was made (8.24)');
S('8.25', 'D', `${UI}game-note-state.test.ts`, 'a game on the path ws waits (8.25)');
// ---- flow 9
S('9.1', 'D', `${SHELL}shell.test.tsx`, 'the menu row (state 9.1) links to #/online/privacy');
S('9.2', 'D', `${UI}pages.test.tsx`, 'mode on, this tab offline (9.2)');
S('9.2', 'E', `${E2E}online-ui.spec.ts`, 'criterion 7: turning the switch off closes the connection before W-OFF shows');
S('9.3', 'D', `${UI}pages.test.tsx`, 'costs in the relay mode ws (9.3, the default) and turn (9.8)');
S('9.4', 'D', `${UI}pages.test.tsx`, 'paused after a material change (9.4, criterion 6)');
S('9.5', 'D', `${UI}OnlineScreens.contacts.test.tsx`, 'the reset of the online identity (state 9.5, gap G10)');
S('9.6', 'D', `${UI}pages.test.tsx`, 'in a Safari tab on iPhone it states the storage risk where the data are managed (9.6)');
S('9.7', 'D', `${UI}pages.test.tsx`, 'mode off with data kept (2.10, 9.7)');
S('9.8', 'D', `${UI}pages.test.tsx`, 'costs in the relay mode ws (9.3, the default) and turn (9.8)');
// ---- flow 10
S('10.1', 'D', `${UI}ConnectionStrip.test.tsx`, "['10.1 unreachable'");
S('10.1', 'E', `${E2E}online-ui-polish.spec.ts`, 'state 10.1: after ten attempts without a hello the strip says');
S('10.2', 'D', `${UI}ConnectionStrip.test.tsx`, 'a wait longer than 3 seconds draws the ring in dashes (3.2, 10.2)');
S('10.2', 'E', `${E2E}online-ui-polish.spec.ts`, 'the longest delay of 60 s is drawn in dashes with 60 seconds on the ring (state 10.2)');
S('10.3', 'D', `${UI}Invite.test.tsx`, 'preparing while the server refuses (G8): the line of state 10.3 stands below');
S('10.4', 'D', `${UI}JoinPage.test.tsx`, 'a contact limit shows the notice of state 10.4');
S('10.5', 'D', `${UI}ConnectionStrip.test.tsx`, "['10.5 replaced'");
S('10.5', 'E', `${E2E}online-ui-polish.spec.ts`, 'close 4000 shows "Online somewhere else" with "Connect this tab"');
S('10.6', 'D', `${UI}OnlineScreens.test.tsx`, 'a delete that another tab blocks says so and keeps the data (state 10.6)');
S('10.7', 'D', `${UI}pages.test.tsx`, "['identity-damaged', 'The online identity on this device is damaged");
S('10.8', 'D', `${UI}OnlineScreens.test.tsx`, 'data of a newer version of the app (state 10.8)');
S('10.9', 'D', `${UI}Notices.test.tsx`, 'one skipped contact: the singular form (state 10.9)');
S('10.10', 'D', `${UI}Challenge.test.tsx`, 'the relay does not work (states 7.12 to 7.17 and 10.10; criterion 31)');
// ---- flow 11
S('11.1', 'D', 'src/ui/StartDialog.steps.test.tsx', 'the step control (gallery 11.1 and 11.2)');
S('11.2', 'D', 'src/ui/StartDialog.steps.test.tsx', 'the step control (gallery 11.1 and 11.2)');
S('11.3', 'D', 'src/app/App.continue.test.tsx', 'state 11.3: continuing against the engine is an offline game with all analysis');
S('11.4', 'D', `${UI}GameScreen.parts.test.tsx`, 'ContinueRow ("Continue from here" in a live game, 11.4)');
S('11.4', 'E', `${E2E}online-ui-game.spec.ts`, 'criteria 37, 60 and 65 (en-US, keyboard alone): move, rebuild, "Continue from here" in a live game');
S('11.5', 'D', `${UI}ContinueOnline.test.tsx`, 'does not show for a link that was not reloaded (11.5');
S('11.6', 'D', `${UI}ContinueOnline.test.tsx`, 'does not show while the mode is off, paused or without a database (11.6)');
S('11.7', 'D', `${UI}OnlineScreens.contacts.test.tsx`, 'offline (11.7): the banner names the ply');
S('11.7', 'E', `${E2E}online-ui-saved.spec.ts`, 'rows 11.7 and 11.9');
S('11.8', 'D', `${UI}OnlineScreens.contacts.test.tsx`, 'a second tab (11.8) keeps the banner');
S('11.9', 'D', `${UI}OnlineScreens.contacts.test.tsx`, 'opens the continued challenge with the position (7.25)');
S('11.9', 'E', `${E2E}online-ui-saved.spec.ts`, 'criteria 58 and 59, rows 11.7 and 11.9');
S('11.10', 'D', `${UI}ContinueOnline.test.tsx`, 'the line after a reload (11.10)');
S('11.10', 'E', `${E2E}online-ui-saved.spec.ts`, 'a game that stopped at a reload shows in the lobby after "Go online"');
// ---- flow 12
S('12.1', 'D', `${UI}SavedGamesScreen.test.tsx`, 'the list (states 12.1 and 12.6; criteria 44 and 45)');
S('12.1', 'E', `${E2E}online-ui-saved.spec.ts`, 'the finished games on the device alone, Delete with Undo, Copy link, Open with the step control');
S('12.1', 'D', `${UI}saved-rows.test.ts`, 'the result line of a row (state 12.1)');
S('12.2', 'E', `${E2E}online-ui-saved.spec.ts`, 'the finished games on the device alone, Delete with Undo, Copy link, Open with the step control');
S('12.2', 'D', `${UI}SavedGamesScreen.test.tsx`, '"Copy link" copies the address, shows "Link copied" and announces it');
S('12.3', 'E', `${E2E}online-ui-saved.spec.ts`, 'the finished games on the device alone, Delete with Undo, Copy link, Open with the step control');
S('12.3', 'D', `${UI}SavedGamesScreen.test.tsx`, 'Delete and Undo (state 12.3, criterion 46)');
S('12.4', 'D', `${UI}SavedGamesScreen.test.tsx`, '(state 12.4, criterion 47)');
S('12.5', 'D', `${UI}SavedGamesScreen.test.tsx`, 'the sweep notice (state 12.5, criterion 53)');
S('12.6', 'D', `${UI}SavedGamesScreen.test.tsx`, 'says what will appear when there is no finished game (12.6)');
S('12.7', 'D', `${UI}GameScreen.parts.test.tsx`, 'a game that could not be saved says so and offers');
S('12.8', 'E', `${E2E}online-ui-saved.spec.ts`, 'the finished games on the device alone, Delete with Undo, Copy link, Open with the step control');
S('12.8', 'D', `${UI}ContinueOnline.test.tsx`, 'the source line and the AI mark (12.8, 11.1; criterion 49)');

const TITLE = /^\s*(?:\[\s*['"`]|\{\s*name:|(?:test\.)?(?:it|test|describe)(?:\.each\(.*?\))?\()|\bit\.each\(|\)\(\s*['"`]/;
const flowTables = ((): Map<string, string[]> => {
  // the state rows of the spec: a line "| <states> | ..." of a flow table, the first cell a number "n.m", a list "n.m, n.m" or a range "n.m to n.m"
  const spec = readFileSync(join(WEB, '..', 'docs', 'plans', '2026-12-15-online-ui.spec.md'), 'utf8');
  const order = new Map(GALLERY_IDS.map((id, n) => [id, n] as const));
  const found = new Map<string, string[]>();
  for (const line of spec.split('\n')) {
    const cell = /^\|\s*(\d+\.\d+(?:\s*(?:,|to)\s*\d+\.\d+)*)\s*\|/.exec(line)?.[1];
    if (cell === undefined) continue;
    const range = /^(\d+\.\d+) to (\d+\.\d+)$/.exec(cell);
    const ids = range ? GALLERY_IDS.slice(order.get(range[1]!) ?? 0, (order.get(range[2]!) ?? -1) + 1) : (cell.match(/\d+\.\d+/g) ?? []);
    for (const id of ids) found.set(id, [...(found.get(id) ?? []), line.slice(0, 60)]);
  }
  return found;
})();

describe('the walk of the 148 states of the gallery (slice 6)', () => {
  it('the gallery has 148 states with distinct numbers', () => {
    expect(GALLERY_IDS).toHaveLength(148);
    expect(new Set(GALLERY_IDS).size).toBe(148);
  });
  it('every state of the gallery has a row in the flow tables of the spec', () => {
    expect(GALLERY_IDS.filter((id) => !flowTables.has(id))).toEqual([]);
  });
  it('every state of the gallery has at least one test that renders it, and nothing else is listed', () => {
    const covered = new Set(rows.map((r) => r.id));
    expect(GALLERY_IDS.filter((id) => !covered.has(id))).toEqual([]);
    expect([...covered].filter((id) => !GALLERY_IDS.includes(id))).toEqual([]);
  });
  it('every named test exists: the file is there and one title line holds the piece of text', () => {
    const missing: string[] = [];
    for (const r of rows) {
      if (!existsSync(join(WEB, r.file))) {
        missing.push(`${r.id}: no file ${r.file}`);
        continue;
      }
      const hits = read(r.file).split('\n').filter((l) => l.includes(r.needle));
      if (hits.length === 0) missing.push(`${r.id}: ${r.file} has no line with "${r.needle}"`);
      else if (!hits.some((l) => TITLE.test(l))) missing.push(`${r.id}: ${r.file}: no line with "${r.needle}" is a test title or a table row: ${hits[0]!.trim().slice(0, 80)}`);
    }
    expect(missing).toEqual([]);
  });
  it('the layer of a row matches its file: E in e2e/*.spec.ts, D and U in a *.test file under src/', () => {
    const wrong = rows.filter((r) => (r.layer === 'E' ? !/^e2e\/.*\.spec\.ts$/.test(r.file) : !/^src\/.*\.test\.tsx?$/.test(r.file)));
    expect(wrong).toEqual([]);
  });
  it('the states that the spec tests in a browser (layer E) have such a row, or are named as a gap below', () => {
    // the rows of the flow tables whose "Tests" cell names E; a state without a browser row is listed here with its reason (the report of slice 6 repeats the list)
    const needsE = new Set<string>();
    const spec = readFileSync(join(WEB, '..', 'docs', 'plans', '2026-12-15-online-ui.spec.md'), 'utf8');
    for (const line of spec.split('\n')) {
      const cells = line.split('|').map((c) => c.trim());
      const first = /^\d+\.\d+$/.exec(cells[1] ?? '')?.[0];
      const tests = cells.at(-2) ?? '';
      if (first !== undefined && /\bE\b/.test(tests)) needsE.add(first);
    }
    const haveE = new Set(rows.filter((r) => r.layer === 'E').map((r) => r.id));
    const gaps = [...needsE].filter((id) => !haveE.has(id)).sort((a, b) => Number.parseFloat(a) - Number.parseFloat(b) || a.localeCompare(b, 'en', { numeric: true }));
    expect(gaps).toEqual(E_GAPS);
  });
});

describe('criterion 55: the 4004 / rule C6 clause has evidence at a named layer (review finding, slice 6)', () => {
  // Oracle: criterion 55 of the spec says "after 4004 a live game that must send a signalling message connects again (rule C6 of the signal spec)" and names layer E.
  // No browser test covers that clause; the transport unit test does. The spec must name that evidence and record the missing E test as an open gap, as row 8.5 does.
  // Contribution: none to code coverage; it keeps the spec's layer claim true (a documentation guard).
  const spec = readFileSync(join(WEB, '..', 'docs', 'plans', '2026-12-15-online-ui.spec.md'), 'utf8');
  const row55 = spec.split('\n').find((l) => /^\|\s*55\s*\|/.test(l)) ?? '';
  const evidenceFile = 'src/online/transport/connect-delay.test.ts';
  const evidenceTitle = 'a session request after 4004 reconnects on its own';
  const e2eHasIt = readdirSync(join(WEB, 'e2e'))
    .filter((f) => f.startsWith('online-') && f.endsWith('.spec.ts'))
    .some((f) => /\b(?:it|test)\(\s*[`'"][^`'"]*after 4004[^`'"]*reconnect/i.test(read(`e2e/${f}`)));
  it('the evidence the spec names exists', () => {
    expect(row55).not.toBe('');
    expect(existsSync(join(WEB, evidenceFile))).toBe(true);
    expect(read(evidenceFile)).toContain(evidenceTitle);
  });
  it('row 55 names the unit test as the evidence of the 4004 clause and records the missing browser test as an open gap, unless a browser test covers it', () => {
    if (e2eHasIt) return;
    expect(row55).toContain('connect-delay.test.ts');
    expect(row55).toMatch(/E test[^|]*is open/);
  });
});

/** States whose row in the spec asks for a browser test (layer E) and that have none by name in this walk; each one is covered by a DOM test above and is listed in the report of slice 6. */
const E_GAPS: string[] = ['8.5'];
