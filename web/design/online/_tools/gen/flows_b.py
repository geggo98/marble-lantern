"""Flows 6 to 10: pairing, challenge, game screen, settings, errors."""
from core import *  # noqa: F401,F403

N0, N1 = NAME
P0, P1 = NAME_POSS


def S(id, name, source, html, note=''):
    return dict(id=id, name=name, source=source, html=html, note=note)


# ================================================================== flow 6: pairing (SAS comparison)

def tries(left, tid=''):
    dots = ''.join(f'<i{" data-left" if i < left else ""}></i>' for i in range(3))
    word = t(f'{left} tries left', f'Noch {left} Versuche') if left != 1 else t('1 try left', 'Noch 1 Versuch')
    i = f' id="{tid}"' if tid else ''
    return f'<span class="ml-ol-tries"{i}><span class="ml-ol-tries__dots" aria-hidden="true">{dots}</span>{word}</span>'


def sas_screen(role='A', entry='', feedback='', left=3, why_open=False, accepts=True, show_field=True, code='482 913', strip='online'):
    """The code comparison of ADR 0006, "What the SAS screen says" (texts C1 to C5)."""
    d1, d2 = code.split(' ')
    own = (f'<div class="ml-ol-code"><p class="ml-ol-code__label">{t(f"Your code: read it to {N0} digit by digit.", f"Dein Code: Lies ihn {N1} Ziffer für Ziffer vor.")}</p>'
           f'<p class="ml-ol-code__digits"><span aria-hidden="true">{d1}</span> <span aria-hidden="true">{d2}</span><span class="ml-visually-hidden">{" ".join(code.replace(" ", ""))}</span></p></div>')
    fid = uid('sas')
    c2 = msg(t('Do this in person, on a voice or video call, or in a chat in another app than the one that carried the invite. Never in that same chat.',
               'Macht das persönlich, in einem Telefon- oder Videoanruf oder in einem Chat in einer anderen App als der, über die die Einladung kam. Nie in genau diesem Chat.'), ic='i-phone', role='note', mid=fid + 'c2')
    if role == 'A':
        c3 = msg(t(f'Ask {N0} to read out the web address at the top of their browser, letter by letter. It must be <span class="ml-ol-origin">{ORIGIN}</span>. If it is different, cancel. '
                   f'If {N0} opened the invite in the installed app, there is no address to read.',
                   f'Bitte {N1}, die Webadresse oben im Browser Buchstabe für Buchstabe vorzulesen. Sie muss <span class="ml-ol-origin">{ORIGIN}</span> lauten. Wenn sie anders lautet, brich ab. '
                   f'Hat {N1} die Einladung in der installierten App geöffnet, gibt es keine Adresse zum Vorlesen.'), ic='i-shield', role='note')
    else:
        c3 = msg(t(f'This page must come from <span class="ml-ol-origin">{ORIGIN}</span>. Check the address at the top of your browser.',
                   f'Diese Seite muss von <span class="ml-ol-origin">{ORIGIN}</span> kommen. Prüfe die Adresse oben in deinem Browser.'), ic='i-shield', role='note')
    why = (f'<details class="ml-ol-more ml-ol-more--plain"{" open" if why_open else ""}><summary>{t("Why compare codes?", "Warum Codes vergleichen?")}</summary><div class="ml-ol-prose">'
           f'<p>{t("Each device checks a code that came from the other person, not through the internet. If someone changed the invite on its way, the codes do not match.", "Jedes Gerät prüft einen Code, der von der anderen Person kommt, nicht über das Internet. Hat jemand die Einladung unterwegs verändert, passen die Codes nicht.")}</p>'
           f'<p>{t("The codes are not secret. Anyone may hear them.", "Die Codes sind nicht geheim. Jeder darf sie hören.")}</p></div></details>')
    fieldh = ''
    if feedback:
        # the feedback message gets an id, so the field can point to it
        feedback = feedback.replace('<div class="ml-ol-msg', f'<div id="{fid}f" class="ml-ol-msg', 1)
    if show_field:
        val = f' value="{entry}"' if entry else ''
        inv = ' aria-invalid="true"' if feedback and 'bad' in feedback[:90] else ''
        dis = '' if accepts else ' disabled'
        described = f'{fid}c2 {fid}t' + (f' {fid}f' if feedback else '')
        fieldh = (f'<div class="ml-ol-field"><label class="ml-ol-field__label" for="{fid}">{t(f"Code on {P0} device:", f"Code auf {P1} Gerät:")}</label>'
                  f'<div class="ml-ol-inline"><input class="ml-ol-input ml-ol-entry" type="text" inputmode="numeric" autocomplete="off" id="{fid}"{val}{inv}{dis} aria-describedby="{described}">'
                  f'{btn("Check", "Prüfen", kind="primary")}</div><p class="ml-ol-field__hint">{tries(left, fid + "t")}</p></div>')
    deadline = f'<p class="ml-ol-muted">{t("Compare the codes before Friday, 09:10.", "Vergleicht die Codes bis Freitag, 09:10.")}</p>'
    # reading order (ADR 0006, C2 and C3 "MUST be visible without a tap"): who, own code, channel (C2),
    # address (C3 or C4), then the field. On a phone C2 and C3 stand above the field, so the keyboard cannot cover them.
    left_col = f'<p class="ml-ol-who">{t(f"Compare codes with {N0}.", f"Vergleiche die Codes mit {N1}.")}</p>{own}{c2}{c3}{fieldh}{feedback}'
    right_col = f'{why}{deadline}{btn("Cancel adding", "Hinzufügen abbrechen")}'
    body = (f'<h1 class="ml-ol-page__title">{t(f"Add {N0}", f"{N1} hinzufügen")}</h1>{conn(strip, compact=True)}'
            f'<div class="ml-ol-cols"><div class="ml-ol-col ml-ol-sas">{left_col}</div><div class="ml-ol-col">{right_col}</div></div>')
    return app(page(body), chip='online', nav=(role == 'A'))


def fb(kind, en, de, ic='i-alert'):
    role = 'alert' if kind == 'bad' else 'status'
    return msg(t(en, de), kind=kind, ic=ic, role=role)


