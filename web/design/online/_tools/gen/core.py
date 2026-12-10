"""Helpers of the design generator: bilingual text, icons, board, QR placeholder, product components.

The generator writes static HTML. Every visible text exists in English and German side by side;
online.css hides the inactive language.
"""
import itertools
import random

# ---------------------------------------------------------------- text

def t(en, de):
    """Inline text in both languages."""
    return f'<span data-l="en" lang="en">{en}</span><span data-l="de" lang="de">{de}</span>'


def tb(en, de, tag='div', cls=''):
    """A block element per language (for content whose structure differs)."""
    c = f' class="{cls}"' if cls else ''
    return f'<{tag}{c} data-l="en" lang="en">{en}</{tag}><{tag}{c} data-l="de" lang="de">{de}</{tag}>'


# the sample contacts: labels a player would type, no personal names
NAME = ('Grandma', 'Oma')
NAME_POSS = ("Grandma's", 'Omas')
ORIGIN = 'game.example'  # stands for <app origin>; .example is a reserved domain (RFC 2606)

_ids = itertools.count(1)


def uid(prefix='x'):
    return f'{prefix}{next(_ids)}'


def hidden_label(en, de):
    """An accessible name in both languages: aria-labelledby points here; only the active language counts."""
    lid = uid('lbl')
    return lid, f'<span class="ml-visually-hidden" id="{lid}">{t(en, de)}</span>'


# ---------------------------------------------------------------- icons
# The first part is the sprite of the app (web/src/ui/sprite.ts, as of 2026-12-10); the rest is new.
APP_SPRITE = '''<radialGradient id="ml-plate" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="250"><stop offset="0" class="ml-stop-glow"/><stop offset="1" class="ml-stop-star"/></radialGradient><radialGradient id="ml-grad-a" cx="0.36" cy="0.3" r="0.78"><stop offset="0" class="ml-stop-a-hi"/><stop offset="0.45" class="ml-stop-a"/><stop offset="1" class="ml-stop-a-lo"/></radialGradient><radialGradient id="ml-grad-b" cx="0.36" cy="0.3" r="0.78"><stop offset="0" class="ml-stop-b-hi"/><stop offset="0.45" class="ml-stop-b"/><stop offset="1" class="ml-stop-b-lo"/></radialGradient><g id="ml-piece-a"><circle class="ml-piece__shadow" cy="2" r="13.5"/><circle class="ml-piece__body--a" r="13.5"/><ellipse class="ml-piece__shine" cx="-4.8" cy="-6.4" rx="3.6" ry="2.1" transform="rotate(-32 -4.8 -6.4)"/></g><g id="ml-piece-b"><circle class="ml-piece__shadow" cy="2" r="13.5"/><circle class="ml-piece__body--b" r="13.5"/><circle class="ml-piece__mark" r="6.2"/><ellipse class="ml-piece__shine" cx="-4.8" cy="-6.4" rx="3.6" ry="2.1" transform="rotate(-32 -4.8 -6.4)"/></g><g id="i-plus"><path d="M12 5v14M5 12h14"/></g><g id="i-undo"><path d="M8 5 3 10l5 5"/><path d="M3 10h11a5.5 5.5 0 0 1 0 11h-3"/></g><g id="i-play"><path d="M8 5l11 7-11 7z"/></g><g id="i-offline"><rect x="4" y="5" width="16" height="11" rx="2"/><path d="M9 20h6M12 16v4"/></g><g id="i-online"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3.2 3 3.2 15 0 18M12 3c-3.2 3-3.2 15 0 18"/></g><g id="i-close"><path d="M6 6l12 12M18 6 6 18"/></g><g id="i-check"><path d="M5 12.5l4.5 4.5L19 7.5"/></g><g id="i-alert"><path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.2v.3"/></g><g id="i-copy"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></g><g id="i-info"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.8v.3"/></g><g id="i-wait"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></g><g id="i-menu"><path d="M4 7h16M4 12h16M4 17h16"/></g><g id="i-ext"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></g>'''

