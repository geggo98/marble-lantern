// @vitest-environment jsdom
// The screens of a challenge that arrives (UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 7: states 7.9, 7.10, 7.19, 7.27, 7.28; criteria 27, 28, 30, 70, 76; owner decisions R2, R3, R5).
// Oracle: the game spec's draft-text table ("incoming challenge, new game" and "continued game"; "[who begins]" and "[who moves next]" name a seat by its turn and never by a colour; the answer button
// says "Accept", in German "Annehmen" (R2); the seconds count from the arrival (R3)); ADR 0007 W-CHALLENGE; the gallery (`incoming()`, `incoming_expired()`, `incoming_on_play()`) for the layout.
// The seat that moves at a ply is the game spec's rule: seat 0 at an even ply. Expected texts are typed from those sources.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text, tick } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import type { OnlineVariant } from '../game/types.ts';
import { startMoves } from './testing/start-moves';
import { IncomingChallengeDialog, IncomingChallengeNotice, RanOutDialog } from './IncomingChallenge';
import type { IncomingChallengeNoticeProps } from './IncomingChallenge';

const NOW = Date.UTC(2026, 11, 16, 10, 0, 0);
const V4: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' };
const V5: OnlineVariant = { jump: 'adjacent', rows: 5, camps: 'closed' };
const STRIP = <div className="strip-marker">strip</div>;
const noop = (): void => undefined;
let m: Mounted;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(NOW));
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
  vi.useRealTimers();
});
const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role="dialog"]')!;
/** The rows of the rules as text: each row is its name and its value, one space between them (a screen reader reads the pair as a sentence). */
const facts = (dl: Element | null): string => [...(dl?.querySelectorAll('div') ?? [])].map((d) => `${text(d.querySelector('dt'))} ${text(d.querySelector('dd'))}`).join(' | ');
const title = (): string => text(document.getElementById(dialog().getAttribute('aria-labelledby')!));
const button = (name: string | RegExp): HTMLButtonElement => byText(dialog(), 'button', name) as HTMLButtonElement;
const moves = startMoves;

type DialogProps = React.ComponentProps<typeof IncomingChallengeDialog>;
const incoming = (extra: Partial<DialogProps> = {}) =>
  m.render(
    <IncomingChallengeDialog name="Grandma" strip={STRIP} kind="new" start={[]} variant={V5} seat={1} answerBy={NOW + 102_000} ipMode="first" onAccept={noop} onDecline={noop} onChangeIp={noop} {...extra} />,
  );