def flow6():
    c6 = fb('bad', f"That is the code on your screen. Type the code that {P0} device shows.", f"Das ist der Code auf deinem Bildschirm. Tippe den Code ein, den {P1} Gerät zeigt.", ic='i-info')
    c7 = lambda n, nd: fb('bad', f'This code does not match. Ask {N0} to read their code again, digit by digit, and type it once more. If you typed exactly what you heard and it still does not match, someone may have changed the invite. {n}.',
                          f'Dieser Code passt nicht. Bitte {N1}, den Code noch einmal Ziffer für Ziffer vorzulesen, und tippe ihn erneut ein. Wenn du genau das getippt hast, was du gehört hast, und er trotzdem nicht passt, hat vielleicht jemand die Einladung verändert. {nd}.')
    c8 = fb('bad', 'The codes did not match, so no contact was added. Someone may have changed the invite. Make a new invite and show it as a QR code in person, or send it in another app than before.',
            'Die Codes haben nicht gepasst, deshalb wurde kein Kontakt hinzugefügt. Vielleicht hat jemand die Einladung verändert. Erstelle eine neue Einladung und zeig sie persönlich als QR-Code oder schick sie über eine andere App als vorher.')
    c9 = fb('good', f'Code correct. Waiting for {P0} device. Stay in contact with {N0} and keep this screen open until both devices show “Contact added”.',
            f'Code richtig. Warte auf {P1} Gerät. Bleib mit {N1} in Kontakt und lass diesen Bildschirm offen, bis beide Geräte „Kontakt hinzugefügt“ zeigen.', ic='i-check')
    fmt = fb('', 'Type the six digits of the code.', 'Tippe die sechs Ziffern des Codes ein.', ic='i-info')

    H6 = f'<h1 class="ml-ol-page__title">{t(f"Add {N0}", f"{N1} hinzufügen")}</h1>' + conn('online', compact=True)
    ended_c8 = app(page(f'{H6}<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">{c8}'
                        f'<div class="ml-ol-stack">{btn("Make a new invite", "Neue Einladung erstellen", kind="primary", ic="i-qr")}{btn("Back to the lobby", "Zurück zur Lobby")}</div></div></div>'), chip='online')
    added = app(page(f'{H6}<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">'
                     + fb('good', 'Contact added.', 'Kontakt hinzugefügt.', ic='i-check')
                     + f'<ul class="ml-ol-list">{contact_item(NAME, "online", True)}</ul>'
                     + f'<div class="ml-ol-stack">{btn("Back to the lobby", "Zurück zur Lobby")}</div></div></div>'), chip='online')
    failed = app(page(f'{H6}<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">'
                      + fb('bad', 'Pairing failed.', 'Hinzufügen fehlgeschlagen.')
                      + f'<div class="ml-ol-stack">{btn("Make a new invite", "Neue Einladung erstellen", kind="primary", ic="i-qr")}{btn("Back to the lobby", "Zurück zur Lobby")}</div></div></div>'), chip='online')
    b_wait = app(page(f'{H6}<div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">'
                      + msg(f'<span class="ml-ol-who"><span class="ml-spinner" aria-hidden="true"></span>{t(f"Waiting for {P0} device …", f"Warte auf {P1} Gerät …")}</span>'
                            f'<p>{t(f"{N0} has to confirm your answer first. Then both devices show a code. Keep this screen open or come back later; the pairing waits in the lobby until Friday, 09:10.", f"{N1} muss deine Antwort erst bestätigen. Dann zeigen beide Geräte einen Code. Lass diesen Bildschirm offen oder komm später wieder; das Hinzufügen wartet bis Freitag, 09:10 in der Lobby.")}</p>', ic='i-wait')
                      + f'{btn("Cancel adding", "Hinzufügen abbrechen")}</div></div>'), chip='online', nav=False)
    replace = dialog(t(f'Replace the contact “Gran”?', f'Kontakt „Omi“ ersetzen?'),
                     f'<p>{t(f"You already have a contact for this person’s device: Gran. Replace it with {N0}? Your settings for Gran stay.", f"Du hast für das Gerät dieser Person schon einen Kontakt: Omi. Durch {N1} ersetzen? Deine Einstellungen für Omi bleiben.")}</p>'
                     f'<p class="ml-ol-muted">{t("If you keep the old contact, this pairing ends.", "Wenn du den alten Kontakt behältst, endet dieses Hinzufügen.")}</p>',
                     pair(btn('Replace contact', 'Kontakt ersetzen'), btn('Keep old contact', 'Alten Kontakt behalten')))
    states = [
        S('6.1', 'Inviter: compare codes', 'ADR 0006 D15, "What the SAS screen says" C1, C2, C3, C5; step 5',
          sas_screen('A'),
          'The own code is large, grouped 3 + 3, unmasked, not selectable, with no copy or share control. The field asks for the other device\'s code: type="text", inputmode="numeric", '
          'autocomplete="off", never "one-time-code", never pre-filled, paste allowed. The page sets the meta format-detection telephone=no. The address check C3 stands on the inviter\'s screen only. '
          'C2 and C3 come before the field in the reading order and on the phone, so neither the keyboard nor a screen reader skips them; the field\'s description names C2 and the tries. '
          'The two digit groups wrap under each other when the text is large.'),
        S('6.2', 'Invitee in a browser tab: compare codes', 'ADR 0006 C1, C2, C4, C5',
          sas_screen('B', code='706 251'),
          'The invitee sees the address check C4 instead of C3, and only in a browser tab, not in the installed app (display-mode: standalone).'),
        S('6.3', 'Invitee: waiting for the inviter to confirm', 'contacts spec, state Answered; ADR 0006 "Deadline and lifetimes"',
          b_wait,
          'Before step 4 the invitee has no code yet. The pairing survives a closed page; the deadline is at least 24 hours away.'),
        S('6.4', '"Why compare codes?" opened', 'ADR 0006 C5 (may sit behind a "Why?" disclosure with the reason)',
          sas_screen('A', why_open=True), ''),
        S('6.5', 'The own code typed', 'ADR 0006 C6; step 5.2 (does not count)',
          sas_screen('A', entry='482 913', feedback=c6),
          'The entry does not count: the dots stay at three tries.'),
        S('6.6', 'Format error: five digits', 'ADR 0006 step 5.1 (format errors do not count); contacts spec, EntryOutcome "format"',
          sas_screen('A', entry='70625', feedback=fmt),
          'Spaces are ignored; 5 or 7 digits, a letter or full-width digits ask again and do not count.'),
        S('6.7', 'Wrong code, 2 tries left', 'ADR 0006 C7',
          sas_screen('A', entry='706 215', feedback=c7('2 tries left', 'Noch 2 Versuche'), left=2),
          'The message says what to do next and names the one signal of an attack. The count is text; the dots repeat it.'),
        S('6.8', 'Wrong code, 1 try left', 'ADR 0006 C7',
          sas_screen('A', entry='760 251', feedback=c7('1 try left', 'Noch 1 Versuch'), left=1), ''),
        S('6.9', 'Third wrong code: the pairing ended', 'ADR 0006 C8; "Abort"',
          ended_c8,
          'Text C8 instead of "pairing failed", because the user made the entries. Nothing is sent to the other side.'),
        S('6.10', 'Code correct, waiting for the other device', 'ADR 0006 C9; steps 6 to 8',
          sas_screen('A', entry='706 251', feedback=c9, accepts=False),
          'The field accepts no further entry.'),
        S('6.11', 'Contact added', 'ADR 0006 C10; contacts spec, Activation',
          added,
          'No "verified" badge (owner decision 4). The new contact is online at once, because both devices are connected.'),
        S('6.12', 'Replace an existing contact?', 'ADR 0006 step 5 (replace question before the SAS confirmation); contacts spec, "Activation and replacement"',
          replace,
          '"Keep old contact" ends the pairing (Abort). The old contact stays unchanged in both cases until the new one activates. "Gran" and "Omi" are the old names in this example.'),
        S('6.13', 'Pairing failed: deadline, cancel or a failed check', 'ADR 0006 C11; "Errors" table',
          failed,
          'One message for every other abort; it never claims a cause that the device cannot know. The deadline also ends here.'),
        S('6.14', 'Compare codes: the connection was lost', 'ADR 0007 rows S14, S18, W-ENDED "waiting", row "Show me online only in the lobby" (a pairing screen holds the connection); owner decision D11',
          sas_screen('A', strip='lost'),
          'The mailbox reads stop while the strip shows "Connection lost". The own code and the field stay, because the check of the typed code runs on this device; '
          'its result reaches the other device after the reconnect. The deadline does not move.'),
    ]
    return dict(slug='06-pairing', title='6. Pairing: compare two six-digit codes',
                intro='Every pairing needs both people to type the code of the other device. Each device shows its own code and asks for the other one; three tries (ADR 0006, D15).',
                states=states)


# ================================================================== flow 7: challenge and lobby

GS = 'game spec'  # docs/plans/2026-12-10-online-game.spec.md


def w_ip(checked=False):
    cid = uid('ip')
    ch = ' checked' if checked else ''
    return (f'<div class="ml-ol-ip"><h3 class="ml-ol-ip__title">{t(f"Your IP address in games with {N0}", f"Deine IP-Adresse in Spielen mit {N1}")}</h3>'
            f'<p class="ml-ol-small">{t(f"{N0} can see your IP address. It shows roughly where you are and which internet provider you use.", f"{N1} kann deine IP-Adresse sehen. Sie zeigt ungefähr, wo du bist und welchen Internetanbieter du nutzt.")}</p>'
            f'<label class="ml-ol-check" for="{cid}"><input type="checkbox" id="{cid}"{ch}><span>{t(f"Hide my IP address in games with {N0}", f"Meine IP-Adresse in Spielen mit {N1} verbergen")}</span></label>'
            f'<p class="ml-ol-muted">{t("The game then runs through a Cloudflare server. It can be a little slower.", "Das Spiel läuft dann über einen Server von Cloudflare. Es kann etwas langsamer sein.")}</p></div>')


def ip_line(kind):
    if kind == 'direct':
        txt = t(f'Direct: {N0} sees your IP address', f'Direkt: {N1} sieht deine IP-Adresse')
        ic = 'i-direct'
    elif kind == 'hidden':
        txt = t('Hidden: through a Cloudflare server', 'Verborgen: über einen Server von Cloudflare')
        ic = 'i-relay'
    else:
        txt = t('Hidden in all games: through a Cloudflare server', 'In allen Spielen verborgen: über einen Server von Cloudflare')
        ic = 'i-relay'
    change = f' <a href="#">{t("Change", "Ändern")}</a>'
    return f'<p class="ml-ol-line">{icon(ic)}<span>{txt}</span>{change}</p>'


def strip_c():
    """The compact strip at the top of a challenge dialog: the dialog needs the connection too."""
    return conn('online', compact=True)


VARIANT_FACTS = GAME_FACTS[:3]
PLY = 9  # the start ply of the continued games in the examples
YOU_NEXT = ('You move next.', 'Du bist als Nächstes am Zug.')
THEY_NEXT = (f'{N0} moves next.', f'{N1} ist als Nächstes am Zug.')


def side_choice(mover=True):
    """The host of a continued game chooses the side (game spec, "Continuing a position", row Seats). Native radios."""
    nm = uid('side')
    opts = [(True, ('The side on move', 'Die Seite am Zug'), YOU_NEXT), (False, ('The other side', 'Die andere Seite'), THEY_NEXT)]
    rows = ''
    for val, (en, de), (nen, nde) in opts:
        rid = uid('r')
        ch = ' checked' if val == mover else ''
        rows += (f'<label class="ml-ol-radio" for="{rid}"><input type="radio" name="{nm}" id="{rid}"{ch}>'
                 f'<span><b>{t(en, de)}</b> <span class="ml-ol-muted">{t(nen, nde)}</span></span></label>')
    return (f'<fieldset class="ml-ol-fieldset"><legend class="ml-ol-field__label">{t("Your side", "Deine Seite")}</legend>'
            f'<!-- accent-color on the radios: not Baseline Widely available (Safari 26.2) -->{rows}</fieldset>')