LANTERN = '<path d="M9.5 4.8a2.5 2.5 0 0 1 5 0"/><path d="M8 4.8h8l1.6 2.7H6.4z"/><path d="M7.4 7.5h9.2v9.8a2.4 2.4 0 0 1-2.4 2.4H9.8a2.4 2.4 0 0 1-2.4-2.4z"/><path d="M9 21.2h6"/>'
NEW_SPRITE = (
    # the lantern: offline (empty), online (lit, with rays), out (slashed)
    f'<g id="i-lantern-off">{LANTERN}<path d="M12 14.6v2"/></g>'
    f'<g id="i-lantern-on">{LANTERN}<path d="M12 9.6c1.9 2 2.6 3.5 2.6 4.8a2.6 2.6 0 0 1-5.2 0c0-1.3.7-2.8 2.6-4.8z" fill="currentColor"/></g>'
    f'<g id="i-lantern-out">{LANTERN}<path d="M3 3.5l18 17"/></g>'
    # the path between two players: direct, through a server, interrupted, broken
    '<g id="i-direct"><circle cx="5" cy="12" r="3"/><circle cx="19" cy="12" r="3"/><path d="M8 12h8"/></g>'
    '<g id="i-relay"><circle cx="4.5" cy="17" r="2.8"/><circle cx="19.5" cy="17" r="2.8"/><rect x="9.5" y="3.5" width="5" height="5" rx="1"/><path d="M6.4 15 10.3 8.6M13.7 8.6l3.9 6.4"/></g>'
    '<g id="i-interrupted"><circle cx="5" cy="12" r="3"/><circle cx="19" cy="12" r="3"/><path d="M8.2 12h1.4M11.3 12h1.4M14.4 12h1.4"/></g>'
    '<g id="i-broken"><circle cx="5" cy="12" r="3"/><circle cx="19" cy="12" r="3"/><path d="M8 12h2.2M13.8 12H16M10.6 16l2.8-8"/></g>'
    # presence glyphs
    '<g id="p-online"><circle cx="12" cy="12" r="6"/></g>'
    '<g id="p-offline"><circle cx="12" cy="12" r="6"/></g>'
    '<g id="p-probing"><circle cx="12" cy="12" r="6" stroke-dasharray="2.4 2.4"/></g>'
    '<g id="p-unavailable"><circle cx="12" cy="12" r="7"/><path d="M8 12h8"/></g>'
    '<g id="p-hidden"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.5"/><path d="M4 4l16 16"/></g>'
    '<g id="p-unknown"><circle cx="12" cy="12" r="6"/><path d="M9.5 12h5"/></g>'
    # other new icons
    '<g id="i-chevron"><path d="M9 6l6 6-6 6"/></g>'
    '<g id="i-back"><path d="M15 6l-6 6 6 6"/></g>'
    '<g id="i-reconnect"><path d="M19.5 9.5A8 8 0 0 0 5.2 7.6L4 9M4 4.5V9h4.5"/><path d="M4.5 14.5a8 8 0 0 0 14.3 1.9L20 15M20 19.5V15h-4.5"/></g>'
    '<g id="i-share"><path d="M12 3.5v11M8 7.5l4-4 4 4"/><path d="M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/></g>'
    '<g id="i-qr"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2M20 14v6h-4M14 18v2"/></g>'
    '<g id="i-userplus"><circle cx="10" cy="8" r="3.5"/><path d="M3.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6"/></g>'
    '<g id="i-trash"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/></g>'
    '<g id="i-edit"><path d="M4 20h4L19 9l-4-4L4 16z"/></g>'
    '<g id="i-flag"><path d="M5 21V4M5 4.5h11l-2 4 2 4H5"/></g>'
    '<g id="i-door"><path d="M13 4H6v16h7M10 12h10M17 9l3 3-3 3"/></g>'
    '<g id="i-paste"><rect x="5.5" y="4.5" width="13" height="16" rx="2"/><path d="M9 4.5V3h6v1.5M9 11h6M9 15h4"/></g>'
    '<g id="i-key"><circle cx="8" cy="15" r="4"/><path d="M11 12l8.5-8.5M16 7l2.5 2.5"/></g>'
    '<g id="i-shield"><path d="M12 3l7.5 3v5.5c0 4.5-3.3 8-7.5 9.5-4.2-1.5-7.5-5-7.5-9.5V6z"/></g>'
    '<g id="i-phone"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></g>'
    # continuing a position: a line of moves that forks off (continued game), a fresh start (new game)
    '<g id="i-branch"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10M18 11c0 4-6 3-11.2 6.6"/></g>'
    '<g id="i-new"><circle cx="12" cy="12" r="8.5"/><path d="M12 8v8M8 12h8"/></g>'
    '<g id="i-users"><circle cx="8.5" cy="8" r="3"/><circle cx="16.5" cy="9" r="2.5"/><path d="M3 19.5a5.5 5.5 0 0 1 11 0M14.5 14.6a4.5 4.5 0 0 1 6.5 4"/></g>'
    '<g id="i-engine"><rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.5"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/></g>'
    '<g id="i-games"><rect x="4" y="4" width="16" height="5" rx="1.2"/><rect x="4" y="10.5" width="16" height="5" rx="1.2"/><path d="M4 18.5h16"/></g>'
    '<g id="i-link"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2"/></g>'
)


def sprite():
    return ('<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>'
            + APP_SPRITE + NEW_SPRITE + board_symbol() + '</defs></svg>')


def icon(name, cls='ml-icon'):
    return f'<svg class="{cls}" viewBox="0 0 24 24" aria-hidden="true"><use href="#{name}"/></svg>'


def swatch(side):
    return f'<svg class="ml-swatch" viewBox="-16 -16 32 32" aria-hidden="true"><use href="#ml-piece-{side}"/></svg>'


# ---------------------------------------------------------------- board
# 121 cells: the union of the two big triangles (docs/rules.md); x = sqrt(3)*20*(q + r/2), y = 30*r.

def cells():
    out = []
    for r in range(-8, 9):
        for q in range(-8, 9):
            s = -q - r
            up = q >= -4 and r >= -4 and s >= -4
            down = q <= 4 and r <= 4 and s <= 4
            if up or down:
                out.append((q, r))
    return out


def xy(q, r):
    return round(3 ** 0.5 * 20 * (q + r / 2), 2), 30 * r


def board_symbol():
    plate = 'M0-240L207.85 120L-207.85 120Z M0 240L-207.85-120L207.85-120Z'
    parts = [f'<g id="ol-board"><path class="ml-board__plate-edge" d="{plate}"/><path class="ml-board__plate-fill" d="{plate}"/><g>']
    for q, r in cells():
        x, y = xy(q, r)
        cls = 'ml-socket'
        if r <= -5:
            cls += ' ml-socket--goal-a'
        elif r >= 5:
            cls += ' ml-socket--goal-b'
        parts.append(f'<circle class="{cls}" cx="{x}" cy="{y}" r="11.5"/>')
    parts.append('</g></g>')
    return ''.join(parts)


