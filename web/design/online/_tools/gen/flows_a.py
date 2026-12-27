"""Flows 1 to 5: start offline, consent, waiting step, contacts, invite."""
from core import *  # noqa: F401,F403

N0, N1 = NAME
P0, P1 = NAME_POSS


def S(id, name, source, html, note=''):
    return dict(id=id, name=name, source=source, html=html, note=note)


# ================================================================== shared screens

def play_screen(chip='offline', notice='', overlay=''):
    """The play screen against the engine, as today, with the new Online tab and the lantern chip."""
    status = (f'<div class="ml-status" role="status"><span class="ml-status__who">{swatch("a")}<span>{t("Your move", "Du bist am Zug")}</span></span>'
              f'<span class="ml-status__ply">{t("Ply", "Halbzug")} 12/200</span></div>')
    bar = ('<div class="ml-actionbar">' + btn('Undo', 'Zurücknehmen', ic='i-undo') + btn('New game', 'Neues Spiel', kind='primary', ic='i-plus')
           + btn('Menu', 'Menü', ic='i-menu', attrs='data-menu') + '</div>')
    side = f'<div class="ml-play__side">{notice}{bar}</div>'
    return app(f'{overlay}<main class="ml-play"><div class="ml-play__stage">{status}{board()}</div>{side}</main>', active='play', chip=chip)


CONTACTS_ONLINE = [
    ((N0, N1), 'online', True),
    (('Climbing club', 'Kletterclub'), 'online', True),
    (('Cousin', 'Cousine'), 'probing', False),
    (('Office', 'Büro'), 'offline', False),
    (('Neighbour', 'Nachbarin'), 'unavailable', False),
    (('Uncle', 'Onkel'), 'hidden', False),
]


def contact_list(rows, title=True, lead=''):
    h = f'<h2 class="ml-ol-section__title">{t("Contacts", "Kontakte")}</h2>' if title else ''
    return f'<section class="ml-ol-section">{h}{lead}<ul class="ml-ol-list">' + ''.join(contact_item(n, k, c) for n, k, c in rows) + '</ul></section>'


def not_connected_rows():
    """While the tab is activated but not connected, the app knows no presence and starts no challenge."""
    return [(n, 'hidden' if k == 'hidden' else 'unknown-nc', False) for n, k, _ in CONTACTS_ONLINE]


FOLLOWER_LEAD = ('Games run in the other tab. To challenge someone from this tab, select “Play online in this tab” first; the games in the other tab then stop.',
                 'Spiele laufen im anderen Tab. Um aus diesem Tab herauszufordern, wähle zuerst „In diesem Tab online spielen“; die Spiele im anderen Tab werden dann unterbrochen.')


def suspended_card(name=('Grandma', 'Oma')):
    """A stored running game that a page load or a leader change interrupted (game spec, "Reload, other tabs and suspended games")."""
    return (f'<section class="ml-ol-msg ml-ol-suspended" aria-labelledby="susp1">{icon("i-play")}<div class="ml-ol-msg__body">'
            f'<h2 class="ml-ol-ip__title" id="susp1">{t(f"Game with {name[0]}", f"Spiel mit {name[1]}")}</h2>'
            f'<p>{t(f"Your game with {name[0]} stopped when this page closed or reloaded.", f"Dein Spiel mit {name[1]} wurde unterbrochen, als diese Seite geschlossen oder neu geladen wurde.")}</p>'
            + pair(btn('Resume', 'Fortsetzen', kind='primary', ic='i-play'), btn('End game', 'Spiel beenden', ic='i-door'))
            + '</div></section>')


def no_directory():
    return f'<p class="ml-ol-muted">{t("Only the people you added see you here. There is no search and no list of other players.", "Hier sehen dich nur die Menschen, die du hinzugefügt hast. Es gibt keine Suche und keine Liste anderer Spieler.")}</p>'


def pending_section():
    return (f'<section class="ml-ol-section"><h2 class="ml-ol-section__title">{t("Adding contacts", "Kontakte hinzufügen")}</h2><ul class="ml-ol-list">'
            + contact_item(('Choir', 'Chor'), None, extra=f'<span class="ml-ol-muted">{t("Invite open until tomorrow, 14:30", "Einladung offen bis morgen, 14:30")}</span>')
            + contact_item(('Sister', 'Schwester'), None, extra=f'<span class="ml-ol-muted">{t("Compare codes before Friday, 09:10", "Codes vergleichen bis Freitag, 09:10")}</span>')
            + '</ul></section>')


def games_row(n=12):
    """The way to the list of finished games (flow 12). Only in a connected leader tab: the P5 instance, which reads
    the saved games, exists only there (game spec, "Retention of saved games", item "When the sweep runs")."""
    return link_row(t('Finished games', 'Beendete Spiele'), t(f'{n} games on this device', f'{n} Spiele auf diesem Gerät'))


def lobby_side(lobby_only=False, ios=False, games=False):
    hint = ''
    if ios:
        hint = ios_hint()
    sw = switch_row(t('Show me online only in the lobby', 'Nur in der Lobby online zeigen'),
                    t('Contacts then see you online only while this lobby is open, a game runs or you add a contact. You get challenges only while the lobby is open.',
                      'Kontakte sehen dich dann nur online, solange diese Lobby offen ist, ein Spiel läuft oder du einen Kontakt hinzufügst. Herausforderungen bekommst du nur bei offener Lobby.'),
                    checked=lobby_only)
    return (f'{hint}<div class="ml-ol-stack">{btn("Invite a contact", "Kontakt einladen", kind="primary", ic="i-userplus")}'
            f'{btn("Paste an invite link", "Einladungslink einfügen", ic="i-paste")}</div>'
            f'<div class="ml-ol-rows">{games_row() if games else ""}{sw}{link_row(t("Online privacy", "Online-Privatsphäre"), t("Hide your IP address, online mode, delete data", "IP-Adresse verbergen, Online-Modus, Daten löschen"))}</div>')


def ios_hint():
    return (f'<p class="ml-hint" role="note">{icon("i-phone")}<span>{t("Safari can delete your contacts. Add the app to your Home Screen", "Safari kann deine Kontakte löschen. Füge die App zum Home-Bildschirm hinzu")}'
            f' <a href="#">{t("Show me how", "Zeig mir, wie")}</a></span></p>')


def lobby(state='online', rows=None, lobby_only=False, pending=False, ios=False, extra_top='', n=3, total=3, empty=False, chip=None, suspended=False):
    if rows is None:
        if state in NOT_CONNECTED:
            rows = not_connected_rows()
        elif state == 'follower':
            rows = [(nm, k, False) for nm, k, _ in CONTACTS_ONLINE]
        else:
            rows = CONTACTS_ONLINE
    if chip is None:
        chip = {'offline': 'offline', 'online': 'online', 'online-lobby': 'online', 'wait': 'connecting', 'wait-busy': 'connecting', 'follower': 'online'}.get(state, 'lost')
    strip = conn(state, n=n, total=total)
    title = f'<h1 class="ml-ol-page__title">{t("Online", "Online")}</h1>'
    if empty:
        main = (f'<section class="ml-ol-section"><h2 class="ml-ol-section__title">{t("No contacts yet", "Noch keine Kontakte")}</h2>'
                f'<p>{t("Invite someone you know. You add each other with a QR code or a link, then you compare two short codes.", "Lade jemanden ein, den du kennst. Ihr fügt euch per QR-Code oder Link hinzu und vergleicht dann zwei kurze Codes.")}</p>'
                f'{no_directory()}</section>')
    else:
        lead = f'<p class="ml-ol-muted">{t(*FOLLOWER_LEAD)}</p>' if state == 'follower' else ''
        main = (suspended_card() if suspended else '') + contact_list(rows, lead=lead) + (pending_section() if pending else '') + no_directory()
    body = (f'{title}{extra_top}{strip}<div class="ml-ol-cols"><div class="ml-ol-col">{main}</div>'
            f'<div class="ml-ol-col">{lobby_side(lobby_only, ios, games=state in ("online", "online-lobby") and not empty)}</div></div>')
    return app(page(body), chip=chip)


def offline_rows():
    return [(n, 'unknown', False) for n, _, _ in CONTACTS_ONLINE[:5]]


# ================================================================== flow 1: start offline

