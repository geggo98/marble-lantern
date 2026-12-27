// @vitest-environment jsdom
// The consent sheets and the confirmations (UI spec, flow 2; criteria 2, 3, 5, 6, 8; ADR 0007, design rules 1 to 3 and "Notes for phase P6").
// Oracle: ADR 0007: W-CONSENT, W-DETAILS, W-CHANGE, W-OFF, W-RESET, W-IOS word for word; "Neither 'Turn on online mode' nor 'Keep online mode on' is the default button of its dialog; Enter does nothing
// until one button has focus"; "The two buttons of layer 1 get the same component and variant, and so do the two buttons of W-CHANGE"; "Delete all online data starts on Cancel" (criterion 8);
// W-IOS: "Show me how shows the install instruction below the text of W-IOS and keeps W-IOS open"; "Continue in Safari closes W-IOS and shows layer 1"; "Closing W-IOS in any other way counts as Not now".
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { ConfirmDialog } from './ConfirmDialog';
import { ConsentChangeSheet } from './ConsentChangeSheet';
import { ConsentSheet } from './ConsentSheet';
import { IosStorageWarning } from './IosStorageWarning';
import { WithdrawSheet } from './WithdrawSheet';

let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
});
afterEach(async () => {
  await m.unmount();
  i18n.setLanguage('en');
});
const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role="dialog"]')!;
const key = (el: Element | Document, k: string): Promise<void> => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
const buttonsOf = (root: ParentNode): HTMLButtonElement[] => [...root.querySelectorAll<HTMLButtonElement>('button')];

// Review finding (ui and shell, security, medium). Oracle: ADR 0007 row R2 (layer 3 reachable from layer 1, W-DETAILS and, by S4, W-CHANGE). In the app the links are the in-app route `#/privacy-notice`
// (UI spec, "Routes and state"); a container that cannot route that hash, such as the join page, passes `noticeHref` and gets a link that opens that address in a new tab.
describe('the links to layer 3 (R2)', () => {
  const links = (): HTMLAnchorElement[] => [...dialog().querySelectorAll<HTMLAnchorElement>('a')].filter((a) => ['Privacy notice', 'Full privacy notice'].includes(text(a)));
  it('layer 1: without `noticeHref` both links are the route of the app and stay in this tab', async () => {
    await m.render(<ConsentSheet onTurnOn={vi.fn()} onNotNow={vi.fn()} />);
    expect(links().map((a) => a.getAttribute('href'))).toEqual(['#/privacy-notice', '#/privacy-notice']);
    expect(links().map((a) => a.getAttribute('target'))).toEqual([null, null]);
  });
  it('layer 1: with `noticeHref` both links (the footer link and the one in "Who is responsible") use it in a new tab', async () => {
    await m.render(<ConsentSheet onTurnOn={vi.fn()} onNotNow={vi.fn()} noticeHref="/base/#/privacy-notice" />);
    expect(links().map((a) => a.getAttribute('href'))).toEqual(['/base/#/privacy-notice', '/base/#/privacy-notice']);
    expect(links().map((a) => a.getAttribute('target'))).toEqual(['_blank', '_blank']);
    expect(links().map((a) => (a.getAttribute('rel') ?? '').split(' ').sort())).toEqual([['noopener', 'noreferrer'], ['noopener', 'noreferrer']]);
  });
  it('W-CHANGE: without `noticeHref` the link is the route of the app; with it, the address in a new tab', async () => {
    await m.render(<ConsentChangeSheet onKeep={vi.fn()} onTurnOff={vi.fn()} />);
    expect(links().map((a) => [a.getAttribute('href'), a.getAttribute('target')])).toEqual([['#/privacy-notice', null]]);
    await m.render(<ConsentChangeSheet onKeep={vi.fn()} onTurnOff={vi.fn()} noticeHref="/base/#/privacy-notice" />);
    expect(links().map((a) => [a.getAttribute('href'), a.getAttribute('target')])).toEqual([['/base/#/privacy-notice', '_blank']]);
  });
});