ANSWER_IN = (f'{N0} has 2 minutes to answer, counted from when the challenge arrives.',
             f'{N1} hat 2 Minuten Zeit für die Antwort, gezählt ab dem Eintreffen der Herausforderung.')


def challenge(kind='first', game='new'):
    ip = w_ip() if kind == 'first' else ip_line(kind)
    limit = f'<p class="ml-ol-muted">{t(*ANSWER_IN)}</p>'
    if game == 'new':
        choose = f'<a class="ml-ol-back" href="#">{icon("i-edit")}{t("Change the game", "Spiel ändern")}</a>'
        body = f'{strip_c()}{kind_marker("new")}{facts(GAME_FACTS)}{choose}{ip}{limit}'
    else:
        # the variant is the source's and cannot change (game spec, "Continuing a position", row Variant)
        body = f'{strip_c()}{kind_marker("continued", PLY)}{preview(PLY)}{facts(VARIANT_FACTS)}{side_choice()}{ip}{limit}'
    return dialog(t(f'Challenge {N0}', f'{N1} herausfordern'), body,
                  stack(btn('Send challenge', 'Herausforderung senden', kind='primary', ic='i-play'), btn('Cancel', 'Abbrechen')))


NOT_STARTED = {
    # game spec, "Draft texts for P6"
    'declined': (f'{N0} declined.', f'{N1} hat abgelehnt.'),
    'no-answer': (f'{N0} did not answer in time.', f'{N1} hat nicht rechtzeitig geantwortet.'),
    'offline': (f'{N0} is not online any more.', f'{N1} ist nicht mehr online.'),
    'busy': (f'{N0} is playing another game.', f'{N1} spielt gerade ein anderes Spiel.'),
    'unsupported': (f"{N0}'s app cannot play this game. One of you may need to update the app.",
                    f'Die App von {N1} kann dieses Spiel nicht spielen. Vielleicht muss einer von euch die App aktualisieren.'),
    'cancelled': ('The game was cancelled before it started.', 'Das Spiel wurde abgesagt, bevor es begann.'),
    'start-failed': ('The game could not start.', 'Das Spiel konnte nicht beginnen.'),
}


def challenge_wait(outcome=None, left=94, game='new'):
    if outcome is None:
        if game == 'new':
            line = t(f'You challenged {N0} to a new game. Waiting for the answer.', f'Du hast {N1} zu einem neuen Spiel herausgefordert. Warte auf die Antwort.')
        else:
            line = t(f'You challenged {N0} to continue a game from ply {PLY}. Waiting for the answer.',
                     f'Du hast {N1} herausgefordert, ein Spiel ab Halbzug {PLY} fortzusetzen. Warte auf die Antwort.')
        m = (msg(f'<span class="ml-ol-who"><span class="ml-spinner" aria-hidden="true"></span><span>{line}</span></span>', ic='i-wait')
             + countdown(f'The challenge ends in {left} seconds.', f'Die Herausforderung endet in {left} Sekunden.'))
        foot = stack(btn('Withdraw challenge', 'Herausforderung zurückziehen'))
    else:
        m = msg(t(*NOT_STARTED[outcome]), ic='i-info')
        foot = stack(btn('Back to the lobby', 'Zurück zur Lobby', kind='primary'))
    head = kind_marker('new') if game == 'new' else kind_marker('continued', PLY)
    fx = facts(GAME_FACTS) if game == 'new' else facts(VARIANT_FACTS)
    return dialog(t(f'Challenge {N0}', f'{N1} herausfordern'), f'{strip_c()}{head}{fx}{m}', foot)


def incoming(first=True, left=102, game='new', crossed=False):
    """W-CHALLENGE of ADR 0007 with the wording of the game spec, "Draft texts for P6": the kind first,
    for a continued game the board of the start position above the text; the button "Accept" (R2)."""
    ip = w_ip() if first else ip_line('direct')
    cross = ''
    if crossed:
        cross = msg(t(f"You and {N0} challenged each other at the same time. Your challenge was withdrawn; you can answer {P0} challenge.",
                      f'Du und {N1} habt euch gleichzeitig herausgefordert. Deine Herausforderung wurde zurückgezogen; du kannst die von {N1} beantworten.'), ic='i-info', role='note')
    if game == 'new':
        top = kind_marker('new')
        text = t(f'{N0} challenges you to a new game. {N0} begins.', f'{N1} fordert dich zu einem neuen Spiel heraus. {N1} beginnt.')
        fx = facts(GAME_FACTS)
    else:
        top = kind_marker('continued', PLY) + preview(PLY)
        text = t(f'{N0} challenges you to continue a game from ply {PLY}, shown above. This is not a new game. You move next.',
                 f'{N1} fordert dich heraus, ein Spiel ab Halbzug {PLY} fortzusetzen, wie oben gezeigt. Das ist kein neues Spiel. Du bist als Nächstes am Zug.')
        fx = facts(VARIANT_FACTS)
    body = (f'{strip_c()}{cross}{top}<p>{text}</p>{fx}{ip}'
            + countdown(f'The challenge ends in {left} seconds.', f'Die Herausforderung endet in {left} Sekunden.'))
    return dialog(t(f'{N0} challenges you', f'{N1} fordert dich heraus'), body,
                  pair(btn('Accept', 'Annehmen', kind='primary'), btn('Decline', 'Ablehnen')))


def incoming_expired():
    body = (f'{strip_c()}' + msg(t(f'The challenge from {N0} has run out. Challenge {N0} yourself, or ask for a new challenge.',
                                   f'Die Herausforderung von {N1} ist abgelaufen. Fordere {N1} selbst heraus oder bitte um eine neue Herausforderung.'), ic='i-wait'))
    return dialog(t(f'{N0} challenges you', f'{N1} fordert dich heraus'), body,
                  pair(btn(f'Challenge {N0}', f'{N1} herausfordern', kind='primary', ic='i-play'), btn('Close', 'Schließen')))


def incoming_on_play():
    from flows_a import play_screen
    body = (f'<p class="ml-ol-toast__title">{icon("i-new")}<span>{t(f"{N0} challenges you to a new game.", f"{N1} fordert dich zu einem neuen Spiel heraus.")}</span></p>'
            f'<p class="ml-ol-muted">{t("Your game against the engine stays as it is. The challenge ends in 102 seconds.", "Dein Spiel gegen die Engine bleibt, wie es ist. Die Herausforderung endet in 102 Sekunden.")}</p>'
            + pair(btn('Show', 'Ansehen', kind='primary'), btn('Decline', 'Ablehnen')))
    return play_screen('online', overlay=toast(body))


def starting():
    steps = [('done', 'Challenge accepted', 'Herausforderung angenommen'), ('done', f'Connected to {N0}', f'Mit {N1} verbunden'),
             ('active', 'Checking the keys of both devices', 'Schlüssel beider Geräte werden geprüft'), ('pending', 'Setting up the board', 'Brett wird aufgebaut')]
    lis = ''
    for st, en, de in steps:
        mark = icon('i-check') if st == 'done' else ('<span class="ml-spinner" aria-hidden="true"></span>' if st == 'active' else '<span class="ml-ol-step__dot" aria-hidden="true"></span>')
        cur = ' aria-current="step"' if st == 'active' else ''
        lis += f'<li class="ml-ol-step" data-state="{st}"{cur}>{mark}<span>{t(en, de)}</span></li>'
    head = f'<p>{t(f"Connecting to {N0} …", f"Verbindung zu {N1} wird aufgebaut …")}</p>'
    return dialog(t(f'Game with {N0}', f'Spiel mit {N1}'), f'{strip_c()}{head}<ol class="ml-ol-steps">{lis}</ol>', stack(btn('Cancel', 'Abbrechen')))


RELAY_LINES = {
    'A': ('The Cloudflare server for hidden IP addresses is not available right now. Either it has a problem, or its daily limit for all players is used up. The daily limit starts again at 01:00.',
          'Der Cloudflare-Server für verborgene IP-Adressen ist gerade nicht erreichbar. Entweder hat er ein Problem, oder sein Tageslimit für alle Spieler ist aufgebraucht. Das Tageslimit beginnt um 01:00 Uhr neu.'),
    'B': ('The Cloudflare server is busy right now, or you asked for it too often. Wait a few minutes, then try again.',
          'Der Cloudflare-Server ist gerade ausgelastet, oder du hast ihn zu oft angefragt. Warte ein paar Minuten und versuch es dann noch einmal.'),
    'C': (f'The Cloudflare server for hidden IP addresses cannot connect you and {N0}. This happens when {N0} is no longer online, or when you both use the same internet connection, for example the same Wi-Fi.',
          f'Der Cloudflare-Server für verborgene IP-Adressen kann dich nicht mit {N1} verbinden. Das passiert, wenn {N1} nicht mehr online ist oder wenn ihr dieselbe Internetverbindung nutzt, zum Beispiel dasselbe WLAN.'),
    'D': ('The connection through the Cloudflare server failed.', 'Die Verbindung über den Cloudflare-Server ist fehlgeschlagen.'),
    'E': (f'The Cloudflare server cannot pass on this game right now. If you and {N0} already played a lot through it today, your daily limit may be used up. It starts again at 01:00.',
          f'Der Cloudflare-Server kann dieses Spiel gerade nicht weiterleiten. Wenn du und {N1} heute schon viel darüber gespielt habt, ist euer Tageslimit vielleicht aufgebraucht. Es beginnt um 01:00 Uhr neu.'),
    'F': (f'You and {N0} reached the time or data limit of the Cloudflare server for your games. These limits start again at 16:40 at the latest.',
          f'Du und {N1} habt das Zeit- oder Datenlimit des Cloudflare-Servers für eure Spiele erreicht. Diese Limits beginnen spätestens um 16:40 Uhr neu.'),
}