def _corner(top):
    rs = range(-8, -4) if top else range(5, 9)
    return [(q, r) for (q, r) in cells() if r in rs]


def _position(pos):
    """Sample positions. 'early': a few plies in (the running game of the flows). 'mid': the position at ply 9
    that the continued games of flows 7, 11 and 12 start from."""
    a = _corner(False)
    b = _corner(True)
    if pos == 'mid':
        a = [c for c in a if c not in ((-1, 5), (-2, 5), (-2, 6), (-3, 6))] + [(-1, 3), (0, 1), (-2, 2), (1, 0)]
        b = [c for c in b if c not in ((1, -5), (2, -6), (2, -5), (3, -6))] + [(1, -3), (2, -2), (0, -1), (3, -3)]
        return a, b, ((3, -6), (3, -5), (3, -3))
    a = [c for c in a if c not in ((-1, 5), (-2, 6))] + [(-1, 3), (0, 1)]
    b = [c for c in b if c not in ((1, -5), (2, -6))] + [(1, -3), (2, -2)]
    return a, b, ((2, -6), (2, -4), (2, -2))


def board(label_en='Board', label_de='Spielbrett', inert=False, trail=True, pos='early', targets=False, cls_extra=''):
    """The board. targets: the guide level "Targets" with a selected marble and its legal targets (no engine work)."""
    a, b, path = _position(pos)
    pieces = ''.join(f'<use href="#ml-piece-a" x="{xy(q, r)[0]}" y="{xy(q, r)[1]}"/>' for q, r in a)
    pieces += ''.join(f'<use href="#ml-piece-b" x="{xy(q, r)[0]}" y="{xy(q, r)[1]}"/>' for q, r in b)
    tr = ''
    if trail:
        (x1, y1), (xm, ym), (x2, y2) = (xy(*c) for c in path)
        tr = (f'<g class="ml-trail ml-trail--b"><circle class="ml-trail__origin" cx="{x1}" cy="{y1}" r="15"/>'
              f'<path class="ml-trail__line" d="M{x1} {y1}L{xm} {ym}L{x2} {y2}"/>'
              f'<circle class="ml-trail__dest" cx="{x2}" cy="{y2}" r="16.5"/></g>')
    tg = ''
    if targets:
        sx, sy = xy(0, 1)
        tg = f'<circle class="ml-ol-sel" cx="{sx}" cy="{sy}" r="17"/>' + ''.join(
            f'<circle class="ml-ol-target" cx="{xy(q, r)[0]}" cy="{xy(q, r)[1]}" r="6"/>' for q, r in ((0, 0), (-1, 1), (1, -1)))
    cls = 'ml-board__svg is-inert' if inert else 'ml-board__svg'
    lid, lab = hidden_label(label_en, label_de)
    ina = ' inert' if inert else ''
    extra = f' {cls_extra}' if cls_extra else ''
    return (f'<div class="ml-board{extra}"{ina}>{lab}<svg class="{cls}" viewBox="-234 -266 468 532" role="img" '
            f'aria-labelledby="{lid}" xmlns="http://www.w3.org/2000/svg"><use href="#ol-board"/>{tr}<g>{pieces}</g>{tg}</svg></div>')


# ---------------------------------------------------------------- continuing a position (owner decisions R4, R5)

def kind_marker(kind, ply=None):
    """NEW or CONTINUED, the first thing a challenge says (owner decision R5). Shape, fill and words differ:
    a new game is an outlined label with a plus, a continued game a solid label with a fork and the ply."""
    if kind == 'new':
        return f'<p class="ml-ol-kind ml-ol-kind--new">{icon("i-new")}<span>{t("New game", "Neues Spiel")}</span></p>'
    return (f'<p class="ml-ol-kind ml-ol-kind--continued">{icon("i-branch")}<span>{t("Continued game", "Fortgesetztes Spiel")}</span>'
            f'<span class="ml-ol-kind__ply">{t(f"from ply {ply}", f"ab Halbzug {ply}")}</span></p>')


def preview(ply, label=('Start position', 'Startstellung'), pos='mid'):
    """A small, inert board of a start position with its ply in the corner (the incoming continued challenge, the dialog)."""
    en, de = label
    return (f'<figure class="ml-ol-preview">{board(f"{en} at ply {ply}", f"{de} bei Halbzug {ply}", inert=True, trail=False, pos=pos, cls_extra="ml-ol-preview__board")}'
            f'<figcaption class="ml-ol-preview__ply" aria-hidden="true">{t(f"Ply {ply}", f"Halbzug {ply}")}</figcaption></figure>')


def stepper(k, n):
    """The step control of the dialog "Continue this game?" (game spec, "Continuing a position"): Ply k of n, Back, Forward.
    The value is an <output>, so the new ply is announced after each step; a step is the user's own action."""
    back_dis = ' disabled' if k == 0 else ''
    fwd_dis = ' disabled' if k >= n else ''
    lid, lab = hidden_label('Choose the ply to continue from', 'Halbzug wählen, ab dem es weitergeht')
    return (f'{lab}<div class="ml-ol-stepper" role="group" aria-labelledby="{lid}">'
            f'<output class="ml-ol-stepper__value">{t(f"Ply {k} of {n}", f"Halbzug {k} von {n}")}</output>'
            f'<button type="button" class="ml-btn ml-ol-stepper__back"{back_dis}>{icon("i-back")}<span>{t("Back", "Zurück")}</span></button>'
            f'<button type="button" class="ml-btn ml-ol-stepper__fwd"{fwd_dis}><span>{t("Forward", "Vor")}</span>{icon("i-chevron")}</button></div>')


