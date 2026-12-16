// The texts of flow 7, the challenge (UI spec docs/plans/2026-12-15-online-ui.spec.md: flow 7, "Results of challenge()", "Texts and languages" rules 1, 4, 5 and 9; criteria 27, 31, 64, 71, 74, 76).
// Oracle, read from the source files at test time and not from the catalogs: the draft-text table of the game spec (docs/plans/2026-12-10-online-game.spec.md, "Draft texts for P6"), the texts of ADR 0007
// (W-IP, W-RELAY-BUSY lines A to F) and the table of the UI spec ("Results of `challenge()`"); the texts that only the design gallery holds (web/design/online/_tools/gen/flows_b.py and core.py)
// stand in this file as typed from the gallery. A placeholder in square brackets of a source is a placeholder in braces of the catalog.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), 'utf8');
const cat = { en, de } as Record<'en' | 'de', Record<string, string>>;
const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const braces = (s: string): string =>
  s
    .replaceAll('[name]', '{name}')
    .replaceAll('[who begins]', '{whoBegins}')
    .replaceAll('[who moves next]', '{whoMovesNext}')
    .replaceAll('[n]', '{n}')
    .replaceAll('[k]', '{k}')
    .replace(/\s*\[(Accept|Decline|Annehmen|Ablehnen)\]/g, '')
    .replace(/\[(?:local time[^\]]*|Ortszeit[^\]]*)\]/g, '{time}')
    .trim();

describe('the draft-text table of the game spec, row by row (spec, "Draft texts for P6"; rule 9: seats are named by turn)', () => {
  const spec = read('docs/plans/2026-12-10-online-game.spec.md');
  const table = spec.slice(spec.indexOf('### Draft texts for P6'), spec.indexOf('## Interplay with the offline default'));
  const rows = new Map<string, [string, string]>();
  for (const line of table.split('\n')) {
    if (!line.startsWith('| ')) continue;
    const c = cells(line);
    if (c.length === 3) rows.set(c[0]!, [c[1]!, c[2]!]);
  }
  const wanted: [string, string][] = [
    ['`challenging`, new game', 'online.game.challenging_new'],
    ['`challenging`, continued game', 'online.game.challenging_continued'],
    ['incoming challenge, new game', 'online.game.incoming_new'],
    ['incoming challenge, continued game; the board of the start position stands above the text', 'online.game.incoming_continued'],
    ['`starting`', 'online.game.starting'],
    ['`not-started`, `declined`', 'online.game.over.declined'],
    ['`not-started`, `busy`', 'online.game.over.busy'],
    ['`not-started`, `unsupported`', 'online.game.over.unsupported'],
    ['`not-started`, `no-answer`', 'online.game.over.no_answer'],
    ['`not-started`, `cancelled` or `opponent-cancelled`', 'online.game.over.cancelled'],
    ['`not-started`, `start-failed`', 'online.game.over.start_failed'],
    ['`not-started`, `crossed`', 'online.game.over.crossed'],
    ['confirmation before "Go offline", "End game" or a new game, from `syncing` on', 'online.game.confirm_cancel_suspended.ends'],
  ];
  it('reads the table (a filter that sees no row would pass everything below)', () => {
    expect(rows.size).toBeGreaterThan(25);
  });
  it.each(wanted)('%s is %s in both languages', (row, key) => {
    const r = rows.get(row);
    expect(r, `row "${row}" of the spec`).toBeDefined();
    // the English possessive of the crossed text is written "{name}'s" in the catalog, as the spec writes "[name]'s"
    expect(cat.en[key], key).toBe(braces(r![0]));
    expect(cat.de[key], key).toBe(braces(r![1]));
  });
  it('the seats are named by turn: the two incoming texts take a sentence, not a colour (rule 9, criterion 76)', () => {
    for (const k of ['online.game.incoming_new', 'online.game.incoming_continued']) {
      for (const lang of ['en', 'de'] as const) {
        expect(cat[lang][k], `${lang} ${k}`).not.toMatch(/\{side\}|\{first\}|\{sideToMove\}/);
      }
    }
    expect(cat.en['online.game.incoming_new']).toContain('{whoBegins}');
    expect(cat.en['online.game.incoming_continued']).toContain('{whoMovesNext}');
  });
  it('the sentences [who begins] and [who moves next] are the spec\'s', () => {
    expect(spec).toContain('`[who begins]` is "You begin." or "[name] begins.", in German „Du beginnst." or „[name] beginnt."');
    expect(spec).toContain('`[who moves next]` is "You move next." or "[name] moves next.", in German „Du bist als Nächstes am Zug." or „[name] ist als Nächstes am Zug."');
    expect([cat.en['online.challenge.begins_me'], cat.de['online.challenge.begins_me']]).toEqual(['You begin.', 'Du beginnst.']);
    expect([cat.en['online.challenge.begins_contact'], cat.de['online.challenge.begins_contact']]).toEqual(['{name} begins.', '{name} beginnt.']);
    expect([cat.en['online.challenge.side.you_next'], cat.de['online.challenge.side.you_next']]).toEqual(['You move next.', 'Du bist als Nächstes am Zug.']);
    expect([cat.en['online.challenge.side.they_next'], cat.de['online.challenge.side.they_next']]).toEqual(['{name} moves next.', '{name} ist als Nächstes am Zug.']);
  });
});