def relay_busy(line):
    en, de = RELAY_LINES[line]
    body = (f'<p>{t(en, de)}</p><p>{t(f"Or play directly this time; then {N0} sees your IP address.", f"Oder spiel dieses Mal direkt; dann sieht {N1} deine IP-Adresse.")}</p>')
    return dialog(t('Your IP address stays hidden', 'Deine IP-Adresse bleibt verborgen'), body,
                  pair(btn('Try later', 'Später versuchen'), btn('Play directly this time', 'Dieses Mal direkt spielen')))


def start_retrying():
    """game spec, phase starting: the first session failed; the host tries again every 15 s until the 300 s start window ends."""
    m = (msg(f'<span class="ml-ol-who"><span class="ml-spinner" aria-hidden="true"></span>{t(f"Connecting to {N0} …", f"Verbindung zu {N1} wird aufgebaut …")}</span>'
             f'<p>{t("The first try did not work. The app tries again every 15 seconds, for up to 5 minutes after the challenge was accepted.", "Der erste Versuch hat nicht geklappt. Die App versucht es alle 15 Sekunden noch einmal, bis zu 5 Minuten nach der Annahme der Herausforderung.")}</p>', ic='i-wait'))
    return dialog(t(f'Game with {N0}', f'Spiel mit {N1}'), f'{strip_c()}{m}', stack(btn('Try later', 'Später versuchen')))


def start_failed():
    return dialog(t(f'Game with {N0}', f'Spiel mit {N1}'),
                  f'{strip_c()}' + msg(t(*NOT_STARTED['start-failed']), kind='bad', ic='i-alert', role='alert'),
                  stack(btn('Back to the lobby', 'Zurück zur Lobby', kind='primary')))


def suspended_first():
    """game spec, rule 6: a suspended game ends as `left` before a CHALLENGE or an ACCEPT; P6 asks first."""
    body = (f'<p>{t("You have a game with Office that stopped when this page closed or reloaded. A new game ends it.", "Du hast ein Spiel mit Büro, das unterbrochen wurde, als diese Seite geschlossen oder neu geladen wurde. Ein neues Spiel beendet es.")}</p>'
            f'<p>{t("This ends your game with Office. Office sees that you left.", "Damit endet dein Spiel mit Büro. Büro sieht, dass du gegangen bist.")}</p>')
    return dialog(t('End the game with Office?', 'Spiel mit Büro beenden?'), body,
                  pair(btn(f'End it and challenge {N0}', f'Beenden und {N1} herausfordern'), btn('Cancel', 'Abbrechen', attrs='data-autofocus')))


def flow7():
    states = [
        S('7.1', 'Challenge a contact: new game, first game with this contact, W-IP', f'ADR 0007 row S7; W-IP; label table (challenge screen); {GS}, "Host, guest and what the host decides", App signals (CHALLENGE kind new); owner decision R5',
          challenge('first'),
          'The label "New game" comes first (R5): an outlined label with a plus. A continued game has a solid label with a fork instead (7.25), so the two differ in shape and fill, not only in words. '
          'The IP notice is part of the challenge screen (design rule 1), not a dialog of its own. Sending stores the choice for this contact: hidden if the box is ticked, direct if not. '
          'The game rows come from the start dialog; "Change the game" opens its choices. The challenger is the host and chooses the variant and the seat; seat 0 begins, so "Who begins" '
          'is the host\'s choice, and P6 may offer "random". The answer window counts from the arrival (R3), so the line under the notice says so. '
          'The compact strip at the top shows the connection that the dialog needs.'),
        S('7.2', 'Challenge with a stored choice: direct', 'ADR 0007 row S8',
          challenge('direct'),
          'One line instead of the notice; "Change" opens the contact page switch.'),
        S('7.3', 'Challenge with a stored choice: hidden', 'ADR 0007 row S8',
          challenge('hidden'), ''),
        S('7.4', 'Challenge while "Hide your IP address in all games" is on', 'ADR 0007 "Controls", paragraph after the table; rows S7, S8',
          challenge('global'),
          'No IP notice: the global setting wins. "Change" leads to Online privacy.'),
        S('7.5', 'Challenge sent, waiting for the answer', f'{GS}, phase challenging (answerBy), rule 5 (120,000 ms counted from the arrival), "Draft texts for P6", row "challenging, new game"; owner decision R3',
          challenge_wait(),
          'The host counts down to the guest\'s end: 120 seconds after the service handed the challenge to the guest\'s connection, because the guest\'s window starts at the arrival (R3). '
          'The remaining time is plain text, not a live region, so a screen reader reads the current value when the user reaches it. '
          '"Withdraw challenge" calls cancelChallenge().'),
        S('7.6', 'Challenge declined', f'{GS}, over, not-started, detail declined; "Draft texts for P6"',
          challenge_wait('declined'), ''),
        S('7.7', 'No answer within 2 minutes', f'{GS}, rule 5; over, not-started, detail no-answer',
          challenge_wait('no-answer'),
          'The host sends CANCEL "no answer in time" at 120 seconds; the guest\'s prompt ends at the same time on its own clock.'),
        S('7.8', 'The contact went offline meanwhile', f'{GS}, rule 1 (probe before each challenge, result offline); P4 spec, "Presence" (no_peer counts as offline)',
          challenge_wait('offline'), ''),
        S('7.9', 'Incoming challenge: new game, first game with this contact', f'ADR 0007 rows S7, S19; W-CHALLENGE; W-IP; {GS}, rules 5 and 7, "Draft texts for P6", row "incoming challenge, new game"; owner decisions R2, R3, R5',
          incoming(True),
          'The label "New game" stands first, before the text. Accepting stores the IP choice like sending does. The button says "Accept", in German "Annehmen" (R2); '
          'it is the primary action, because this is a game choice, not a consent. The 120 seconds count from the arrival on this device (R3), so a slow way through the server '
          'never shortens the time to read W-IP. The time limit stands in the dialog, so the user can plan the reading (WCAG 2.1 SC 2.2.1). The limit cannot be extended, '
          'because the other player waits for the answer in real time.'),
        S('7.10', 'Incoming challenge during an offline game', f'{GS}, "Draft texts for P6", row "incoming challenge, new game"; ADR 0007, "Controls", row "Show me online only in the lobby"; owner decision R5',
          incoming_on_play(),
          'A non-modal notice over the top edge of the screen: it moves nothing, never covers the action bar, and keeps "Show" and "Decline" far from "New game". '
          'Its first sentence says "new game"; for a continued game it says "to continue a game from ply 9", and "Show" opens 7.27 with the board. '
          'Product: popover="manual" in a region "Notifications"; the app\'s announcer reads its text once. '
          'Challenges arrive outside the lobby only while "Show me online only in the lobby" is off; with it on, the player receives challenges only while the lobby is open.'),
        S('7.11', 'Starting the game', f'{GS}, phase starting, "Draft texts for P6"; P4 spec, SessionState signalling, connecting, handshake, open',
          starting(),
          'Four steps with a check, a spinner and an empty dot: state is never colour alone. "Cancel" calls leave(), which sends CANCEL "withdrawn".'),
        S('7.12', 'Relay mode turn: relay not available: line A', 'ADR 0007 row S10; W-RELAY-BUSY line A (turn_unavailable, relay mode turn); ADR 0008 (turn is the alternative mode); design rule 7',
          relay_busy('A'),
          'The app never falls back to a direct path on its own (design rule 7). Both answers weigh the same. The local time of 00:00 UTC is filled in (here 01:00 for Central European Time).'),
        S('7.13', 'Relay busy or asked too often: line B', 'ADR 0007 W-RELAY-BUSY line B (rate_limited, turn_busy)',
          relay_busy('B'), ''),
        S('7.14', 'No relay for this pair: line C', 'ADR 0007 W-RELAY-BUSY line C (no_peer)',
          relay_busy('C'), ''),
        S('7.15', 'Relayed connection failed: line D', 'ADR 0007 W-RELAY-BUSY line D',
          relay_busy('D'), ''),
        S('7.16', 'Relay mode ws (default): pair budget used up: line E', 'ADR 0007 W-RELAY-BUSY line E (room_unavailable, relay mode ws); ADR 0008 (ws is the default since 2026-12-10, owner decision R1)',
          relay_busy('E'), ''),
        S('7.17', 'Relay mode ws (default): time or data limit: line F', 'ADR 0007 W-RELAY-BUSY line F (relay mode ws); ADR 0008',
          relay_busy('F'), ''),
        S('7.18', 'Starting: the first try failed, the app keeps trying', f'{GS}, rule 10 (start window 300,000 ms), "Sessions and reconnect" (attempts every 15,000 ms, "Try later")',
          start_retrying(),
          'The game stays in the phase starting. "Try later" sends CANCEL "the game could not start"; the game ends as not-started, detail cancelled. '
          'The message hides which check failed, on purpose (ADR 0006, "Errors").'),
        S('7.19', 'Incoming challenge ran out', f'{GS}, rule 5 (the guest removes an incoming challenge after 120,000 ms)',
          incoming_expired(),
          'Shown when the dialog of 7.9 is open at the end of the window, instead of a silent close. The text gives the two ways on.'),
        S('7.20', 'The contact is playing another game', f'{GS}, rule 2; over, not-started, detail busy',
          challenge_wait('busy'), ''),
        S('7.21', 'The contact\'s app cannot play this game', f'{GS}, rule 4; over, not-started, detail unsupported',
          challenge_wait('unsupported'), ''),
        S('7.22', 'The game was cancelled before it started', f'{GS}, rules 8 and "Try later"; over, not-started, details cancelled and opponent-cancelled',
          challenge_wait('cancelled'),
          'One text for both details: the app does not say which side cancelled.'),
        S('7.23', 'The game could not start', f'{GS}, rule 10; over, not-started, detail start-failed',
          start_failed(),
          'The end of 7.18 after 5 minutes. "Back to the lobby" sends nothing more; the CANCEL left when the start window ended.'),
        S('7.24', 'A stopped game ends before a new one', f'{GS}, rule 6; "Draft texts for P6", last row',
          suspended_first(),
          'Shown before "Send challenge" or "Accept" while a suspended game exists. Product: focus starts on Cancel.'),
        S('7.25', 'Challenge a contact: continued game from ply 9', f'{GS}, "Continuing a position" (rows Variant, Seats, Result online), App signals (CHALLENGE kind continued with the start position), rule 13; owner decisions R4, R5',
          challenge('direct', game='continued'),
          'Reached from "Challenge a contact" in the dialog "Continue this game?" (flow 11). The solid label "Continued game, from ply 9" comes first, then the board of the start position '
          'with its ply in the corner. The variant rows have no "Change the game": the moves of the source may be illegal under another variant. The host chooses the side with two native radios; '
          'the side on move is preselected, as in the dialog. Before sending, the app checks the position with the engine (rule 13); only a playable position goes out.'),
        S('7.26', 'Continued challenge sent, waiting for the answer', f'{GS}, "Draft texts for P6", row "challenging, continued game"; rule 5; owner decisions R3, R5',
          challenge_wait(game='continued', left=117),
          'The same wait as 7.5; the label and the sentence name the continued game and its ply.'),
        S('7.27', 'Incoming challenge: continued game', f'ADR 0007 row S19, W-CHALLENGE (continued game); {GS}, "Draft texts for P6", row "incoming challenge, continued game", rule 13; owner decisions R2, R3, R5',
          incoming(False, left=114, game='continued'),
          'The label comes first, then the board of the start position, then the text: "shown above" points at that board, and "This is not a new game" says it once more in words. '
          'The guest sees only a position that its own engine accepted (rule 13); an illegal or finished history gets a decline and no prompt. '
          'The board is inert and has a text alternative with the ply; the ply number also stands in the text, so nobody needs the picture.'),
        S('7.28', 'Both challenged each other at the same time', f'{GS}, rule 9 (glare), "Draft texts for P6", row "not-started, crossed"',
          incoming(False, left=117, game='continued', crossed=True),
          'The side that yields sees the kept challenge with its kind and position, and the note above it. It never accepts by itself.'),
    ]
    return dict(slug='07-challenge', title='7. Challenge, accept, decline and start',
                intro='A game starts with a challenge to an online contact. The challenge says first whether the game is new or continued; a continued game shows its start position and ply (owner decision R5). '
                      'The answer button is "Accept" ("Annehmen"), and the two minutes count from the arrival (R2, R3). The challenge screen holds the IP notice before the first game with each contact (ADR 0007, rows S7 to S10). '
                      'Phases, end reasons and draft texts come from the online-game spec (docs/plans/2026-12-10-online-game.spec.md, "What each side sees").',
                states=states)