def adv_strip(en, de, frac=0.62):
    """The advantage strip of the app (web/src/ui/AdvantageBar.tsx), shown in a finished game and in a continuation (R9).
    frac: where the fill ends, 0.5 is even; above 0.5 the person (amber, right end) leads."""
    left = min(frac, 0.5) * 100
    width = abs(frac - 0.5) * 100
    side = 'a' if frac >= 0.5 else 'b'
    lid, lab = hidden_label(f'Advantage: {en}', f'Vorteil: {de}')
    return (f'<div class="ml-play__adv"><div class="ml-advantage" data-state="value">{lab}'
            f'<p class="ml-advantage__text" aria-hidden="true"><span class="ml-advantage__heading">{t("Advantage", "Vorteil")}: </span>{t(en, de)}</p>'
            f'<div class="ml-advantage__gauge">{swatch("b")}<div class="ml-advantage__track" role="img" aria-labelledby="{lid}">'
            f'<div class="ml-advantage__fill" data-fill="{side}" style="inset-inline-start:{left:.0f}%;inline-size:{width:.0f}%"></div>'
            f'<div class="ml-advantage__centre"></div></div>{swatch("a")}</div></div></div>')


NO_HINTS = ('Hints and analysis are off while you play against a person. They come back when the game is over, or when you continue from a position.',
            'Hinweise und Analyse sind aus, solange du gegen einen Menschen spielst. Sie sind wieder da, wenn das Spiel vorbei ist oder du ab einer Stellung weiterspielst.')


def no_hints():
    """The line in the slot of the advantage strip during a live game against a person (game spec, "Hints and analysis"; R9).
    It takes the strip's place, so the board does not move when the game ends and the strip comes back."""
    return f'<div class="ml-play__adv ml-ol-nohints" role="note">{icon("i-info")}<p>{t(*NO_HINTS)}</p></div>'


# ---------------------------------------------------------------- QR placeholder
# Not a readable code: finder patterns, timing lines and random modules at the size of a version-8 code
# (49 modules), the size that ADR 0006 gives for a link of 152 bytes. contacts/qr.ts draws the real one.

def qr_svg(label_en, label_de):
    n = 49
    rnd = random.Random(20261210)
    m = [[rnd.random() < 0.47 for _ in range(n)] for _ in range(n)]

    def finder(r0, c0):
        for r in range(-1, 8):
            for c in range(-1, 8):
                rr, cc = r0 + r, c0 + c
                if 0 <= rr < n and 0 <= cc < n:
                    ring = max(abs(r - 3), abs(c - 3))
                    m[rr][cc] = ring in (0, 1, 3) and 0 <= r < 7 and 0 <= c < 7
    finder(0, 0)
    finder(0, n - 7)
    finder(n - 7, 0)
    for i in range(8, n - 8):
        m[6][i] = i % 2 == 0
        m[i][6] = i % 2 == 0
    # alignment patterns of version 8: centres 6, 24, 42
    for r0 in (24, 42):
        for c0 in (6, 24, 42):
            if (r0, c0) == (42, 6):
                continue
            for r in range(-2, 3):
                for c in range(-2, 3):
                    m[r0 + r][c0 + c] = max(abs(r), abs(c)) != 1
    m[24][6] = m[24][6]
    d = ''.join(f'M{c + 4} {r + 4}h1v1h-1z' for r in range(n) for c in range(n) if m[r][c])
    size = n + 8
    lid, lab = hidden_label(label_en, label_de)
    return (lab + f'<svg viewBox="0 0 {size} {size}" role="img" aria-labelledby="{lid}" xmlns="http://www.w3.org/2000/svg">'
            f'<rect width="{size}" height="{size}" fill="#fff"/>'
            f'<path d="{d}" fill="#000"/></svg>')


# ---------------------------------------------------------------- product components

def btn(en, de, kind='', ic=None, attrs=''):
    cls = 'ml-btn' + (f' ml-btn--{kind}' if kind else '')
    i = icon(ic) if ic else ''
    return f'<button type="button" class="{cls}"{(" " + attrs) if attrs else ""}>{i}<span>{t(en, de)}</span></button>'


def link(en, de, href='#', cls=''):
    c = f' class="{cls}"' if cls else ''
    return f'<a href="{href}"{c}>{t(en, de)}</a>'


CHIP = {
    'offline': ('i-lantern-off', 'Offline', 'Offline', ''),
    'connecting': ('i-wait', 'Connecting', 'Verbindet', ''),
    'online': ('i-lantern-on', 'Online', 'Online', ' ml-ol-chip--online'),
    'lost': ('i-lantern-out', 'Not connected', 'Nicht verbunden', ''),
}


