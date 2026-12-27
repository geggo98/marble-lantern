// The texts of the game screen (UI slice 4): each is typed here from its source, not read from the catalog.
// Oracle: the gallery (web/design/online/_tools/gen/core.py `GAME_STRIP`, flows_b.py flow 8), the game spec "Draft texts for P6" (P5), the help spec "Draft texts for P6" (help disclosure, retries) and ADR 0007 (W-RELAY);
// the sync texts are the table of the UI spec, "The sync indicator". The rows marked "final" are the wording of the writer review of 2026-12-16, which the UI spec records in "Final texts of slice 4" (P6 owns the
// final wording: game spec and help spec, "Draft texts for P6"). Contribution: kills a changed word, a swapped language and a lost placeholder in any of these keys.
import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import type { OnlineKey } from './index';

const TABLE: [OnlineKey, string, string][] = [
  // the strip (gallery)
  ['online.game.strip.direct.title', 'Direct connection to {name}', 'Direkte Verbindung zu {name}'],
  ['online.game.strip.relay.title', 'Via Cloudflare', 'Über Cloudflare'],
  ['online.game.strip.interrupted.title', 'Connection interrupted', 'Verbindung unterbrochen'],
  ['online.game.strip.lost.title', 'Connection to {name} lost', 'Verbindung zu {name} abgebrochen'],
  ['online.game.strip.session_traffic.title', 'Game connection ended', 'Spielverbindung beendet'],
  ['online.game.strip.relay_limit.title', 'Server limit reached', 'Limit des Servers erreicht'],
  ['online.game.strip.hidden.title', 'You hide from {name}', 'Du verbirgst dich vor {name}'],
  ['online.game.strip.wait.title', 'Connecting. Please wait {n} seconds.', 'Verbindung wird aufgebaut. Bitte warte noch {n} Sekunden.'],
  // the sync indicator (UI spec, table)
  ['online.game.strip.sync.title', 'Sync', 'Sync'],
  ['online.game.strip.sync_paused.title', 'Sync paused', 'Sync pausiert'],
  ['online.game.strip.sync_paused.announce', 'Sync paused. The app goes on by itself.', 'Sync pausiert. Die App macht von selbst weiter.'],
  // retries (help spec)
  ['online.game.rebuild', 'Rebuild connection', 'Verbindung neu aufbauen'],
  ['online.game.rebuilding', 'Rebuilding the connection to {name} …', 'Die Verbindung zu {name} wird neu aufgebaut …'],
  // P5 draft rows
  ['online.game.syncing', 'Checking that both boards match …', 'Prüfe, ob beide Bretter übereinstimmen …'],
  // final: no full stop, as the app's own status line ("Your move")
  ['online.game.status.waiting_for', "Waiting for {name}'s move", 'Warte auf den Zug von {name}'],
  ['online.game.note.unconfirmed', "{name}'s app has not confirmed your move yet.", 'Die App von {name} hat deinen Zug noch nicht bestätigt.'],
  ['online.game.note.traffic', 'The app ended the game connection because it carried more data than a game needs.', 'Die App hat die Spielverbindung beendet, weil sie mehr Daten übertragen hat, als ein Spiel braucht.'],
  ['online.game.note.hidden', 'You hide your presence from {name}, so the game cannot connect. To go on, turn this off on the contact page.', 'Du verbirgst deine Anwesenheit vor {name}, deshalb kann das Spiel nicht verbinden. Um weiterzuspielen, schalte das auf der Kontaktseite aus.'],
  ['online.game.confirm_cancel.text', 'This cancels your game with {name} before it starts.', 'Damit sagst du dein Spiel mit {name} ab, bevor es beginnt.'],
  ['online.game.over.resigned', 'You resigned. {name} wins.', 'Du hast aufgegeben. {name} gewinnt.'],
  ['online.game.over.opponent_resigned', '{name} resigned. You win.', '{name} hat aufgegeben. Du gewinnst.'],
  ['online.game.over.left', 'You left the game.', 'Du hast das Spiel verlassen.'],
  ['online.game.over.opponent_left', '{name} left the game.', '{name} hat das Spiel verlassen.'],
  ['online.game.over.desync', "The game ended because your app and {name}'s app no longer agree on the moves.", 'Das Spiel wurde beendet, weil deine App und die App von {name} sich über die Züge nicht mehr einig sind.'],
  ['online.game.over.local_error', 'The game ended because of an error in this app.', 'Das Spiel wurde wegen eines Fehlers in dieser App beendet.'],
  ['online.game.not_saved', 'This game could not be saved on this device. Copy its link to keep it.', 'Dieses Spiel konnte auf diesem Gerät nicht gespeichert werden. Kopiere den Link, um es zu behalten.'],
  // final: "goes on over the direct connection", because "directly" also reads as "at once" (gallery GOES_ON)
  ['online.game.note.goes_on_directly', 'Your game with {name} goes on over the direct connection. “Reconnect” connects to the server again; the app needs it for new games and to repair this connection.', 'Dein Spiel mit {name} läuft über die direkte Verbindung weiter. „Neu verbinden“ verbindet wieder mit dem Server; die App braucht ihn für neue Spiele und um diese Verbindung zu reparieren.'],
  // W-RELAY (ADR 0007)
  ['online.relay.notice.first', 'Connected through a Cloudflare server.', 'Verbunden über einen Server von Cloudflare.'],
  ['online.relay.notice.hidden', '{name} does not get your IP address in this game.', '{name} bekommt in diesem Spiel deine IP-Adresse nicht.'],
  // help disclosure (help spec)
  ['online.help.badge.none', 'No help', 'Ohne Hilfe'],
  ['online.help.badge.targets', 'Targets', 'Zielfelder'],
  ['online.help.badge.ai', 'AI help', 'KI-Hilfe'],
  ['online.help.badge.last_known', '{level} (last known)', '{level} (zuletzt bekannt)'],
  ['online.help.badge.ai_player', 'AI player ({strength})', 'KI-Spieler ({strength})'],
  ['online.help.announce.none', '{name} now plays without help.', '{name} spielt jetzt ohne Hilfe.'],
  ['online.help.announce.targets', '{name} now plays with targets.', '{name} spielt jetzt mit Zielfeldern.'],
  ['online.help.announce.ai', '{name} now plays with AI help.', '{name} spielt jetzt mit KI-Hilfe.'],
  // final: "everyone in this game" fits a game of two (one co-player) and of three, and the own badge too; the level is a label in quotes
  ['online.help.guides_line', 'Everyone in this game sees which help you use: “{level}”. Moves you make with AI help are marked.', 'Alle in diesem Spiel sehen, welche Hilfe du nutzt: „{level}“. Züge mit KI-Hilfe werden markiert.'],
  // final: as guides_line; typographic quotes as in the rest of the catalog
  ['online.help.strip_line', 'In an online game, the advantage bar and “Explain this position” count as AI help. They appear at “With evaluation”, and then everyone in this game sees “AI help” next to your name.', 'In einem Online-Spiel zählen der Vorteilsbalken und „Diese Stellung erklären“ als KI-Hilfe. Sie erscheinen bei „Mit Bewertung“, und dann sehen alle in diesem Spiel „KI-Hilfe“ neben deinem Namen.'],
  ['online.help.mark', 'AI', 'KI'],
  ['online.help.mark_name', 'made with AI help', 'mit KI-Hilfe gezogen'],
  // final: two keys, so that each sentence stands only when its thing shows (a mark; a start position)
  ['online.help.list_note', 'AI: made with AI help.', 'KI: mit KI-Hilfe gezogen.'],
  ['online.help.list_note_start', 'Moves up to ply {k} are the start position.', 'Die Züge bis Halbzug {k} sind die Ausgangsstellung.'],
  // final: says what the help spec's rule does (the next move carries `ai`, HELP goes out at the click), for one co-player or two
  ['online.help.continue_confirm.text', 'This opens the position in a new tab with full analysis. Your next move then counts as made with AI help, and everyone in this game sees that.', 'Das öffnet die Stellung in einem neuen Tab mit voller Analyse. Dein nächster Zug zählt dann als Zug mit KI-Hilfe, und alle in diesem Spiel sehen das.'],
  ['online.help.continue_confirm.confirm', 'Continue', 'Weiter'],
  ['online.help.summary.other', '{name}: AI help in {m} of {n} moves', '{name}: KI-Hilfe bei {m} von {n} Zügen'],
];

describe('the texts of the game screen, as the specs and the gallery print them', () => {
  it.each(TABLE)('%s', (key, english, german) => {
    expect((en as Record<string, string>)[key]).toBe(english);
    expect((de as Record<string, string>)[key]).toBe(german);
  });
  it('the plural forms of a count are the same sentence with the right word', () => {
    expect(en['online.game.strip.wait.title.one']).toBe('Connecting. Please wait {n} second.');
    expect(en['online.game.over.meta_plies.one']).toBe('The game ended after {n} ply.');
    expect(en['online.game.over.meta_plies.other']).toBe('The game ended after {n} plies.');
    expect(de['online.game.over.meta_plies.other']).toBe('Das Spiel endete nach {n} Halbzügen.');
  });
});