# ================================================================== flow 8: the game screen

CONTINUE = ('Continue from here', 'Ab hier weiterspielen')
COPY_LINK = ('Copy link', 'Link kopieren')
NEW_TAB = (f'Opens in a new tab. Your game with {N0} goes on here.', f'Öffnet sich in einem neuen Tab. Dein Spiel mit {N1} läuft hier weiter.')


def game_screen(strip, turn='you', result='', chip='online', inert=False, note='', status=None, adv=None, targets=False, ply=13, trail=True):
    """The game screen of an online game. Live (no result): the slot of the advantage strip holds the line of R9 instead.
    Finished (a result): the advantage strip is back, and the result card offers "Continue from here" and "Copy link"."""
    if status:
        who = f'{swatch("a")}<span>{t(*status)}</span>'
    elif turn == 'you':
        who = f'{swatch("a")}<span>{t("Your move", "Du bist am Zug")}</span>'
    elif turn == 'them':
        who = f'{swatch("b")}<span>{t(f"Waiting for {P0} move", f"Warte auf den Zug von {N1}")}</span>'
    else:
        who = f'{swatch("b")}<span>{t("Game over", "Spiel beendet")}</span>'
    status_html = f'<div class="ml-status" role="status"><span class="ml-status__who">{who}</span><span class="ml-status__ply">{t("Ply", "Halbzug")} {ply}/200</span></div>'
    seats = (f'<section class="ml-card ml-ol-section ml-ol-wide-only"><h2 class="ml-card__title">{t("Players", "Spieler")}</h2>'
             f'<ul class="ml-ol-steps"><li class="ml-ol-who">{swatch("a")}<span>{t("You", "Du")}</span></li>'
             f'<li class="ml-ol-who">{swatch("b")}<span>{t(N0, N1)}</span><span class="ml-tag">{t("online", "online")}</span></li></ul></section>')
    live = not result
    cont = ''
    if live:
        # the desktop side column has room for the continuation; a phone reaches it through the menu (flow 11, 11.4)
        cont = (f'<section class="ml-card ml-ol-section ml-ol-wide-only"><h2 class="ml-card__title">{t("This position", "Diese Stellung")}</h2>'
                f'<div class="ml-ol-stack">{btn(*CONTINUE, ic="i-ext")}</div><p class="ml-ol-muted">{t(*NEW_TAB)}</p></section>')
    if adv is None:
        adv = no_hints() if live else adv_strip('You: clearly ahead', 'Du: klar vorn', 0.74)
    off = 'disabled' if result else ''
    bar = ('<div class="ml-actionbar">' + btn('Resign', 'Aufgeben', ic='i-flag', attrs=off) + btn('End game', 'Spiel beenden', ic='i-door', attrs=off)
           + btn('Menu', 'Menü', ic='i-menu', attrs='data-menu') + '</div>')
    stage = f'<div class="ml-play__stage">{status_html}{strip}<div class="ml-ol-over">{board(inert=inert or bool(result), targets=targets, trail=trail)}</div></div>'
    side = f'<div class="ml-play__side">{result}{adv}{bar}{note}{seats}{cont}</div>'
    return app(f'<main class="ml-play">{stage}{side}</main>', active='online', chip=chip)


def gstate(strip_state, note=None, ic='i-info', **kw):
    """A game screen whose strip state has an explanation below the action bar."""
    return game_screen(game_conn(strip_state, note=note), note=game_note(*note, ic=ic) if note else '', **kw)


def end_actions():
    """The actions after a game: a new challenge, the continuation of this position (R4), its link (R8), the lobby."""
    return (f'<div class="ml-alert__actions ml-ol-endacts">{btn("New challenge", "Neue Herausforderung", kind="primary", ic="i-play")}'
            f'{btn(*CONTINUE, ic="i-branch")}{btn(*COPY_LINK, ic="i-link")}{btn("Back to the lobby", "Zurück zur Lobby", kind="quiet")}</div>')


def result_card(head_en, head_de, meta_en, meta_de, sw='a', actions=True, extra=''):
    acts = end_actions() if actions else ''
    s = swatch(sw) if sw else ''
    # the live region holds the result only, not the buttons: a status with buttons inside would read every button aloud
    return (f'<section class="ml-card ml-result"><div class="ml-result__said" role="status"><h2 class="ml-result__headline">{s}<span>{t(head_en, head_de)}</span></h2>'
            f'<p class="ml-result__meta">{t(meta_en, meta_de)}</p></div>{extra}{acts}</section>')