def header(active='online', chip='offline', nav=True):
    ic, en, de, extra = CHIP[chip]
    items = [('play', 'Play', 'Spielen'), ('online', 'Online', 'Online'), ('bench', 'Benchmark', 'Benchmark'), ('about', 'About', 'Info')]
    navh = ''
    if nav:
        nid, nlab = hidden_label('Main navigation', 'Hauptnavigation')
        navh = nlab + f'<nav class="ml-nav" aria-labelledby="{nid}">' + ''.join(
            f'<a class="ml-nav__link" href="#"{" aria-current=\"page\"" if k == active else ""}>{t(e, d)}</a>' for k, e, d in items) + '</nav>'
    seg = ('<span data-l="en"><span class="ml-seg" role="group" aria-label="Language"><button type="button" class="ml-seg__opt" aria-pressed="false" lang="de">DE</button>'
           '<button type="button" class="ml-seg__opt" aria-pressed="true" lang="en">EN</button></span></span>'
           '<span data-l="de"><span class="ml-seg" role="group" aria-label="Sprache"><button type="button" class="ml-seg__opt" aria-pressed="true" lang="de">DE</button>'
           '<button type="button" class="ml-seg__opt" aria-pressed="false" lang="en">EN</button></span></span>')
    return (f'<header class="ml-header"><a class="ml-brand" href="#"><img class="ml-brand__mark" src="../logo/logo.svg" alt="" width="32" height="32">'
            f'<span>Marble Lantern</span></a>{navh}<div class="ml-header__tools">'
            f'<span class="ml-badge ml-ol-chip{extra}">{icon(ic)}<span class="ml-ol-chip__text">{t(en, de)}</span></span>{seg}</div></header>')


def app(body, active='online', chip='offline', nav=True, head=True):
    h = header(active, chip, nav) if head else ''
    return f'<div class="ml-app">{h}{body}</div>'


def ring(n, frac):
    c = 2 * 3.14159 * 17
    return (f'<svg class="ml-ol-ring" viewBox="0 0 40 40" aria-hidden="true"><circle class="ml-ol-ring__track" cx="20" cy="20" r="17"/>'
            f'<circle class="ml-ol-ring__fill" cx="20" cy="20" r="17" stroke-dasharray="{c * frac:.1f} {c:.1f}"/></svg>'
            f'<span class="ml-ol-ring__num" aria-hidden="true">{n}</span>')


def _wait_text(n):
    return t(f'Please wait {n} seconds. The server spaces out new connections and waits longer when many players connect at the same time.',
             f'Bitte warte noch {n} Sekunden. Der Server verteilt neue Verbindungen und lässt länger warten, wenn viele Spieler gleichzeitig verbinden.')


RECONNECT = ('Reconnect', 'Neu verbinden')
GO_ONLINE = ('Go online', 'Online gehen')
GO_OFFLINE = ('Go offline', 'Offline gehen')

# W-ENDED of ADR 0007, one line per cause of row S18 (without the button, which the strip adds)
ENDED = {
    'idle': ('You were disconnected after 30 minutes without activity.', 'Die Verbindung wurde nach 30 Minuten ohne Aktivität getrennt.'),
    'traffic': ('The server ended the connection because the app sent more data than a game needs.',
                'Der Server hat die Verbindung beendet, weil die App mehr Daten gesendet hat, als ein Spiel braucht.'),
    'delay': ('The server ended the connection because the app did not wait. This is a fault of the app.',
              'Der Server hat die Verbindung beendet, weil die App nicht gewartet hat. Das ist ein Fehler der App.'),
    'relay-limit': ('The game reached the time or data limit of the Cloudflare server. These limits start again at 01:00 at the latest; before then, a new game through this server can fail.',
                    'Das Spiel hat das Zeit- oder Datenlimit des Cloudflare-Servers erreicht. Diese Limits beginnen spätestens um 01:00 Uhr neu; bis dahin kann ein neues Spiel über diesen Server scheitern.'),
}

# The states of the signalling connection in which the tab is activated but not connected: presence is unknown
# and no challenge can start (P4 spec, "Presence"; game spec, rule 1).
NOT_CONNECTED = ('wait', 'wait-busy', 'lost', 'unreachable', 'idle', 'traffic', 'delay', 'relay-limit', 'replaced')