def flow1():
    states = [
        S('1.1', 'App start: offline at every page load', 'ADR 0007 rows S3, S3b; "What the app never does", item 13; owner decision D8; P4 spec, "Activation per page load and per tab"',
          play_screen('offline'),
          'The online mode shows no dialog and no badge count at the start, and it sends no request. Since 2026-12-27 the dialog "New game", which covers this screen until a game starts and is not drawn, holds a link to the online lobby. The header chip (a lantern) says "Offline" and the nav gains the tab "Online". '
          'Below 26rem the chip keeps only its lantern; its word stays for screen readers.'),
        S('1.2', 'Online tab, consent given, this tab offline', 'ADR 0007 rows S3, S13; W-TAB line 1; owner decision D8',
          lobby('offline', rows=offline_rows()),
          'The connection strip is the fixed element of D10 and D11: it is always the first thing under the title, and its button slot is always there. '
          'While the tab is offline the app knows nothing about presence, so the list says so instead of showing everyone as offline.'),
        S('1.3', 'Online tab before the online mode was ever turned on', 'ADR 0007 rows S1, S5; design rule 2',
          app(page(f'<h1 class="ml-ol-page__title">{t("Online", "Online")}</h1>'
                   f'<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col ml-ol-prose">'
                   f'<h2 class="ml-ol-section__title">{t("Play online with your contacts", "Online mit deinen Kontakten spielen")}</h2>'
                   f'<p>{t("Online mode is off. Before you turn it on, the app shows what it sends where.", "Der Online-Modus ist aus. Bevor du ihn einschaltest, zeigt dir die App, was sie wohin sendet.")}</p>'
                   f'<div class="ml-ol-stack">{btn("Turn on online mode …", "Online-Modus einschalten …")}</div>'
                   f'<p class="ml-ol-muted">{t("Offline play works as before.", "Das Offline-Spiel funktioniert wie bisher.")}</p></div></div>')),
          'Opening the tab is the user action of row S1, so the product shows layer 1 (flow 2) at once. This page is what stays behind after "Not now" (row S5): '
          'one neutral button, no reminder, no badge. The ellipsis tells that the button opens a screen and does not switch anything yet.'),
        S('1.4', 'Second tab: opened while the first tab is online', 'ADR 0007 row S3b; P4 spec, "One connection per installation"',
          lobby('offline', rows=offline_rows()),
          'A new tab starts offline like every page load, also while another tab is online. It looks exactly like 1.2. The first tab stays online.'),
        S('1.5', 'Second tab after its own "Go online": online through the first tab', 'ADR 0007 rows S14, S16; W-TAB line 3; game spec, "Reload, other tabs and suspended games" (a follower tab is inert)',
          lobby('follower'),
          'The first tab holds the one connection (Web Lock) and sends its state, so this tab can show presence. Games run only in the first tab, '
          'so this tab offers no "Challenge"; a line above the list says why and names the one way to change that. "Play online in this tab" takes the connection over; '
          'the games of the other tab stop and wait there as suspended games (game spec, "Reload, other tabs and suspended games"). "Go offline" stays next to it.'),
        S('1.6', 'Second tab after the first tab closed or went offline', 'ADR 0007 row S15; W-TAB line 2',
          lobby('leader-gone', rows=offline_rows(), chip='offline'),
          'The tab does not connect by itself. It asks with the same "Go online" button.'),
    ]
    return dict(slug='01-start', title='1. Start offline and a second tab',
                intro='The app starts offline at every page load and in every tab. Only a tap on "Go online" connects, each time (owner decision D8).',
                states=states)


# ================================================================== flow 2: consent

def consent_text(details_open=False):
    """W-CONSENT (layer 1), with W-DETAILS (layer 2) as expandable sections below the links."""
    body = (
        f'<p>{t("Online mode lets you play with people you add as contacts. It stays off until you turn it on. Even then, the app always starts offline. It goes online only when you tap “Go online”, each time you open it.", "Im Online-Modus spielst du mit Menschen, die du als Kontakt hinzugefügt hast. Er bleibt aus, bis du ihn einschaltest. Auch danach startet die App immer offline. Sie geht nur online, wenn du auf „Online gehen“ tippst, jedes Mal, wenn du sie öffnest.")}</p>'
        f'<h3 class="ml-ol-ip__title">{t("What happens when you turn it on", "Was passiert, wenn du ihn einschaltest")}</h3>'
        '<ul class="ml-ol-bullets">'
        f'<li>{t("Your device connects to Cloudflare, a company that runs servers for this app. This is how your contacts find you and how games start. Cloudflare sees your IP address, your address on the internet. It can show roughly where you are and which internet provider you use.", "Dein Gerät verbindet sich mit Cloudflare. Diese Firma betreibt Server für diese App. So finden dich deine Kontakte, und so starten Spiele. Cloudflare sieht dabei deine IP-Adresse, also deine Adresse im Internet. Sie zeigt ungefähr, wo du bist und welchen Internetanbieter du nutzt.")}</li>'
        f'<li>{t("Your moves are encrypted. Only you and the other player can read them. Nobody else can, not Cloudflare and not the operator.", "Deine Züge sind verschlüsselt. Nur du und dein Mitspieler könnt sie lesen. Sonst niemand, auch nicht Cloudflare oder der Betreiber.")}</li>'
        f'<li>{t("Unless you hide your IP address, the other player can see it. If you hide it, the game runs through a Cloudflare server.", "Wenn du deine IP-Adresse nicht verbirgst, kann dein Mitspieler sie sehen. Wenn du sie verbirgst, läuft das Spiel über einen Server von Cloudflare.")}</li>'
        f'<li>{t("Your online identity and your contacts are saved only on this device. There is no account.", "Deine Online-Identität und deine Kontakte speichert nur dieses Gerät. Es gibt kein Konto.")}</li>'
        '</ul>'
        + warning_global() +
        f'<p>{t("If you are under 16, a parent or guardian must agree first.", "Wenn du unter 16 bist, muss zuerst ein Elternteil oder eine andere sorgeberechtigte Person zustimmen.")}</p>'
        f'<p>{t("You can turn online mode off at any time in Settings. While you are offline or online mode is off, the app sends nothing for it. By tapping “Turn on online mode”, you agree to this and go online now.", "Du kannst den Online-Modus jederzeit in den Einstellungen ausschalten. Solange du offline bist oder der Online-Modus aus ist, sendet die App nichts für den Online-Modus. Mit „Online-Modus einschalten“ stimmst du dem zu und gehst jetzt online.")}</p>'
    )
    more = details(details_open)
    fine = f'<p class="ml-ol-fine">{t("Operator: [operator name], [contact address]. Text version 1.0 of 10 Dec 2026.", "Betreiber: [operator name], [contact address]. Textversion 1.0 vom 10.12.2026.")}</p>'
    foot = ('<div class="ml-ol-sticky">' + pair(btn('Turn on online mode', 'Online-Modus einschalten'), btn('Not now', 'Jetzt nicht')) + '</div>')
    return body + more + fine + foot


