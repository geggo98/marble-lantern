// @vitest-environment jsdom
// The invite screens of slice 2 (UI spec, flow 5: states 5.1 to 5.6, 5.12 and 10.3; criteria 19, 20, 21 and 82; "Results of `copyInvite()` and `shareInvite()`").
// Oracle: the spec's tables (states, the results of copy and share), criterion 19 ("The QR code and the link appear only after `phase` leaves `preparing`; copy and share act only on a tap; "Link
// copied" is announced and clears after 2 s"), criterion 20 ("The QR code is inline SVG whose modules equal `PairingView.qr.modules`"), criterion 82 ("`failed` never shows "Link copied"");
// the gallery (`flows_a.py`, `invite_name()`, `invite_preparing()`, `invite_open()`, `paste_screen()`) for words and layout; the contacts spec, "Sharing and copying" and "Paste field".
// The QR modules are checked against the grid that the test holds (the oracle), by decoding the drawn path; the encoder itself is tested in `contacts/qr.test.ts`.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { encodeQr } from '../contacts/qr';
import { InviteName } from './InviteName';
import { InviteOpen, resetInviteCapabilitiesForTests } from './InviteOpen';
import type { InviteOpenProps } from './InviteOpen';
import { PasteInvite } from './PasteInvite';
import { QrCode } from './QrCode';

let m: Mounted;
beforeEach(() => {
  m = mount();
  i18n.setLanguage('en');
  resetInviteCapabilitiesForTests();
});
afterEach(async () => {
  vi.useRealTimers();
  await m.unmount();
  i18n.setLanguage('en');
});
const noop = (): void => undefined;
const type = (el: HTMLInputElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('QrCode (criterion 20)', () => {
  /** Reads the dark modules back from the drawn path: runs `M x y h L v1 h-L z` in a grid with a quiet zone of 4 modules. */
  const decode = (svg: SVGSVGElement, size: number): Uint8Array => {
    const out = new Uint8Array(size * size);
    const d = svg.querySelector('path')!.getAttribute('d')!;
    for (const [, x, y, len] of [...d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)] as unknown as [string, string, string, string][]) {
      for (let i = 0; i < Number(len); i++) out[(Number(y) - 4) * size + (Number(x) - 4) + i] = 1;
    }
    return out;
  };
  it('draws exactly the dark modules of the code, with a quiet zone of four modules, as inline SVG', async () => {
    const qr = encodeQr('https://game.example/join/#i=v1.' + 'A'.repeat(86));
    await m.render(<QrCode qr={qr} label="QR code of the invite for Grandma" />);
    const svg = m.host.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe(`0 0 ${qr.size + 8} ${qr.size + 8}`);
    expect(Array.from(decode(svg, qr.size))).toEqual(Array.from(qr.modules));
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('QR code of the invite for Grandma');
    expect(m.host.querySelector('img')).toBeNull(); // img-src is 'self': no data image
  });
  it('a grid that is not the one of the code gives another picture (the decoder sees the difference)', async () => {
    const a = encodeQr('https://game.example/join/#i=v1.' + 'A'.repeat(86));
    const b = encodeQr('https://game.example/join/#i=v1.' + 'B'.repeat(86));
    await m.render(<QrCode qr={b} label="x" />);
    expect(Array.from(decode(m.host.querySelector('svg')!, b.size))).not.toEqual(Array.from(a.modules));
  });
  it('uses no style attribute (the policy has no style-src for attributes)', async () => {
    await m.render(<QrCode qr={encodeQr('x')} label="x" />);
    expect(m.host.querySelectorAll('[style]').length).toBe(0);
  });
});