def _strip_spec(state, n, total, name):
    """What the strip shows in a state: icon, title, detail, the sentence for the announcer, buttons, flags.

    Titles and details are (en, de) pairs; detail may also be ready HTML (key 'detail_html').
    The announcer sentence uses the starting value of a countdown, never the running one."""
    s = dict(ic=None, iconhtml='', title=None, detail=None, detail_html='', live=None, acts=[], needs=False, busy=False)
    off = btn(*GO_OFFLINE)
    if state == 'offline':
        s.update(ic='i-lantern-off', title=('You are offline', 'Du bist offline'),
                 detail=('The app starts offline each time you open it.', 'Die App startet jedes Mal offline, wenn du sie öffnest.'),
                 acts=[btn(*GO_ONLINE, kind='primary')])
    elif state in ('wait', 'wait-busy'):
        s.update(busy=state == 'wait-busy', iconhtml=ring(n, 1 - n / total), title=('Connecting', 'Verbindung wird aufgebaut'),
                 detail_html=(f'<span class="ml-ol-wait">{_wait_text(n)}'
                              f'<progress class="ml-ol-progress" max="{total}" value="{total - n}" aria-hidden="true"></progress></span>'),
                 live=(f'Connecting. Please wait {total} seconds.', f'Verbindung wird aufgebaut. Bitte warte noch {total} Sekunden.'),
                 acts=[off])
    elif state == 'online':
        s.update(ic='i-lantern-on', title=('You are online', 'Du bist online'),
                 detail=('Your contacts can see that you are online.', 'Deine Kontakte sehen, dass du online bist.'), acts=[off])
    elif state == 'online-lobby':
        s.update(ic='i-lantern-on', title=('You are online', 'Du bist online'),
                 detail=('Your contacts see you online while the lobby is open.', 'Deine Kontakte sehen dich online, solange die Lobby offen ist.'), acts=[off])
    elif state == 'lost':
        s.update(needs=True, ic='i-lantern-out', title=('Connection lost', 'Verbindung abgebrochen'),
                 detail=(f'The connection was lost. The app tries again in {n} seconds.', f'Die Verbindung ist abgebrochen. Die App versucht es in {n} Sekunden noch einmal.'),
                 live=(f'Connection lost. The app tries again in {total} seconds.', f'Verbindung abgebrochen. Die App versucht es in {total} Sekunden noch einmal.'),
                 acts=[btn(*RECONNECT, ic='i-reconnect'), off])
    elif state == 'unreachable':
        s.update(needs=True, ic='i-lantern-out', title=('Not connected', 'Nicht verbunden'),
                 detail=('The app could not reach the server.', 'Die App hat den Server nicht erreicht.'),
                 acts=[btn(*RECONNECT, kind='primary', ic='i-reconnect'), off])
    elif state in ENDED:
        s.update(needs=True, ic='i-lantern-out', title=('Not connected', 'Nicht verbunden'), detail=ENDED[state],
                 acts=[btn(*RECONNECT, kind='primary', ic='i-reconnect'), off])
    elif state == 'follower':
        s.update(ic='i-lantern-on', title=('Online through another tab', 'Online über einen anderen Tab'),
                 # W-TAB line 3 of ADR 0007 (revised 2026-12-10 for R7: the game in the other tab stops and can be resumed here)
                 detail=('You are online through another tab of this app. Games run in that tab. If you play here, a game in the other tab stops, and you can resume it here.',
                         'Du bist über einen anderen Tab dieser App online. Spiele laufen in dem anderen Tab. Wenn du hier spielst, hält ein Spiel im anderen Tab an, und du kannst es hier fortsetzen.'),
                 acts=[btn('Play online in this tab', 'In diesem Tab online spielen'), off])
    elif state == 'leader-gone':
        s.update(needs=True, ic='i-lantern-off', title=('This tab is offline now', 'Dieser Tab ist jetzt offline'),
                 detail=('The other tab that kept this app online is closed or offline.', 'Der andere Tab, über den diese App online war, ist geschlossen oder offline.'),
                 acts=[btn(*GO_ONLINE, kind='primary')])
    elif state == 'replaced':
        s.update(needs=True, ic='i-lantern-out', title=('Online somewhere else', 'Woanders online'),
                 detail=('Another device or browser uses the same online identity and took over the connection. This tab is not connected.',
                         'Ein anderes Gerät oder ein anderer Browser nutzt dieselbe Online-Identität und hat die Verbindung übernommen. Dieser Tab ist nicht verbunden.'),
                 acts=[btn('Connect this tab', 'Diesen Tab verbinden', kind='primary'), off])
    else:
        raise ValueError(state)
    return s


def _announce(en, de):
    """The page's one polite announcer (modern-web-guidance "accessibility", section 8: one polite region per page).
    The gallery draws it next to the strip with the sentence of the last state change; the countdown never enters it."""
    return f'<p class="ml-visually-hidden" role="status">{t(en, de)}</p>'


def _live_of(s):
    if s['live']:
        return s['live']
    if s['detail']:
        return (s['title'][0] + '. ' + s['detail'][0], s['title'][1] + '. ' + s['detail'][1])
    return s['title']


def conn(state, n=3, total=None, compact=False, name=NAME):
    """The connection strip of the signalling connection: the fixed element of owner decisions D10 and D11.

    full form (lobby, Online privacy, join page) and compact form (every other screen that holds the connection:
    invite, code comparison, challenge dialogs). The strip is a region named by its title, not a live region;
    the announcer beside it gets one sentence per state change."""
    total = n if total is None else total
    s = _strip_spec(state, n, total, name)
    if compact and state in ('online', 'online-lobby'):
        s['detail'] = None  # the compact form of a calm state is one line: the title and "Go offline"
    tid = uid('conn')
    iconhtml = s['iconhtml'] or icon(s['ic'])
    det = s['detail_html'] or (t(*s['detail']) if s['detail'] else '')
    det = f'<span class="ml-ol-conn__detail">{det}</span>' if det else ''
    acts = ''.join(s['acts'])
    actc = f'<div class="ml-ol-conn__act">{acts}</div>'
    cls = 'ml-ol-conn' + (' ml-ol-conn--compact' if compact else '')
    attrs = (' data-needs-user' if s['needs'] else '') + (' data-busy' if s['busy'] else '')
    return (f'<section class="{cls}" aria-labelledby="{tid}"{attrs}><span class="ml-ol-conn__icon">{iconhtml}</span>'
            f'<span class="ml-ol-conn__text"><span class="ml-ol-conn__title" id="{tid}">{t(*s["title"])}</span>{det}</span>{actc}</section>'
            + _announce(*_live_of(s)))


# ---------------------------------------------------------------- the strip of the game screen
# One row of a fixed height on every width: icon, a short title of at most two lines, one action slot.
# The explanation of a state stands in a note below the action bar (game_note), so no change of state
# moves the board, the status line or the action bar (review finding of 2026-12-10, "fixed height").