describe('layer 1, W-CONSENT (criteria 2 and 3)', () => {
  let onTurnOn: () => void;
  let onNotNow: () => void;
  beforeEach(async () => {
    onTurnOn = vi.fn();
    onNotNow = vi.fn();
    await m.render(<ConsentSheet onTurnOn={onTurnOn} onNotNow={onNotNow} />);
  });
  it('is a modal dialog named by its title, in English word for word', () => {
    const d = dialog();
    expect(d.getAttribute('aria-modal')).toBe('true');
    expect(text(document.getElementById(d.getAttribute('aria-labelledby')!))).toBe('Play online with your contacts');
    const t = text(d);
    expect(t).toContain('Online mode lets you play with people you add as contacts. It stays off until you turn it on. Even then, the app always starts offline. It goes online only when you tap “Go online”, each time you open it.');
    expect(t).toContain('What happens when you turn it on');
    expect(t).toContain('Cloudflare sees your IP address, your address on the internet.');
    expect(t).toContain('When three people play, both others can see it.');
    expect(t).toContain('The other players see which move help you use: none, targets or AI.');
    expect(t).toContain('Your online identity and your contacts are saved only on this device. There is no account.');
    expect(t).toContain('If you are under 16, a parent or guardian must agree first.');
    expect(t).toContain('By tapping “Turn on online mode”, you agree to this and go online now.');
  });
  it('makes the page behind it inert while it is open (a screen reader and the keyboard cannot leave it) and gives it back when it closes', async () => {
    await m.render(<div />); // the sheet of the surrounding describe goes
    const page = document.createElement('div');
    document.body.appendChild(page);
    await m.render(<ConsentSheet onTurnOn={onTurnOn} onNotNow={onNotNow} />);
    expect(page.hasAttribute('inert')).toBe(true);
    await m.render(<div />);
    expect(page.hasAttribute('inert')).toBe(false);
    page.remove();
  });
  it('holds the global warning under its own heading, with the alert icon and a text label', () => {
    const w = dialog().querySelector('.ml-netwarn__item')!;
    expect(text(w.querySelector('h3'))).toBe('Your data can leave your country and the EU');
    expect(text(w)).toContain('Cloudflare is a US company with servers all over the world.');
    expect(w.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });
  it('names the operator and the contact address and the text version with the constants of the app (ADR 0007, rows R1 and R2)', () => {
    // without a values file (the test runs like the dev server) the placeholders show as they stand
    expect(text(dialog())).toContain('Operator: <operator name>, <contact address>. Text version 1.0 of Dec 27, 2026.');
  });
  it('links to layer 3 (the privacy notice) and offers layer 2 under "More details"', () => {
    const link = [...dialog().querySelectorAll('a')].find((a) => text(a) === 'Privacy notice')!;
    expect(link.getAttribute('href')).toBe('#/privacy-notice');
    const more = byText(dialog(), 'details > summary', 'More details')!;
    expect(more).not.toBeNull();
    const outer = more.parentElement as HTMLDetailsElement;
    expect(outer.open).toBe(false);
    const heads = [...outer.querySelectorAll('details > summary')].map((s) => text(s)).filter((s) => s !== 'More details');
    expect(heads).toEqual(['What goes where', 'How long', 'Where', 'On this device', 'Why, and on what legal basis', 'Your choices', 'Who is responsible']);
  });
  it('layer 2 says where the DPF check date and the layer 3 link stand (the app fills the square brackets)', () => {
    const where = [...dialog().querySelectorAll('details details')].find((d) => text(d.querySelector('summary')) === 'Where')!;
    expect(text(where)).toContain('Cloudflare is on that list (checked on Dec 26, 2026).');
    const resp = [...dialog().querySelectorAll('details details')].find((d) => text(d.querySelector('summary')) === 'Who is responsible')!;
    expect(resp.querySelector('a')?.getAttribute('href')).toBe('#/privacy-notice');
    expect(text(resp)).toContain('Full privacy notice: Privacy notice.');
    expect(text(dialog())).not.toMatch(/\[(n|r|date|link|DPF date)\]/);
  });
  it('has two answers of the same component and variant, side by side, neither primary (criterion 3)', () => {
    const answers = buttonsOf(dialog().querySelector('.ml-ol-pair')!);
    expect(answers.map((b) => text(b))).toEqual(['Turn on online mode', 'Not now']);
    expect(answers[0]!.className).toBe(answers[1]!.className);
    expect(answers[0]!.className).not.toContain('primary');
    expect(answers[0]!.parentElement).toBe(answers[1]!.parentElement);
  });
  it('starts on no answer button, and Enter on the sheet answers nothing (criterion 3)', async () => {
    const active = document.activeElement as HTMLElement;
    expect(active).toBe(dialog());
    expect(buttonsOf(dialog())).not.toContain(active);
    expect(active.tagName).not.toBe('BUTTON');
    expect(active.tagName).not.toBe('SUMMARY');
    await key(active, 'Enter');
    await key(document, 'Enter');
    expect(onTurnOn).not.toHaveBeenCalled();
    expect(onNotNow).not.toHaveBeenCalled();
  });
  it('the two answers call their callbacks, once each, and Escape counts as "Not now"', async () => {
    const answers = buttonsOf(dialog().querySelector('.ml-ol-pair')!);
    await click(answers[0]!);
    expect(onTurnOn).toHaveBeenCalledTimes(1);
    expect(onNotNow).not.toHaveBeenCalled();
    await key(dialog(), 'Escape');
    expect(onNotNow).toHaveBeenCalledTimes(1);
    await click(answers[1]!);
    expect(onNotNow).toHaveBeenCalledTimes(2);
  });
  it('in German: the title, the answers and the operator line', async () => {
    await act(async () => i18n.setLanguage('de'));
    expect(text(dialog())).toContain('Online mit deinen Kontakten spielen');
    expect(buttonsOf(dialog().querySelector('.ml-ol-pair')!).map((b) => text(b))).toEqual(['Online-Modus einschalten', 'Jetzt nicht']);
    expect(text(dialog())).toContain('Betreiber: <operator name>, <contact address>. Textversion 1.0 vom 27.12.2026.');
  });
});

describe('W-CHANGE (criteria 3 and 6)', () => {
  it('says what W-CHANGE says, with two answers of the same component and class as layer 1', async () => {
    const onKeep = vi.fn();
    const onTurnOff = vi.fn();
    await m.render(<ConsentSheet onTurnOn={() => undefined} onNotNow={() => undefined} />);
    const layer1 = buttonsOf(dialog().querySelector('.ml-ol-pair')!);
    const layer1Classes = layer1.map((b) => b.className);
    const pairClass = dialog().querySelector('.ml-ol-pair')!.className;
    await m.render(<ConsentChangeSheet onKeep={onKeep} onTurnOff={onTurnOff} />);
    const d = dialog();
    expect(text(document.getElementById(d.getAttribute('aria-labelledby')!))).toBe('Online mode has changed');
    expect(text(d)).toContain('Online mode now handles your data differently:');
    expect(text(d)).toContain('Online mode is paused until you decide.');
    const pair = d.querySelector('.ml-ol-pair')!;
    expect(pair.className).toBe(pairClass);
    const answers = buttonsOf(pair);
    expect(answers.map((b) => text(b))).toEqual(['Keep online mode on', 'Turn it off']);
    expect(answers.map((b) => b.className)).toEqual(layer1Classes);
    expect(answers[0]!.className).toBe(answers[1]!.className);
    expect(document.activeElement).toBe(d); // starts on the sheet itself: on no answer and on no link
    await key(document.activeElement!, 'Enter');
    expect(onKeep).not.toHaveBeenCalled();
    expect(onTurnOff).not.toHaveBeenCalled();
    await click(answers[0]!);
    expect(onKeep).toHaveBeenCalledTimes(1);
    await click(answers[1]!);
    expect(onTurnOff).toHaveBeenCalledTimes(1);
  });
  it('shows the line of what changed from the catalog (a pointer to "Changes to this notice" until a material change exists) and links to the full notice', async () => {
    await m.render(<ConsentChangeSheet onKeep={() => undefined} onTurnOff={() => undefined} />);
    expect(text(dialog())).toContain('The privacy notice lists what changed under “Changes to this notice”.');
    const link = [...dialog().querySelectorAll('a')].find((a) => text(a) === 'Full privacy notice')!;
    expect(link.getAttribute('href')).toBe('#/privacy-notice');
  });
});

// Oracle: the owner's decision after the go-live test (2026-12-27): the privacy notice is reachable while a consent sheet or the storage warning is open, without scrolling to its end, so its link stands in
// the sticky foot (`.ml-ol-sticky`) below the answers, once; the labels are the ones the sheets had. Contribution: the foot of ConsentSheet, ConsentChangeSheet and IosStorageWarning.
describe('the link to the privacy notice in the sticky foot of every consent sheet', () => {
  const sheets = [
    ['layer 1', 'Privacy notice', (href?: string) => <ConsentSheet onTurnOn={() => undefined} onNotNow={() => undefined} noticeHref={href} />],
    ['W-CHANGE', 'Full privacy notice', (href?: string) => <ConsentChangeSheet onKeep={() => undefined} onTurnOff={() => undefined} noticeHref={href} />],
    ['W-IOS', 'Privacy notice', (href?: string) => <IosStorageWarning onContinue={() => undefined} onClose={() => undefined} noticeHref={href} />],
  ] as const;
  it.each(sheets)('%s: the foot holds the link after the two answers, and no second one stands in the text', async (_name, label, sheet) => {
    for (const [href, expected, target] of [[undefined, '#/privacy-notice', null], ['/base/#/privacy-notice', '/base/#/privacy-notice', '_blank']] as const) {
      await m.render(sheet(href));
      const foot = dialog().querySelector<HTMLElement>(':scope > .ml-ol-sticky')!;
      const links = [...foot.querySelectorAll('a')];
      expect(links.map((a) => [text(a), a.getAttribute('href'), a.getAttribute('target')])).toEqual([[label, expected, target]]);
      expect(buttonsOf(foot)).toHaveLength(2);
      expect(buttonsOf(foot)[1]!.compareDocumentPosition(links[0]!) & Node.DOCUMENT_POSITION_FOLLOWING, 'after the answers').toBeTruthy();
      // outside the foot only the link inside the running text of "Who is responsible" (layer 2) may stand
      const outside = [...dialog().querySelectorAll('a')].filter((a) => !foot.contains(a) && !a.closest('details'));
      expect(outside).toEqual([]);
    }
  });
});

describe('W-IOS (criterion 5)', () => {
  it('shows the heading and the text, and the two buttons', async () => {
    await m.render(<IosStorageWarning onContinue={() => undefined} onClose={() => undefined} />);
    expect(text(document.getElementById(dialog().getAttribute('aria-labelledby')!))).toBe('Add the app to your Home Screen first');
    expect(text(dialog())).toContain("On iPhone and iPad, Safari can delete this app's data after some days in which you use Safari but not this app.");
    expect(buttonsOf(dialog()).map((b) => text(b))).toEqual(['Show me how', 'Continue in Safari']);
  });
  it('"Show me how" shows the install instruction of the existing key and keeps the dialog open', async () => {
    const onContinue = vi.fn();
    const onClose = vi.fn();
    await m.render(<IosStorageWarning onContinue={onContinue} onClose={onClose} />);
    const show = byText(dialog(), 'button', 'Show me how')!;
    expect(show.getAttribute('aria-expanded')).toBe('false');
    await click(show);
    expect(text(dialog())).toContain(i18n.t('pwa.install.ios'));
    expect(show.getAttribute('aria-expanded')).toBe('true');
    expect(onContinue).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
  it('"Continue in Safari" continues, and any other closing counts as "Not now" (Escape closes)', async () => {
    const onContinue = vi.fn();
    const onClose = vi.fn();
    await m.render(<IosStorageWarning onContinue={onContinue} onClose={onClose} />);
    await click(byText(dialog(), 'button', 'Continue in Safari'));
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await key(dialog(), 'Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('W-OFF and the confirmations (criterion 8; owner rule: only the irreversible actions ask)', () => {
  it('W-OFF says "Online mode is off." with the two ways on', async () => {
    const onKeep = vi.fn();
    const onDelete = vi.fn();
    await m.render(<WithdrawSheet onKeep={onKeep} onDelete={onDelete} />);
    expect(text(document.getElementById(dialog().getAttribute('aria-labelledby')!))).toBe('Online mode is off.');
    expect(text(dialog())).toContain('The app has closed all online connections.');
    await click(byText(dialog(), 'button', 'Keep for later'));
    expect(onKeep).toHaveBeenCalledTimes(1);
    await click(byText(dialog(), 'button', 'Delete now'));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
  it('closing W-OFF without a choice counts as "Keep for later" (ADR 0007, row S11)', async () => {
    const onKeep = vi.fn();
    await m.render(<WithdrawSheet onKeep={onKeep} onDelete={() => undefined} />);
    await key(dialog(), 'Escape');
    expect(onKeep).toHaveBeenCalledTimes(1);
  });
  it('a confirmation starts on "Cancel" and Escape cancels', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    await m.render(<ConfirmDialog title="Delete all online data?" text="This deletes it." confirm="Delete" cancel="Cancel" onConfirm={onConfirm} onCancel={onCancel} />);
    expect(text(document.activeElement)).toBe('Cancel');
    await key(document.activeElement!, 'Enter');
    expect(onConfirm).not.toHaveBeenCalled();
    await key(dialog(), 'Escape');
    expect(onCancel).toHaveBeenCalledTimes(1);
    await click(byText(dialog(), 'button', 'Delete'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