describe('the lines of W-RELAY-BUSY and the text of W-IP (ADR 0007)', () => {
  const adr = read('docs/adr/0007-online-consent-and-privacy-notice.md');
  const relay = adr.slice(adr.indexOf('### W-RELAY and W-RELAY-BUSY'), adr.indexOf('### W-OFF'));
  const half = (text: string, lang: 'en' | 'de'): string => {
    const a = text.indexOf('**English**');
    const b = text.indexOf('**Deutsch**');
    return lang === 'en' ? text.slice(a, b) : text.slice(b);
  };
  const lines = (lang: 'en' | 'de'): Map<string, string> => {
    const m = new Map<string, string>();
    for (const l of half(relay, lang).split('\n')) {
      const x = /^> - ([A-F]): (.*)$/.exec(l);
      if (x) m.set(x[1]!, x[2]!);
    }
    return m;
  };
  it.each(['en', 'de'] as const)('%s: the six first lines A to F, and the sentence that offers "play directly this time"', (lang) => {
    const got = lines(lang);
    expect([...got.keys()]).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    for (const [letter, text] of got) expect(cat[lang][`online.relay.busy.${letter.toLowerCase()}`], `${lang} line ${letter}`).toBe(braces(text));
    const direct = half(relay, lang).split('\n').find((l) => /^> (Or play directly this time|Oder spiel dieses Mal direkt);/.test(l))!;
    expect(cat[lang]['online.relay.busy.or_direct']).toBe(braces(direct.replace(/^> /, '')));
    const buttons = half(relay, lang).split('\n').find((l) => /^> \[(Try later|Später versuchen)\]/.test(l))!;
    expect(buttons.replace(/^> /, '')).toBe(`[${cat[lang]['online.relay.try_later']}] [${cat[lang]['online.relay.direct_once']}]`);
  });
  it.each(['en', 'de'] as const)('%s: W-IP: the title, the sentence, the box and the sentence about the relay', (lang) => {
    const ip = adr.slice(adr.indexOf('### W-IP'), adr.indexOf('**Line for a game of three'));
    const h = half(ip, lang).split('\n').filter((l) => l.startsWith('> '));
    const title = h[0]!.replace(/^> \*\*/, '').replace(/\*\*$/, '');
    expect(cat[lang]['online.ip.title']).toBe(braces(title));
    expect(cat[lang]['online.ip.notice.text']).toBe(braces(h[1]!.replace(/^> /, '')));
    expect(cat[lang]['online.ip.box']).toBe(braces(h[2]!.replace(/^> \[ \] /, '')));
    expect(cat[lang]['online.ip.notice.relay']).toBe(braces(h[3]!.replace(/^> /, '')));
  });
  it('the three one-line forms of the stored choice are the gallery\'s (web/design/online/_tools/gen/flows_b.py, `ip_line`)', () => {
    expect([cat.en['online.ip.line_direct'], cat.de['online.ip.line_direct']]).toEqual(['Direct: {name} sees your IP address', 'Direkt: {name} sieht deine IP-Adresse']);
    expect([cat.en['online.ip.line_hidden'], cat.de['online.ip.line_hidden']]).toEqual(['Hidden: through a Cloudflare server', 'Verborgen: über einen Server von Cloudflare']);
    expect([cat.en['online.ip.line_global'], cat.de['online.ip.line_global']]).toEqual(['Hidden in all games: through a Cloudflare server', 'In allen Spielen verborgen: über einen Server von Cloudflare']);
    expect([cat.en['online.ip.change'], cat.de['online.ip.change']]).toEqual(['Change', 'Ändern']);
  });
});

