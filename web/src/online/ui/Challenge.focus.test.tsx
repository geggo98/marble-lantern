// @vitest-environment jsdom
// Where the focus stands when a screen of a challenge opens, with the real connection strip in it (UI spec docs/plans/2026-12-15-online-ui.spec.md, "Accessibility", rule 1 and criterion 60;
// review of slice 3: "Each challenge dialog puts the compact ConnectionStrip first in its body, and the strip's only button in the online state is 'Go offline'").
// Oracle: WCAG 2.4.3 and the spec's rule 1: a dialog that opens puts the focus on its first control or on the control it names; the focus never stands on a control that leaves the page's online mode
// ("Go offline") unless the player moved there. An incoming challenge opens without the player asking: no answer button is preselected (as layer 1, UI spec rule 1), the focus stands on the sheet.
// The earlier tests of these screens pass a strip without a button (`strip-marker`), so they cannot see this: here the strip is the real one in the state "online".
// Contribution: kills "no screen marks its own first focus" (the focus falls on the first tabbable control of the body, the strip's button).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import type { OnlineVariant } from '../game/types.ts';
import { startMoves } from './testing/start-moves';
import { ChallengeDialog } from './ChallengeDialog';
import { ConnectionStrip } from './ConnectionStrip';
import { ChallengeWaiting, NotStartedCard, StartingSteps } from './GameStates';
import { IncomingChallengeDialog, RanOutDialog } from './IncomingChallenge';

const NOW = Date.UTC(2026, 11, 16, 10, 0, 0);
const V4: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' };
const noop = (): void => undefined;
const strip = (
  <ConnectionStrip compact activation={{ kind: 'online' }} connection={{ kind: 'online' }} onGoOnline={noop} onGoOffline={noop} onReconnect={noop} onPlayHere={noop} onConnectThisTab={noop} />
);
let m: Mounted;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(NOW));
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  vi.useRealTimers();
});
const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role="dialog"]')!;
const focused = (): string => text(document.activeElement);

describe('the first focus of the screens of a challenge, with the real strip in them', () => {
  it('the strip of the online state has a button, and it is "Go offline" (the premise of every test below)', async () => {
    await m.render(strip);
    expect(text(m.host.querySelector('button'))).toBe('Go offline');
  });
  it('7.1: the focus stands on the first control of the content, not on "Go offline"', async () => {
    await m.render(<ChallengeDialog name="Grandma" strip={strip} start={[]} initialVariant={V4} ipMode="direct" pending={false} error={null} onSend={noop} onCancel={noop} onChangeIp={noop} />);
    expect(focused()).toBe('Change the game');
  });
  it('7.1 of a continued game: the focus stands on the first control of the content, not on "Go offline"', async () => {
    await m.render(<ChallengeDialog name="Grandma" strip={strip} start={startMoves(3)} initialVariant={V4} ipMode="direct" pending={false} error={null} onSend={noop} onCancel={noop} onChangeIp={noop} />);
    expect(document.activeElement).toBe(dialog().querySelector('input[name="side"]:checked'));
  });
  it('7.5: the waiting screen puts the focus on the sheet, not on "Go offline"', async () => {
    await m.render(<ChallengeWaiting name="Grandma" strip={strip} kind="new" startPly={0} variant={V4} answerBy={NOW + 90_000} onWithdraw={noop} />);
    expect(document.activeElement).toBe(dialog());
  });
  it.each(['declined', 'no-answer', 'offline', 'busy', 'unsupported', 'cancelled', 'start-failed', 'crossed'] as const)('7.6 to 7.8 and the other ends (%s): the focus stands on "Back to the lobby"', async (detail) => {
    await m.render(<NotStartedCard name="Grandma" strip={strip} kind="new" startPly={0} variant={V4} detail={detail} onClose={noop} />);
    expect(focused()).toBe('Back to the lobby');
  });
  it('7.11: the steps of the start put the focus on the sheet, not on "Go offline"', async () => {
    await m.render(<StartingSteps name="Grandma" strip={strip} session={null} onCancel={noop} />);
    expect(document.activeElement).toBe(dialog());
  });
  it.each(['new', 'continued'] as const)('7.9 and 7.27 (%s): an incoming challenge opens without a question of the player: the focus stands on the sheet, on no answer button and not on "Go offline"', async (kind) => {
    await m.render(
      <IncomingChallengeDialog name="Grandma" strip={strip} kind={kind} start={kind === 'new' ? [] : startMoves(3)} variant={V4} seat={1} answerBy={NOW + 120_000} ipMode="direct" onAccept={noop} onDecline={noop} onChangeIp={noop} />,
    );
    expect(document.activeElement).toBe(dialog());
  });
  it('7.19: the dialog that says a challenge ran out opens on the sheet, not on "Go offline"', async () => {
    await m.render(<RanOutDialog name="Grandma" strip={strip} onChallenge={noop} onClose={noop} />);
    expect(document.activeElement).toBe(dialog());
  });
});
