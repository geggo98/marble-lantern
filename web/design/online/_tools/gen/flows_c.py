"""Flows 11 and 12: continuing a position, and the saved finished games (owner decisions R4, R5, R8, R9 of 2026-12-10)."""
from core import *  # noqa: F401,F403
from flows_b import CONTINUE, COPY_LINK, NEW_TAB, PLY, game_screen, game_conn, result_card

N0, N1 = NAME
P0, P1 = NAME_POSS
GS = 'game spec'  # docs/plans/2026-12-10-online-game.spec.md


def S(id, name, source, html, note=''):
    return dict(id=id, name=name, source=source, html=html, note=note)


# ================================================================== flow 11: continue a position

def continue_dialog(k, n, online_on=True, reload_line=False, keep=False, caption=None, pos=None):
    """The dialog "Continue this game?" of the web UI, extended by the game spec, "Continuing a position":
    the step control, "Two players on this device" and, while the online mode is on, "Challenge a contact"."""
    pos = pos or ('early' if k == n else 'mid')
    cap = f'<p class="ml-ol-source">{icon("i-branch")}<span>{t(*caption)}</span></p>' if caption else ''
    info = f'<p>{t(f"This link holds a game at ply {n} of 200.", f"Dieser Link enthält ein Spiel bei Halbzug {n} von 200.")}</p>'
    rows = f'<p class="ml-ol-muted">{t("Board size: 5 rows", "Brettgröße: 5 Reihen")}</p>'
    pos_html = (f'<div class="ml-ol-pick">{preview(k, ("Position", "Stellung"), pos=pos)}{stepper(k, n)}</div>')
    reload = ''
    if reload_line:
        # game spec, "Draft texts for P6", last row but three; the button is the click of D8 and opens the lobby
        reload = msg(f'<p>{t("Was this an online game? Go online to resume it.", "War das ein Online-Spiel? Geh online, um es fortzusetzen.")}</p>'
                     f'<div>{btn("Go online", "Online gehen", ic="i-lantern-on")}</div>', ic='i-online', role='note')
    engine = (f'<div class="ml-ol-choices">'
              f'{btn("Continue as the side on move", "Als die Seite am Zug weiterspielen", kind="primary", ic="i-engine", attrs="data-autofocus")}'
              f'{btn("Continue as the other side", "Als die andere Seite weiterspielen", ic="i-engine")}'
              f'<p class="ml-hint">{t("The engine plays the other side.", "Die Engine spielt die andere Seite.")}</p></div>')
    people = btn('Two players on this device', 'Zu zweit an diesem Gerät', ic='i-users')
    if online_on:
        people += btn('Challenge a contact', 'Einen Kontakt herausfordern', ic='i-play')
    people = f'<div class="ml-ol-choices">{people}</div>'
    rest = btn('Start a new game', 'Neues Spiel beginnen')
    if keep:
        rest += btn('Keep my current game', 'Mein aktuelles Spiel behalten', kind='quiet')
    body = f'{cap}{info}{rows}{pos_html}{reload}{engine}{people}'
    return dialog(t('Continue this game?', 'Dieses Spiel fortsetzen?'), body, stack(rest), cls='ml-ol-dialog--continue')