GAME_STRIP = {
    # state: (icon, title en, title de, action)
    'direct': ('i-direct', 'Direct connection to {0}', 'Direkte Verbindung zu {1}', None),
    'relay': ('i-relay', 'Via Cloudflare', 'Über Cloudflare', None),
    'interrupted': ('i-interrupted', 'Connection interrupted', 'Verbindung unterbrochen', None),
    'lost': ('i-broken', 'Connection to {0} lost', 'Verbindung zu {1} abgebrochen', 'reconnect'),
    'session-traffic': ('i-broken', 'Game connection ended', 'Spielverbindung beendet', 'reconnect'),
    'relay-limit': ('i-broken', 'Server limit reached', 'Limit des Servers erreicht', 'reconnect'),
    'hidden': ('p-hidden', 'You hide from {0}', 'Du verbirgst dich vor {1}', 'contact'),
    'srv-ended': ('i-direct', 'Direct connection to {0}', 'Direkte Verbindung zu {1}', 'reconnect'),
    'game-wait': (None, 'Connecting. Please wait {n} seconds.', 'Verbindung wird aufgebaut. Bitte warte noch {n} Sekunden.', None),
}


def game_conn(state, note=None, n=3, total=None, name=NAME):
    """The strip of the game screen. note: the (en, de) explanation that game_note shows; the announcer reads title and note."""
    total = n if total is None else total
    ic, ten, tde, act = GAME_STRIP[state]
    title_en, title_de = ten.format(name[0], name[1], n=n), tde.format(name[0], name[1], n=n)
    live_en, live_de = ten.format(name[0], name[1], n=total), tde.format(name[0], name[1], n=total)
    if note:
        live_en, live_de = live_en + '. ' + note[0], live_de + '. ' + note[1]
    iconhtml = ring(n, 1 - n / total) if state == 'game-wait' else icon(ic)
    a = ''
    if act == 'reconnect':
        a = btn(*RECONNECT, kind='primary', ic='i-reconnect')
    elif act == 'contact':
        a = f'<a class="ml-btn" href="#">{t("Contact page", "Kontaktseite")}</a>'
    tid = uid('conn')
    needs = ' data-needs-user' if act else ''
    return (f'<section class="ml-ol-conn ml-ol-conn--game" aria-labelledby="{tid}"{needs}><span class="ml-ol-conn__icon">{iconhtml}</span>'
            f'<span class="ml-ol-conn__text"><span class="ml-ol-conn__title" id="{tid}">{t(title_en, title_de)}</span></span>'
            f'<div class="ml-ol-conn__act">{a}</div></section>' + _announce(live_en, live_de))


def game_note(en, de, ic='i-info'):
    """The explanation of the game strip's state, below the action bar."""
    return f'<div class="ml-ol-msg ml-ol-gamenote" role="note">{icon(ic)}<div class="ml-ol-msg__body"><p>{t(en, de)}</p></div></div>'


def presence(kind):
    words = {
        'online': ('Online', 'Online'),
        'offline': ('Offline', 'Offline'),
        'probing': ('Checking …', 'Wird geprüft …'),
        'unavailable': ("Can't be reached right now", 'Gerade nicht erreichbar'),
        'hidden': ('Hidden from each other', 'Ihr seid voreinander verborgen'),
        'unknown': ('Not known while you are offline', 'Unbekannt, solange du offline bist'),
        'unknown-nc': ('Not known while you are not connected', 'Unbekannt, solange du nicht verbunden bist'),
    }[kind]
    glyph = 'unknown' if kind == 'unknown-nc' else kind
    return f'<span class="ml-ol-presence" data-p="{glyph}">{icon("p-" + glyph)}{t(*words)}</span>'


def contact_item(name, kind, challenge=False, extra=''):
    acts = ''
    if challenge:
        acts = (f'<button type="button" class="ml-btn ml-btn--primary">{icon("i-play")}<span>{t("Challenge", "Herausfordern")}</span>'
                f'<span class="ml-visually-hidden">{t(" " + name[0], " " + name[1])}</span></button>')
    quiet = ' data-quiet' if kind in ('offline', 'hidden', 'unknown', 'unknown-nc') else ''
    return (f'<li class="ml-ol-item"{quiet}><div class="ml-ol-item__main"><a class="ml-ol-item__name" href="#">{t(*name)}{icon("i-chevron")}</a>'
            f'{presence(kind) if kind else ""}{extra}</div><div class="ml-ol-item__acts">{acts}</div></li>')


def switch_row(label, desc=None, checked=False, disabled=False, desc2=None, sid=None, state_word=None, row_attrs=''):
    sid = sid or uid('sw')
    did = sid + 'd'
    ch = ' checked' if checked else ''
    dis = ' disabled' if disabled else ''
    state = t(*state_word) if state_word else (t('On', 'An') if checked else t('Off', 'Aus'))
    descs = ''
    ids = []
    if desc:
        descs += f'<p class="ml-ol-row__desc" id="{did}">{desc}</p>'
        ids.append(did)
    if desc2:
        descs += f'<p class="ml-ol-row__desc" id="{did}2">{desc2}</p>'
        ids.append(did + '2')
    aria = f' aria-describedby="{" ".join(ids)}"' if ids else ''
    return (f'<div class="ml-ol-row"{row_attrs}><label class="ml-ol-row__label" for="{sid}">{label}</label>'
            f'<span class="ml-ol-switchwrap"><span class="ml-ol-switchwrap__state" aria-hidden="true">{state}</span>'
            f'<input type="checkbox" role="switch" class="ml-ol-switch" id="{sid}"{ch}{dis}{aria}></span>{descs}</div>')