describe('an incoming challenge to a new game (state 7.9; criteria 27, 28, 70 and 76; owner decisions R2, R3, R5)', () => {
  it('names the challenger in the title, says first that the game is new, then the sentence with who begins and the seconds, the rules, the help line, W-IP and the two answers', async () => {
    await incoming();
    expect(dialog().getAttribute('aria-modal')).toBe('true');
    expect(title()).toBe('Grandma challenges you');
    const body = dialog().querySelector('.ml-ol-sheet__body')!;
    expect(body.children[0]!.className).toContain('strip-marker');
    expect(body.children[1]!.className).toContain('ml-ol-kind--new'); // the label comes before the text (R5, criterion 27)
    expect(text(body.children[1])).toBe('New game');
    expect(text(byText(dialog(), 'p', /^Grandma challenges you to a new game\./))).toBe('Grandma challenges you to a new game. Grandma begins. The challenge ends in 102 seconds.');
    expect(facts(dialog().querySelector('.ml-ol-facts'))).toContain('Board 5 rows');
    expect(text(dialog())).toContain('Move help is allowed. Everyone sees which help each player uses.');
    expect(text(dialog())).toContain('Your IP address in games with Grandma');
    expect(dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
    const accept = button('Accept');
    expect(accept.className).toContain('ml-btn--primary'); // R2: a game choice, the primary action
    expect(button('Decline').className).not.toContain('primary');
    expect(dialog().querySelector('[role="alert"]')).toBeNull();
  });
  it('in German the button says "Annehmen" (R2) and the sentences are the draft texts of the game spec', async () => {
    i18n.setLanguage('de');
    await incoming();
    expect(title()).toBe('Grandma fordert dich heraus');
    expect(text(byText(dialog(), 'p', /^Grandma fordert dich/))).toBe('Grandma fordert dich zu einem neuen Spiel heraus. Grandma beginnt. Die Herausforderung endet in 102 Sekunden.');
    expect(button('Annehmen')).not.toBeNull();
    expect(button('Ablehnen')).not.toBeNull();
  });
  it('the sentence names the receiver by turn and never by a colour: at seat 0 "You begin.", at seat 1 "{name} begins." (criterion 76)', async () => {
    await incoming({ seat: 0 });
    expect(text(dialog())).toContain('Grandma challenges you to a new game. You begin. The challenge ends');
    await incoming({ seat: 1 });
    expect(text(dialog())).toContain('Grandma challenges you to a new game. Grandma begins. The challenge ends');
    expect(text(dialog())).not.toMatch(/Blue|Amber|Blau|Bernstein/);
  });
  it('the seconds are plain text outside every live region, count down, and never go below zero (criterion 70, R3)', async () => {
    await incoming();
    const p = byText(dialog(), 'p', /^Grandma challenges you to a new game\./)!;
    expect(p.closest('[role="alert"], [role="status"], [aria-live]')).toBeNull();
    await tick(2_000, vi);
    expect(text(p)).toContain('ends in 100 seconds.');
    await tick(99_000, vi);
    expect(text(p)).toContain('ends in 1 second.');
    await tick(10_000, vi);
    expect(text(p)).toContain('ends in 0 seconds.');
  });
  it('the seconds round up: with 94.5 s left the text says 95, and with half a second left it says 1, never 0 while the challenge can still be answered (R3: the window ends at its time)', async () => {
    await incoming({ answerBy: NOW + 94_500 });
    expect(text(byText(dialog(), 'p', /^Grandma challenges you to a new game\./))).toContain('ends in 95 seconds.');
    await incoming({ answerBy: NOW + 500 });
    expect(text(byText(dialog(), 'p', /^Grandma challenges you to a new game\./))).toContain('ends in 1 second.');
  });
  it('the announcer gets one sentence with the starting value and never the running seconds', async () => {
    const onAnnounce = vi.fn();
    await incoming({ onAnnounce });
    await tick(30_000, vi);
    expect(onAnnounce.mock.calls).toEqual([['Grandma challenges you to a new game. Grandma begins. The challenge ends in 102 seconds.']]);
  });
  it('"Accept" and "Decline" call their handlers; the box of W-IP goes out with the acceptance (criterion 28: accepting stores the choice)', async () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    await incoming({ onAccept, onDecline });
    await click(button('Accept'));
    expect(onAccept).toHaveBeenLastCalledWith({ hide: false });
    await click(dialog().querySelector('input[type="checkbox"]'));
    await click(button('Accept'));
    expect(onAccept).toHaveBeenLastCalledWith({ hide: true });
    await click(button('Decline'));
    expect(onDecline).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['direct', 'Direct: Grandma sees your IP address'],
    ['hidden', 'Hidden: through a Cloudflare server'],
    ['global', 'Hidden in all games: through a Cloudflare server'],
  ] as const)('a stored choice (%s) shows one line and no notice', async (ipMode, line) => {
    await incoming({ ipMode });
    expect(text(dialog().querySelector('.ml-ol-line'))).toContain(line);
    expect(dialog().querySelector('input[type="checkbox"]')).toBeNull();
  });
  it('Escape does not decline: an answer is a decision (the dialog has no Escape handler)', async () => {
    const onDecline = vi.fn();
    await incoming({ onDecline });
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(onDecline).not.toHaveBeenCalled();
  });
});

describe('an incoming challenge to a continued game (state 7.27; criteria 27 and 76; owner decision R5)', () => {
  const NINE = moves(9);
  it('the label with the ply comes first, then the board of the start position, then the sentence that points at it and says that this is not a new game', async () => {
    await incoming({ kind: 'continued', start: NINE, variant: V4, seat: 1, answerBy: NOW + 114_000 });
    const body = dialog().querySelector('.ml-ol-sheet__body')!;
    expect(text(body.children[1])).toBe('Continued game from ply 9');
    expect(body.children[1]!.className).toContain('ml-ol-kind--continued');
    expect(body.children[2]!.tagName).toBe('FIGURE');
    expect(body.children[2]!.getAttribute('aria-label')).toBe('Start position at ply 9');
    expect(text(byText(dialog(), 'p', /^Grandma challenges you to continue/))).toBe('Grandma challenges you to continue a game from ply 9, shown above. This is not a new game. You move next. The challenge ends in 114 seconds.');
  });
  it('who moves next follows the ply: at ply 9 seat 1 moves, so seat 1 reads "You move next." and seat 0 reads "{name} moves next."; at ply 10 the other way round', async () => {
    await incoming({ kind: 'continued', start: NINE, variant: V4, seat: 0 });
    expect(text(dialog())).toContain('This is not a new game. Grandma moves next.');
    await incoming({ kind: 'continued', start: moves(10), variant: V4, seat: 0 });
    expect(text(dialog())).toContain('from ply 10, shown above. This is not a new game. You move next.');
  });
  it('German', async () => {
    i18n.setLanguage('de');
    await incoming({ kind: 'continued', start: NINE, variant: V4, seat: 1 });
    expect(text(byText(dialog(), 'p', /^Grandma fordert dich heraus/))).toBe('Grandma fordert dich heraus, ein Spiel ab Halbzug 9 fortzusetzen, wie oben gezeigt. Das ist kein neues Spiel. Du bist als Nächstes am Zug. Die Herausforderung endet in 102 Sekunden.');
    expect(text(dialog().querySelector('.ml-ol-kind'))).toBe('Fortgesetztes Spiel ab Halbzug 9');
  });
});