def continued_play():
    """A continuation against the engine from ply 9: an offline game with all analysis (R9)."""
    status = (f'<div class="ml-status" role="status"><span class="ml-status__who">{swatch("a")}<span>{t("Your move", "Du bist am Zug")}</span></span>'
              f'<span class="ml-status__ply">{t("Ply", "Halbzug")} 9/200</span></div>')
    bar = ('<div class="ml-actionbar">' + btn('Undo', 'Zurücknehmen', ic='i-undo') + btn('New game', 'Neues Spiel', kind='primary', ic='i-plus')
           + btn('Menu', 'Menü', ic='i-menu', attrs='data-menu') + '</div>')
    guides = (f'<section class="ml-card ml-ol-section ml-ol-wide-only"><h2 class="ml-card__title">{t("Move guides", "Zughilfen")}</h2>'
              f'<p class="ml-ol-small">{t("With evaluation", "Mit Bewertung")}</p></section>')
    links = ''.join(f'<li><a href="#">{t(e, d)}</a></li>' for e, d in (('How deep does the engine see?', 'Wie tief sieht die Engine?'),
                                                                           ('How good is each move?', 'Wie gut ist jeder Zug?'),
                                                                           ('What the evaluation counts', 'Was die Bewertung zählt')))
    explain = (f'<section class="ml-card ml-ol-section ml-ol-wide-only"><h2 class="ml-card__title">{t("Explain this position", "Diese Stellung erklären")}</h2>'
               f'<ul class="ml-ol-linklist">{links}</ul></section>')
    adv = adv_strip('Engine: slightly ahead', 'Engine: leicht vorn', 0.4)
    side = f'<div class="ml-play__side">{adv}{bar}{guides}{explain}</div>'
    stage = f'<div class="ml-play__stage">{status}{board(pos="mid", targets=True, trail=False)}</div>'
    return app(f'<main class="ml-play">{stage}{side}</main>', active='play', chip='offline')


def live_menu():
    """The menu of a phone during a live game: the way to the continuation and the link (R4)."""
    rows = ('<div class="ml-ol-rows">' + link_row(t(*CONTINUE), t(*NEW_TAB), ic='i-ext')
            + link_row(t(*COPY_LINK), t('The link holds only the moves and the variant.', 'Der Link enthält nur die Züge und die Variante.'), ic='i-link') + '</div>')
    body = (f'{rows}<p class="ml-hint">{icon("i-info")}<span>{t(*NO_HINTS)}</span></p>'
            f'<p class="ml-ol-muted">{t("Online privacy, the language and the other settings follow below, as today.", "Online-Privatsphäre, die Sprache und die übrigen Einstellungen folgen darunter wie bisher.")}</p>')
    return dialog(t('Menu', 'Menü'), body)


def pick_banner():
    return (f'<section class="ml-ol-msg ml-ol-banner" aria-labelledby="pick1">{icon("i-branch")}<div class="ml-ol-msg__body">'
            f'<h2 class="ml-ol-ip__title" id="pick1">{t(f"Continue from ply {PLY} with a contact", f"Ab Halbzug {PLY} mit einem Kontakt weiterspielen")}</h2>'
            f'<p>{t("Choose the contact you want to challenge. The game starts when the contact accepts.", "Wähle den Kontakt, den du herausfordern willst. Das Spiel beginnt, wenn der Kontakt annimmt.")}</p>'
            f'<div>{btn("Cancel", "Abbrechen")}</div></div></section>')


