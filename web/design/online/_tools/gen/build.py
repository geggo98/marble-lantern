"""Writes web/design/online/index.html and one page per flow. Run: python3 build.py"""
import html
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from core import sprite  # noqa: E402
import flows_a  # noqa: E402
import flows_b  # noqa: E402
import flows_c  # noqa: E402

OUT = pathlib.Path(__file__).resolve().parents[2]

FLOWS = [flows_a.flow1(), flows_a.flow2(), flows_a.flow3(), flows_a.flow4(), flows_a.flow5(),
         flows_b.flow6(), flows_b.flow7(), flows_b.flow8(), flows_b.flow9(), flows_b.flow10(),
         flows_c.flow11(), flows_c.flow12()]


def anchor(state_id):
    return 's' + state_id.replace('.', '-')


def bar(title, home):
    back = '' if home else '<a href="index.html" data-keep>All screens</a>'
    return f'''<header class="mock-bar">
<span class="mock-bar__title">{html.escape(title)}</span>{back}
<span class="mock-bar__group" role="group" aria-label="Language of the screens"><span>Language</span><button type="button" data-set="lang=en" aria-pressed="true">EN</button><button type="button" data-set="lang=de" aria-pressed="false">DE</button></span>
<span class="mock-bar__group" role="group" aria-label="Theme"><span>Theme</span><button type="button" data-set="theme=light" aria-pressed="true">Light</button><button type="button" data-set="theme=dark" aria-pressed="false">Dark</button></span>
<span class="mock-bar__group" role="group" aria-label="Frame size"><span>Frame</span><button type="button" data-set="view=phone" aria-pressed="true">Phone</button><button type="button" data-set="view=desktop" aria-pressed="false">Desktop</button></span>
</header>'''


def head(title):
    return f'''<!doctype html>
<html lang="en" data-lang="en" data-theme="light" data-view="phone">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<!-- format-detection: Safari only, not a web standard; it keeps iOS from turning the six-digit codes into phone links (ADR 0006, "Controls and markup") -->
<meta name="format-detection" content="telephone=no">
<title>{html.escape(title)}</title>
<link rel="stylesheet" href="../tokens.css">
<link rel="stylesheet" href="online.css">
</head>
'''


def flow_nav(current):
    items = ''.join(f'<a href="{f["slug"]}.html" data-keep{" aria-current=\"page\"" if f["slug"] == current else ""}>{html.escape(f["title"])}</a>' for f in FLOWS)
    return f'<nav class="mock-nav" aria-label="Flows">{items}</nav>'


def flow_page(flow):
    figs = []
    for st in flow['states']:
        note = f'<p class="mock-note">{st["note"]}</p>' if st['note'] else ''
        figs.append(
            f'<figure class="mock-frame" id="{anchor(st["id"])}" data-state="{st["id"]}">'
            f'<figcaption class="mock-cap"><span class="mock-cap__id">{st["id"]}</span><span class="mock-cap__name">{html.escape(st["name"])}</span>'
            f'<span class="mock-source"><b>Source:</b> {html.escape(st["source"])}</span></figcaption>'
            f'<div class="mock-device">{st["html"]}</div>{note}</figure>')
    title = f'Online mode design: {flow["title"]}'
    return (head('Online mode design: ' + flow['title']) + '<body class="mock-body">' + sprite() + bar(title, False)
            + f'<main class="mock-main"><div class="mock-intro"><h1>{html.escape(flow["title"])}</h1><p>{html.escape(flow["intro"])}</p></div>'
            + flow_nav(flow['slug']) + f'<div class="mock-grid">{"".join(figs)}</div></main>'
            + '<script src="gallery.js"></script>\n</body>\n</html>\n')


def index_page():
    cards = []
    for f in FLOWS:
        rows = ''.join(f'<li><span class="mock-cap__id">{s["id"]}</span><span><a href="{f["slug"]}.html#{anchor(s["id"])}" data-keep>{html.escape(s["name"])}</a>'
                       f'<br><span class="mock-source">{html.escape(s["source"])}</span></span></li>' for s in f['states'])
        cards.append(f'<section class="mock-flow"><h2><a href="{f["slug"]}.html" data-keep>{html.escape(f["title"])}</a></h2>'
                     f'<p class="mock-note">{html.escape(f["intro"])}</p><ol>{rows}</ol></section>')
    n = sum(len(f['states']) for f in FLOWS)
    intro = (f'<div class="mock-intro"><h1>Online mode: screens and states</h1>'
             f'<p>The design of the opt-in online mode of Marble Lantern: {n} states in {len(FLOWS)} flows, each in English and German, light and dark, on a phone and on a desktop. '
             'Use the bar at the top to switch language, theme and frame size; the choice travels with every link. '
             'Every state names the spec criterion or ADR row it shows. Sample contacts are labels a player would type ("Grandma", "Office"); '
             '"game.example" stands for the web address of the app.</p></div>')
    return (head('Online mode design') + '<body class="mock-body">' + bar('Online mode design: all screens', True)
            + f'<main class="mock-main">{intro}<div class="mock-index">{"".join(cards)}</div></main>'
            + '<script src="gallery.js"></script>\n</body>\n</html>\n')


def main():
    (OUT / 'index.html').write_text(index_page(), encoding='utf-8')
    for f in FLOWS:
        (OUT / f'{f["slug"]}.html').write_text(flow_page(f), encoding='utf-8')
    manifest = [{'flow': f['slug'], 'title': f['title'], 'states': [{'id': s['id'], 'name': s['name'], 'anchor': anchor(s['id'])} for s in f['states']]} for f in FLOWS]
    (pathlib.Path(__file__).parent / 'manifest.json').write_text(json.dumps(manifest, indent=1), encoding='utf-8')
    print(f'{len(FLOWS)} flows, {sum(len(f["states"]) for f in FLOWS)} states')


if __name__ == '__main__':
    main()