def details(open_=False):
    o = ' open' if open_ else ''
    links = (f'<div class="ml-ol-links">'
             f'<a href="#">{t("Privacy notice", "Datenschutzerklärung")}</a></div>')
    sections = [
        (('What goes where', 'Was wohin geht'),
         tb('<ul class="ml-ol-bullets"><li>To Cloudflare’s game server: your IP address, the time, and secret codes that let your contacts find you. The server does not save your IP address. To stop abuse, it keeps a scrambled form of it while you are connected, and it counts your requests under this form. Cloudflare does not say how long it keeps these counters.</li>'
            '<li>To Cloudflare’s connection helper (STUN): your IP address, so that your device can find a direct path to the other player.</li>'
            '<li>To Cloudflare’s game server, when it passes a game on: your encrypted moves, when you play and how much data you send. This happens only when a direct path does not work or when one of you hides the IP address. The server cannot read your moves and does not save them. If the operator switches this relay to Cloudflare’s TURN service, TURN gets the IP addresses of both players, when you play and how much data you send; the game itself stays encrypted.</li>'
            '<li>To the other player: your IP address, unless you hide it. The other player’s app gets it while the game is set up, also if the game then runs through a Cloudflare server.</li>'
            '<li>When you add a contact, the server keeps encrypted pairing data for at most 49 hours. After that, Cloudflare’s backups can bring them back for up to 30 days.</li>'
            '<li>Invite links: anyone who sees your link can try to use it for 24 hours. Show the QR code in person when you can.</li></ul>',
            '<ul class="ml-ol-bullets"><li>An den Spielserver von Cloudflare: deine IP-Adresse, die Uhrzeit und geheime Codes, über die dich deine Kontakte finden. Der Server speichert deine IP-Adresse nicht. Um Missbrauch zu stoppen, behält er eine unkenntlich gemachte Form davon, solange du verbunden bist, und zählt deine Anfragen unter dieser Form. Cloudflare sagt nicht, wie lange es diese Zähler speichert.</li>'
            '<li>An den Verbindungshelfer von Cloudflare (STUN): deine IP-Adresse. So findet dein Gerät einen direkten Weg zu deinem Mitspieler.</li>'
            '<li>An den Spielserver von Cloudflare, wenn er ein Spiel weiterleitet: deine verschlüsselten Züge, wann ihr spielt und wie viele Daten ihr sendet. Das passiert nur, wenn kein direkter Weg klappt oder wenn einer von euch seine IP-Adresse verbirgt. Der Server kann deine Züge nicht lesen und speichert sie nicht. Stellt der Betreiber diese Weiterleitung auf den TURN-Dienst von Cloudflare um, bekommt TURN die IP-Adressen beider Spieler, wann ihr spielt und wie viele Daten ihr sendet; das Spiel selbst bleibt verschlüsselt.</li>'
            '<li>An deinen Mitspieler: deine IP-Adresse, wenn du sie nicht verbirgst. Die App deines Mitspielers bekommt sie, während das Spiel aufgebaut wird, auch wenn das Spiel dann über einen Server von Cloudflare läuft.</li>'
            '<li>Wenn du einen Kontakt hinzufügst, hält der Server verschlüsselte Daten dafür höchstens 49 Stunden. Danach können Sicherungen von Cloudflare sie noch bis zu 30 Tage lang zurückholen.</li>'
            '<li>Einladungslinks: Wer deinen Link sieht, kann ihn 24 Stunden lang ausprobieren. Zeig lieber den QR-Code, wenn ihr euch trefft.</li></ul>')),
        (('How long', 'Wie lange'),
         tb('<p>Cloudflare does not say how long it keeps IP addresses. It shows the operator a sample of the requests to the app and to the game server, with their IP addresses, for up to 31 days. The same holds for requests that the firewall blocks. Finished online games stay on your device for 90 days, at most 200 of them. Everything else on your device stays until you delete it or your browser removes it (see “On this device”).</p>',
            '<p>Cloudflare sagt nicht, wie lange es IP-Adressen speichert. Es zeigt dem Betreiber bis zu 31 Tage lang eine Stichprobe der Anfragen an die App und an den Spielserver, mit ihren IP-Adressen. Das gilt auch für Anfragen, die die Firewall blockiert. Beendete Online-Spiele bleiben 90 Tage auf deinem Gerät, höchstens 200 davon. Alles andere auf deinem Gerät bleibt, bis du es löschst oder dein Browser es entfernt (siehe „Auf diesem Gerät“).</p>')),
        (('Where', 'Wo'),
         tb('<p>Cloudflare handles your data at the location nearest to you and at the location of the game server. The game server has one location for all players, which Cloudflare chooses. Cloudflare can send your data to the USA. The EU has decided that US companies on the “Data Privacy Framework” list protect data well enough. Cloudflare is on that list (checked on 10 Dec 2026). A court case against this EU decision is open. If the decision falls, Cloudflare’s contract uses the EU’s standard contract clauses instead.</p>',
            '<p>Cloudflare verarbeitet deine Daten am Standort, der dir am nächsten ist, und am Standort des Spielservers. Der Spielserver hat einen einzigen Standort für alle Spieler, den Cloudflare auswählt. Cloudflare kann deine Daten in die USA schicken. Die EU hat entschieden: US-Firmen auf der Liste des „Data Privacy Framework“ schützen Daten ausreichend. Cloudflare steht auf dieser Liste (geprüft am 10.12.2026). Gegen diese Entscheidung der EU läuft ein Gerichtsverfahren. Fällt die Entscheidung, gelten in Cloudflares Vertrag stattdessen die Standardvertragsklauseln der EU.</p>')),
        (('On this device', 'Auf diesem Gerät'),
         tb('<p>This device saves:</p><ul class="ml-ol-bullets"><li>your online identity (a secret key),</li><li>your contacts, with the names you gave them,</li>'
            '<li>your online games with all their moves; finished games for 90 days, at most 200, and the oldest go first when the device runs short of storage,</li><li>a note of what you agreed to.</li></ul>'
            '<p>The moves of a game also stand in the page address, so your browser history keeps them, without names. “Delete all online data” does not clear your browser history.</p>'
            '<p>Backups of your device can contain these data too. Anyone with such a backup could pretend to be you to your contacts. If you lose a device or a backup, use “Reset online identity”. On iPhone and iPad, Safari can delete these data if you do not use the app for a while. Add the app to your Home Screen to keep them.</p>',
            '<p>Dieses Gerät speichert:</p><ul class="ml-ol-bullets"><li>deine Online-Identität (einen geheimen Schlüssel),</li><li>deine Kontakte, mit den Namen, die du ihnen gegeben hast,</li>'
            '<li>deine Online-Spiele mit allen Zügen; beendete Spiele 90 Tage lang, höchstens 200, und die ältesten gehen zuerst, wenn der Speicher des Geräts knapp wird,</li><li>einen Vermerk, wozu du zugestimmt hast.</li></ul>'
            '<p>Die Züge eines Spiels stehen auch in der Adresse der Seite, deshalb behält dein Browserverlauf sie, ohne Namen. „Alle Online-Daten löschen“ leert deinen Browserverlauf nicht.</p>'
            '<p>Auch Sicherungskopien deines Geräts können diese Daten enthalten. Wer so eine Sicherung hat, könnte sich bei deinen Kontakten als du ausgeben. Wenn du ein Gerät oder eine Sicherung verlierst, nutze „Online-Identität zurücksetzen“. Auf iPhone und iPad kann Safari diese Daten löschen, wenn du die App eine Weile nicht nutzt. Füge die App zum Home-Bildschirm hinzu, damit sie bleiben.</p>')),
        (('Why, and on what legal basis', 'Warum, und auf welcher Rechtsgrundlage'),
         tb('<p>To let you play online: your consent. To stop abuse, such as floods of requests, the server limits requests per IP address: legitimate interest. Both legal bases come from Article 6(1) of the EU’s General Data Protection Regulation (GDPR), points (a) and (f). The operator itself does not collect or store any IP addresses. The operator looks at what Cloudflare shows (see “How long”) only to investigate a fault or a case of abuse, or to answer you when you ask about your own data.</p>',
            '<p>Damit du online spielen kannst: deine Einwilligung. Um Missbrauch zu stoppen, etwa eine Flut von Anfragen, begrenzt der Server die Anfragen je IP-Adresse: berechtigtes Interesse. Beide Rechtsgrundlagen stehen in Art. 6 Abs. 1 der Datenschutz-Grundverordnung (DSGVO) der EU, Buchstaben a und f. Der Betreiber erhebt und speichert selbst keine IP-Adressen. Was Cloudflare ihm anzeigt (siehe „Wie lange“), sieht er sich nur an, um eine Störung oder einen Missbrauch zu untersuchen oder um dir zu antworten, wenn du nach deinen eigenen Daten fragst.</p>')),
        (('Your choices', 'Deine Möglichkeiten'),
         tb('<p>In Settings › Online privacy:</p><ul class="ml-ol-bullets"><li>Go online and go offline; the lobby has the same buttons. The app starts offline each time you open it</li><li>Turn online mode off</li><li>Hide your IP address in all games</li><li>Show me online only in the lobby</li><li>Delete all online data</li><li>Reset online identity</li></ul>'
            '<p>On the page of a contact, which Online privacy links to:</p><ul class="ml-ol-bullets"><li>Hide your IP address in games with this contact</li><li>Hide from this contact: neither of you sees the other online, and you cannot play each other</li><li>Delete this contact</li></ul>',
            '<p>Unter Einstellungen › Online-Privatsphäre:</p><ul class="ml-ol-bullets"><li>Online gehen und offline gehen; die Lobby hat dieselben Knöpfe. Die App startet jedes Mal offline, wenn du sie öffnest</li><li>Online-Modus ausschalten</li><li>IP-Adresse in allen Spielen verbergen</li><li>Nur in der Lobby online zeigen</li><li>Alle Online-Daten löschen</li><li>Online-Identität zurücksetzen</li></ul>'
            '<p>Auf der Seite eines Kontakts, auf die Online-Privatsphäre verlinkt:</p><ul class="ml-ol-bullets"><li>IP-Adresse in Spielen mit diesem Kontakt verbergen</li><li>Vor diesem Kontakt verbergen: Ihr seht einander nicht online und könnt nicht miteinander spielen</li><li>Diesen Kontakt löschen</li></ul>')),
        (('Who is responsible', 'Wer verantwortlich ist'),
         tb('<p>[operator name], [postal address], [contact address]. Full privacy notice: <a href="#">Privacy notice</a>.</p>',
            '<p>[operator name], [postal address], [contact address]. Vollständige Datenschutzerklärung: <a href="#">Datenschutzerklärung</a>.</p>')),
    ]
    inner = ''
    for i, ((en, de), content) in enumerate(sections):
        op = ' open' if (open_ and i < 2) else ''
        inner += f'<details class="ml-ol-more"{op}><summary>{t(en, de)}</summary><div class="ml-ol-prose">{content}</div></details>'
    return (f'<details class="ml-ol-more ml-ol-more--plain"{o}><summary>{t("More details", "Mehr erfahren")}</summary>'
            f'<div class="ml-ol-dialog__body">{inner}</div></details>{links}')