def flow11():
    from flows_a import lobby, offline_rows
    fin_caption = (f'From your game with {N0}', f'Aus deinem Spiel mit {N1}')
    states = [
        S('11.1', 'From a finished game: "Continue this game?" at the last ply', f'{GS}, "Continuing a position" (rows Source, Move number, Variant, Seats), "Game URL and continuing a position"; web UI, "Start dialog"; owner decision R4',
          continue_dialog(13, 13, keep=True, caption=fin_caption),
          'Opened by "Continue from here" on a finished game (8.10). The dialog of the web UI keeps its lines and buttons and gains the step control, "Two players on this device" and "Challenge a contact". '
          'The start ply defaults to the length of the game, here 13, because the game ended by resignation and its last position has no outcome; after a win on the board the default is one ply less, '
          'and Forward stops there. The variant cannot change. The two engine buttons are the existing keys link_as_mover and link_as_other; the side on move is preselected, as today. '
          'The line "From your game with Grandma" is new in this design: it names the source when the dialog does not come from a link.'),
        S('11.2', 'Stepped back to ply 9: "How could I have won?"', f'{GS}, "Continuing a position", row Move number (a control that steps through the plies and shows each position); owner decision R4',
          continue_dialog(PLY, 13, keep=True, caption=fin_caption),
          'Back and Forward step one ply each; the small board shows the position of the chosen ply, and the value "Ply 9 of 13" is an output element, so a screen reader hears it after each step. '
          'Forward is the second button of the row; on a phone the row keeps both buttons at 44 px.'),
        S('11.3', 'Continued against the engine: all analysis is available', f'{GS}, "Hints and analysis" (table, column "In a finished game and in a continuation"), "Continuing a position", row "Result, local"; owner decision R9',
          continued_play(),
          'A continuation against the engine is an offline game: the address carries h and l, the advantage strip, the move guides and "Explain this position" work as stored, '
          'and the skill tracker starts at ply 9 as for any link. The source game stays unchanged.'),
        S('11.4', 'During a live game: the menu offers "Continue from here" in a new tab', f'{GS}, "Continuing a position", row "From a live game"; "Hints and analysis"; owner decisions R4, R9',
          live_menu(),
          'On a phone the action bar of a live game holds Resign, End game and Menu, so the continuation lives in the menu; a desktop shows it in the side column (8.1). '
          'The new tab gets the address of the live game cut to the chosen ply, starts offline and shows the dialog of 11.5. The live game stays loaded and connected in this tab. '
          'The engine help is off here; the new tab has all of it, which the owner allowed (R4, R9). The description texts of both rows are new in this design.'),
        S('11.5', 'A game link opened in a new tab, online mode on', f'{GS}, "The address of an online game" (no seats, no identity), "Continuing a position"; owner decisions R4, D8',
          continue_dialog(13, 13),
          'The same dialog opens for a link from a live game, a link from a friend, and a reload. The address holds no seats, so the app asks who plays. '
          '"Challenge a contact" appears because the online mode is on; the tab is still offline (D8). Without a current game there is no "Keep my current game".'),
        S('11.6', 'A game link opened while the online mode is off', f'{GS}, "Continuing a position" (the dialog shows "Challenge a contact" only while the online mode is on)',
          continue_dialog(13, 13, online_on=False),
          'The same dialog without "Challenge a contact". Nothing on the page reads or sends anything for the online mode.'),
        S('11.7', 'Challenge a contact from an offline tab: "Go online" first', f'{GS}, "Continuing a position" ("in a tab that is offline, the contact list there offers Go online first"); owner decision D8',
          lobby('offline', rows=offline_rows(), extra_top=pick_banner()),
          'The banner keeps the purpose in view while the player goes online. "Go online" in the strip is the click of D8; after the wait, the contacts show presence and "Challenge" opens 7.25. '
          'The banner text is new in this design.'),
        S('11.8', 'Challenge a contact from a second tab: the live game in the first tab would stop', f'{GS}, "Continuing a position", row "From a live game"; ADR 0007 rows S16, W-TAB line 3; owner decision R7',
          lobby('follower', extra_top=pick_banner()),
          'The tab of 11.4 after "Go online" while the first tab holds the connection and the live game. This tab offers no "Challenge". '
          '"Play online in this tab" takes the connection over; the live game in the first tab then stops and waits as a suspended game, which the player can resume here (ADR 0007, row S16).'),
        S('11.9', 'Challenge a contact: the contact list, online', f'{GS}, "Continuing a position", row "Result, online" (a challenge, kind continued for a start ply of 1 or more)',
          lobby('online', extra_top=pick_banner()),
          '"Challenge" on a contact opens the continued challenge of 7.25 with the position of ply 9. A start ply of 0 would send a new game instead.'),
        S('11.10', 'After a reload: the board returns from the address', f'{GS}, "Reload, other tabs and suspended games" (the board comes back from the game address; the line "Was this an online game?"), "Draft texts for P6"; owner decisions R5, D8',
          continue_dialog(13, 13, reload_line=True),
          'A reload, or a phone that discarded the tab, starts offline (D8). The address still holds the moves, so the position is back at once, with the dialog of every link. '
          'While the online mode is on, the dialog adds the line of the spec. Its button "Go online" is the click of D8 and opens the lobby, which lists the game as suspended (8.19); '
          'only "Resume" there connects the game again. The button inside the line is new in this design; the spec has only the sentence. Choosing a continuation here starts a new game '
          'and leaves the suspended game as it is.'),
    ]
    return dict(slug='11-continue', title='11. Continue a position and reload',
                intro='Any position can be continued with other seats: from a finished game, a saved game, a running game or a link, against the engine on either side, '
                      'with two players on this device, or as a challenge to a contact (owner decision R4). An online game also lives in the page address; '
                      'after a reload the board returns from it, and the connection waits for "Go online" (owner decision R5, D8).',
                states=states)


