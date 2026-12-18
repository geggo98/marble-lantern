// @vitest-environment jsdom
// An automated accessibility scan of the new screens of a game of three people, in a DOM (UI spec docs/plans/2026-12-15-online-ui.spec.md, criterion 59: "no serious or critical violation"; slice 7).
// What it covers: axe-core's rules over the dialog of each screen, in English and German, except the colour contrast rule, which needs a layout engine; the browser scan of `e2e/a11y-scan.ts` checks contrast in a real page
// and stays the gate for it. Limits: axe-core finds only part of the problems (the manual tests MU1 to MU3 and the keyboard run of criterion 60 stay); `axe-core` is a dependency of `@axe-core/playwright`, not of this package.
// Oracle: the rule set of axe-core; the criterion's words. A scan that sees no rule would pass an empty dialog, so each run checks that axe ran a number of rules and that the dialog was not empty.
import { act } from 'react';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import type { OnlineVariant } from '../game/types.ts';
import { ChallengeDialog } from './ChallengeDialog';
import { ChallengeWaiting, NotStartedCard } from './GameStates';
import { IncomingChallengeDialog } from './IncomingChallenge';
import { startMoves } from './testing/start-moves';

const V4: OnlineVariant = { jump: 'adjacent', rows: 4, camps: 'closed' };
const noop = (): void => undefined;
let m: Mounted;
beforeEach(() => {
  m = mount();
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});

async function scan(screen: string): Promise<void> {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(text(dialog).length, `${screen}: the dialog is empty`).toBeGreaterThan(20);
  const r = await axe.run(dialog, { rules: { 'color-contrast': { enabled: false } } });
  expect(r.passes.length + r.violations.length, `${screen}: axe ran no rule`).toBeGreaterThan(5);
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
  expect(bad, `${screen}`).toEqual([]);
}

const screens: [string, () => React.ReactNode][] = [
  ['incoming three, a person', () => <IncomingChallengeDialog name="Grandma" strip={<div />} kind="new" start={[]} variant={V4} seat={1} hostSeat={0} third={{ kind: 'person', name: 'Office', ipMode: 'first', onChangeIp: noop }} answerBy={Date.now() + 100_000} ipMode="first" onAccept={noop} onDecline={noop} onChangeIp={noop} />],
  ['incoming three, blocked', () => <IncomingChallengeDialog name="Grandma" strip={<div />} kind="new" start={[]} variant={V4} seat={1} hostSeat={0} third={{ kind: 'person', name: null, ipMode: 'first', onChangeIp: noop }} blocked="not-a-contact" answerBy={Date.now() + 100_000} ipMode="direct" onAccept={noop} onDecline={noop} onChangeIp={noop} />],
  ['incoming three, the AI', () => <IncomingChallengeDialog name="Grandma" strip={<div />} kind="new" start={[]} variant={V4} seat={2} hostSeat={0} third={{ kind: 'ai', strength: 3 }} answerBy={Date.now() + 100_000} ipMode="hidden" onAccept={noop} onDecline={noop} onChangeIp={noop} />],
  ['incoming three, continued', () => <IncomingChallengeDialog name="Grandma" strip={<div />} kind="continued" start={startMoves(6, V4, 3)} variant={V4} seat={1} hostSeat={0} third={{ kind: 'person', name: 'Office', ipMode: 'direct', onChangeIp: noop }} answerBy={Date.now() + 100_000} ipMode="direct" onAccept={noop} onDecline={noop} onChangeIp={noop} />],
  ['challenge of three, with the AI seat', () => <ChallengeDialog name="Grandma" contactId="g" others={[{ id: 'o', name: 'Office', ipMode: 'first' }]} strip={<div />} start={[]} initialVariant={V4} ipMode="first" pending={false} error="not-contacts" onSend={noop} onCancel={noop} onChangeIp={noop} />],
  ['waiting for both', () => <ChallengeWaiting name="Grandma" coName="Office" strip={<div />} kind="new" startPly={0} variant={V4} answerBy={Date.now() + 100_000} onWithdraw={noop} />],
  ['one guest missing', () => <NotStartedCard name="Office" both={['Grandma', 'Office']} aiInstead={{ name: 'Office', onPlay: noop, error: null }} strip={<div />} kind="new" startPly={0} variant={V4} detail="declined" onClose={noop} />],
];

describe('axe-core over the screens of a game of three (criterion 59)', () => {
  for (const lang of ['en', 'de'] as const) {
    it.each(screens)(`${lang}: %s has no serious or critical violation`, async (name, node) => {
      i18n.setLanguage(lang);
      await m.render(node());
      if (name.startsWith('challenge of three')) {
        // the seat lists show only after "3"
        const three = [...document.querySelectorAll<HTMLInputElement>('input[name="players"]')].find((r) => r.value === '3')!;
        const { click } = await import('../../online-shell/testing/dom');
        await click(three);
        // and the AI seat, with the list of its strength
        const seat = document.querySelectorAll<HTMLSelectElement>('select[data-seat]')[2]!;
        await act(async () => {
          seat.value = 'ai';
          seat.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(document.querySelector('select[data-strength]')).not.toBeNull();
      }
      await scan(`${lang} ${name}`);
    });
  }
});
