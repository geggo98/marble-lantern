// @vitest-environment jsdom
// The screen of an incoming challenge to a game of three (UI spec docs/plans/2026-12-15-online-ui.spec.md, slice 7 and rule 8 of "The online game on the play screen": "A guest must not accept a game whose
// co-guest the screen cannot name"; help spec docs/plans/2026-12-14-online-help-and-three-players.spec.md, "Invitation with two guests" rules 3 and 4, "The IP address in a game of three people" and the
// draft table "Three players").
// Oracle: the draft texts of that table, typed here from it; the seat that begins is seat 0 (game spec: seat 0 moves first); the three seats of a challenge are the host's, the receiver's and the third,
// whose number is 0 + 1 + 2 minus the other two (help spec, "The CHALLENGE": "third seat: the seat that is neither the host's nor the receiver's").
// Contribution: new tests for the branches `third` person, `third` AI, `blocked` of `IncomingChallengeDialog`; the sentence of a continued game of three has no draft text yet (`[[TEXT NEEDED]]`).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text, tick } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import type { OnlineVariant } from '../game/types.ts';
import { IncomingChallengeDialog } from './IncomingChallenge';

const NOW = Date.UTC(2026, 11, 16, 10, 0, 0);
const V4: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' };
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
const button = (name: string | RegExp): HTMLButtonElement => byText(dialog(), 'button', name) as HTMLButtonElement;
type Props = React.ComponentProps<typeof IncomingChallengeDialog>;
const person = (extra: Record<string, unknown> = {}): NonNullable<Props['third']> =>
  ({ kind: 'person', name: 'Office', ipMode: 'first', onChangeIp: noop, ...extra }) as NonNullable<Props['third']>;
const incoming = (extra: Partial<Props> = {}) =>
  m.render(
    <IncomingChallengeDialog
      name="Grandma"
      strip={<div />}
      kind="new"
      start={[]}
      variant={V4}
      seat={1}
      hostSeat={0}
      third={person()}
      answerBy={NOW + 102_000}
      ipMode="first"
      onAccept={noop}
      onDecline={noop}
      onChangeIp={noop}
      {...extra}
    />,
  );