# ================================================================== flow 12: saved finished games

GAMES = [
    dict(name=NAME, kind='new', res=(f'{N0} resigned', f'{N1} hat aufgegeben'), ended=('Ended today at 14:05 after 13 plies', 'Beendet heute um 14:05 nach 13 Halbzügen'),
         until=('Kept until 10 Mar 2027', 'Bleibt bis 10.03.2027'), short=('today, 14:05', 'heute, 14:05')),
    dict(name=('Climbing club', 'Kletterclub'), kind='continued', res=('You won', 'Du hast gewonnen'), ended=('Ended yesterday at 20:41 after 88 plies', 'Beendet gestern um 20:41 nach 88 Halbzügen'),
         until=('Kept until 9 Mar 2027', 'Bleibt bis 09.03.2027'), short=('yesterday, 20:41', 'gestern, 20:41')),
    dict(name=('Office', 'Büro'), kind='new', res=('You left', 'Du hast das Spiel verlassen'), ended=('Ended on 2 Dec 2026 after 41 plies', 'Beendet am 02.12.2026 nach 41 Halbzügen'),
         until=('Kept until 2 Mar 2027', 'Bleibt bis 02.03.2027'), short=('2 Dec 2026', '02.12.2026')),
    dict(name=('Neighbour', 'Nachbarin'), kind='new', deleted=True, res=('Neighbour won', 'Nachbarin hat gewonnen'), ended=('Ended on 14 Nov 2026 after 120 plies', 'Beendet am 14.11.2026 nach 120 Halbzügen'),
         until=('Kept until 12 Feb 2027', 'Bleibt bis 12.02.2027'), short=('14 Nov 2026', '14.11.2026')),
]

W_GAMES = ('Finished games stay on this device for 90 days, at most 200. If the device runs short of storage, the oldest go first. Each game has a link that holds only its moves.',
           'Beendete Spiele bleiben 90 Tage auf diesem Gerät, höchstens 200. Wird der Speicher knapp, gehen die ältesten zuerst. Jedes Spiel hat einen Link, der nur seine Züge enthält.')


def kind_tag(kind, ply=PLY):
    if kind == 'new':
        return f'<span class="ml-ol-kind ml-ol-kind--new ml-ol-kind--sm">{icon("i-new")}{t("New game", "Neues Spiel")}</span>'
    return f'<span class="ml-ol-kind ml-ol-kind--continued ml-ol-kind--sm">{icon("i-branch")}{t(f"Continued from ply {ply}", f"Fortgesetzt ab Halbzug {ply}")}</span>'