def ended_card(en, de):
    """An error card for a game that ended without a result. "ended", never "stopped": stopped is kept for games that can go on."""
    return (f'<section class="ml-alert" role="alert">{icon("i-alert")}<div class="ml-alert__body"><h2 class="ml-alert__title">{t("The game has ended", "Das Spiel ist beendet")}</h2>'
            f'<p>{t(en, de)}</p>{end_actions()}</div></section>')


GOES_ON = (f' Your game with {N0} goes on directly. “Reconnect” connects to the server again; the app needs it for new games and to repair this connection.',
           f' Dein Spiel mit {N1} läuft direkt weiter. „Neu verbinden“ verbindet wieder mit dem Server; die App braucht ihn für neue Spiele und um diese Verbindung zu reparieren.')
WAITS = (' The game waits until you reconnect.', ' Das Spiel wartet, bis du neu verbindest.')


def srv_ended(cause):
    en, de = ENDED[cause]
    return gstate('srv-ended', (en + GOES_ON[0], de + GOES_ON[1]), chip='lost')


def flow8():
    from flows_a import lobby
    confirm = dialog(t(f'End the game with {N0}?', f'Spiel mit {N1} beenden?'),
                     f'<p>{t(f"This ends your game with {N0}. {N0} sees that you left.", f"Damit endet dein Spiel mit {N1}. {N1} sieht, dass du gegangen bist.")}</p>',
                     pair(btn('End game', 'Spiel beenden', ic='i-door'), btn('Cancel', 'Abbrechen', attrs='data-autofocus')))
    lost_auto = (f'The connection to {N0} was lost. The app is trying to reconnect. The game waits; you can still make your move, and {N0} gets it after the reconnect.',
                 f'Die Verbindung zu {N1} ist abgebrochen. Die App versucht, neu zu verbinden. Das Spiel wartet; deinen Zug kannst du trotzdem machen, {N1} bekommt ihn nach dem Neuverbinden.')
    lost_manual = (f'The connection to {N0} was lost. The app no longer tries by itself. “Reconnect” tries again; the game waits until then.',
                   f'Die Verbindung zu {N1} ist abgebrochen. Die App versucht es nicht mehr von selbst. „Neu verbinden“ versucht es noch einmal; bis dahin wartet das Spiel.')
    rl = ENDED['relay-limit']
    states = [
        S('8.1', 'Online game, your move, direct connection; no engine help', f'P4 spec, SessionState open path direct; {GS}, phase playing; seat kind "remote"; "Hints and analysis"; owner decision R9',
          game_screen(game_conn('direct'), targets=True),
          'The connection strip sits between the status bar and the board in every online game. It has one row of a fixed height on every width: an icon, a title of at most two lines '
          'and one action slot. A state\'s explanation stands in a note below the action bar, so no change of state moves the board, the status line or the action bar. '
          'The other player is the seat of kind "remote": the blue ringed marble, the name and the tag "online". An online game has no Undo; "Resign" and "End game" take its place. '
          'No engine helps during a live game against a person (R9): no move marks, no net hints, no advantage strip, no "Explain this position". The board still shows the legal targets '
          'of the selected marble (guide level "Targets"), because they show the rules, not an evaluation. The line of R9 stands in the slot of the advantage strip, so the board does not move '
          'when the game ends and the strip comes back. On a desktop the side column offers "Continue from here", which opens a new tab.'),
        S('8.2', 'Relayed connection, first time on this device: W-RELAY', 'ADR 0007 row S9; W-RELAY (form with the second sentence; row S9 names its conditions)',
          gstate('relay', (f'Connected through a Cloudflare server. {N0} does not get your IP address in this game.', f'Verbunden über einen Server von Cloudflare. {N1} bekommt in diesem Spiel deine IP-Adresse nicht.'), ic='i-relay', turn='them'),
          'The second sentence appears only while this player hides the IP address and every session of the game was relay-only; otherwise the setup messages have already shown the address. '
          'After "Resume", as after a reload, the app does not know what the earlier sessions sent, so the sentence stays away. '
          'The note below the action bar stays for this first relayed game; it moves nothing when it goes.'),
        S('8.3', 'Relayed connection: the label "Via Cloudflare", in relay mode ws (default) and turn', f'ADR 0007 row S9; label of the relay icon; ADR 0008 ("The UI texts call the relay \'a Cloudflare server\' in both modes"); {GS}, view path relay or ws; owner decision R1',
          game_screen(game_conn('relay'), turn='them'),
          'The relay icon draws the path through a server node; the direct icon draws a straight line. A label, not a toast over the board. '
          'The screen is the same in both relay modes. In mode ws, the default since 2026-12-10, the encrypted game records travel over the two signalling connections and no peer connection exists, '
          'so the other player sees only an address of Cloudflare, not the address of this player. In mode turn, the game runs through Cloudflare TURN. Where the modes differ, the texts differ: the costs in Online privacy (9.3 for ws, 9.8 for turn), '
          'the relay lines A to F (7.12 to 7.17), and what happens when the server connection ends during a relayed game (8.25).'),
        S('8.4', 'Connection interrupted, the app restores it; your move is allowed', f'P4 spec, "Interruptions and ICE restarts"; {GS}, playing with interrupted, "Events and the view on both sides", row "P4 reports interrupted"; owner decision R7',
          gstate('interrupted', ('The connection to Grandma is interrupted. The app is trying to restore it. You can still move; the app sends your move when the connection is back.',
                                 'Die Verbindung zu Oma ist unterbrochen. Die App versucht, sie wiederherzustellen. Du kannst trotzdem ziehen; die App sendet deinen Zug, sobald die Verbindung wieder da ist.'), ic='i-interrupted', targets=True),
          'The phase stays playing, so the board accepts a move during the connection restart (R7); the move goes out on the same session when the path is back. The status keeps "Your move", '
          'and the board shows the targets of the selected marble. The third sentence of the note is new in this design (the game spec has the first two). The dotted line of the icon tells the state without colour.'),
        S('8.24', 'A move made during the connection restart', f'{GS}, "Events and the view on both sides", row "P4 reports interrupted" (the MOVE goes out on the same session); owner decision R7',
          gstate('interrupted', ('The connection to Grandma is interrupted. The app is trying to restore it. Your move goes out when the connection is back.',
                                 'Die Verbindung zu Oma ist unterbrochen. Die App versucht, sie wiederherzustellen. Dein Zug geht hinaus, sobald die Verbindung wieder da ist.'), ic='i-interrupted', turn='them', ply=14),
          'After the move the status says whose turn it is, and the note says where the move is. If the path does not come back, the session ends and the game waits (8.5); '
          'the next session carries the move in its SYNC.'),
        S('8.5', 'Connection to the opponent lost: the app reconnects', f'{GS}, waiting-for-opponent, cause lost, auto true; "Moves while waiting"; owner decision D11',
          gstate('lost', lost_auto, ic='i-broken'),
          'The host tries again every 15 seconds for 10 minutes; the guest waits for it. "Reconnect" in the strip starts an attempt at once. '
          '"End game" is in the action bar, at the same place in every state. The board stays active: while the game waits, the player on turn may move (game spec, "Moves while waiting"), '
          'so the status keeps "Your move" and the note says where the move goes.'),
        S('8.6', 'Server connection ended after 30 minutes idle; the game goes on directly', 'ADR 0007 row S18, W-ENDED "idle"; P3 spec rule C6; P4 spec, close 4004; ' + GS + ', "Events and the view on both sides"',
          srv_ended('idle'),
          'A direct game needs no server, so it continues. The app reconnects by itself only when the game must send a message through the server; "Reconnect" stays available.'),
        S('8.7', 'Server ended the connection: too much traffic; the game goes on directly', f'ADR 0007 row S18, W-ENDED "traffic"; owner decision D11; close 4003; {GS}, "Events and the view on both sides"',
          srv_ended('traffic'),
          'The service ended the signalling connection, not the game: a direct game goes on, and the note says so. No reconnect on its own; only the button. '
          'A game on the relay of mode ws loses its session instead (8.25).'),
        S('8.8', 'Server ended the connection: the app did not wait; the game goes on directly', f'ADR 0007 W-ENDED "delay"; owner decision D10; close 4002; {GS}, "Events and the view on both sides"',
          srv_ended('delay'), 'The text names a fault of the app, because an honest app always waits.'),
        S('8.25', 'Relay mode ws: the server connection ended, so the game waits', f'{GS}, "Events and the view on both sides", row "the service ends the signalling connection" (a game on the path ws goes to waiting-for-opponent, lost); "Sessions and reconnect"; P4 spec, "WebSocket relay", item "End"; ADR 0007 W-ENDED "traffic"; owner decisions R1, D11',
          gstate('lost', (ENDED['traffic'][0] + ' Your game with Grandma runs through this server, so it waits until you reconnect.',
                          ENDED['traffic'][1] + ' Dein Spiel mit Oma läuft über diesen Server, deshalb wartet es, bis du neu verbindest.'), ic='i-broken', chip='lost', trail=False),
          'With ws as the default relay (R1), a relayed game needs the signalling connection: when the service ends that connection, the game loses its session. '
          'Unlike 8.7, the game does not go on; the strip shows the lost connection to the opponent with "Reconnect", which also reconnects to the server. '
          'The second sentence of the note is new in this design.'),
        S('8.9', 'Relayed game reached its limit', f'ADR 0007 W-ENDED "relay limit"; close 4005; {GS}, waiting-for-opponent, cause relay-limit, "Draft texts for P6"',
          gstate('relay-limit', (rl[0] + WAITS[0], rl[1] + WAITS[1]), ic='i-broken'),
          'No automatic attempt after this end (owner decision D11); "Reconnect" is the way back, "End game" the way out.'),
        S('8.10', 'Opponent resigned: analysis back, continue or copy the link', f'{GS}, over, opponent-resigned; "Draft texts for P6"; "Hints and analysis"; "Continuing a position"; owner decisions R4, R8, R9',
          game_screen(game_conn('direct'), turn='over', result=result_card(f'{N0} resigned. You win.', f'{N1} hat aufgegeben. Du gewinnst.', 'The game ended after 13 plies.', 'Das Spiel endete nach 13 Halbzügen.')),
          'The result card uses the existing style. With the end of the game the engine help is back (R9): the advantage strip takes the slot of the line, and the stored guide level applies again. '
          '"Continue from here" opens the dialog of flow 11 at the last ply; "Copy link" copies the game address, which holds only the moves and the variant (R4, R8). '
          'The finished board is inert until the player continues.'),
        S('8.11', 'Opponent left the game', f'{GS}, over, opponent-left ("Ending a game": end with kind stopped); P4 spec, SessionState closed player-left',
          game_screen(game_conn('direct'), turn='over', result=result_card(f'{N0} left the game.', f'{N1} hat das Spiel verlassen.', 'The game ended without a result.', 'Das Spiel endete ohne Ergebnis.', sw='')),
          'The spec ends the game without a result (kind stopped), not as a loss. Its open question 5 asks the owner whether leaving should count as resignation.'),
        S('8.12', 'The two apps no longer agree on the moves', f'{GS}, over, desync; "Draft texts for P6"',
          game_screen(game_conn('direct'), turn='over', result=ended_card(f"The game ended because your app and {P0} app no longer agree on the moves.",
                                                                          f'Das Spiel wurde beendet, weil deine App und die App von {N1} sich über die Züge nicht mehr einig sind.')),
          'An error card in the slot of the notices, never a dialog (design-notes.md, "A notice has one place"). The heading says "has ended": '
          'the words "stopped" and "unterbrochen" belong only to a game that can go on.'),
        S('8.13', 'Checking that both boards match', f'{GS}, phase syncing; "Draft texts for P6"',
          game_screen(game_conn('direct'), status=('Checking that both boards match …', 'Prüfe, ob beide Bretter übereinstimmen …'), inert=True),
          'Each new session starts with this check, at most 15 seconds. The board carries the inert attribute, so it takes no move, and the status line says why.'),
        S('8.14', 'Your move is not confirmed yet', f'{GS}, playing with unconfirmed (10,000 ms without ACK); "Draft texts for P6"',
          gstate('direct', (f"{P0} app has not confirmed your move yet.", f'Die App von {N1} hat deinen Zug noch nicht bestätigt.'), ic='i-wait', turn='them'), ''),
        S('8.15', 'Connection lost, the app stopped trying', f'{GS}, waiting-for-opponent, cause lost, auto false (after 600,000 ms); "Draft texts for P6"',
          gstate('lost', lost_manual, ic='i-broken'),
          'After 10 minutes the host stops its automatic attempts. The strip looks the same as in 8.5; the note says that only "Reconnect" tries again.'),
        S('8.16', 'Game connection ended: too much traffic', f'{GS}, waiting-for-opponent, cause traffic (the TURN traffic monitor); P4 spec, "Monitor of the relayed path"',
          gstate('session-traffic', ('The app ended the game connection because it carried more data than a game needs.' + WAITS[0],
                                     'Die App hat die Spielverbindung beendet, weil sie mehr Daten übertragen hat, als ein Spiel braucht.' + WAITS[1]), ic='i-broken'),
          'This is the game\'s own connection through the relay, not the server connection of 8.7. No automatic attempt (owner decision D11).'),
        S('8.17', 'You hide from this contact', f'{GS}, waiting-for-opponent, cause hidden; "Draft texts for P6"',
          gstate('hidden', (f'You hide your presence from {N0}, so the game cannot connect. To go on, turn this off on the contact page.',
                            f'Du verbirgst deine Anwesenheit vor {N1}, deshalb kann das Spiel nicht verbinden. Um weiterzuspielen, schalte das auf der Kontaktseite aus.'), ic='p-hidden'),
          'The action slot holds the way on: a link to the contact page, where the switch is.'),
        S('8.18', 'Relay busy during a game', f'{GS}, waiting-for-opponent with relayBusy; "Try later" sets auto false; ADR 0007 W-RELAY-BUSY line B',
          relay_busy('B'),
          'The same dialog as 7.13, over the game screen. "Try later" stops the automatic attempts (8.15); "Play directly this time" reconnects on the direct path for this game.'),
        S('8.19', 'A stopped game in the lobby: Resume or End game', f'{GS}, "Reload, other tabs and suspended games"; "Draft texts for P6", row "suspended game"; owner decision D8',
          lobby('online', suspended=True),
          'A page load never resumes a game. After "Go online", the lobby shows the stored running game first; only a click on "Resume" loads it. '
          '"End game" asks first (8.20). Whether a manual resume is wanted at all is open question 1 of the spec.'),
        S('8.20', 'End the game? Confirmation', f'{GS}, "Draft texts for P6", last row; "Interplay with the offline default and the app shell", rule 1',
          confirm,
          'Shown before "End game", before "Go offline" and before "New game" while an online game runs, and before "End game" of a stopped game. Product: focus starts on Cancel.'),
        S('8.21', 'You resigned', f'{GS}, over, resigned; "Draft texts for P6"',
          game_screen(game_conn('direct'), turn='over', result=result_card(f'You resigned. {N0} wins.', f'Du hast aufgegeben. {N1} gewinnt.', 'The game ended after 13 plies.', 'Das Spiel endete nach 13 Halbzügen.', sw='b')), ''),
        S('8.22', 'You left the game', f'{GS}, over, left; "Draft texts for P6"',
          game_screen(game_conn('direct'), turn='over', result=result_card('You left the game.', 'Du hast das Spiel verlassen.', 'The game ended without a result.', 'Das Spiel endete ohne Ergebnis.', sw='')),
          'Seen after "End game" and its confirmation.'),
        S('8.23', 'The game ended because of an error in this app', f'{GS}, over, local-error; "Draft texts for P6"',
          game_screen(game_conn('direct'), turn='over', result=ended_card('The game ended because of an error in this app.', 'Das Spiel wurde wegen eines Fehlers in dieser App beendet.')),
          f'{N0} sees "left the game" (8.11).'),
    ]
    return dict(slug='08-game', title='8. Online game: connection status and endings',
                intro='The game screen of an online game adds one fixed strip: the path to the other player, and the "Reconnect" button whenever a connection ended (owner decision D11). '
                      'During a live game no engine helps either player; the help is back when the game ends (owner decision R9). '
                      'Phases, end reasons and draft texts come from the online-game spec (docs/plans/2026-12-10-online-game.spec.md, "What each side sees").',
                states=states)