describe('a challenge to a game of three with a person as the third player (draft table "Three players", row "incoming challenge, three people")', () => {
  it('names the challenger and the co-guest in one sentence, with who begins and the seconds, before the two answers', async () => {
    await incoming();
    const sentence = byText(dialog(), 'p', /^Grandma challenges you to a game of three/)!;
    // the host holds seat 0, so the host begins
    expect(text(sentence)).toBe('Grandma challenges you to a game of three with Office. Grandma begins. The challenge ends in 102 seconds.');
    const buttons = [...dialog().querySelectorAll('button')].map((b) => text(b));
    expect(buttons.indexOf('Accept')).toBeGreaterThanOrEqual(0);
    expect(sentence.compareDocumentPosition(button('Accept')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // the co-guest is read before the answer
    expect(button('Accept').getAttribute('aria-disabled')).toBeNull();
  });
  it('who begins follows seat 0: the receiver on seat 0, and the co-guest on seat 0', async () => {
    await incoming({ seat: 0, hostSeat: 1 });
    expect(text(byText(dialog(), 'p', /^Grandma challenges you to a game of three/))).toBe('Grandma challenges you to a game of three with Office. You begin. The challenge ends in 102 seconds.');
    await incoming({ seat: 1, hostSeat: 2 }); // the third seat is 0: the co-guest
    expect(text(byText(dialog(), 'p', /^Grandma challenges you to a game of three/))).toBe('Grandma challenges you to a game of three with Office. Office begins. The challenge ends in 102 seconds.');
  });
  it('in German the sentence is the draft text', async () => {
    i18n.setLanguage('de');
    await incoming();
    expect(text(byText(dialog(), 'p', /^Grandma fordert dich/))).toBe('Grandma fordert dich zu einem Spiel zu dritt mit Office heraus. Grandma beginnt. Die Herausforderung endet in 102 Sekunden.');
  });
  it('the line above the IP notices names both and says that the app connects to both; below it stands the notice of the host and then the one of the co-guest, each with its own box', async () => {
    await incoming();
    expect(text(byText(dialog(), 'p', /also invited/))).toBe(
      'Grandma also invited Office to this game. Your app connects to both of them. Below, you see for each of them whether they get your IP address, and you can change it.',
    );
    const titles = [...dialog().querySelectorAll('.ml-ol-ip__title')].map((e) => text(e));
    expect(titles).toEqual(['Your IP address in games with Grandma', 'Your IP address in games with Office']);
    const boxes = [...dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes).toHaveLength(2);
    expect(new Set(boxes.map((b) => b.id)).size).toBe(2); // two labels for two boxes: a shared id would label the wrong one
    expect(text(dialog().querySelector(`label[for="${boxes[1]!.id}"]`))).toBe('Hide my IP address in games with Office');
  });
  it('with "Hide my IP address" on in all games the line says that both stay hidden and no notice stands', async () => {
    await incoming({ ipMode: 'global', third: person({ ipMode: 'global' }) });
    expect(text(byText(dialog(), 'p', /also invited/))).toBe(
      'Grandma also invited Office to this game. Your app connects to both of them. Your IP address stays hidden from both, because you hide it in all games.',
    );
    expect(dialog().querySelector('input[type="checkbox"]')).toBeNull();
    expect(dialog().querySelector('.ml-ol-line')).toBeNull(); // the one line above replaces the line of each contact
  });
  it('the stored choice of each contact shows as its own line, with "Change" calling the handler of that contact', async () => {
    const onChangeIp = vi.fn();
    const onChangeCo = vi.fn();
    await incoming({ ipMode: 'direct', onChangeIp, third: person({ ipMode: 'hidden', onChangeIp: onChangeCo }) });
    const lines = [...dialog().querySelectorAll('.ml-ol-line > span')].map((e) => text(e));
    expect(lines).toEqual(['Direct: Grandma sees your IP address', 'Hidden: through a Cloudflare server']);
    const changes = [...dialog().querySelectorAll<HTMLButtonElement>('.ml-ol-line .ml-ol-linkbtn')];
    await click(changes[1]!);
    expect(onChangeCo).toHaveBeenCalledTimes(1);
    expect(onChangeIp).not.toHaveBeenCalled();
  });
  it('"Accept" hands over the boxes of both contacts', async () => {
    const onAccept = vi.fn();
    await incoming({ onAccept });
    await click(button('Accept'));
    expect(onAccept).toHaveBeenLastCalledWith({ hide: false, coHide: false });
    const boxes = [...dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    await click(boxes[1]!);
    await click(button('Accept'));
    expect(onAccept).toHaveBeenLastCalledWith({ hide: false, coHide: true });
    await click(boxes[0]!);
    await click(button('Accept'));
    expect(onAccept).toHaveBeenLastCalledWith({ hide: true, coHide: true });
  });
  it('the announcer gets the sentence once', async () => {
    const onAnnounce = vi.fn();
    await incoming({ onAnnounce });
    await tick(20_000, vi);
    expect(onAnnounce.mock.calls).toEqual([['Grandma challenges you to a game of three with Office. Grandma begins. The challenge ends in 102 seconds.']]);
  });
});

describe('a challenge whose co-guest the player cannot play with (rule 3 of "Invitation with two guests": the prompt shows with "Accept" disabled and says why)', () => {
  it('the co-guest is no contact: the line says so, "Accept" does nothing and says why through aria-describedby, "Decline" works, and the co-guest has no notice of its own', async () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    await incoming({ blocked: 'not-a-contact', third: person({ name: null }), onAccept, onDecline });
    const why = byText(dialog(), 'p', 'You do not have the other player as a contact, so this game cannot connect.')!;
    expect(why).not.toBeNull();
    const accept = button('Accept');
    expect(accept.getAttribute('aria-disabled')).toBe('true');
    expect(accept.getAttribute('aria-describedby')).toBe(why.id);
    await click(accept);
    expect(onAccept).not.toHaveBeenCalled();
    expect(dialog().querySelectorAll('.ml-ol-ip__title')).toHaveLength(1); // only the host's notice
    await click(button('Decline'));
    expect(onDecline).toHaveBeenCalledTimes(1);
  });
  it('this side hides its presence from the co-guest: the line names the co-guest and the contact page', async () => {
    const onAccept = vi.fn();
    await incoming({ blocked: 'hidden', onAccept });
    expect(text(dialog())).toContain('You hide your presence from Office, so this game cannot connect. To accept, turn this off on the contact page of Office.');
    await click(button('Accept'));
    expect(onAccept).not.toHaveBeenCalled();
  });
  it('in German the two lines are the draft texts', async () => {
    i18n.setLanguage('de');
    await incoming({ blocked: 'hidden' });
    expect(text(dialog())).toContain('Du verbirgst deine Anwesenheit vor Office, deshalb kann dieses Spiel keine Verbindung aufbauen. Um anzunehmen, schalte das auf der Kontaktseite von Office aus.');
    await incoming({ blocked: 'not-a-contact', third: person({ name: null }) });
    expect(text(dialog())).toContain('Du hast den anderen Spieler nicht als Kontakt, deshalb kann dieses Spiel keine Verbindung aufbauen.');
  });
});

describe('a challenge to a game of three with the AI on the third seat (draft table, row "incoming challenge, AI seat")', () => {
  it('names the AI player with its strength; the guest has one notice, the host\'s, and "Accept" works', async () => {
    const onAccept = vi.fn();
    await incoming({ third: { kind: 'ai', strength: 2 }, onAccept });
    expect(text(byText(dialog(), 'p', /^Grandma challenges you to a game of three/))).toBe(
      'Grandma challenges you to a game of three with the AI player (Standard). Grandma begins. The challenge ends in 102 seconds.',
    );
    expect(dialog().querySelectorAll('.ml-ol-ip__title')).toHaveLength(1);
    expect(byText(dialog(), 'p', /also invited/)).toBeNull(); // the AI runs on the host's device and adds no recipient (help spec: "adds no recipient")
    await click(button('Accept'));
    expect(onAccept).toHaveBeenLastCalledWith({ hide: false });
  });
  it('in German the sentence is the draft text', async () => {
    i18n.setLanguage('de');
    await incoming({ third: { kind: 'ai', strength: 4 } });
    expect(text(byText(dialog(), 'p', /^Grandma fordert dich/))).toBe('Grandma fordert dich zu einem Spiel zu dritt mit dem KI-Spieler (Maximal) heraus. Grandma beginnt. Die Herausforderung endet in 102 Sekunden.');
  });
});
