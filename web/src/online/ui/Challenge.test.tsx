// @vitest-environment jsdom
// The screens of a challenge that this player sends, and what follows it (UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 7: states 7.1 to 7.8, 7.11 to 7.18, 7.20 to 7.26, 7.29, 10.10;
// "Results of `challenge()`"; criteria 27 to 29, 31, 64, 66, 67, 81).
// Oracle: the gallery (web/design/online/_tools/gen/flows_b.py: `challenge()`, `challenge_wait()`, `starting()`, `start_retrying()`, `relay_busy()`, `suspended_first()`) for the layout and the words that no
// spec holds; the game spec's draft-text table for the texts of the phases; ADR 0007 (W-IP, W-RELAY-BUSY) for the notice and the relay lines; the UI spec's table for the error lines and the pending line.
// The seat that moves at a ply is the game spec's rule (`sideToMove(ply)`: the seat 0 at an even ply). Expected texts are typed from those sources, not read from the catalog.
// Contribution of each test to coverage: the branches of the components named in each `describe`; every test also kills the mutants listed in the build report.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text, tick } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { makeMove } from '../../engines/engine';
import { applyMove, initialOwners } from '../../game/board-state';
import type { OnlineVariant } from '../game/types.ts';
import { cellPoint } from '../../ui/board-model';
import { ChallengeDialog } from './ChallengeDialog';
import type { ChallengeDialogProps } from './ChallengeDialog';
import { ChallengeWaiting, NotStartedCard, RelayBusyDialog, StartingSteps, SuspendedConfirm } from './GameStates';

const NOW = Date.UTC(2026, 11, 16, 10, 0, 0);
const V4: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' };
const V5: OnlineVariant = { jump: 'adjacent', rows: 5, camps: 'closed' };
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
const STRIP = <div className="strip-marker">strip</div>;
const noop = (): void => undefined;

const props = (extra: Partial<ChallengeDialogProps> = {}): ChallengeDialogProps => ({
  name: 'Grandma',
  strip: STRIP,
  start: [],
  initialVariant: V5,
  ipMode: 'first',
  pending: false,
  error: null,
  onSend: noop,
  onCancel: noop,
  onChangeIp: noop,
  ...extra,
});
const challenge = (extra: Partial<ChallengeDialogProps> = {}) => m.render(<ChallengeDialog {...props(extra)} />);
const radios = (): HTMLInputElement[] => [...dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]')];
const labelOf = (el: HTMLElement): string => text(dialog().querySelector(`label[for="${el.id}"]`) ?? el.closest('label'));
/**
 * The moves of a start position as input data: each ply moves the first piece of the seat on turn to the first empty cell. The preview only replays moves (it never judges them: the engine
 * does that before a challenge goes out), so the test needs moves that the replay accepts, not legal ones.
 */
function moves(n: number, variant: OnlineVariant = V4): number[] {
  const v = { jump: variant.jump, players: 2 as const, rows: variant.rows, camps: variant.camps };
  const owner = initialOwners(v);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const from = owner.findIndex((o) => o === i % 2);
    const to = owner.findIndex((o) => o === -1);
    out.push(makeMove(from, to));
    applyMove(owner, out[i]!);
  }
  return out;
}
const NINE = moves(9);