# ================================================================== flow 9: settings

def menu_sheet():
    rows = ('<div class="ml-ol-rows">' + link_row(t('Online privacy', 'Online-Privatsphäre'), t('Online mode, hide your IP address, delete data', 'Online-Modus, IP-Adresse verbergen, Daten löschen'))
            + link_row(t('Privacy notice and imprint', 'Datenschutz und Impressum')) + '</div>')
    body = (f'<p class="ml-ol-muted">{t("Settings", "Einstellungen")}</p>{rows}'
            f'<p class="ml-ol-muted">{t("Move guides, last move, engine and the other settings follow below, as today.", "Zughilfen, letzter Zug, Engine und die übrigen Einstellungen folgen darunter wie bisher.")}</p>')
    return dialog(t('Menu', 'Menü'), body)


def flow9():
    from flows_a import privacy_settings
    reset = dialog(t('Reset online identity', 'Online-Identität zurücksetzen'),
                   f'<p>{t("Creates a new online identity and deletes all your contacts and open invites. Your general settings and games stay. Use this if you lost a device or a backup. Your contacts must add you again and should delete your old entry.", "Erstellt eine neue Online-Identität und löscht alle deine Kontakte und offenen Einladungen. Deine allgemeinen Einstellungen und Spiele bleiben. Nutze das, wenn du ein Gerät oder eine Sicherung verloren hast. Deine Kontakte müssen dich neu hinzufügen und sollten deinen alten Eintrag löschen.")}</p>',
                   pair(btn('Reset', 'Zurücksetzen', ic='i-key'), btn('Cancel', 'Abbrechen', attrs='data-autofocus')))
    states = [
        S('9.1', 'Menu of a phone: the entry "Online privacy"', 'ADR 0007 design rule 6; docs/web-ui.md, "Small screens and touch" (the menu holds the settings)',
          menu_sheet(),
          'The app has no settings page; settings live in the menu on a phone and in the side column on a desktop. The design adds one row there that opens the page "Online privacy".'),
        S('9.2', 'Online privacy: online mode on, this tab offline', 'ADR 0007 "Controls"; W-GLOBAL; W-OFF switch text; W-TAB',
          privacy_settings('on-offline'),
          'W-GLOBAL stands at the top, above the switch. The connection strip repeats "Go online" here (row S13). Each contact links to its page.'),
        S('9.3', 'Online privacy: IP address hidden, costs opened, relay mode ws (default)', 'ADR 0007 "Controls", row "Hide my IP address from other players" (relay mode ws) and its costs; ADR 0008; owner decisions R1, D12',
          privacy_settings('on-online', hide_ip=True, cost_open=True),
          'The costs are in plain words without numbers; the numbers (4 MB or 2 hours at a time, 16 MB a day per pair) live in layer 3. In mode ws no peer connection exists, '
          'so the second line can promise that the other player sees only an address of Cloudflare, not the address of this player. The texts of "What this costs" are new in this design; ADR 0007 gives the facts, not the wording.'),
        S('9.8', 'Online privacy: costs in relay mode turn', 'ADR 0007 "Controls", row "Hide my IP address from other players" (relay mode turn); ADR 0008 (switch back to turn); delegated decision 6e; owner decision D9',
          privacy_settings('on-online', hide_ip=True, cost_open=True, relay='turn'),
          'What the players see after the operator switches back to turn. Only the costs change: TURN sees both addresses, the other player sees a Cloudflare address, '
          'the daily limit is shared by all players, and two players behind one address get no relay (no_peer, line C of W-RELAY-BUSY).'),
        S('9.4', 'Online privacy: online mode paused after a material change', 'ADR 0007 rows S4, S11; W-CHANGE',
          privacy_settings('on-offline', paused=True),
          'The state word next to the switch says "Paused", not "On", and the switch\'s description says what pausing means and that the switch turns the mode off (row S11). '
          'The way to resume is a full-width button, "Review the change", that opens W-CHANGE (flow 2, 2.7); its target is 44 px high on every screen.'),
        S('9.5', 'Reset online identity: confirmation', 'ADR 0007 "Controls", row "Reset online identity"; W-RESET',
          reset, 'Product: focus starts on Cancel.'),
        S('9.6', 'Online privacy in a Safari tab on iPhone: storage warning', 'ADR 0007 W-IOS, row S2b, delegated decision 6d; contacts spec, storageRisk() "ios-safari-tab"',
          privacy_settings('on-offline', ios=True),
          'Besides the lobby line (4.9), the storage risk is also stated where the data are managed. It never blocks.'),
        S('9.7', 'Online privacy: online mode off', 'ADR 0007 "Controls", paragraph after the table',
          privacy_settings('off', stored=True), 'Same as 2.10, listed here for completeness of the settings page.'),
    ]
    return dict(slug='09-settings', title='9. Settings: Online privacy',
                intro='One page holds every global control of the online mode and links to each contact page (ADR 0007, design rule 6).',
                states=states)