describe('the results of challenge() (UI spec, "Results of `challenge()` that the gallery does not draw")', () => {
  const ui = read('docs/plans/2026-12-15-online-ui.spec.md');
  const rows = new Map<string, string[]>();
  for (const line of ui.split('\n')) {
    const x = /^\| `[a-z-]+` \| .* \| `(challenge\.[a-z_.]+|three\.[a-z_]+)` \| (.*) \| (.*) \| (\d)(?:;[^|]*)? \|$/.exec(line);
    if (x) rows.set(x[1]!, [x[2]!, x[3]!]);
    const p = /^\| 7\.29, challenge pending \| .* \| `challenge\.pending`, `\.pending_announce` \| (.*) \| (.*) \|$/.exec(line);
    if (p) rows.set('challenge.pending', [p[1]!, p[2]!]);
  }
  it('reads the rows of the spec', () => {
    expect([...rows.keys()].sort()).toEqual(['challenge.pending', 'challenge.result.busy', 'challenge.result.hidden', 'challenge.result.not_connected', 'challenge.result.unsupported', 'three.not_contacts']);
  });
  it.each(['challenge.result.busy', 'challenge.result.unsupported', 'challenge.result.hidden', 'challenge.result.not_connected'])('%s is the text of the spec in both languages', (k) => {
    const [e, g] = rows.get(k)! as [string, string];
    expect(cat.en[`online.${k}`]).toBe(braces(e));
    expect(cat.de[`online.${k}`]).toBe(braces(g));
  });
  it('the pending line is the spec\'s, in the page and for the announcer', () => {
    const [e, g] = rows.get("challenge.pending")! as [string, string];
    expect(cat.en['online.challenge.pending']).toBe(braces(e));
    expect(cat.de['online.challenge.pending']).toBe(braces(g));
    expect(cat.en['online.challenge.pending_announce']).toBe(braces(e));
    expect(cat.de['online.challenge.pending_announce']).toBe(braces(g));
  });
});