def game_row(g, copied=False):
    en, de = g['name']
    se, sd = g['short']
    which = (f' the game with {en}, {se}', f' das Spiel mit {de}, {sd}')
    hid = f'<span class="ml-visually-hidden">{t(*which)}</span>'
    tag = f' <span class="ml-tag">{t("Contact deleted", "Kontakt gelöscht")}</span>' if g.get('deleted') else ''
    copy_ic = 'i-check' if copied else 'i-link'
    tip = f'{icon("i-check")}{t("Link copied", "Link kopiert")}' if copied else ''
    acts = (f'<button type="button" class="ml-btn">{icon("i-branch")}<span>{t("Open", "Öffnen")}</span>{hid}</button>'
            f'<button type="button" class="ml-btn">{icon(copy_ic)}<span>{t("Copy link", "Link kopieren")}</span>{hid}</button>'
            f'<button type="button" class="ml-btn">{icon("i-trash")}<span>{t("Delete", "Löschen")}</span>{hid}</button>')
    return (f'<li class="ml-ol-game"><div class="ml-ol-game__main"><h3 class="ml-ol-game__name">{t(en, de)}{tag}</h3>'
            f'<p class="ml-ol-game__res">{t(*g["res"])}</p>{kind_tag(g["kind"])}'
            f'<p class="ml-ol-muted">{t(*g["ended"])}</p><p class="ml-ol-muted">{t(*g["until"])}</p></div>'
            f'<div class="ml-ol-game__acts">{acts}</div><p class="ml-ol-copy__tip ml-ol-game__tip" role="status">{tip}</p></li>')


def games_page(rows=None, top='', copied=None, empty=False):
    rows = GAMES if rows is None else rows
    head = (f'{back("Online", "Online")}<h1 class="ml-ol-page__title">{t("Finished games", "Beendete Spiele")}</h1>{conn("online", compact=True)}')
    if empty:
        main = (f'<section class="ml-ol-section"><h2 class="ml-ol-section__title">{t("No finished games yet", "Noch keine beendeten Spiele")}</h2>'
                f'<p>{t("When an online game ends, it stays here with all its moves for 90 days. You can open it, continue it from any ply or copy its link.", "Wenn ein Online-Spiel endet, bleibt es hier 90 Tage lang mit allen Zügen. Du kannst es öffnen, ab jedem Halbzug weiterspielen oder seinen Link kopieren.")}</p></section>')
        side = ''
    else:
        lst = '<ul class="ml-ol-games">' + ''.join(game_row(g, copied=(i == copied)) for i, g in enumerate(rows)) + '</ul>'
        main = f'{top}<p class="ml-ol-muted ml-ol-retention">{icon("i-wait")}<span>{t(*W_GAMES)}</span></p>{lst}'
        side = f'<div class="ml-ol-stack">{btn("Delete all finished games", "Alle beendeten Spiele löschen", ic="i-trash")}</div>'
    body = f'{head}<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">{main}{side}</div></div>'
    return app(page(body), chip='online')