def ios_dialog(open_=False):
    how = ''
    if open_:
        how = msg(t('To install the app, tap Share, then “Add to Home Screen”.', 'So installierst du die App: Tippe auf „Teilen“ und dann auf „Zum Home-Bildschirm“.'), ic='i-share')
    body = f'<p>{t("On iPhone and iPad, Safari can delete this app’s data after some days in which you use Safari but not this app. You would lose your online identity and your contacts. Add the app to your Home Screen to keep them.", "Auf iPhone und iPad kann Safari die Daten dieser App löschen, wenn du einige Tage lang Safari nutzt, diese App aber nicht. Dann wären deine Online-Identität und deine Kontakte weg. Füge die App zum Home-Bildschirm hinzu, damit sie bleiben.")}</p>{how}'
    return dialog(t('Add the app to your Home Screen first', 'Füge die App zuerst zum Home-Bildschirm hinzu'), body,
                  pair(btn('Show me how', 'Zeig mir, wie', attrs='aria-expanded="true"' if open_ else 'aria-expanded="false"'), btn('Continue in Safari', 'In Safari weiter')))


def privacy_page():
    glance = [
        (('What', 'Was'), ('Online mode sends your IP address to Cloudflare, so that your contacts find you and games start. Your moves are end-to-end encrypted.',
                           'Der Online-Modus sendet deine IP-Adresse an Cloudflare, damit dich deine Kontakte finden und Spiele starten. Deine Züge sind Ende-zu-Ende-verschlüsselt.')),
        (('Who', 'Wer'), ('Cloudflare, for the operator and for its own security; the other player, unless you hide your IP address; GitHub, which serves the app.',
                          'Cloudflare, im Auftrag des Betreibers und für die eigene Sicherheit; dein Mitspieler, wenn du deine IP-Adresse nicht verbirgst; GitHub, das die App ausliefert.')),
        (('Where', 'Wo'), ('Cloudflare servers all over the world, also outside the EU, and the USA.', 'Server von Cloudflare auf der ganzen Welt, auch außerhalb der EU, und die USA.')),
        (('How long', 'Wie lange'), ('The game server saves no IP address. Cloudflare does not say how long it keeps IP addresses. Pairing data: at most 49 hours, then restorable for up to 30 days.',
                                     'Der Spielserver speichert keine IP-Adresse. Cloudflare sagt nicht, wie lange es IP-Adressen speichert. Daten zum Hinzufügen: höchstens 49 Stunden, danach bis zu 30 Tage wiederherstellbar.')),
        (('Your choices', 'Deine Möglichkeiten'), ('Go online only when you tap. Hide your IP address. Turn online mode off or delete all online data at any time.',
                                                   'Geh nur online, wenn du tippst. Verbirg deine IP-Adresse. Schalte den Online-Modus aus oder lösche alle Online-Daten, jederzeit.')),
    ]
    heads = [('Who is responsible', 'Wer verantwortlich ist'), ('Using the app without online mode', 'Die App ohne Online-Modus'),
             ('Online mode: what happens and why', 'Online-Modus: was passiert und warum'), ('Who receives data', 'Wer Daten erhält'),
             ('Data outside the EU', 'Daten außerhalb der EU'), ('How long data are kept', 'Wie lange Daten gespeichert werden'),
             ('Data on your device', 'Daten auf deinem Gerät'), ('Your choices', 'Deine Möglichkeiten'), ('Your rights', 'Deine Rechte'),
             ('Is it required?', 'Musst du das?'), ('Children', 'Kinder'), ('Security', 'Sicherheit'),
             ('No automated decisions', 'Keine automatisierten Entscheidungen'), ('Changes to this notice', 'Änderungen'), ('Imprint', 'Impressum')]
    gl = '<dl class="ml-ol-glance">' + ''.join(f'<div><dt>{t(*a)}</dt><dd>{t(*b)}</dd></div>' for a, b in glance) + '</dl>'
    toc = '<ol class="ml-ol-toc">' + ''.join(f'<li><a href="#">{t(*h)}</a></li>' for h in heads) + '</ol>'
    body = (f'{back("Back", "Zurück")}<h1 class="ml-ol-page__title">{t("Privacy notice", "Datenschutzerklärung")}</h1>'
            f'<p class="ml-ol-muted">{t("Text version 1.0 of 10 Dec 2026", "Textversion 1.0 vom 10.12.2026")}</p>'
            f'<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col"><h2 class="ml-ol-section__title">{t("At a glance", "Auf einen Blick")}</h2>{gl}'
            f'<h2 class="ml-ol-section__title">{t("Contents", "Inhalt")}</h2>{toc}</div></div>')
    return app(page(body), active='about', chip='offline')