# ================================================================== flow 10: errors and unavailable states

def flow10():
    from flows_a import lobby, invite_preparing
    limit = app(page(f'<h1 class="ml-ol-page__title">{t("Invite a contact", "Kontakt einladen")}</h1><div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">'
                     + msg(t('You have 96 contacts and open invites, the most this app keeps. Delete a contact or cancel an invite to add someone new.',
                             'Du hast 96 Kontakte und offene Einladungen, mehr hält diese App nicht. Lösche einen Kontakt oder zieh eine Einladung zurück, um jemanden neu hinzuzufügen.'), kind='bad', ic='i-alert', role='alert')
                     + f'<div class="ml-ol-stack">{btn("Back to the lobby", "Zurück zur Lobby")}</div></div></div>'), chip='online')
    blocked = app(page(f'<h1 class="ml-ol-page__title">{t("Online privacy", "Online-Privatsphäre")}</h1><div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">'
                       + msg(t('Deleting is not finished yet: another tab of this app still uses the data. Close the other tabs of this app; the deletion then finishes by itself.',
                               'Das Löschen ist noch nicht fertig: Ein anderer Tab dieser App nutzt die Daten noch. Schließe die anderen Tabs dieser App; dann wird das Löschen von selbst fertig.'), ic='i-wait')
                       + '</div></div>'), chip='offline', active='play')
    damaged = app(page(f'<h1 class="ml-ol-page__title">{t("Online", "Online")}</h1><div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">'
                       + msg(t('The online identity on this device is damaged, so the app cannot go online with it. Reset the online identity; then add your contacts again.',
                               'Die Online-Identität auf diesem Gerät ist beschädigt, deshalb kann die App damit nicht online gehen. Setze die Online-Identität zurück und füge deine Kontakte dann neu hinzu.'), kind='bad', ic='i-alert', role='alert')
                       + f'<div class="ml-ol-stack">{btn("Reset online identity", "Online-Identität zurücksetzen", kind="primary", ic="i-key")}</div></div></div>'), chip='offline')
    newer = app(page(f'<h1 class="ml-ol-page__title">{t("Online", "Online")}</h1><div class="ml-ol-cols ml-ol-cols--narrow"><div class="ml-ol-col">'
                     + msg(t('The online data on this device come from a newer version of the app. Reload the page to get that version.',
                             'Die Online-Daten auf diesem Gerät stammen aus einer neueren Version der App. Lade die Seite neu, um diese Version zu bekommen.'), ic='i-info')
                     + f'<div class="ml-ol-stack">{btn("Reload", "Neu laden", kind="primary", ic="i-reconnect")}</div></div></div>'), chip='offline')
    skipped = app(page(f'<h1 class="ml-ol-page__title">{t("Online", "Online")}</h1>{conn("online")}<div class="ml-ol-cols"><div class="ml-ol-col">'
                       + msg(t('2 contacts on this device are damaged and are not shown. Add them again to play them.',
                               '2 Kontakte auf diesem Gerät sind beschädigt und werden nicht angezeigt. Füge sie neu hinzu, um mit ihnen zu spielen.'), ic='i-alert')
                       + '<ul class="ml-ol-list">' + contact_item(NAME, 'online', True) + contact_item(('Office', 'Büro'), 'offline') + '</ul></div></div>'), chip='online')
    states = [
        S('10.1', 'Service unreachable', 'ADR 0007 rows S14, S18, W-ENDED "unreachable"; P4 spec, state unreachable (10 attempts without hello), "Presence"',
          lobby('unreachable'),
          'The app cannot tell a down server, a refused origin or a full server (HTTP 429 before the upgrade) from a network failure: a browser shows none of these codes. '
          'So "busy" and "cap reached" of the server look like this state. Presence is unknown and no contact offers "Challenge"; "Go offline" stops the attempts.'),
        S('10.2', 'Busy: the longest connect delay', 'P3 spec, "Connect delay" (up to 60 s); owner decision D10',
          lobby('wait-busy', n=58, total=60),
          'A busy server shows up as a long wait, never as an error. The screen reader hears the wait once, at its start; the running number is not a live region.'),
        S('10.3', 'Server storage for invites full: the app keeps trying', 'P3 spec, error mailbox_full (2,000 live mailboxes; retried)',
          invite_preparing(slow=True),
          'The invite write is retried with the stored bytes until the server accepts it or the deadline passes.'),
        S('10.4', 'Contact limit reached', 'contacts spec, createInvite "contact-limit" (contacts plus pairing records below 96)',
          limit, ''),
        S('10.5', 'Another device took over the connection', 'P4 spec, close 4000, state replaced, takeOver()',
          lobby('replaced'),
          'Happens with a copied browser profile or a restored backup that holds the same identity. Only a click reconnects; the other device then gets the same message. '
          '"Go offline" stands next to "Connect this tab". Presence is unknown, because this tab is not connected.'),
        S('10.6', 'Delete blocked by another tab', 'contacts spec, deleteAllOnlineData "blocked" (5,000 ms)',
          blocked, ''),
        S('10.7', 'Damaged online identity', 'contacts spec, health() "identity-damaged"',
          damaged, ''),
        S('10.8', 'Online data from a newer app version', 'contacts spec, health() "too-new"',
          newer, ''),
        S('10.9', 'Some contacts could not be loaded', 'contacts spec, health() skippedContacts; "Validation on load"',
          skipped, ''),
        S('10.10', 'Relay mode turn: daily limit for all players used up', 'ADR 0007 W-RELAY-BUSY line A (relay mode turn); ADR 0008; owner decision 6e (200 credentials a day), D9 (10 in 600 s, line B)',
          relay_busy('A'), 'The same dialog as 7.12; listed here because it is the "cap reached" of the relay.'),
    ]
    return dict(slug='10-errors', title='10. Errors and unavailable states',
                intro='What the user sees when the service, the server storage or the device data do not cooperate. Each message says what happened and what to do.',
                states=states)