def flow12():
    delete_all = dialog(t('Delete all finished games?', 'Alle beendeten Spiele löschen?'),
                        f'<p>{t("This deletes the 4 finished games on this device. You cannot undo this. Links that you copied keep working, because a link holds the moves.", "Das löscht die 4 beendeten Spiele auf diesem Gerät. Das lässt sich nicht rückgängig machen. Links, die du kopiert hast, funktionieren weiter, weil ein Link die Züge enthält.")}</p>',
                        pair(btn('Delete all', 'Alle löschen', ic='i-trash'), btn('Cancel', 'Abbrechen', attrs='data-autofocus')))
    deleted = msg(t('The game with Office was deleted.', 'Das Spiel mit Büro wurde gelöscht.'), kind='good', ic='i-check')
    pressure = msg(t('This device ran short of storage, so the app deleted the 20 oldest finished games. Copy the links of games you want to keep.',
                     'Auf diesem Gerät wurde der Speicher knapp, deshalb hat die App die 20 ältesten beendeten Spiele gelöscht. Kopiere die Links der Spiele, die du behalten willst.'), ic='i-alert')
    not_saved = msg(f'<p role="alert">{t("This game could not be saved on this device. Copy its link to keep it.", "Dieses Spiel konnte auf diesem Gerät nicht gespeichert werden. Kopiere den Link, um es zu behalten.")}</p>'
                    f'<div>{btn(*COPY_LINK, ic="i-link")}</div>', ic='i-alert', role='group')
    quota_screen = game_screen(game_conn('direct'), turn='over', result=result_card(f'{N0} resigned. You win.', f'{N1} hat aufgegeben. Du gewinnst.',
                                                                                    'The game ended after 13 plies.', 'Das Spiel endete nach 13 Halbzügen.', extra=not_saved))
    states = [
        S('12.1', 'Finished games: the list', f'ADR 0007 row S21, W-GAMES, "Controls", row "Saved games"; {GS}, "Retention of saved games", "Draft texts for P6" (rows "line above the list", "buttons of a finished game", "button below the list"); owner decisions R6, R8',
          games_page(),
          'The lobby leads here through the row "Finished games" (4.1). Each game keeps all its moves for 90 days (R8). The retention line W-GAMES stands above the list. '
          'Each row says who, how it ended, whether it was new or continued, when it ended and until when it stays; then Open, Copy link and Delete. '
          'Each button carries the game in its accessible name, so a screen reader can tell the "Copy link" buttons apart. "Open" shows the game in this tab with the dialog of flow 11 and its step control. '
          'The last row is a game whose contact was deleted with "Keep the games" (4.8): it keeps the name as a label and has no contact page. The dates "Kept until" and the row texts are new in this design.'),
        S('12.2', 'Finished games: link copied', f'{GS}, "The link of a saved game" (built from the moves and the variant only); modern-web-guidance "copy-button"',
          games_page(copied=0),
          'The icon turns into a check and the line under the row says "Link copied"; that line is the live region, and it clears after 2 seconds. The link holds no name, no contact and no game ID.'),
        S('12.3', 'Finished games: one game deleted', f'{GS}, "Retention of saved games", row "By the player" (deleteGame)',
          games_page(rows=[g for g in GAMES if g['name'][0] != 'Office'], top=deleted),
          'Delete removes one game at once, without a question, because the spec offers none and the link of a game that was copied keeps working. Focus moves to the next row\'s "Open". '
          'Whether a single delete should ask first is an open question for the owner.'),
        S('12.4', 'Delete all finished games: confirmation', f'{GS}, "Retention of saved games", row "By the player" (deleteAllGames, never a running game)',
          delete_all,
          'Product: focus starts on Cancel. The dialog text is new in this design.'),
        S('12.5', 'Finished games after the storage-pressure sweep', f'{GS}, "Retention of saved games", row "Storage pressure" (navigator.storage.estimate, 80 %, 20 per transaction, a floor of 20); owner decision R8',
          games_page(rows=GAMES[:2], top=pressure),
          'Shown once, the first time the list opens after a sweep that deleted games for storage. The number is the count that the sweep returned. '
          'A browser without navigator.storage.estimate skips this rule, so the notice never appears there. The text is new in this design; the spec has no draft for it.'),
        S('12.6', 'Finished games: none yet', f'{GS}, "Retention of saved games"',
          games_page(empty=True),
          'The empty list says what will appear here and what the player can do with it. The text is new in this design.'),
        S('12.7', 'A finished game that could not be saved', f'{GS}, "Retention of saved games", item "quota on the write that ends a game", "Draft texts for P6", row "a finished game that could not be stored"',
          quota_screen,
          'The result stays on the board; the store removed the running record, so the game does not return as suspended. "Copy link" is the one way to keep the game.'),
        S('12.8', 'Open a saved game: the dialog with every ply', f'{GS}, "The link of a saved game" ("Open" shows it in this tab with the step control over every ply), "Continuing a position"; owner decisions R4, R8',
          continue_dialog(60, 88, keep=True, caption=('From your game with Climbing club', 'Aus deinem Spiel mit Kletterclub'), pos='mid'),
          'The game ended with a win on the board, so its last position has an outcome: the default ply is 87, and Forward stops there. The player stepped back to ply 60. '
          'The saved game keeps its record and its end, whatever the player continues.'),
    ]
    return dict(slug='12-saved', title='12. Finished games: keep, link, delete',
                intro='Finished online games keep all their moves for a while, as long as the device has room: 90 days, at most 200, the oldest first under storage pressure. '
                      'Each game has a link that holds only its moves; the player can open, continue, copy or delete any of them (owner decision R8).',
                states=states)