def link_row(label, desc=None, ic='i-chevron'):
    d = f'<span class="ml-ol-row__desc">{desc}</span>' if desc else ''
    return f'<a class="ml-ol-row ml-ol-row--link" href="#"><span class="ml-ol-row__label">{label}</span>{icon(ic)}{d}</a>'


def dialog(title, body, foot='', cls='', grip=True, sub=''):
    did = uid('dlg')
    g = '<div class="ml-sheet__grip" aria-hidden="true"></div>' if grip else ''
    s = f'<div class="ml-ol-dialog__sub">{sub}</div>' if sub else ''
    f = f'<div class="ml-ol-dialog__foot">{foot}</div>' if foot else ''
    # product: <dialog aria-labelledby> opened with showModal(); here drawn inline inside the scrim
    return (f'<div class="ml-app"><div class="ml-ol-scrim"><div class="ml-ol-dialog {cls}" role="dialog" aria-labelledby="{did}">{g}'
            f'<div class="ml-ol-dialog__head"><h2 class="ml-ol-dialog__title" id="{did}">{title}</h2>{s}</div>'
            f'<div class="ml-ol-dialog__body">{body}</div>{f}</div></div></div>')


def pair(a, b):
    return f'<div class="ml-ol-pair">{a}{b}</div>'


def stack(*buttons):
    return f'<div class="ml-ol-stack">{"".join(buttons)}</div>'


def msg(body, kind='', ic='i-info', role='status', mid=None):
    cls = 'ml-ol-msg' + (f' ml-ol-msg--{kind}' if kind else '')
    i = f' id="{mid}"' if mid else ''
    return f'<div class="{cls}" role="{role}"{i}>{icon(ic)}<div class="ml-ol-msg__body">{body}</div></div>'


def field(label, hint=None, value='', fid=None, invalid=False, extra_cls='', inputmode=None, autocomplete=None, after=''):
    fid = fid or uid('f')
    hid = fid + 'h'
    h = f'<p class="ml-ol-field__hint" id="{hid}">{hint}</p>' if hint else ''
    aria = f' aria-describedby="{hid}"' if hint else ''
    inv = ' aria-invalid="true"' if invalid else ''
    im = f' inputmode="{inputmode}"' if inputmode else ''
    ac = f' autocomplete="{autocomplete}"' if autocomplete else ''
    v = f' value="{value}"' if value else ''
    return (f'<div class="ml-ol-field"><label class="ml-ol-field__label" for="{fid}">{label}</label>'
            f'<input class="ml-ol-input {extra_cls}" type="text" id="{fid}"{v}{aria}{inv}{im}{ac}>{h}{after}</div>')


def warning_global():
    """W-GLOBAL: the warning of layer 1, word for word."""
    return ('<div class="ml-netwarn__item" role="note">' + icon('i-alert') + '<div class="ml-ol-msg__body">'
            f'<h3 class="ml-ol-ip__title">{t("Your data can leave your country and the EU", "Deine Daten können dein Land und die EU verlassen")}</h3>'
            '<p>' + t('Cloudflare is a US company with servers all over the world. Your IP address goes to the Cloudflare server nearest to you. That server can be in another country, also outside the EU. Cloudflare can also send data to the USA, where authorities can demand data from US companies.',
                      'Cloudflare ist eine Firma aus den USA mit Servern auf der ganzen Welt. Deine IP-Adresse geht an den Cloudflare-Server, der dir am nächsten ist. Dieser Server kann in einem anderen Land stehen, auch außerhalb der EU. Cloudflare kann Daten auch in die USA schicken. Dort können Behörden Daten von US-Firmen verlangen.')
            + '</p></div></div>')


def facts(rows):
    return '<dl class="ml-ol-facts">' + ''.join(f'<div><dt>{a}</dt><dd>{b}</dd></div>' for a, b in rows) + '</dl>'


GAME_FACTS = [
    (t('Board', 'Brett'), t('5 rows', '5 Reihen')),
    (t('Jump rule', 'Sprungregel'), t('Neighbour jump', 'Nachbarsprung')),
    (t('Foreign triangles', 'Fremde Dreiecke'), t('Closed', 'Gesperrt')),
    (t('Who begins', 'Wer anfängt'), t(f'{NAME[0]}', f'{NAME[1]}')),
]


def page(body, cls=''):
    return f'<main class="ml-ol-page {cls}">{body}</main>'


def back(en, de):
    return f'<a class="ml-ol-back" href="#">{icon("i-back")}{t(en, de)}</a>'


def countdown(en, de):
    """A remaining time that updates every second. It is plain text, never inside a live region:
    a screen reader reads the current value when the user reaches it, and is not interrupted (WCAG 2.1 SC 4.1.3)."""
    return f'<p class="ml-ol-count">{icon("i-wait")}<span>{t(en, de)}</span></p>'


def toast(body):
    """A non-modal notice over the top edge of the screen. It overlays and never moves the content below.
    Product: popover="manual" in the region "Notifications" (modern-web-guidance "persistent-toast-notifications").
    The gallery draws it in place, because a popover is hidden until a script shows it."""
    lid, lab = hidden_label('Notifications', 'Benachrichtigungen')
    return (f'<div class="ml-ol-toasts">{lab}<div class="ml-ol-toasts__region" role="region" aria-labelledby="{lid}">'
            f'<!-- popover="manual": Baseline Newly available (2025-01-27), not Widely available -->'
            f'<div class="ml-ol-toast">{body}</div></div></div>')