def privacy_settings(mode='on-offline', paused=False, hide_ip=False, cost_open=False, stored=True, deleted_msg=False, ios=False, relay='ws'):
    """The page Settings > Online privacy (ADR 0007, "Controls")."""
    top = warning_global()
    if mode == 'off':
        sw = switch_row(t('Online mode', 'Online-Modus'), t('Off. The app sends nothing for online mode.', 'Aus. Die App sendet nichts für den Online-Modus.'))
        rows = f'<div class="ml-ol-rows">{sw}</div>'
        links = f'<div class="ml-ol-links"><a href="#">{t("More details", "Mehr erfahren")}</a><a href="#">{t("Privacy notice and imprint", "Datenschutz und Impressum")}</a></div>'
        data = ''
        if stored:
            data = (f'<section class="ml-ol-section"><h2 class="ml-ol-section__title">{t("Data on this device", "Daten auf diesem Gerät")}</h2>'
                    f'<p class="ml-ol-muted">{t("Your online identity and your contacts are still saved on this device.", "Deine Online-Identität und deine Kontakte sind noch auf diesem Gerät gespeichert.")}</p>'
                    f'<div class="ml-ol-stack">{btn("Delete all online data", "Alle Online-Daten löschen", ic="i-trash")}</div></section>')
        done = msg(t('All online data on this device are deleted.', 'Alle Online-Daten auf diesem Gerät sind gelöscht.'), kind='good', ic='i-check') if deleted_msg else ''
        body = f'{back("Settings", "Einstellungen")}<h1 class="ml-ol-page__title">{t("Online privacy", "Online-Privatsphäre")}</h1>{done}<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">{top}{rows}{links}{data}</div></div>'
        return app(page(body), active='play', chip='offline')
    # online mode on
    if paused:
        sw = switch_row(t('Online mode', 'Online-Modus'),
                        t('Paused until you review a change to how online mode handles your data. Turning this switch off turns online mode off.',
                          'Pausiert, bis du eine Änderung am Umgang mit deinen Daten angesehen hast. Wenn du diesen Schalter ausschaltest, ist der Online-Modus aus.'),
                        checked=True, state_word=('Paused', 'Pausiert'), row_attrs=' data-paused')
        rows = f'<div class="ml-ol-rows">{sw}</div><div class="ml-ol-stack">{btn("Review the change", "Änderung ansehen", kind="primary")}</div>'
        body = (f'{back("Settings", "Einstellungen")}<h1 class="ml-ol-page__title">{t("Online privacy", "Online-Privatsphäre")}</h1>'
                f'<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">{top}{rows}'
                f'<div class="ml-ol-links"><a href="#">{t("More details", "Mehr erfahren")}</a><a href="#">{t("Privacy notice and imprint", "Datenschutz und Impressum")}</a></div></div></div>')
        return app(page(body), active='play', chip='offline')
    online = mode == 'on-online'
    sw = switch_row(t('Online mode', 'Online-Modus'),
                    t('On: you can go online with “Go online”. The app starts offline each time you open it. While you are online, your contacts can see it; the settings below can limit that.',
                      'An: Mit „Online gehen“ gehst du online. Die App startet jedes Mal offline, wenn du sie öffnest. Solange du online bist, sehen deine Kontakte das; die Einstellungen darunter können das einschränken.'),
                    checked=True)
    strip = conn('online' if online else 'offline')
    # the costs differ by relay mode (ADR 0007, "Controls", row "Hide my IP address from other players"; ADR 0008):
    # ws, the default since 2026-12-10 (owner decision R1), or turn, the mode the operator can switch to
    if relay == 'ws':
        cost_body = tb('<ul class="ml-ol-bullets"><li>Games can react a little slower.</li>'
                       '<li>Your encrypted moves go through the Cloudflare game server. The other player does not see your IP address, only an address of Cloudflare.</li>'
                       '<li>The server has limits for each pair of players, for data and for time. When a limit is used up, the app asks you before a game starts directly.</li></ul>',
                       '<ul class="ml-ol-bullets"><li>Spiele können etwas langsamer reagieren.</li>'
                       '<li>Deine verschlüsselten Züge gehen über den Spielserver von Cloudflare. Dein Mitspieler sieht deine IP-Adresse nicht, nur eine Adresse von Cloudflare.</li>'
                       '<li>Der Server hat Limits für jedes Spielerpaar, für Daten und für Zeit. Ist ein Limit aufgebraucht, fragt dich die App, bevor ein Spiel direkt startet.</li></ul>')
    else:
        cost_body = tb('<ul class="ml-ol-bullets"><li>Games can react a little slower.</li>'
                       '<li>The Cloudflare relay (TURN) sees the IP addresses of both players. The other player sees an address of Cloudflare.</li>'
                       '<li>The relay has a daily limit for all players together. When it is used up, the app asks you before a game starts directly.</li>'
                       '<li>Two players on the same internet connection, for example the same Wi-Fi, cannot play through it.</li></ul>',
                       '<ul class="ml-ol-bullets"><li>Spiele können etwas langsamer reagieren.</li>'
                       '<li>Die Weiterleitung von Cloudflare (TURN) sieht die IP-Adressen beider Spieler. Dein Mitspieler sieht eine Adresse von Cloudflare.</li>'
                       '<li>Die Weiterleitung hat ein Tageslimit für alle Spieler zusammen. Ist es aufgebraucht, fragt dich die App, bevor ein Spiel direkt startet.</li>'
                       '<li>Zwei Spieler an derselben Internetverbindung, zum Beispiel im selben WLAN, können nicht darüber spielen.</li></ul>')
    cost = (f'<details class="ml-ol-more ml-ol-more--plain"{" open" if cost_open else ""}><summary>{t("What this costs", "Was das kostet")}</summary><div class="ml-ol-prose">'
            + cost_body + '</div></details>')
    hide = switch_row(t('Hide your IP address in all games', 'IP-Adresse in allen Spielen verbergen'),
                      t('Games then run through a Cloudflare server. Other players do not see your IP address.', 'Spiele laufen dann über einen Server von Cloudflare. Andere Spieler sehen deine IP-Adresse nicht.'),
                      checked=hide_ip)
    hide = hide.replace('</div>', f'<div class="ml-ol-row__desc">{cost}</div></div>', 1) if True else hide
    lobby_only = switch_row(t('Show me online only in the lobby', 'Nur in der Lobby online zeigen'),
                            t('Contacts then see you online only while the lobby is open, a game runs or you add a contact.',
                              'Kontakte sehen dich dann nur online, solange die Lobby offen ist, ein Spiel läuft oder du einen Kontakt hinzufügst.'))
    contacts = ('<div class="ml-ol-rows">' + link_row(t(N0, N1)) + link_row(t('Climbing club', 'Kletterclub')) + link_row(t('Cousin', 'Cousine'))
                + link_row(t('Office', 'Büro')) + '</div>')
    storage = ''
    if ios:
        storage = (f'<section class="ml-ol-section"><h2 class="ml-ol-section__title">{t("Storage on this device", "Speicher auf diesem Gerät")}</h2>'
                   + msg(t('Safari can delete your contacts. Add the app to your Home Screen.', 'Safari kann deine Kontakte löschen. Füge die App zum Home-Bildschirm hinzu.')
                         + f'<p>{t("To install the app, tap Share, then “Add to Home Screen”.", "So installierst du die App: Tippe auf „Teilen“ und dann auf „Zum Home-Bildschirm“.")}</p>', ic='i-phone', role='note')
                   + '</section>')
    data = (f'<section class="ml-ol-section"><h2 class="ml-ol-section__title">{t("Data on this device", "Daten auf diesem Gerät")}</h2>'
            f'<div class="ml-ol-stack">{btn("Reset online identity", "Online-Identität zurücksetzen", ic="i-key")}{btn("Delete all online data", "Alle Online-Daten löschen", ic="i-trash")}</div>'
            f'<p class="ml-ol-muted">{t("Reset: a new identity, your contacts are deleted. Delete: everything of online mode on this device, online mode turns off.", "Zurücksetzen: eine neue Identität, deine Kontakte werden gelöscht. Löschen: alles vom Online-Modus auf diesem Gerät, der Online-Modus geht aus.")}</p></section>')
    links = (f'<div class="ml-ol-links"><a href="#">{t("More details", "Mehr erfahren")}</a><a href="#">{t("Privacy notice and imprint", "Datenschutz und Impressum")}</a></div>'
             f'<p class="ml-ol-fine">{t("Text version 1.0 of 10 Dec 2026", "Textversion 1.0 vom 10.12.2026")}</p>')
    left = (f'{top}<div class="ml-ol-rows">{sw}</div>{strip}<section class="ml-ol-section"><h2 class="ml-ol-section__title">{t("Who sees what", "Wer was sieht")}</h2>'
            f'<div class="ml-ol-rows">{hide}{lobby_only}</div></section>')
    right = (f'<section class="ml-ol-section"><h2 class="ml-ol-section__title">{t("Contacts", "Kontakte")}</h2>{contacts}</section>{storage}{data}{links}')
    body = (f'{back("Settings", "Einstellungen")}<h1 class="ml-ol-page__title">{t("Online privacy", "Online-Privatsphäre")}</h1>'
            f'<div class="ml-ol-cols"><div class="ml-ol-col">{left}</div><div class="ml-ol-col">{right}</div></div>')
    return app(page(body), active='play', chip='online' if online else 'offline')


def flow2():
    change_line = t('Encrypted pairing data now stay on the server for up to 72 hours instead of 49 hours.',
                    'Verschlüsselte Daten zum Hinzufügen bleiben jetzt bis zu 72 statt 49 Stunden auf dem Server.')
    wchange = dialog(t('Online mode has changed', 'Der Online-Modus hat sich geändert'),
                     f'<p>{t("Online mode now handles your data differently:", "Der Online-Modus geht jetzt anders mit deinen Daten um:")}</p>'
                     f'<ul class="ml-ol-bullets"><li>{change_line}</li></ul>'
                     f'<p>{t("Online mode is paused until you decide.", "Bis du entscheidest, ist der Online-Modus pausiert.")}</p>'
                     f'<div class="ml-ol-links"><a href="#">{t("Full privacy notice", "Vollständige Datenschutzerklärung")}</a></div>',
                     pair(btn('Keep online mode on', 'Online-Modus anlassen'), btn('Turn it off', 'Ausschalten')))
    woff = dialog(t('Online mode is off.', 'Der Online-Modus ist aus.'),
                  f'<p>{t("The app has closed all online connections. Your online identity and your contacts are still saved on this device, so you can turn online mode on again later.", "Die App hat alle Online-Verbindungen beendet. Deine Online-Identität und deine Kontakte bleiben auf diesem Gerät gespeichert. So kannst du den Online-Modus später wieder einschalten.")}</p>',
                  pair(btn('Keep for later', 'Für später behalten'), btn('Delete now', 'Jetzt löschen', ic='i-trash')))
    wdel = dialog(t('Delete all online data?', 'Alle Online-Daten löschen?'),
                  f'<p>{t("This deletes your online identity, your contacts, your open invites, your online games and your online settings on this device. You cannot undo this. To play again, you have to add each contact again. Ask your contacts to delete you from their list.", "Das löscht auf diesem Gerät deine Online-Identität, deine Kontakte, deine offenen Einladungen, deine Online-Spiele und deine Online-Einstellungen. Das lässt sich nicht rückgängig machen. Um wieder zu spielen, musst du jeden Kontakt neu hinzufügen. Bitte deine Kontakte, dich aus ihrer Liste zu löschen.")}</p>',
                  pair(btn('Delete', 'Löschen', ic='i-trash'), btn('Cancel', 'Abbrechen', attrs='data-autofocus')))
    states = [
        S('2.1', 'iPhone, Safari tab: storage warning before layer 1', 'ADR 0007 row S2; W-IOS; delegated decision 6d',
          ios_dialog(False),
          'Only in a Safari tab on iOS or iPadOS, at most once per app start, before layer 1. Closing it any other way counts as "Not now". Nothing is stored about it (R17).'),
        S('2.2', 'iPhone: "Show me how" opened', 'ADR 0007 row S2; W-IOS; existing key pwa.install.ios',
          ios_dialog(True),
          'The instruction appears below the text; the dialog stays open, so the user can install and leave, or continue.'),
        S('2.3', 'Layer 1: the consent screen', 'ADR 0007 rows S1, R1, R4, R5, R7, R16; W-CONSENT; W-AGE; W-GLOBAL; design rules 1, 3 and 4',
          dialog(t('Play online with your contacts', 'Online mit deinen Kontakten spielen'), consent_text(False), cls='ml-ol-dialog--consent'),
          'Two buttons of the same component and variant, side by side, neither pre-selected and neither the default (Enter does nothing until one has focus). '
          'They stick to the bottom edge while the text scrolls. The warning box is the net-engine warning style with the alert icon and a heading, no colour of its own. '
          'Product: a bottom sheet on phones, a dialog from 40rem; native &lt;dialog&gt; opened with showModal(). 2.4 shows the whole text.'),
        S('2.4', 'Layer 1, the whole text', 'ADR 0007 W-CONSENT, W-GLOBAL, W-AGE; R1 (operator and contact in the small print)',
          dialog(t('Play online with your contacts', 'Online mit deinen Kontakten spielen'), consent_text(False), cls='ml-ol-dialog--consent mock-full'),
          'The same sheet without the height limit of the screen, so that the warning, the age line, the links and the small print with the text version show at once.'),
        S('2.5', 'Layer 2: "More details" opened', 'ADR 0007 layer 2; W-DETAILS',
          dialog(t('Play online with your contacts', 'Online mit deinen Kontakten spielen'), consent_text(True), cls='ml-ol-dialog--consent mock-full'),
          'Each heading of W-DETAILS is a native &lt;details&gt; section inside layer 1; several may be open at once (no exclusive accordion). The first two are open here.'),
        S('2.6', 'Layer 3: the privacy notice page', 'ADR 0007 row S12; "Outline of the privacy notice page"',
          privacy_page(),
          'A page of its own, reachable also without the online mode (footer, About page). The design shows the five-row summary and the 15 further headings; phase P8 writes the full text.'),
        S('2.7', 'After a material change: W-CHANGE', 'ADR 0007 row S4; W-CHANGE; "Consent record and versioning"',
          wchange,
          'Shown instead of layer 1 when the user opens an online feature after the consent version rose. The changed line is an invented example. Both buttons weigh the same (design rule 3).'),
        S('2.8', 'Withdrawal: switch turned off, W-OFF', 'ADR 0007 rows S11, R5; W-OFF; "What the app never does", item 7',
          woff,
          'The switch acts at once, before this sheet appears: connections are closed and the withdrawal is recorded. Closing the sheet without a choice counts as "Keep for later".'),
        S('2.9', 'Delete all online data: confirmation', 'ADR 0007 "Controls", row "Delete all online data"; W-OFF',
          wdel,
          'Product: the focus starts on Cancel (modern-web-guidance "dialog": autofocus on the safe action of a destructive confirmation). The gallery marks it with data-autofocus only, so that no frame shows a focus ring.'),
        S('2.10', 'Online privacy after "Keep for later": online mode off, data kept', 'ADR 0007 "Controls", paragraph after the table; R17',
          privacy_settings('off', stored=True),
          'While the online mode is off the page shows only W-GLOBAL, the switch, the two links and, because data are stored, "Delete all online data".'),
        S('2.11', 'Online privacy after "Delete now"', 'ADR 0007 "Controls", row "Delete all online data"; contacts spec, "Opt-in, withdrawal, delete and reset"',
          privacy_settings('off', stored=False, deleted_msg=True),
          'Nothing is stored any more, so "Delete all online data" is gone. Turning the switch on shows layer 1 again (row S1).'),
    ]
    return dict(slug='02-consent', title='2. Consent in three layers, withdrawal and delete',
                intro='The consent screen appears only after a user action. It asks one question with two equal answers. Details are one tap away, the full notice has its own page (ADR 0007).',
                states=states)