describe('two challenges that crossed (state 7.28)', () => {
  it('the note about the crossed challenges stands above the kept challenge, which keeps its kind and its position', async () => {
    await incoming({ crossed: true, kind: 'continued', start: moves(9), variant: V4 });
    const note = dialog().querySelector('.ml-ol-msg')!;
    expect(text(note)).toBe("You and Grandma challenged each other at the same time. Your challenge was withdrawn; you can answer Grandma's challenge.");
    expect(note.compareDocumentPosition(dialog().querySelector('.ml-ol-kind')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.getAttribute('role')).toBeNull(); // criterion 67: no alert and no second status
    expect(button('Accept')).not.toBeNull(); // it never accepts by itself
  });
  it('without the flag there is no note', async () => {
    await incoming();
    expect(dialog().querySelector('.ml-ol-msg')).toBeNull();
  });
});

describe('a challenge that ran out while the dialog was open (state 7.19)', () => {
  it('says so, offers to challenge the contact, or to close', async () => {
    const onChallenge = vi.fn();
    const onClose = vi.fn();
    await m.render(<RanOutDialog name="Grandma" strip={STRIP} onChallenge={onChallenge} onClose={onClose} />);
    expect(title()).toBe('Grandma challenges you');
    expect(text(dialog().querySelector('.ml-ol-msg'))).toBe('The challenge from Grandma has ended. Challenge Grandma yourself, or ask for a new challenge.');
    expect(button('Challenge Grandma').className).toContain('ml-btn--primary');
    await click(button('Challenge Grandma'));
    await click(button('Close'));
    expect([onChallenge.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1]);
  });
  it('German', async () => {
    i18n.setLanguage('de');
    await m.render(<RanOutDialog name="Grandma" strip={STRIP} onChallenge={noop} onClose={noop} />);
    expect(text(dialog().querySelector('.ml-ol-msg'))).toBe('Die Herausforderung von Grandma ist beendet. Fordere Grandma selbst heraus oder bitte um eine neue Herausforderung.');
    expect(button('Schließen')).not.toBeNull();
  });
});

describe('the notice of an incoming challenge during another screen (state 7.10; criterion 30)', () => {
  const notice = (extra: Partial<IncomingChallengeNoticeProps> = {}) =>
    m.render(<IncomingChallengeNotice name="Grandma" kind="new" ply={0} answerBy={NOW + 102_000} onShow={noop} onDecline={noop} {...extra} />);
  it('is a non-modal popover in a region named "Notifications": it opens no dialog, takes no focus and has no live region of its own', async () => {
    await notice();
    const region = m.host.querySelector('[role="region"]')!;
    expect(text(document.getElementById(region.getAttribute('aria-labelledby')!))).toBe('Notifications');
    expect(m.host.querySelector('[role="dialog"], [aria-modal]')).toBeNull();
    expect(m.host.querySelector('[popover="manual"]')).not.toBeNull();
    expect(m.host.querySelector('[role="alert"], [role="status"], [aria-live]')).toBeNull();
    expect(m.host.contains(document.activeElement) && document.activeElement !== document.body).toBe(false);
  });
  it('says "new game" and that the game against the engine stays, with the seconds as plain text; "Show" and "Decline"', async () => {
    const onShow = vi.fn();
    const onDecline = vi.fn();
    await notice({ onShow, onDecline });
    expect(text(m.host)).toContain('Grandma challenges you to a new game.');
    expect(text(m.host)).toContain('Your game against the engine goes on until you accept. The challenge ends in 102 seconds.');
    await tick(5_000, vi);
    expect(text(m.host)).toContain('The challenge ends in 97 seconds.');
    const buttons = [...m.host.querySelectorAll('button')];
    expect(buttons.map((b) => text(b))).toEqual(['Show', 'Decline']);
    expect(buttons[0]!.className).toContain('ml-btn--primary');
    await click(buttons[0]!);
    await click(buttons[1]!);
    expect([onShow.mock.calls.length, onDecline.mock.calls.length]).toEqual([1, 1]);
  });
  it('a continued challenge says so instead, with its ply (gallery note on 7.10), and the rest is the same', async () => {
    await notice({ kind: 'continued', ply: 9 });
    expect(text(m.host)).not.toContain('challenges you to a new game.');
    expect(text(m.host)).toContain('Grandma challenges you to continue a game from ply 9.');
    expect(text(m.host)).toContain('Your game against the engine goes on until you accept.');
  });
  it('the announcer gets the start once', async () => {
    const onAnnounce = vi.fn();
    await notice({ onAnnounce });
    await tick(20_000, vi);
    expect(onAnnounce).toHaveBeenCalledTimes(1);
    expect(onAnnounce.mock.calls[0]![0]).toContain('Grandma challenges you to a new game.');
    expect(onAnnounce.mock.calls[0]![0]).toContain('102 seconds');
  });
  it('German', async () => {
    i18n.setLanguage('de');
    await notice();
    expect(text(m.host)).toContain('Grandma fordert dich zu einem neuen Spiel heraus.');
    expect(text(m.host)).toContain('Dein Spiel gegen die Engine läuft weiter, bis du annimmst. Die Herausforderung endet in 102 Sekunden.');
    expect([...m.host.querySelectorAll('button')].map((b) => text(b))).toEqual(['Ansehen', 'Ablehnen']);
  });
});