describe('the texts that only the design gallery holds (web/design/online/_tools/gen/flows_b.py and core.py)', () => {
  const table: [string, string, string][] = [
    ['online.lobby.challenge', 'Challenge', 'Herausfordern'],
    ['online.challenge.title', 'Challenge {name}', '{name} herausfordern'],
    ['online.challenge.kind_new', 'New game', 'Neues Spiel'],
    ['online.challenge.kind_continued', 'Continued game', 'Fortgesetztes Spiel'],
    ['online.challenge.kind_ply', 'from ply {k}', 'ab Halbzug {k}'],
    ['online.challenge.change_game', 'Change the game', 'Spiel ändern'],
    ['online.challenge.game_rows.board', 'Board', 'Brett'],
    ['online.challenge.game_rows.jump', 'Jump rule', 'Sprungregel'],
    ['online.challenge.game_rows.camps', 'Foreign triangles', 'Fremde Dreiecke'],
    ['online.challenge.game_rows.begins', 'Who begins', 'Wer anfängt'],
    ['online.challenge.side.legend', 'Your side', 'Deine Seite'],
    ['online.challenge.side.mover', 'The side on move', 'Die Seite am Zug'],
    ['online.challenge.side.opposite', 'The other side', 'Die andere Seite'],
    ['online.challenge.answer_in', '{name} has 2 minutes to answer, counted from when the challenge arrives.', '{name} hat 2 Minuten Zeit für die Antwort, gezählt ab dem Eintreffen der Herausforderung.'],
    ['online.challenge.send', 'Send challenge', 'Herausforderung senden'],
    ['online.challenge.withdraw', 'Withdraw challenge', 'Herausforderung zurückziehen'],
    ['online.challenge.incoming_title', '{name} challenges you', '{name} fordert dich heraus'],
    ['online.challenge.preview_label', 'Start position at ply {k}', 'Startstellung bei Halbzug {k}'],
    ['online.challenge.preview_ply', 'Ply {k}', 'Halbzug {k}'],
    // state 7.19 also shows when the sender withdrew (the view does not tell the two apart), so the first sentence says "has ended", not the gallery's "has run out" (writer's review of slice 3)
    ['online.challenge.ran_out', 'The challenge from {name} has ended. Challenge {name} yourself, or ask for a new challenge.', 'Die Herausforderung von {name} ist beendet. Fordere {name} selbst heraus oder bitte um eine neue Herausforderung.'],
    ['online.challenge.close', 'Close', 'Schließen'],
    ['online.challenge.show', 'Show', 'Ansehen'],
    ['online.challenge.notice.new', '{name} challenges you to a new game.', '{name} fordert dich zu einem neuen Spiel heraus.'],
    // the gallery's note on 7.10: "for a continued game it says "to continue a game from ply 9""; the words are those of the game spec's row "incoming challenge, continued game"
    ['online.challenge.notice.continued', '{name} challenges you to continue a game from ply {k}.', '{name} fordert dich heraus, ein Spiel ab Halbzug {k} fortzusetzen.'],
    ['online.challenge.notice.region', 'Notifications', 'Benachrichtigungen'],
    ['online.challenge.offline', '{name} is not online any more.', '{name} ist nicht mehr online.'],
    ['online.starting.title', 'Game with {name}', 'Spiel mit {name}'],
    ['online.starting.step.accepted', 'Challenge accepted', 'Herausforderung angenommen'],
    ['online.starting.step.connected', 'Connected to {name}', 'Mit {name} verbunden'],
    ['online.starting.step.keys', 'Checking the keys of both devices', 'Schlüssel beider Geräte werden geprüft'],
    ['online.starting.step.board', 'Setting up the board', 'Brett wird aufgebaut'],
    ['online.starting.retrying', 'The first try did not work. The app tries again every 15 seconds, for up to 5 minutes after the challenge was accepted.', 'Der erste Versuch hat nicht geklappt. Die App versucht es alle 15 Sekunden noch einmal, bis zu 5 Minuten nach der Annahme der Herausforderung.'],
    ['online.starting.try_later', 'Try later', 'Später versuchen'],
    ['online.relay.busy.title', 'Your IP address stays hidden', 'Deine IP-Adresse bleibt verborgen'],
    ['online.game.confirm_cancel_suspended.title', 'End the game with {name}?', 'Spiel mit {name} beenden?'],
    ['online.game.confirm_cancel_suspended.text', 'You have a game with {name} that stopped when this page closed or reloaded. A new game ends it.', 'Du hast ein Spiel mit {name}, das unterbrochen wurde, als diese Seite geschlossen oder neu geladen wurde. Ein neues Spiel beendet es.'],
    ['online.game.confirm_cancel_suspended.confirm_challenge', 'End it and challenge {name}', 'Beenden und {name} herausfordern'],
    // not in the gallery, which draws only the challenge case: the writer's text repeats the "Accept" just tapped (R2) and stays short, because the two buttons share a row at 320 px
    ['online.game.confirm_cancel_suspended.confirm_accept', 'End it and accept', 'Beenden und annehmen'],
    ['online.help.incoming_line', 'Move help is allowed. Everyone sees which help each player uses.', 'Zughilfen sind erlaubt. Alle sehen, welche Hilfe jeder nutzt.'],
  ];
  it.each(table)('%s', (key, e, g) => {
    expect(cat.en[key], key).toBe(e);
    expect(cat.de[key], key).toBe(g);
  });
  // the gallery's "stays as it is" became untrue with slice 4, where Accept gives the board to the online game; the wording of the writer review of 2026-12-16 (UI spec, "Final texts of slice 4")
  it('the notice during a game says that the game goes on until Accept, with the countdown as plain text (gallery, 7.10)', () => {
    expect(cat.en['online.challenge.notice.stays.other']).toBe('Your game against the engine goes on until you accept. The challenge ends in {n} seconds.');
    expect(cat.de['online.challenge.notice.stays.other']).toBe('Dein Spiel gegen die Engine läuft weiter, bis du annimmst. Die Herausforderung endet in {n} Sekunden.');
  });
});

describe('the seconds of a challenge have a form for one (rule 5, criterion 74)', () => {
  const bases = ['online.game.challenging_new', 'online.game.challenging_continued', 'online.game.incoming_new', 'online.game.incoming_continued', 'online.challenge.notice.stays'];
  it.each(bases)('%s has .one and .other; .other is the draft text, .one says one second', (b) => {
    const other = b === 'online.challenge.notice.stays' ? cat.en[`${b}.other`]! : cat.en[b]!;
    expect(cat.en[`${b}.other`]).toBe(other);
    expect(cat.en[`${b}.one`]).toBe(other.replace('{n} seconds', '{n} second'));
    expect(cat.de[`${b}.one`]).toBe(cat.de[`${b}.other`]!.replace('{n} Sekunden', '{n} Sekunde'));
  });
});