# ================================================================== flow 3: waiting step

def flow3():
    states = [
        S('3.1', 'Go online: the waiting step, 2 of 3 seconds left', 'ADR 0007 rows S13, S17; W-WAIT; owner decision D10; P3 spec, "Connect delay"; P4 spec, state delayed',
          lobby('wait', n=2, total=3),
          'The waiting step is part of every connect, also of a reconnect, so it never reads as a fault. The ring around the seconds fills as the time passes; '
          'the text counts down. The bar repeats the ring for a quick glance and is hidden from screen readers. The strip is a region named by its title, not a live region: '
          'the page\'s one polite announcer says "Connecting. Please wait 3 seconds." once, at the state change, and the running number is read only when the user reaches it. '
          'While the tab waits, no contact shows a presence and none offers "Challenge" (P4 spec, "Presence"; game spec, rule 1). "Go offline" cancels.'),
        S('3.2', 'Busy: the server asks for a longer wait', 'ADR 0007 row S17; W-WAIT; owner decision D10 ("the delay rises under load"); P3 spec, "Connect delay" (3 s up to 60 s)',
          lobby('wait-busy', n=42, total=48),
          'Same text with the larger number. The ring is drawn in dashes in this form, so "longer than usual" is a shape, not a colour. Nothing billed goes out before the wait ends, '
          'so presence stays unknown until then.'),
        S('3.3', 'Online after the wait', 'ADR 0007 row S13; P4 spec, state online',
          lobby('online'),
          'The lantern is lit (filled light and rays) and the header chip turns solid. "Go offline" sits in the same place as "Go online" before.'),
        S('3.4', 'Connection dropped: the app waits before the next attempt', 'ADR 0007 rows S14, S18; W-ENDED line "waiting"; P4 spec, "Close codes and reconnect", "Presence"',
          lobby('lost', n=8),
          '"Reconnect" is always there while the tab is online but not connected (D11). A tap shortens the running wait to 1 second. "Go offline" stands next to it in every activated state '
          '(ADR 0007, rows S14 and "Go online, Go offline"), so the user can stop the attempts. The thick left edge marks every state that may need the user. '
          'The list no longer claims presence that the app cannot know.'),
        S('3.5', 'Waiting step on the game screen (reconnect during a game)', 'ADR 0007 row S17; W-WAIT (short form)',
          game_screen_wait(),
          'On the game screen the strip has its one-row form above the board, with the same height in every state. The full W-WAIT sentence is in the strip of the lobby; here the first two sentences suffice.'),
    ]
    return dict(slug='03-connect', title='3. Going online: the waiting step',
                intro='Every connect waits for the connect delay that the server names, 3 seconds and up to 60 seconds under load. The waiting step with the remaining time is a fixed part of going online (owner decision D10).',
                states=states)


def game_screen_wait():
    from flows_b import game_screen
    return game_screen(game_conn('game-wait', n=3, total=3), chip='connecting')


# ================================================================== flow 4: contacts

def contact_page(global_hide=False, hidden=False, rename=False):
    name = t(N0, N1)
    if rename:
        head = (f'<div class="ml-ol-inline">{field(t("Name", "Name"), t("Only you see this name.", "Nur du siehst diesen Namen."), value=N0)}</div>'
                f'<div class="ml-ol-pair">{btn("Save", "Speichern", kind="primary")}{btn("Cancel", "Abbrechen")}</div>')
    else:
        head = (f'<div class="ml-sheet__head"><h1 class="ml-ol-page__title">{name}</h1>{btn("Rename contact", "Kontakt umbenennen", kind="quiet", ic="i-edit")}</div>'
                f'{presence("hidden" if hidden else "online")}<p class="ml-ol-muted">{t("Added on 3 Dec 2026", "Hinzugefügt am 03.12.2026")}</p>')
    if global_hide:
        ip = switch_row(t('Hide your IP address in games with this contact', 'IP-Adresse in Spielen mit diesem Kontakt verbergen'),
                        t('On for all games. You can change that in Online privacy.', 'Für alle Spiele an. Ändern kannst du das unter Online-Privatsphäre.'), checked=True, disabled=True)
    else:
        ip = switch_row(t('Hide your IP address in games with this contact', 'IP-Adresse in Spielen mit diesem Kontakt verbergen'),
                        t(f'Games with {N0} then run through a Cloudflare server. They can be a little slower.', f'Spiele mit {N1} laufen dann über einen Server von Cloudflare. Sie können etwas langsamer sein.'))
    hide = switch_row(t('Hide from this contact', 'Vor diesem Kontakt verbergen'),
                      t('Neither of you sees the other online, and you cannot play each other', 'Ihr seht einander nicht online und könnt nicht miteinander spielen'), checked=hidden)
    acts = '' if hidden else f'<div class="ml-ol-stack">{btn("Challenge", "Herausfordern", kind="primary", ic="i-play")}</div>'
    body = (f'{back("Online", "Online")}{head}{acts}<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col"><div class="ml-ol-rows">{ip}{hide}</div>'
            f'<div class="ml-ol-stack">{btn("Delete this contact", "Diesen Kontakt löschen", ic="i-trash")}</div></div></div>')
    return app(page(body), chip='online')


def delete_contact(games=3, live=False):
    """W-DELETE-CONTACT of ADR 0007 (row S20, owner decision R6). With saved games: two choices of the same size and
    style, "Keep the games" first and focused, then Cancel. Without saved games: only the first two sentences and Delete, Cancel."""
    first = t(f"This deletes {P0} keys and the name on this device. To play again, you have to add {N0} again.",
              f"Das löscht die Schlüssel von {N1} und den Namen auf diesem Gerät. Um wieder zu spielen, musst du {N1} neu hinzufügen.")
    body = f'<p>{first}</p>'
    if live:
        # not in ADR 0007: the game spec, "Storage", item "Deleting a contact", ends a live game with this contact first
        body += msg(t(f'Your running game with {N0} ends first. {N0} sees that you left.', f'Dein laufendes Spiel mit {N1} endet zuerst. {N1} sieht, dass du gegangen bist.'), ic='i-door', role='note')
    if games:
        body += (f'<p>{t(f"You have {games} saved games with {N0}. Keep them? Kept games show the name {N0} but are no longer linked to a contact.", f"Du hast {games} gespeicherte Spiele mit {N1}. Behalten? Behaltene Spiele zeigen den Namen {N1}, sind aber mit keinem Kontakt mehr verbunden.")}</p>')
        foot = (pair(btn('Keep the games', 'Spiele behalten', attrs='data-autofocus'), btn('Delete the games too', 'Spiele auch löschen'))
                + stack(btn('Cancel', 'Abbrechen', kind='quiet')))
    else:
        foot = pair(btn('Delete', 'Löschen', ic='i-trash'), btn('Cancel', 'Abbrechen', attrs='data-autofocus'))
    return dialog(t(f'Delete {N0}?', f'{N1} löschen?'), body, foot)