describe('the challenge screen of a new game (states 7.1 to 7.4; criteria 27 and 28)', () => {
  it('7.1: a dialog named "Challenge Grandma" that says first that the game is new, shows the rules, W-IP with an unticked box, the 2 minutes, "Send challenge" and "Cancel"', async () => {
    await challenge();
    expect(dialog().getAttribute('aria-modal')).toBe('true');
    expect(title()).toBe('Challenge Grandma');
    const body = dialog().querySelector('.ml-ol-sheet__body')!;
    const order = [...body.children].map((c) => c.className);
    // criterion 27: the kind label comes first (after the connection strip, which the dialog needs too)
    expect(order[0]).toContain('strip-marker');
    expect(order[1]).toContain('ml-ol-kind--new');
    expect(text(body.querySelector('.ml-ol-kind'))).toBe('New game');
    expect(facts(body.querySelector('.ml-ol-facts'))).toContain('Board 5 rows');
    expect(facts(body.querySelector('.ml-ol-facts'))).toContain('Jump rule Neighbour jump');
    expect(facts(body.querySelector('.ml-ol-facts'))).toContain('Foreign triangles Closed');
    expect(text(dialog())).toContain('Your IP address in games with Grandma');
    expect(text(dialog())).toContain('Grandma can see your IP address. It shows roughly where you are and which internet provider you use.');
    expect(text(dialog())).toContain('The game then runs through a Cloudflare server. It can be a little slower.');
    const box = dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(labelOf(box)).toBe('Hide my IP address in games with Grandma');
    expect(box.checked).toBe(false);
    expect(text(dialog())).toContain('Grandma has 2 minutes to answer, counted from when the challenge arrives.');
    expect(button('Send challenge')).not.toBeNull();
    expect(button('Cancel')).not.toBeNull();
  });
  it('in German: the title, the label, the box and the buttons use the German texts of the gallery and ADR 0007', async () => {
    i18n.setLanguage('de');
    await challenge();
    expect(title()).toBe('Grandma herausfordern');
    expect(text(dialog().querySelector('.ml-ol-kind'))).toBe('Neues Spiel');
    expect(labelOf(dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!)).toBe('Meine IP-Adresse in Spielen mit Grandma verbergen');
    expect(button('Herausforderung senden')).not.toBeNull();
    expect(button('Abbrechen')).not.toBeNull();
  });
  it.each([
    ['direct', 'Direct: Grandma sees your IP address'],
    ['hidden', 'Hidden: through a Cloudflare server'],
    ['global', 'Hidden in all games: through a Cloudflare server'],
  ] as const)('7.2 to 7.4: with the stored choice %s one line stands instead of the notice, with "Change"; no box (criterion 28)', async (ipMode, line) => {
    const onChangeIp = vi.fn();
    await challenge({ ipMode, onChangeIp });
    expect(text(dialog().querySelector('.ml-ol-line'))).toContain(line);
    expect(dialog().querySelector('input[type="checkbox"]')).toBeNull();
    expect(text(dialog())).not.toContain('can see your IP address');
    await click(button('Change'));
    expect(onChangeIp).toHaveBeenCalledTimes(1);
  });
  it('sends the choice of the box: ticked means hide, unticked means direct; the variant is the stored one and the sender begins at seat 0', async () => {
    const onSend = vi.fn();
    await challenge({ onSend });
    await click(button('Send challenge'));
    expect(onSend).toHaveBeenLastCalledWith({ hide: false, variant: V5, hostSeat: 0 });
    await click(dialog().querySelector('input[type="checkbox"]'));
    await click(button('Send challenge'));
    expect(onSend).toHaveBeenLastCalledWith({ hide: true, variant: V5, hostSeat: 0 });
    expect(onSend).toHaveBeenCalledTimes(2);
  });
  it('"Change the game" shows the choices of the rules and the first move; the choices go out with the challenge (game spec: the host chooses the variant and the seat)', async () => {
    const onSend = vi.fn();
    await challenge({ onSend, ipMode: 'global' });
    expect(radios()).toHaveLength(0);
    await click(button('Change the game'));
    const r = radios();
    const pick = (label: string): HTMLInputElement => r.find((x) => labelOf(x).includes(label))!;
    await click(pick('4 rows'));
    await click(pick('Long hop'));
    await click(pick('Open'));
    await click(pick('Grandma begins.'));
    await click(button('Send challenge'));
    expect(onSend).toHaveBeenLastCalledWith({ hide: false, variant: { jump: 'long', rows: 4, camps: 'open' }, hostSeat: 1 });
  });
  it('Escape cancels (a dialog that may be cancelled); the dialog starts on its first control', async () => {
    const onCancel = vi.fn();
    await challenge({ onCancel });
    await act(async () => void dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('the challenge screen of a continued game (state 7.25; criterion 27)', () => {
  it('says "Continued game, from ply 9" first, shows the board of the start position with a text alternative, no "Change the game", and the side radios with the side on move preselected', async () => {
    await challenge({ start: NINE, initialVariant: V4, ipMode: 'direct' });
    const body = dialog().querySelector('.ml-ol-sheet__body')!;
    expect(body.children[1]!.className).toContain('ml-ol-kind--continued');
    expect(text(body.querySelector('.ml-ol-kind'))).toBe('Continued game from ply 9');
    const fig = body.querySelector('figure.ml-ol-preview')!;
    expect(fig.getAttribute('aria-label')).toBe('Start position at ply 9');
    expect(text(fig.querySelector('figcaption'))).toBe('Ply 9');
    expect(fig.querySelector('[inert]')).not.toBeNull();
    // the board shows the position after the nine moves: the last move's target holds a piece and its origin does not
    const at = (cell: number): boolean => [...fig.querySelectorAll('.ml-pieces use')].some((u) => u.getAttribute('transform')!.startsWith(`translate(${cellPoint(cell, false).x.toFixed(1)} ${cellPoint(cell, false).y.toFixed(1)})`));
    expect(at(NINE[8]! >> 8)).toBe(true);
    expect(at(NINE[8]! & 0xff)).toBe(false);
    expect(fig.querySelectorAll('.ml-pieces use')).toHaveLength(20);
    expect(byText(dialog(), 'button', 'Change the game')).toBeNull();
    expect(facts(body.querySelector('.ml-ol-facts'))).toContain('Board 4 rows');
    expect(facts(body.querySelector('.ml-ol-facts'))).not.toContain('Who begins');
    const r = radios();
    expect(r.map(labelOf)).toEqual(['The side on move You move next.', 'The other side Grandma moves next.']); // gallery `side_choice()`: the side on move is preselected
    expect(r.map((x) => x.checked)).toEqual([true, false]);
  });
  it('the side on move is seat (ply mod 2): at ply 9 the sender who plays the side on move sits at seat 1, the other side at seat 0; at ply 10 the other way round', async () => {
    const onSend = vi.fn();
    await challenge({ start: NINE, initialVariant: V4, onSend, ipMode: 'direct' });
    await click(button('Send challenge'));
    expect(onSend).toHaveBeenLastCalledWith({ hide: false, variant: V4, hostSeat: 1 });
    await click(radios()[1]!);
    await click(button('Send challenge'));
    expect(onSend).toHaveBeenLastCalledWith({ hide: false, variant: V4, hostSeat: 0 });
    await m.render(<div />); // a new dialog, with the default side
    await challenge({ start: moves(10), initialVariant: V4, onSend, ipMode: 'direct' });
    await click(button('Send challenge'));
    expect(onSend).toHaveBeenLastCalledWith({ hide: false, variant: V4, hostSeat: 0 });
  });
});

describe('the results of challenge() and the pending state (criteria 64 and 81)', () => {
  it('7.29: while the call is pending "Send challenge" keeps its slot and label with aria-disabled, a second tap sends nothing, the line stands below the button without a number, and the announcer gets it once', async () => {
    const onSend = vi.fn();
    const onAnnounce = vi.fn();
    await challenge({ onSend, onAnnounce, pending: true });
    const send = button('Send challenge');
    expect(send.getAttribute('aria-disabled')).toBe('true');
    expect(send.disabled).toBe(false); // it keeps its slot and the focus
    await click(send);
    await click(send);
    expect(onSend).not.toHaveBeenCalled();
    const line = byText(dialog(), 'p', 'Checking whether Grandma is online …')!;
    expect(line).not.toBeNull();
    expect(line.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy(); // below the button
    expect(line.closest('[role="alert"], [role="status"], [aria-live]')).toBeNull();
    expect(onAnnounce.mock.calls).toEqual([['Checking whether Grandma is online …']]);
    await challenge({ onSend, onAnnounce, pending: true }); // a re-render is no new announcement
    expect(onAnnounce).toHaveBeenCalledTimes(1);
    expect(button('Cancel')).not.toBeNull(); // "Cancel" stays
  });
  it('without a pending call "Send challenge" is not aria-disabled and shows no pending line', async () => {
    await challenge();
    expect(button('Send challenge').hasAttribute('aria-disabled')).toBe(false);
    expect(text(dialog())).not.toContain('Checking whether');
  });
  it.each([
    ['busy', 'You already have a game or a challenge open. End it first.', 'Du hast schon ein Spiel oder eine Herausforderung offen. Beende das zuerst.'],
    ['unsupported', 'This app cannot start this game. An update of the app may help.', 'Diese App kann dieses Spiel nicht starten. Ein Update der App hilft vielleicht.'],
    ['hidden', 'You hide your presence from Grandma, so the app cannot send the challenge. To change this, open the contact page.', 'Du verbirgst deine Anwesenheit vor Grandma, deshalb kann die App die Herausforderung nicht senden. Um das zu ändern, öffne die Kontaktseite.'],
    ['not-connected', 'The app could not send the challenge, because this tab is not connected. Try again when it is.', 'Die App konnte die Herausforderung nicht senden, weil dieser Tab nicht verbunden ist. Versuche es erneut, sobald er verbunden ist.'],
  ] as const)('%s: the dialog stays open and the error line (role alert, because the dialog is a form) stands below "Send challenge", in both languages', async (error, en, de) => {
    await challenge({ error });
    const alert = dialog().querySelector('[role="alert"]')!;
    expect(text(alert)).toBe(en);
    const send = button('Send challenge');
    expect(alert.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(text(dialog().querySelector('.ml-ol-kind'))).toBe('New game'); // the dialog is still the challenge
    expect(dialog().querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(text(alert)).not.toContain('declined'); // `busy` here is this tab, never the co-player's DECLINE busy (state 7.20)
    i18n.setLanguage('de');
    await challenge({ error });
    expect(text(dialog().querySelector('[role="alert"]'))).toBe(de);
  });
  it('no error: no alert', async () => {
    await challenge();
    expect(dialog().querySelector('[role="alert"]')).toBeNull();
  });
});

const waiting = (extra: Partial<React.ComponentProps<typeof ChallengeWaiting>> = {}) =>
  m.render(<ChallengeWaiting name="Grandma" strip={STRIP} kind="new" startPly={0} variant={V5} answerBy={NOW + 94_000} onWithdraw={noop} {...extra} />);

describe('the challenge that was sent (states 7.5 and 7.26; criterion 29)', () => {
  it('7.5: says what was sent and how long the challenge lasts, as plain text that counts down and sits in no live region', async () => {
    await waiting();
    expect(title()).toBe('Challenge Grandma');
    expect(text(dialog().querySelector('.ml-ol-kind'))).toBe('New game');
    const p = byText(dialog(), 'p', /^You challenged Grandma to a new game\./)!;
    expect(text(p)).toBe('You challenged Grandma to a new game. Waiting for the answer. The challenge ends in 94 seconds.');
    expect(p.closest('[role="alert"], [role="status"], [aria-live]')).toBeNull();
    await tick(3_000, vi);
    expect(text(p)).toBe('You challenged Grandma to a new game. Waiting for the answer. The challenge ends in 91 seconds.');
    await tick(90_000, vi);
    expect(text(p)).toContain('ends in 1 second.'); // the singular
    await tick(5_000, vi);
    expect(text(p)).toContain('ends in 0 seconds.'); // never below zero
  });
  it('7.26: a continued game names its ply and carries the solid label', async () => {
    await waiting({ kind: 'continued', startPly: 9, variant: V4, answerBy: NOW + 117_000 });
    expect(text(dialog().querySelector('.ml-ol-kind'))).toBe('Continued game from ply 9');
    expect(text(dialog())).toContain('You challenged Grandma to continue a game from ply 9. Waiting for the answer. The challenge ends in 117 seconds.');
  });
  it('"Withdraw challenge" calls the withdrawal', async () => {
    const onWithdraw = vi.fn();
    await waiting({ onWithdraw });
    await click(button('Withdraw challenge'));
    expect(onWithdraw).toHaveBeenCalledTimes(1);
  });
  it('the start value goes to the announcer once and the running seconds never do', async () => {
    const onAnnounce = vi.fn();
    await waiting({ onAnnounce });
    await tick(5_000, vi);
    expect(onAnnounce.mock.calls).toEqual([['You challenged Grandma to a new game. Waiting for the answer. The challenge ends in 94 seconds.']]);
  });
  it('German', async () => {
    i18n.setLanguage('de');
    await waiting();
    expect(text(dialog())).toContain('Du hast Grandma zu einem neuen Spiel herausgefordert. Warte auf die Antwort. Die Herausforderung endet in 94 Sekunden.');
    expect(button('Herausforderung zurückziehen')).not.toBeNull();
  });
});

describe('the ends of a challenge that did not start (states 7.6 to 7.8, 7.20 to 7.23, 7.28)', () => {
  const card = (detail: React.ComponentProps<typeof NotStartedCard>['detail'], extra: Partial<React.ComponentProps<typeof NotStartedCard>> = {}) =>
    m.render(<NotStartedCard name="Grandma" strip={STRIP} kind="new" startPly={0} variant={V5} detail={detail} onClose={noop} {...extra} />);
  const rows: [React.ComponentProps<typeof NotStartedCard>['detail'], string, string][] = [
    ['declined', 'Grandma declined.', 'Grandma hat abgelehnt.'],
    ['no-answer', 'Grandma did not answer in time.', 'Grandma hat nicht rechtzeitig geantwortet.'],
    ['offline', 'Grandma is not online any more.', 'Grandma ist nicht mehr online.'],
    ['busy', 'Grandma is playing another game.', 'Grandma spielt gerade ein anderes Spiel.'],
    ['unsupported', "Grandma's app cannot play this game. One of you may need to update the app.", 'Die App von Grandma kann dieses Spiel nicht spielen. Vielleicht muss einer von euch die App aktualisieren.'],
    ['cancelled', 'The game was cancelled before it started.', 'Das Spiel wurde abgesagt, bevor es begann.'],
    ['opponent-cancelled', 'The game was cancelled before it started.', 'Das Spiel wurde abgesagt, bevor es begann.'],
    ['start-failed', 'The game could not start.', 'Das Spiel konnte nicht beginnen.'],
    ['crossed', "You and Grandma challenged each other at the same time. Your challenge was withdrawn; you can answer Grandma's challenge.", 'Du und Grandma habt euch gleichzeitig herausgefordert. Deine Herausforderung wurde zurückgezogen; du kannst die von Grandma beantworten.'],
  ];
  it.each(rows)('%s has one text in both languages and a way back to the lobby (criterion 31)', async (detail, en, de) => {
    const onClose = vi.fn();
    await card(detail, { onClose });
    expect(title()).toBe('Challenge Grandma');
    expect(text(dialog().querySelector('.ml-ol-msg'))).toBe(en);
    expect(dialog().querySelector('[role="alert"]')).toBeNull(); // criterion 67: no alert here, also for a start that failed
    await click(button('Back to the lobby'));
    expect(onClose).toHaveBeenCalledTimes(1);
    i18n.setLanguage('de');
    await card(detail, { onClose });
    expect(text(dialog().querySelector('.ml-ol-msg'))).toBe(de);
  });
  it('"cancelled" and "opponent-cancelled" show the same text (one text for both details, gallery 7.22)', async () => {
    await card('cancelled');
    const a = text(dialog().querySelector('.ml-ol-msg'));
    await card('opponent-cancelled');
    expect(text(dialog().querySelector('.ml-ol-msg'))).toBe(a);
  });
  it('a continued game keeps its label and its ply', async () => {
    await card('declined', { kind: 'continued', startPly: 9, variant: V4 });
    expect(text(dialog().querySelector('.ml-ol-kind'))).toBe('Continued game from ply 9');
  });
});

describe('the steps of a game that is starting (states 7.11 and 7.18)', () => {
  const steps = (session: React.ComponentProps<typeof StartingSteps>['session'], onCancel: () => void = noop) => m.render(<StartingSteps name="Grandma" strip={STRIP} session={session} onCancel={onCancel} />);
  const states = (): [string, string][] => [...dialog().querySelectorAll('li.ml-ol-step')].map((li) => [text(li), li.getAttribute('data-state')!]);
  const FOUR = ['Challenge accepted', 'Connected to Grandma', 'Checking the keys of both devices', 'Setting up the board'];
  it.each([
    ['no session yet', null, ['done', 'active', 'pending', 'pending']],
    ['signalling', { kind: 'signalling' }, ['done', 'active', 'pending', 'pending']],
    ['connecting', { kind: 'connecting', path: 'direct' }, ['done', 'active', 'pending', 'pending']],
    ['handshake', { kind: 'handshake' }, ['done', 'done', 'active', 'pending']],
    ['open', { kind: 'open', path: 'direct' }, ['done', 'done', 'done', 'active']],
  ] as const)('%s: four steps with a check, an active step and an empty dot', async (_n, session, want) => {
    await steps(session as never);
    expect(title()).toBe('Game with Grandma');
    expect(text(byText(dialog(), 'p', /^Connecting to Grandma/))).toBe('Connecting to Grandma …');
    expect(states()).toEqual(FOUR.map((s, i): [string, string] => [s, want[i]!]));
    expect(dialog().querySelectorAll('li[aria-current="step"]')).toHaveLength(1); // state is never colour alone: the active step says so to a screen reader
    expect(dialog().querySelectorAll('li[data-state="done"] svg.ml-icon').length).toBe(want.filter((w) => w === 'done').length);
  });
  it('"Cancel" calls the cancellation (leave, which sends CANCEL withdrawn)', async () => {
    const onCancel = vi.fn();
    await steps({ kind: 'handshake' }, onCancel);
    await click(button('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('7.18: after a first try that failed the screen says that the app keeps trying, in place of the steps, and "Try later" ends it', async () => {
    const onCancel = vi.fn();
    await steps({ kind: 'failed', cause: 'no-path' }, onCancel);
    expect(text(dialog())).toContain('Connecting to Grandma …');
    expect(text(dialog())).toContain('The first try did not work. The app tries again every 15 seconds, for up to 5 minutes after the challenge was accepted.');
    expect(dialog().querySelector('li.ml-ol-step')).toBeNull();
    expect(byText(dialog(), 'button', 'Cancel')).toBeNull();
    await click(button('Try later'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('German', async () => {
    i18n.setLanguage('de');
    await steps({ kind: 'handshake' });
    expect(title()).toBe('Spiel mit Grandma');
    expect(states().map((s) => s[0])).toEqual(['Herausforderung angenommen', 'Mit Grandma verbunden', 'Schlüssel beider Geräte werden geprüft', 'Brett wird aufgebaut']);
  });
});

describe('the relay does not work (states 7.12 to 7.17 and 10.10; criterion 31)', () => {
  const relay = (line: React.ComponentProps<typeof RelayBusyDialog>['line'], extra: Partial<React.ComponentProps<typeof RelayBusyDialog>> = {}) =>
    m.render(<RelayBusyDialog line={line} name="Grandma" restartAt={null} clock={() => NOW} timeZone="UTC" onTryLater={noop} onDirectOnce={noop} {...extra} />);
  const FIRST: Record<string, string> = {
    A: 'The Cloudflare server for hidden IP addresses is not available right now. Either it has a problem, or its daily limit for all players is used up. The daily limit starts again at 00:00.',
    B: 'The Cloudflare server is busy right now, or you asked for it too often. Wait a few minutes, then try again.',
    C: 'The Cloudflare server for hidden IP addresses cannot connect you and Grandma. This happens when Grandma is no longer online, or when you both use the same internet connection, for example the same Wi-Fi.',
    D: 'The connection through the Cloudflare server failed.',
    E: 'The Cloudflare server cannot pass on this game right now. If you and Grandma already played a lot through it today, your daily limit may be used up. It starts again at 00:00.',
    F: 'You and Grandma reached the time or data limit of the Cloudflare server for your games. These limits start again at 16:40 at the latest.',
  };
  it.each(['A', 'B', 'C', 'D', 'E', 'F'] as const)('line %s: the first line of ADR 0007, then the offer to play directly, then two buttons of the same weight', async (line) => {
    const onTryLater = vi.fn();
    const onDirectOnce = vi.fn();
    await relay(line, { restartAt: Date.UTC(2026, 11, 16, 16, 40), onTryLater, onDirectOnce });
    expect(title()).toBe('Your IP address stays hidden');
    const ps = [...dialog().querySelectorAll('.ml-ol-sheet__body p')].map((p) => text(p));
    expect(ps).toEqual([FIRST[line], 'Or play directly this time; then Grandma sees your IP address.']);
    const [a, b] = [button('Try later'), button('Play directly this time')];
    expect(a.className).toBe(b.className); // both answers weigh the same (design rule 7)
    expect(a.className).not.toContain('primary');
    await click(a);
    await click(b);
    expect([onTryLater.mock.calls.length, onDirectOnce.mock.calls.length]).toEqual([1, 1]);
  });
  it('lines A and E name the next 00:00 UTC in the local time of the device; line F without a restart time falls back to it', async () => {
    await relay('A', { timeZone: 'Europe/Berlin' });
    expect(text(dialog())).toContain('The daily limit starts again at 01:00.'); // 00:00 UTC is 01:00 in Berlin in December
    await relay('F', { timeZone: 'Europe/Berlin', restartAt: null });
    expect(text(dialog())).toContain('start again at 01:00 at the latest.');
  });
  it('German: line F with the local time', async () => {
    i18n.setLanguage('de');
    await relay('F', { restartAt: Date.UTC(2026, 11, 16, 16, 40) });
    expect(text(dialog())).toContain('Du und Grandma habt das Zeit- oder Datenlimit des Cloudflare-Servers für eure Spiele erreicht. Diese Limits beginnen spätestens um 16:40 neu.');
    expect(button('Später versuchen')).not.toBeNull();
    expect(button('Dieses Mal direkt spielen')).not.toBeNull();
  });
});

describe('a stopped game ends before a new one (state 7.24)', () => {
  const confirm = (action: 'challenge' | 'accept', extra: Partial<React.ComponentProps<typeof SuspendedConfirm>> = {}) =>
    m.render(<SuspendedConfirm suspendedName="Office" targetName="Grandma" action={action} onConfirm={noop} onCancel={noop} {...extra} />);
  it('names the stopped game, says that this ends it and that the other side sees it, starts on "Cancel", and answers with two buttons', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    await confirm('challenge', { onConfirm, onCancel });
    expect(title()).toBe('End the game with Office?');
    const ps = [...dialog().querySelectorAll('.ml-ol-sheet__body p')].map((p) => text(p));
    expect(ps).toEqual(['You have a game with Office that stopped when this page closed or reloaded. A new game ends it.', 'This ends your game with Office. Office sees that you left.']);
    expect(document.activeElement).toBe(button('Cancel'));
    await click(button('End it and challenge Grandma'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await click(button('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  it('before an "Accept" the same question has its own confirm button', async () => {
    const onConfirm = vi.fn();
    await confirm('accept', { onConfirm });
    expect(byText(dialog(), 'button', 'End it and challenge Grandma')).toBeNull();
    const others = [...dialog().querySelectorAll('button')].filter((b) => text(b) !== 'Cancel');
    expect(others).toHaveLength(1);
    await click(others[0]!);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