describe('the name of an invite (state 5.1)', () => {
  it('asks for the name, explains what comes next, and creates the invite with the trimmed name on a tap', async () => {
    const onCreate = vi.fn();
    await m.render(<InviteName strip={<section data-testid="strip" />} onBack={noop} onCreate={onCreate} />);
    expect(text(m.host.querySelector('h1'))).toBe('Invite a contact');
    expect(text(m.host.querySelector('label'))).toBe('Name for this contact');
    expect(text(m.host)).toContain('Only you see this name. It stays on this device.');
    expect(text(m.host)).toContain('Next, the app shows a QR code and a link. The person scans the code or opens the link. Then you both compare two short codes.');
    expect(m.host.querySelector('[data-testid="strip"]')).not.toBeNull();
    const create = byText(m.host, 'button', 'Create invite')!;
    expect(create.classList.contains('ml-btn--primary')).toBe(true);
    await click(create); // an empty name creates nothing
    expect(onCreate).not.toHaveBeenCalled();
    expect(create.getAttribute('aria-disabled')).toBe('true');
    await type(m.host.querySelector('input')!, '  Grandma ');
    expect(create.getAttribute('aria-disabled')).toBeNull();
    await click(create);
    expect(onCreate).toHaveBeenCalledExactlyOnceWith('Grandma');
  });
  it('the Enter key in the field creates the invite too; the way back calls back', async () => {
    const onCreate = vi.fn();
    const onBack = vi.fn();
    await m.render(<InviteName strip={null} onBack={onBack} onCreate={onCreate} />);
    const input = m.host.querySelector('input')!;
    await type(input, 'Oma');
    await act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onCreate).toHaveBeenCalledExactlyOnceWith('Oma');
    await click(m.host.querySelector('.ml-ol-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
  it('speaks German', async () => {
    i18n.setLanguage('de');
    await m.render(<InviteName strip={null} onBack={noop} onCreate={noop} />);
    expect(byText(m.host, 'button', 'Einladung erstellen')).not.toBeNull();
    expect(text(m.host.querySelector('label'))).toBe('Name für diesen Kontakt');
  });
});

describe('the open invite (states 5.2 to 5.5, 5.12, 10.3; criteria 19 and 82)', () => {
  const qr = encodeQr('https://game.example/join/#i=v1.' + 'A'.repeat(86));
  const LINK = 'https://game.example/join/#i=v1.' + 'A'.repeat(86);
  const DEADLINE = Date.UTC(2026, 11, 18, 14, 30); // the pairing deadline: the invite is valid until a day before
  const base = (extra: Partial<InviteOpenProps> = {}): InviteOpenProps => ({
    name: 'Grandma',
    view: { phase: 'invite-open', link: LINK, qr, deadline: DEADLINE, waitingForServer: false },
    strip: <section data-testid="strip" />,
    disconnected: false,
    host: 'game.example',
    now: Date.UTC(2026, 11, 16, 10, 0),
    timeZone: 'UTC',
    onBack: noop,
    onCancel: noop,
    onAnnounce: noop,
    can: { copy: true, share: true },
    copy: async () => 'copied',
    share: async () => 'shared',
    ...extra,
  });
  const open = (extra: Partial<InviteOpenProps> = {}) => m.render(<InviteOpen {...base(extra)} />);

  it('preparing: no QR code, no link, no copy, no share; the line "Preparing the invite …" and "Cancel invite"', async () => {
    await open({ view: { phase: 'preparing', deadline: DEADLINE, waitingForServer: false } });
    expect(text(m.host)).toContain('Preparing the invite …');
    expect(m.host.querySelector('svg[role="img"]')).toBeNull();
    expect(byText(m.host, 'button', 'Copy link')).toBeNull();
    expect(byText(m.host, 'button', 'Share')).toBeNull();
    expect(text(m.host)).not.toContain('https://');
    expect(byText(m.host, 'button', 'Cancel invite')).not.toBeNull();
    expect(text(m.host)).not.toContain('The server is busy');
  });
  it('preparing while the server refuses (G8): the line of state 10.3 stands below, and the invite is still being made', async () => {
    await open({ view: { phase: 'preparing', deadline: DEADLINE, waitingForServer: true } });
    expect(text(m.host)).toContain('Preparing the invite …');
    expect(text(m.host)).toContain('The server is busy. The app keeps trying to create the invite.');
  });
  it('open: the title with the name, the QR code first with its note, the link section with the warning, the validity line, and the buttons', async () => {
    await open();
    expect(text(m.host.querySelector('h1'))).toBe('Invite for Grandma');
    expect(text(m.host)).toContain('Best: show this code to Grandma in person.');
    expect(text(m.host)).toContain('Let Grandma scan this code with the phone camera.');
    expect(m.host.querySelector('svg[role="img"]')!.getAttribute('aria-label')).toBe('QR code of the invite for Grandma');
    expect(text(m.host)).toContain('Or send the link');
    expect(text(m.host)).toContain('Anyone who sees your link can try to use it for 24 hours. Send it in an app with end-to-end encryption.');
    expect(text(m.host)).toContain('Valid until tomorrow, 14:30. When the invite is opened, this screen goes on with the code comparison. Open invites also wait in the lobby.');
    expect(byText(m.host, 'button', 'Copy link')).not.toBeNull();
    expect(byText(m.host, 'button', 'Share')).not.toBeNull();
    expect(byText(m.host, 'button', 'Cancel invite')).not.toBeNull();
    expect(text(m.host)).toContain('This invite opens the game at game.example. If you already have the app, paste the link into it.');
    expect(m.host.querySelector('[data-testid="strip"]')).not.toBeNull();
  });
  it('"valid until" is the day before the pairing deadline (the invite lives 24 hours; the pairing deadline follows by a day)', async () => {
    await open({ view: { phase: 'invite-open', link: LINK, qr, deadline: Date.UTC(2026, 11, 19, 9, 10), waitingForServer: false } });
    expect(text(m.host)).toContain('Valid until Friday, 09:10.');
  });
  it('copy acts only on a tap, passes the link, and answers "Link copied" in the announcer; the visible line clears after 2 s and so does the announcement', async () => {
    vi.useFakeTimers();
    const copy = vi.fn(async () => 'copied' as const);
    const onAnnounce = vi.fn();
    await open({ copy, onAnnounce });
    expect(copy).not.toHaveBeenCalled();
    await click(byText(m.host, 'button', 'Copy link'));
    expect(copy).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(onAnnounce).toHaveBeenLastCalledWith('Link copied');
    expect(text(m.host.querySelector('.ml-ol-copy__tip'))).toBe('Link copied');
    expect(m.host.querySelector('.ml-ol-copy__tip')!.getAttribute('role')).toBeNull(); // the page's one status region is the announcer (criterion 67)
    await act(async () => void vi.advanceTimersByTime(1999));
    expect(text(m.host.querySelector('.ml-ol-copy__tip'))).toBe('Link copied');
    await act(async () => void vi.advanceTimersByTime(1));
    expect(text(m.host.querySelector('.ml-ol-copy__tip'))).toBe('');
    expect(onAnnounce).toHaveBeenLastCalledWith('');
  });
  it('copy "failed" never says "Link copied": the button stays and the line names the failure (criterion 82)', async () => {
    const onAnnounce = vi.fn();
    await open({ copy: async () => 'failed', onAnnounce });
    await click(byText(m.host, 'button', 'Copy link'));
    expect(text(m.host.querySelector('.ml-ol-copy__tip'))).toBe('The app could not copy the link. Select the link and copy it yourself.');
    expect(text(m.host)).not.toContain('Link copied');
    expect(onAnnounce).not.toHaveBeenCalledWith('Link copied');
    expect(byText(m.host, 'button', 'Copy link')).not.toBeNull();
  });
  it('copy "unsupported": the copy button goes for the rest of the page load; with share unsupported too the link stands as selectable text (state 5.5)', async () => {
    await open({ copy: async () => 'unsupported', share: async () => 'unsupported' });
    await click(byText(m.host, 'button', 'Copy link'));
    expect(byText(m.host, 'button', 'Copy link')).toBeNull();
    expect(byText(m.host, 'button', 'Share')).not.toBeNull(); // share was not tried yet
    await click(byText(m.host, 'button', 'Share'));
    expect(byText(m.host, 'button', 'Share')).toBeNull();
    expect(text(m.host)).toContain('This browser cannot copy or share. Select the link and copy it:');
    expect(text(m.host.querySelector('.ml-ol-linkbox'))).toBe(LINK);
    // for the rest of the page load: a new screen starts without the two buttons
    await m.unmount();
    m = mount();
    await open();
    expect(byText(m.host, 'button', 'Copy link')).toBeNull();
    expect(text(m.host.querySelector('.ml-ol-linkbox'))).toBe(LINK);
  });
  it('share "shared": nothing changes and no line is added; "cancelled": the focus returns to the share button, no line', async () => {
    await open({ share: async () => 'shared' });
    await click(byText(m.host, 'button', 'Share'));
    expect(text(m.host.querySelector('.ml-ol-copy__tip'))).toBe('');
    // the system's share sheet takes the focus while it is open: when the player cancels it, the app puts the focus back on the button that opened it
    await open({
      share: async () => {
        (document.activeElement as HTMLElement | null)?.blur();
        return 'cancelled';
      },
    });
    const share = byText(m.host, 'button', 'Share')!;
    share.focus();
    await click(share);
    expect(document.activeElement).toBe(share);
    expect(text(m.host.querySelector('.ml-ol-copy__tip'))).toBe('');
  });
  it('share passes the link and the share text with the host of the app', async () => {
    const share = vi.fn(async () => 'shared' as const);
    await open({ share });
    expect(share).not.toHaveBeenCalled();
    await click(byText(m.host, 'button', 'Share'));
    expect(share).toHaveBeenCalledExactlyOnceWith({ url: LINK, text: 'This invite opens the game at game.example. If you already have the app, paste the link into it.' });
  });
  it('share "unsupported" shows its line and removes the share button; "failed" shows its line and keeps the button', async () => {
    await open({ share: async () => 'failed' });
    await click(byText(m.host, 'button', 'Share'));
    expect(text(m.host.querySelector('.ml-ol-copy__tip'))).toBe('The app could not share the link. Try again, or copy the link instead.');
    expect(byText(m.host, 'button', 'Share')).not.toBeNull();
    await open({ share: async () => 'unsupported' });
    await click(byText(m.host, 'button', 'Share'));
    expect(text(m.host.querySelector('.ml-ol-copy__tip'))).toBe('This browser cannot share the link. Copy it instead.');
    expect(byText(m.host, 'button', 'Share')).toBeNull();
    expect(byText(m.host, 'button', 'Copy link')).not.toBeNull();
  });
  it('a browser that has neither function starts in state 5.5 without a tap', async () => {
    await open({ can: { copy: false, share: false } });
    expect(byText(m.host, 'button', 'Copy link')).toBeNull();
    expect(byText(m.host, 'button', 'Share')).toBeNull();
    expect(text(m.host.querySelector('.ml-ol-linkbox'))).toBe(LINK);
  });
  it('a browser that cannot share but can copy shows only "Copy link" and no box', async () => {
    await open({ can: { copy: true, share: false } });
    expect(byText(m.host, 'button', 'Share')).toBeNull();
    expect(byText(m.host, 'button', 'Copy link')).not.toBeNull();
    expect(m.host.querySelector('.ml-ol-linkbox')).toBeNull();
  });
  it('state 5.12: while this tab is not connected the line says that the invite still works; connected, it does not', async () => {
    await open({ disconnected: true });
    expect(text(m.host)).toContain('The invite stays valid until tomorrow, 14:30, and Grandma can still open it. This screen goes on with the code comparison once you reconnect.');
    await open({ disconnected: false });
    expect(text(m.host)).not.toContain('still open it');
  });
  it('"Cancel invite" and the way back call back', async () => {
    const onCancel = vi.fn();
    const onBack = vi.fn();
    await open({ onCancel, onBack });
    await click(byText(m.host, 'button', 'Cancel invite'));
    await click(m.host.querySelector('.ml-ol-back'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
  it('speaks German: the validity line with the German weekday, and the share text', async () => {
    i18n.setLanguage('de');
    await open();
    expect(text(m.host)).toContain('Gültig bis morgen, 14:30.');
    expect(text(m.host)).toContain('Diese Einladung öffnet das Spiel auf game.example.');
    expect(text(m.host.querySelector('h1'))).toBe('Einladung für Grandma');
  });
});

describe('the paste field (state 5.6, criterion 21)', () => {
  const field = (): HTMLInputElement => document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  const FULL = 'https://game.example/join/#i=v1.' + Buffer.alloc(64, 7).toString('base64url');
  it('shows the title, the explanation, the field "Invite link" and "Open invite" and "Cancel"; nothing of the clipboard is read', async () => {
    const read = vi.fn();
    vi.stubGlobal('navigator', { ...navigator, clipboard: { readText: read, read } });
    await m.render(<PasteInvite onOpen={noop} onCancel={noop} />);
    expect(text(document.querySelector('[role="dialog"] h2'))).toBe('Paste an invite link');
    expect(text(document.querySelector('[role="dialog"]'))).toContain('Someone sent you an invite link? Paste it here.');
    expect(text(document.querySelector('[role="dialog"] label'))).toBe('Invite link');
    expect(byText(document.body, 'button', 'Open invite')!.classList.contains('ml-btn--primary')).toBe(true);
    expect(read).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it('a complete link opens the invite: the parsed invite goes to the callback; only the part from #i= counts', async () => {
    const onOpen = vi.fn();
    await m.render(<PasteInvite onOpen={onOpen} onCancel={noop} />);
    await type(field(), `Here you go: ${FULL} thanks`);
    await click(byText(document.body, 'button', 'Open invite'));
    expect(onOpen).toHaveBeenCalledTimes(1);
    const invite = onOpen.mock.calls[0]![0] as { fp: Uint8Array; inviteSecret: Uint8Array };
    expect(Array.from(invite.fp)).toEqual(Array(32).fill(7));
    expect(Array.from(invite.inviteSecret)).toEqual(Array(32).fill(7));
  });
  it('an incomplete link shows the error in an alert, marks the field and does not call back; typing again clears the error', async () => {
    const onOpen = vi.fn();
    await m.render(<PasteInvite onOpen={onOpen} onCancel={noop} />);
    await type(field(), 'https://game.example/join/#i=v1.q9Zt3');
    await click(byText(document.body, 'button', 'Open invite'));
    expect(onOpen).not.toHaveBeenCalled();
    const alert = document.querySelector('[role="alert"]')!;
    expect(text(alert)).toBe('This is not a complete invite link. Copy the whole link and paste it again.');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().getAttribute('aria-describedby')).toContain(alert.id);
    await type(field(), 'https://game.example/join/#i=v1.q9Zt');
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
  it('an empty field and text without #i= are invalid as well', async () => {
    const onOpen = vi.fn();
    await m.render(<PasteInvite onOpen={onOpen} onCancel={noop} />);
    await click(byText(document.body, 'button', 'Open invite'));
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    await type(field(), 'hello world');
    await click(byText(document.body, 'button', 'Open invite'));
    expect(onOpen).not.toHaveBeenCalled();
  });
  it('"Cancel" and Escape close it', async () => {
    const onCancel = vi.fn();
    await m.render(<PasteInvite onOpen={noop} onCancel={onCancel} />);
    await click(byText(document.body, 'button', 'Cancel'));
    await act(async () => void document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});