def flow4():
    delete = delete_contact()
    states = [
        S('4.1', 'Lobby, online, with contacts', 'ADR 0007 "Controls"; P4 spec, PresenceState (offline, probing, online, unavailable, hidden); ADR 0006 D13 (presence only for confirmed contacts)',
          lobby('online', pending=True),
          'Presence is a glyph and a word: filled disc online, ring offline, dashed ring while the app checks, ring with a bar for a contact it cannot reach (the server slot is full), an eye with a slash for "hidden". '
          'Only contacts that passed the code comparison are listed; open pairings stand apart under "Adding contacts". Only online contacts offer "Challenge". There is no search and no directory.'),
        S('4.2', 'Lobby, "Show me online only in the lobby" on', 'ADR 0007 "Controls", row "Show me online only in the lobby"',
          lobby('online-lobby', lobby_only=True),
          'The strip says the consequence in its own words. Leaving the lobby closes the connection when no game runs and no pairing screen is open.'),
        S('4.3', 'Lobby, online, no contacts yet', 'contacts spec, "Invites"; ADR 0006 D15',
          lobby('online', empty=True),
          'The empty screen invites to act. "Invite a contact" is the primary action of the page.'),
        S('4.4', 'Contact page', 'ADR 0007 "Controls", rows "Hide my IP address for this contact", "Hide my presence from this contact", "Delete contact", "Rename contact"; labels table',
          contact_page(),
          'The labels are those of the ADR table "Labels of the controls". No "verified" badge: every contact has passed the code comparison (owner decision 4).'),
        S('4.5', 'Contact page while "Hide your IP address in all games" is on', 'ADR 0007 "Controls", paragraph after the table (the global setting wins)',
          contact_page(global_hide=True),
          'The per-contact switch shows as on and cannot be turned off; the stored per-contact choice stays unchanged underneath.'),
        S('4.6', 'Contact page, hidden from this contact', 'ADR 0007 "Controls", row "Hide my presence from this contact"',
          contact_page(hidden=True),
          'Hiding works both ways and also stops games, so "Challenge" disappears from this page and from the lobby row.'),
        S('4.7', 'Rename contact', 'ADR 0007 "Controls", row "Rename contact"',
          contact_page(rename=True),
          'Inline on the contact page. The name stays on this device; the other side never learns it.'),
        S('4.8', 'Delete contact: keep or delete the saved games', 'ADR 0007 "Controls", row "Delete contact"; row S20; W-DELETE-CONTACT; game spec, "Storage", item "Deleting a contact (owner decision R6)"',
          delete,
          'The question comes every time (R6). The two answers stand side by side with the same size and style; neither is primary. "Keep the games" comes first and has the focus, '
          'so Enter keeps them. Both answers delete the contact; "Cancel" keeps everything. Kept games stay in the list of finished games under the name, without a link to a contact (flow 12, 12.1).'),
        S('4.10', 'Delete contact without saved games', 'ADR 0007 W-DELETE-CONTACT, last paragraph ("only the first two sentences and [Delete] [Cancel]")',
          delete_contact(games=0),
          'Product: focus starts on Cancel.'),
        S('4.11', 'Delete contact during a game with this contact', 'game spec, "Storage", item "Deleting a contact" (P6 first calls leave()); ADR 0007 "Controls", row "Delete contact" ("a game that runs with this contact ends first")',
          delete_contact(live=True),
          'The note between the two paragraphs is new in this design: ADR 0007 names the consequence but has no sentence for it in W-DELETE-CONTACT.'),
        S('4.9', 'Lobby in a Safari tab on iPhone: the storage hint', 'ADR 0007 row S2b; W-IOS one-line hint',
          lobby('online', ios=True),
          'After consent the full W-IOS never blocks again; this one line takes its place at the top of the lobby side.'),
    ]
    return dict(slug='04-contacts', title='4. Contacts and presence',
                intro='The lobby lists only confirmed contacts. Presence works both ways and only between contacts; there is no directory and no search (ADR 0006, ADR 0007).',
                states=states)


# ================================================================== flow 5: invite

def invite_name():
    body = (field(t('Name for this contact', 'Name für diesen Kontakt'), t('Only you see this name. It stays on this device.', 'Nur du siehst diesen Namen. Er bleibt auf diesem Gerät.'), value=N0)
            + f'<p>{t("Next, the app shows a QR code and a link. The person scans the code or opens the link. Then you both compare two short codes.", "Danach zeigt die App einen QR-Code und einen Link. Die Person scannt den Code oder öffnet den Link. Dann vergleicht ihr zwei kurze Codes.")}</p>')
    return app(page(f'{back("Online", "Online")}<h1 class="ml-ol-page__title">{t("Invite a contact", "Kontakt einladen")}</h1>{conn("online", compact=True)}'
                    f'<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">{body}<div class="ml-ol-stack">{btn("Create invite", "Einladung erstellen", kind="primary", ic="i-qr")}</div></div></div>'), chip='online')


def invite_preparing(slow=False):
    m = msg(f'<span class="ml-ol-who"><span class="ml-spinner" aria-hidden="true"></span>{t("Preparing the invite …", "Einladung wird vorbereitet …")}</span>', role='status', ic='i-wait')
    if slow:
        m += msg(t('The server is busy. The app keeps trying to create the invite.', 'Der Server ist ausgelastet. Die App versucht weiter, die Einladung zu erstellen.'), role='status')
    return app(page(f'{back("Online", "Online")}<h1 class="ml-ol-page__title">{t(f"Invite for {N0}", f"Einladung für {N1}")}</h1>{conn("online", compact=True)}'
                    f'<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">{m}{btn("Cancel invite", "Einladung zurückziehen")}</div></div>'), chip='online')


LINK = f'https://{ORIGIN}/join/#i=v1.q9Zt3Lw0yH2aV8kP1mR6xE4cB7nJ5sD0fG3hK8lQ2wT9uY6iO1pA4zX7vC5bN3mL8kJ2hG6fD9sA1qW4eR'


def invite_open(copied=False, unsupported=False, strip='online'):
    qr = (f'<div class="ml-ol-qr">{qr_svg("QR code of the invite for " + N0, "QR-Code der Einladung für " + N1)}'
          f'<p class="ml-ol-qr__note">{t(f"Let {N0} scan this code with the phone camera.", f"Lass {N1} diesen Code mit der Handykamera scannen.")}</p></div>')
    if unsupported:
        copy = (f'<p class="ml-ol-small">{t("This browser cannot copy or share. Select the link and copy it:", "Dieser Browser kann nicht kopieren oder teilen. Markiere den Link und kopiere ihn:")}</p>'
                f'<p class="ml-ol-linkbox">{LINK}</p>')
    else:
        tip = f'{icon("i-check")}{t("Link copied", "Link kopiert")}' if copied else ''
        copy = (f'<div class="ml-ol-copy">{btn("Copy link", "Link kopieren", ic="i-check" if copied else "i-copy")}{btn("Share", "Teilen", ic="i-share")}'
                f'<p class="ml-ol-copy__tip" role="status">{tip}</p></div>')
    sharetext = (f'<div class="ml-ol-section"><p class="ml-ol-muted">{t("Sent with the link:", "Wird mit dem Link gesendet:")}</p>'
                 f'<p class="ml-ol-small">{t(f"This invite opens the game at {ORIGIN}. If you already have the app, paste the link into it.", f"Diese Einladung öffnet das Spiel auf {ORIGIN}. Wenn du die App schon hast, füge den Link dort ein.")}</p></div>')
    left = (f'<p>{t(f"Best: show this code to {N0} in person.", f"Am besten: Zeig {N1} diesen Code persönlich.")}</p>{qr}')
    waits = ''
    if strip != 'online':
        waits = msg(t(f'The invite stays valid until tomorrow, 14:30, and {N0} can still open it. This screen goes on with the code comparison once you reconnect.',
                      f'Die Einladung bleibt bis morgen, 14:30 gültig, und {N1} kann sie weiter öffnen. Sobald du neu verbunden bist, geht es hier mit dem Codevergleich weiter.'), ic='i-wait', role='note')
    right = (f'<h2 class="ml-ol-section__title">{t("Or send the link", "Oder schick den Link")}</h2>'
             f'<p class="ml-ol-small">{t("Anyone who sees your link can try to use it for 24 hours. Send it in an app with end-to-end encryption.", "Wer deinen Link sieht, kann ihn 24 Stunden lang ausprobieren. Schick ihn über eine App mit Ende-zu-Ende-Verschlüsselung.")}</p>'
             f'{copy}{sharetext}'
             f'<p class="ml-ol-muted">{t("Valid until tomorrow, 14:30. When the invite is opened, this screen goes on with the code comparison. Open invites also wait in the lobby.", "Gültig bis morgen, 14:30. Wenn die Einladung geöffnet wird, geht es hier mit dem Codevergleich weiter. Offene Einladungen warten auch in der Lobby.")}</p>'
             f'{btn("Cancel invite", "Einladung zurückziehen")}')
    body = (f'{back("Online", "Online")}<h1 class="ml-ol-page__title">{t(f"Invite for {N0}", f"Einladung für {N1}")}</h1>{conn(strip, compact=True)}{waits}'
            f'<div class="ml-ol-cols"><div class="ml-ol-col">{left}</div><div class="ml-ol-col">{right}</div></div>')
    return app(page(body), chip='online')


def paste_screen():
    f = field(t('Invite link', 'Einladungslink'), None, value='https://game.example/join/#i=v1.q9Zt3', invalid=True,
              after=f'<p class="ml-ol-field__hint" role="alert">{icon("i-alert")} {t("This is not a complete invite link. Copy the whole link and paste it again.", "Das ist kein vollständiger Einladungslink. Kopiere den ganzen Link und füge ihn noch einmal ein.")}</p>')
    body = (f'<p>{t("Someone sent you an invite link? Paste it here. This is the way in when you use the app from the Home Screen.", "Hat dir jemand einen Einladungslink geschickt? Füge ihn hier ein. So geht es, wenn du die App vom Home-Bildschirm aus nutzt.")}</p>{f}')
    return dialog(t('Paste an invite link', 'Einladungslink einfügen'), body, pair(btn('Open invite', 'Einladung öffnen', kind='primary'), btn('Cancel', 'Abbrechen')))


def join_page(state='new'):
    """The join page (web/join/index.html): a page of its own, header without navigation."""
    origin_check = msg(t(f'This page must come from <span class="ml-ol-origin">{ORIGIN}</span>. Check the address at the top of your browser.',
                         f'Diese Seite muss von <span class="ml-ol-origin">{ORIGIN}</span> kommen. Prüfe die Adresse oben in deinem Browser.'), ic='i-shield', role='note')
    title = f'<h1 class="ml-ol-page__title">{t("You are invited to play online", "Du bist zum Online-Spielen eingeladen")}</h1>'
    lead = f'<p>{t("Someone sent you an invite to play Marble Lantern with them. To accept, you add each other as contacts and compare two short codes, for example on a phone call.", "Jemand hat dich eingeladen, gemeinsam Marble Lantern zu spielen. Um anzunehmen, fügt ihr euch als Kontakte hinzu und vergleicht zwei kurze Codes, zum Beispiel am Telefon.")}</p>'
    name = field(t('Name for the person who invited you', 'Name für die Person, die dich eingeladen hat'), t('Only you see this name.', 'Nur du siehst diesen Namen.'), value='')
    if state == 'new':
        body = f'{title}{lead}{origin_check}{name}<div class="ml-ol-stack">{btn("Continue", "Weiter", kind="primary")}</div><p class="ml-ol-muted">{t("Next, the app shows what online mode sends where, and asks whether to turn it on.", "Danach zeigt die App, was der Online-Modus wohin sendet, und fragt, ob du ihn einschaltest.")}</p>'
        chip = 'offline'
    elif state == 'consented':
        body = (f'{title}{lead}{origin_check}{field(t("Name for the person who invited you", "Name für die Person, die dich eingeladen hat"), t("Only you see this name.", "Nur du siehst diesen Namen."), value=N0)}'
                f'{conn("offline")}<p class="ml-ol-muted">{t("Online mode is on, but this page starts offline like every page. “Go online” opens the invite.", "Der Online-Modus ist an, aber diese Seite startet wie jede Seite offline. „Online gehen“ öffnet die Einladung.")}</p>')
        chip = 'offline'
    elif state == 'reading':
        body = (f'{title}{conn("online")}' + msg(f'<span class="ml-ol-who"><span class="ml-spinner" aria-hidden="true"></span>{t("Opening the invite …", "Einladung wird geöffnet …")}</span>', ic='i-wait'))
        chip = 'online'
    elif state == 'invalid':
        body = (f'<h1 class="ml-ol-page__title">{t("Invite not valid", "Einladung ungültig")}</h1>'
                + msg(t('This invite is invalid or has expired. Ask for a new invite.', 'Diese Einladung ist ungültig oder abgelaufen. Bitte um eine neue Einladung.'), kind='bad', ic='i-alert', role='alert')
                + f'<div class="ml-ol-stack">{btn("Open the game", "Zum Spiel", kind="primary")}</div>')
        chip = 'offline'
    elif state == 'used':
        body = (f'<h1 class="ml-ol-page__title">{t("Invite already used", "Einladung schon benutzt")}</h1>'
                + msg(t('This invite was already used. Ask for a new invite.', 'Diese Einladung wurde schon benutzt. Bitte um eine neue Einladung.'), kind='bad', ic='i-alert', role='alert')
                + f'<div class="ml-ol-stack">{btn("Open the game", "Zum Spiel", kind="primary")}</div>')
        chip = 'online'
    return app(page(f'<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">{body}</div></div>'), chip=chip, nav=False)


def flow5():
    states = [
        S('5.1', 'Invite a contact: the name', 'contacts spec, "Pairing API for P6" (createInvite(name)); ADR 0006 step 1',
          invite_name(),
          'The name is the pairing name of ADR 0006. It never leaves the device.'),
        S('5.2', 'Preparing: the server has not accepted the offer yet', 'contacts spec, state Preparing; ADR 0006 step 1 (link and QR only after the server accepted the offer)',
          invite_preparing(),
          'The QR code and the link appear only after the server has stored the offer.'),
        S('5.3', 'Invite open: QR code, link, copy and share', 'contacts spec, "Invite link and share text", "Sharing and copying", "QR code"; ADR 0006 "Invite link"; W-DETAILS (24 hours)',
          invite_open(),
          'The compact strip under the title shows the connection that this screen needs for the mailbox. The QR code comes first: shown in person, it keeps the invite secret off every network. The QR code here is a drawn placeholder of the size of a version-8 code; contacts/qr.ts draws the real one. '
          'Copy and Share act only on a tap. The share text names the web address, as ADR 0006 asks.'),
        S('5.4', 'Link copied', 'contacts spec, copyInvite(); modern-web-guidance "copy-button"',
          invite_open(copied=True),
          'The icon turns into a check and the line below says "Link copied"; that line is the live region. It clears after 2 seconds.'),
        S('5.5', 'Copy and share not supported', 'contacts spec, "Sharing and copying" (show the link as selectable text)',
          invite_open(unsupported=True), ''),
        S('5.6', 'Paste an invite link (installed app), with an error', 'contacts spec, "Paste field"; ADR 0006 (the installed iOS app needs a paste field)',
          paste_screen(),
          'The field reads only the part from #i=. The app never reads the clipboard itself; only the user pastes.'),
        S('5.7', 'Join page: first visit, no consent yet', 'contacts spec, "Join page"; ADR 0006 C4, "The invite page"; ADR 0007 row S1',
          join_page('new'),
          'A page of its own without the app navigation. The address check (C4) shows only in a browser tab, not in the installed app. "Continue" opens layer 1 (flow 2); its tap also goes online. Since 2026-12-27 every state of the page has a footer with the link "Privacy notice and imprint"; it is not drawn.'),
        S('5.8', 'Join page: consent given, page offline', 'P4 spec, "Activation per page load and per tab", rule 6; owner decision D8',
          join_page('consented'),
          'The join page starts offline like every page load. "Go online" in the strip is the click that opens the invite.'),
        S('5.9', 'Join page: opening the invite', 'contacts spec, state ReadingOffer',
          join_page('reading'), ''),
        S('5.10', 'Join page: invalid or expired invite', 'ADR 0006 "Errors" ("invalid or expired invite"); contacts spec, Transitions',
          join_page('invalid'), ''),
        S('5.11', 'Join page: invite already used', 'ADR 0006 "Errors" ("invite already used")',
          join_page('used'),
          'No message claims that someone else answered; the app cannot know who did.'),
        S('5.12', 'Invite open: the server ended the connection', 'ADR 0007 rows S14, S18, W-ENDED "traffic", row "Show me online only in the lobby" (a pairing screen holds the connection); owner decision D11; P4 spec, close 4003',
          invite_open(strip='traffic'),
          'Every screen that holds the connection carries the compact strip under its title: invite, join page, code comparison and the challenge dialogs. '
          'Here the mailbox reads stop, so the strip shows the W-ENDED line with "Reconnect" and "Go offline", and one line says what still works.'),
    ]
    return dict(slug='05-invite', title='5. Invite and join page',
                intro='A contact starts with an invite: a QR code shown in person, or a link. The person who opens the link lands on the join page (contacts spec, ADR 0006).',
                states=states)
