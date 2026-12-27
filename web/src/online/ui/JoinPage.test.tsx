// @vitest-environment jsdom
// The join page (UI spec states 5.7 to 5.11, criterion 22 in the part that a unit sees): the page starts offline, "Continue" opens layer 1 and its tap goes online and answers the invite, with consent
// "Go online" is the click that opens the invite, a fragment that is no invite shows state 5.10, and the ends of the runner show 5.10 and 5.11.
// Oracle: the contacts spec, "Join page" and ADR 0006, "The invite page" (the page acts on the invite it shows; the invite stays in memory); owner decision D8 (every page load starts offline; only a click
// connects); ADR 0007 row S1 (layer 1 opens by the tap; "Turn on online mode" is the activation click); the gallery's `join_page()` for the states. The real store and gate run; the transport, the
// pairing runner and the online game are doubles that record what the page does.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { activation, leaveOnline } from '../gate.ts';
import { CONSENT_VERSION } from '../consent.ts';
import { freshIndexedDb, rawGet, rawPut } from '../contacts/testing.ts';
import { optIn, probeConsent } from '../contacts/store.ts';
import type { OnlineState } from '../gate.ts';
import type { PairingView } from '../contacts/pairing-runner.ts';
import { translateIn } from '../i18n/index';
import { JoinPage } from './JoinPage';
import type { JoinState } from '../../join-main';
import { resetIosWarningForTests } from './ios';

const net = vi.hoisted(() => ({
  created: 0,
  createError: null as unknown,
  views: [] as unknown[],
  listeners: new Set<(v: unknown[]) => void>(),
  answer: null as unknown as ReturnType<typeof vi.fn>,
  watches: 0,
  cancel: null as unknown as ReturnType<typeof vi.fn>,
  connection: { kind: 'online' } as Record<string, unknown>,
  retryNow: null as unknown as ReturnType<typeof vi.fn>,
  stateListeners: new Set<(s: unknown) => void>(),
  stateOf: null as unknown as () => unknown,
  contacts: [] as { id: string; name: string; createdAt: number }[],
  presence: {} as Record<string, string>,
  holdProbe: false,
}));
vi.mock('../transport/index.ts', () => ({
  ConsentRequiredError: class extends Error {},
  createOnline: vi.fn(async () => {
    net.created++;
    if (net.createError) throw net.createError;
    // the state follows `net.connection`; `dropConnection` tells the subscribers, as the transport does
    net.stateOf = () => ({ connection: net.connection, contacts: net.presence, sessions: [] }) as unknown as OnlineState;
    return {
      mailbox: {},
      state: () => net.stateOf() as OnlineState,
      subscribe: (l: (s: unknown) => void) => (net.stateListeners.add(l), () => void net.stateListeners.delete(l)),
      need: () => () => undefined,
      retryNow: net.retryNow,
      takeOver: vi.fn(),
      leaderGone: () => false,
      shutdown: vi.fn(),
    };
  }),
}));
vi.mock('../contacts/store.ts', async (orig) => {
  const real = await orig<typeof import('../contacts/store.ts')>();
  return {
    ...real,
    probeConsent: () => (net.holdProbe ? new Promise<never>(() => undefined) : real.probeConsent()),
    openStore: async (...a: Parameters<typeof real.openStore>) => {
      const store = await real.openStore(...a);
      store.health = async () => ({ state: 'ok' as const, skippedContacts: 0 });
      store.contacts = async () => net.contacts as never;
      return store;
    },
  };
});
vi.mock('./network-entry.ts', async (orig) => ({
  ...(await orig<typeof import('./network-entry.ts')>()),
  createPairing: vi.fn(() => ({
    start: vi.fn(async () => undefined),
    close: vi.fn(),
    list: () => net.views,
    subscribe: (l: (v: unknown[]) => void) => (net.listeners.add(l), () => void net.listeners.delete(l)),
    watch: () => (net.watches++, () => undefined),
    answerInvite: net.answer,
    cancel: net.cancel,
    enterCode: vi.fn(async () => 'wrong'),
    decideReplace: vi.fn(),
  })),
  createOnlineGames: vi.fn(),
}));

const INVITE = { fp: new Uint8Array(32).fill(7), inviteSecret: new Uint8Array(32).fill(7) };
const invite: JoinState = { kind: 'invite', invite: INVITE as never };
let m: Mounted;
const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string, root: ParentNode = document): HTMLElement | null => byText(root, 'button', label);
async function until(cond: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timeout waiting for: ${what}\n${text(document.body).slice(0, 500)}`);
    await act(async () => new Promise((r) => setTimeout(r, 5)));
  }
}
const type = (v: string) =>
  act(async () => {
    const el = m.host.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const emit = (views: Partial<PairingView>[]) =>
  act(async () => {
    net.views = views;
    for (const l of [...net.listeners]) l(views);
  });
const pview = (extra: Partial<PairingView> = {}): PairingView => ({
  id: 'p1', side: 'invitee', name: 'Grandma', phase: 'reading-offer', acceptsEntries: false, needsReplaceDecision: false, waitingForServer: false, deadline: Date.now() + 2 * 86_400_000, ...extra,
});

beforeEach(() => {
  freshIndexedDb();
  vi.stubEnv('VITE_ML_SIGNAL_URL', 'ws://127.0.0.1:8787/v2/ws');
  m = mount();
  i18n.setLanguage('en');
  resetIosWarningForTests();
  net.created = 0;
  net.createError = null;
  net.views = [];
  net.watches = 0;
  net.listeners.clear();
  net.answer = vi.fn(async () => ((net.views = [pview()]), net.views[0]));
  net.cancel = vi.fn(async () => undefined);
  net.connection = { kind: 'online' };
  net.retryNow = vi.fn();
  net.stateListeners.clear();
  net.contacts = [];
  net.presence = {};
  net.holdProbe = false;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
});
afterEach(async () => {
  await act(async () => {
    leaveOnline(); // the mounted screens subscribe to the gate, so the teardown update belongs in act
  });
  await m.unmount();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  i18n.setLanguage('en');
});
const page = (state: JoinState = invite) => m.render(<JoinPage state={state} />);

describe('the first visit, without consent (state 5.7, criterion 22)', () => {
  it('starts offline: the explanation, the address check, the name field and "Continue"; nothing is created or requested', async () => {
    await page();
    await until(() => text(m.host.querySelector('h1')) === 'You are invited to play online', 'the page');
    expect(text(m.host)).toContain('This page must come from <app origin>.');
    expect(button('Continue', m.host)).not.toBeNull();
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(net.created).toBe(0);
    expect(activation().kind).toBe('offline-default');
    expect(await probeConsent()).toBeNull(); // no database is created before the player acts
  });
  it('the address check is missing in the installed app', async () => {
    window.matchMedia = ((q: string) => ({ matches: q.includes('standalone'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    await page();
    await until(() => button('Continue', m.host) !== null, 'the page');
    expect(text(m.host)).not.toContain('This page must come from');
  });
  it('"Continue" opens layer 1 and stores nothing; "Not now" closes it and the page stays', async () => {
    await page();
    await until(() => button('Continue', m.host) !== null, 'the page');
    await type('Grandma');
    await click(button('Continue', m.host));
    await until(() => dialog() !== null, 'layer 1');
    expect(text(dialog()!.querySelector('h2'))).toBe('Play online with your contacts');
    expect(net.created).toBe(0);
    await click(button('Not now'));
    expect(dialog()).toBeNull();
    expect(text(m.host.querySelector('h1'))).toBe('You are invited to play online');
    expect(await probeConsent()).toBeNull();
    expect(net.answer).not.toHaveBeenCalled();
  });
  it('"Turn on online mode" records the consent, takes this tab online and answers the invite with the invite and the name', async () => {
    await page();
    await until(() => button('Continue', m.host) !== null, 'the page');
    await type('Grandma');
    await click(button('Continue', m.host));
    await until(() => dialog() !== null, 'layer 1');
    await click(button('Turn on online mode'));
    await until(() => net.answer.mock.calls.length === 1, 'the answer');
    expect((await probeConsent())?.record?.withdrawnAt).toBeNull();
    expect(net.created).toBe(1);
    expect(net.answer).toHaveBeenCalledWith(INVITE, 'Grandma');
    await until(() => text(m.host).includes('Opening the invite …'), 'opening');
    expect(net.watches).toBe(1);
  });
});

// Review finding (ui and shell, security, medium): on the join page the links to layer 3 of the consent sheets went to the same-document address `#/privacy-notice`, which the join page does not route and
// which its inline script took for a new invite, so the invite was lost. Oracle: ADR 0007 row R2 ("layer 3 reachable from the footer, the About page, layer 1, W-DETAILS and Settings") and the row S12 for
// W-CHANGE ("links to layer 3"); ADR 0006, "The invite page" (the invite stays in memory of this page, so the page must not navigate away from it); the join page's own rule that "the app's own
// address" is `<base>` (`appAddress`); owner decision D8 (a link to the app loads no network tier, so it asks nothing of the service).
// Contribution: the `noticeHref` of ConsentSheet and ConsentChangeSheet that the join page fills.
describe('layer 3 from the consent sheets of the join page keeps the invite', () => {
  const NOTICE = `${import.meta.env.BASE_URL}#/privacy-notice`;
  const noticeLinks = (): HTMLAnchorElement[] => [...dialog()!.querySelectorAll<HTMLAnchorElement>('a')].filter((a) => ['Privacy notice', 'Full privacy notice'].includes(text(a)));
  it('layer 1 and the section "Who is responsible" of layer 2 open the notice of the app in a new tab, never a hash of this page', async () => {
    await page();
    await until(() => button('Continue', m.host) !== null, 'the page');
    await type('Grandma');
    await click(button('Continue', m.host));
    await until(() => dialog() !== null, 'layer 1');
    const links = noticeLinks();
    expect(links.length, 'control: the link of layer 1 and the link in the section "Who is responsible"').toBe(2);
    for (const a of links) {
      expect(a.getAttribute('href')).toBe(NOTICE);
      expect(a.getAttribute('target')).toBe('_blank');
      expect((a.getAttribute('rel') ?? '').split(' ').sort()).toEqual(['noopener', 'noreferrer']);
    }
    expect(dialog()).not.toBeNull(); // the sheet and the page behind it stay as they were
  });
  it('W-CHANGE links to the notice of the app in a new tab', async () => {
    await optIn('en');
    const record = (await rawGet<{ consentVersion: number }>('meta', 'consent'))!;
    await rawPut('meta', { ...record, consentVersion: CONSENT_VERSION - 1 }, 'consent');
    await page();
    await until(() => button('Continue', m.host) !== null, 'the page');
    await type('Grandma');
    await click(button('Continue', m.host));
    await until(() => dialog() !== null, 'W-CHANGE');
    const links = noticeLinks();
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute('href')).toBe(NOTICE);
    expect(links[0]!.getAttribute('target')).toBe('_blank');
    expect((links[0]!.getAttribute('rel') ?? '').split(' ').sort()).toEqual(['noopener', 'noreferrer']);
  });
});

// Oracle: as in dialogs.test.tsx (the notice is reachable while a sheet is open), and "The invite page" of ADR 0006: a new tab, so the invite stays. Contribution: the `noticeHref` that JoinPage gives the
// storage warning.
describe('the storage warning on an iPhone', () => {
  it('links to the notice of the app in a new tab', async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
    await page();
    await until(() => button('Continue', m.host) !== null, 'the page');
    await type('Grandma');
    await click(button('Continue', m.host));
    await until(() => dialog() !== null, 'W-IOS');
    expect(button('Continue in Safari'), 'control: the sheet is the storage warning').not.toBeNull();
    const a = [...dialog()!.querySelectorAll('a')].find((l) => text(l) === 'Privacy notice')!;
    expect([a.getAttribute('href'), a.getAttribute('target')]).toEqual([`${import.meta.env.BASE_URL}#/privacy-notice`, '_blank']);
  });
});

// Oracle: UI spec, "Accessibility", rule 1 (a dialog returns the focus to the control that opened it), also when a second sheet replaced the first one. Contribution: the `SheetReturnFocus` of JoinPage.
// jsdom's click gives a button no focus, as Safari's tap.
describe('closing a sheet of the join page', () => {
  it.each(['iPhone', 'other'] as const)('%s: Escape returns the focus to "Continue"', async (device) => {
    if (device === 'iPhone') vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
    await page();
    await until(() => button('Continue', m.host) !== null, 'the page');
    await type('Grandma');
    await click(button('Continue', m.host));
    await until(() => dialog() !== null, 'the sheet');
    if (device === 'iPhone') await click(button('Continue in Safari'));
    expect(button('Turn on online mode'), 'control: layer 1 is open').not.toBeNull();
    await act(async () => void dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(button('Continue', m.host));
  });
});

describe('with consent (state 5.8): the page starts offline like every page', () => {
  beforeEach(async () => {
    await optIn('en');
  });
  it('shows the offline strip and the line that "Go online" opens the invite; nothing is requested', async () => {
    await page();
    await until(() => button('Go online', m.host) !== null, 'the strip');
    expect(text(m.host)).toContain('Online mode is on, but this page starts offline like every page.');
    expect(button('Continue', m.host)).toBeNull();
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(net.created).toBe(0);
  });
  it('"Go online" is the click: it takes the tab online and answers with the name typed before', async () => {
    await page();
    await until(() => button('Go online', m.host) !== null, 'the strip');
    await type('Grandma');
    await click(button('Go online', m.host));
    await until(() => net.answer.mock.calls.length === 1, 'the answer');
    expect(net.answer).toHaveBeenCalledWith(INVITE, 'Grandma');
    expect(net.created).toBe(1);
  });
  // Owner's answer to open question 22 (2026-12-18); UI spec, "Loading the tiers", item 2: "Both call sites show the result in the strip with its reason, and with 'Try again'"; criterion 89.
  // The test compares with the catalog entries, not with literals. Contribution: the strip of the invite page shows the failure of the gate and "Try again" answers the invite once the activation works.
  it('a failed "Go online" shows the failure and "Try again" in the strip; the invite is not answered; "Try again" with the name typed before answers it', async () => {
    net.createError = new Error('socket layer broke');
    await page();
    await until(() => button('Go online', m.host) !== null, 'the strip');
    await type('Grandma');
    await click(button('Go online', m.host));
    const retry = translateIn('en', 'online.strip.activation_failed.retry');
    await until(() => button(retry, m.host) !== null, 'the failure');
    expect(text(m.host)).toContain(translateIn('en', 'online.strip.activation_failed.network_tier'));
    expect(net.answer).not.toHaveBeenCalled();
    expect(activation().kind).toBe('offline-default');
    net.createError = null;
    await click(button(retry, m.host));
    await until(() => net.answer.mock.calls.length === 1, 'the answer');
    expect(net.answer).toHaveBeenCalledWith(INVITE, 'Grandma');
    expect(net.created).toBe(2);
  });
  it('"Go online" with an empty name connects nothing and puts the focus on the name field', async () => {
    await page();
    await until(() => button('Go online', m.host) !== null, 'the strip');
    await click(button('Go online', m.host));
    expect(net.created).toBe(0);
    expect(document.activeElement).toBe(m.host.querySelector('input'));
  });
  it('a contact limit shows the notice of state 10.4', async () => {
    net.answer = vi.fn(async () => 'contact-limit');
    await page();
    await until(() => button('Go online', m.host) !== null, 'the strip');
    await type('Grandma');
    await click(button('Go online', m.host));
    await until(() => text(m.host).includes('You have 96 contacts and open invites'), 'the notice');
  });
});

describe('a consent text that changed (W-CHANGE)', () => {
  const stale = async (): Promise<void> => {
    await optIn('en');
    const record = (await rawGet<{ consentVersion: number }>('meta', 'consent'))!;
    await rawPut('meta', { ...record, consentVersion: CONSENT_VERSION - 1 }, 'consent');
  };
  it('"Continue" shows W-CHANGE instead of layer 1; "Keep online mode on" goes online and answers; nothing connects before the tap', async () => {
    await stale();
    await page();
    await until(() => button('Continue', m.host) !== null, 'the page');
    await type('Grandma');
    await click(button('Continue', m.host));
    await until(() => dialog() !== null, 'W-CHANGE');
    expect(text(dialog()!.querySelector('h2'))).toBe('Online mode has changed');
    expect(net.created).toBe(0);
    await click(button('Keep online mode on'));
    await until(() => net.answer.mock.calls.length === 1, 'the answer');
    expect((await probeConsent())?.record?.consentVersion).toBe(CONSENT_VERSION);
  });
  it('"Turn it off" withdraws the consent and connects nothing', async () => {
    await stale();
    await page();
    await until(() => button('Continue', m.host) !== null, 'the page');
    await type('Grandma');
    await click(button('Continue', m.host));
    await until(() => dialog() !== null, 'W-CHANGE');
    await click(button('Turn it off'));
    await until(() => dialog() === null, 'closed');
    await act(async () => new Promise((r) => setTimeout(r, 30))); // the withdrawal is written after the sheet closes
    expect((await probeConsent())?.settings?.onlineMode).toBe(false);
    expect(net.created).toBe(0);
    expect(net.answer).not.toHaveBeenCalled();
  });
});

describe('what the runner reports', () => {
  beforeEach(async () => {
    await optIn('en');
  });
  const answered = async (): Promise<void> => {
    await page();
    await until(() => button('Go online', m.host) !== null, 'the strip');
    await type('Grandma');
    await click(button('Go online', m.host));
    await until(() => net.answer.mock.calls.length === 1, 'the answer');
  };
  it('the pairing screens follow the views: waiting for the inviter, the comparison, and "Contact added."', async () => {
    await answered();
    await emit([pview({ phase: 'answered' })]);
    expect(text(m.host)).toContain("Waiting for Grandma's device …");
    await emit([pview({ phase: 'comparing', code: '706251', acceptsEntries: true, triesLeft: 3 })]);
    expect(text(m.host)).toContain('Compare codes with Grandma.');
    expect(text(m.host)).toContain('This page must come from <app origin>.'); // invitee in a browser tab: C4
    await emit([pview({ phase: 'added', text: 'C10' })]);
    expect(text(m.host)).toContain('Contact added.');
  });
  // Review finding 2 (UI slice 2). Oracle: UI spec criterion 16 and owner decision D11 ("Reconnect" in every state in which the tab is online but not connected, also on the invitee's side), state 6.14
  // (the compact strip "lost" while the code and the field stay) and state 5.12 (`disconnected`). Contribution: the join page follows the connection after the first render.
  it('a connection that drops during the code comparison shows the strip "lost" with "Reconnect", and "Reconnect" retries at once (state 6.14, criterion 16)', async () => {
    await answered();
    await emit([pview({ phase: 'comparing', code: '706251', acceptsEntries: true, triesLeft: 3 })]);
    expect(text(m.host)).not.toContain('Connection lost');
    expect(button('Reconnect', m.host)).toBeNull();
    await act(async () => {
      net.connection = { kind: 'waiting', retryAt: Date.now() + 10_000 };
      for (const l of [...net.stateListeners]) l(net.stateOf());
    });
    expect(text(m.host)).toContain('Connection lost');
    expect(text(m.host)).toContain('Compare codes with Grandma.'); // the code and the field stay
    await click(button('Reconnect', m.host));
    expect(net.retryNow).toHaveBeenCalledTimes(1);
  });
  it('the presence word of the new contact (state 6.11) follows the transport after "Contact added."', async () => {
    net.contacts = [{ id: 'g1', name: 'Grandma', createdAt: 1 }];
    await answered();
    await emit([pview({ phase: 'added', text: 'C10' })]);
    await until(() => text(m.host).includes('Contact added.'), 'the done screen');
    expect(text(m.host.querySelector('.ml-ol-presence'))).not.toBe('Online'); // nothing is known yet
    await act(async () => {
      net.presence = { g1: 'online' };
      for (const l of [...net.stateListeners]) l(net.stateOf());
    });
    expect(text(m.host.querySelector('.ml-ol-presence'))).toBe('Online');
  });
  it('the strip follows the connection while the invite is opening: "Connecting" turns into "You are online" without any other change of the page', async () => {
    net.connection = { kind: 'connecting' };
    await answered();
    await emit([pview({ phase: 'reading-offer' })]);
    expect(text(m.host)).toContain('Connecting');
    await act(async () => {
      net.connection = { kind: 'online' };
      for (const l of [...net.stateListeners]) l(net.stateOf());
    });
    expect(text(m.host)).toContain('You are online');
    expect(text(m.host)).not.toContain('Connecting');
  });
  it('an invite that the server does not know shows state 5.10; an invite that was used shows state 5.11', async () => {
    await answered();
    await emit([pview({ phase: 'ended', text: 'invalid-invite' })]);
    expect(text(m.host.querySelector('h1'))).toBe('Invite not valid');
    await emit([pview({ phase: 'ended', text: 'invite-used' })]);
    expect(text(m.host.querySelector('h1'))).toBe('Invite already used');
    expect(button('Open the game', m.host)).not.toBeNull();
  });
  it('"Cancel adding" cancels the pairing', async () => {
    await answered();
    await emit([pview({ phase: 'answered' })]);
    await click(button('Cancel adding', m.host));
    expect(net.cancel).toHaveBeenCalledExactlyOnceWith('p1');
  });
});

describe('a fragment that is no invite (state 5.10)', () => {
  it.each([['invalid'], ['none']] as const)('%s: "Invite not valid", the text, and "Open the game"; no consent sheet, no connection', async (kind) => {
    await page({ kind } as JoinState);
    await until(() => text(m.host.querySelector('h1')) === 'Invite not valid', 'the page');
    expect(m.host.querySelector('[role="alert"]')).toBeNull(); // criterion 67: 5.10 is no alert, the page itself says it
    expect(text(m.host.querySelector('.ml-ol-msg--bad'))).toBe('This invite is invalid or has expired. Ask for a new invite.');
    expect(dialog()).toBeNull();
    expect(net.created).toBe(0);
  });
});

describe('German', () => {
  it('shows the German texts', async () => {
    i18n.setLanguage('de');
    await page();
    await until(() => button('Weiter', m.host) !== null, 'the page');
    expect(text(m.host.querySelector('h1'))).toBe('Du bist zum Online-Spielen eingeladen');
  });
});

// Owner's bug report of 2026-12-27: a person who joins through an invite link never saw the privacy notice (its only link sat at the end of the scrolled consent sheet, and a visitor with consent
// gets no sheet). Oracle: ADR 0007 row R2 (layer 3 is reachable from the footer); the label of ADR 0007, "Labels of the controls" (owner's decision of 2026-12-26: it names the imprint too);
// ADR 0006, "The invite page" (the invite stays in memory, so the link opens a new tab).
// Contribution: the footer of JoinPage in every state of the page.
describe('the footer link to the privacy notice and imprint, in every state of the join page', () => {
  const expectFooterLink = (label = 'Privacy notice and imprint'): void => {
    const links = [...m.host.querySelectorAll<HTMLAnchorElement>('footer.ml-footer a')];
    expect(links.map((a) => text(a))).toEqual([label]);
    expect(links[0]!.getAttribute('href')).toBe(`${import.meta.env.BASE_URL}#/privacy-notice`);
    expect(links[0]!.getAttribute('target')).toBe('_blank');
    expect((links[0]!.getAttribute('rel') ?? '').split(' ').sort()).toEqual(['noopener', 'noreferrer']);
    expect(links[0]!.closest('main'), 'a page footer, not a part of the page body').toBeNull();
  };
  const goOnlineAsGrandma = async (): Promise<void> => {
    await optIn('en');
    await page();
    await until(() => button('Go online', m.host) !== null, 'the strip');
    await type('Grandma');
    await click(button('Go online', m.host));
    await until(() => net.answer.mock.calls.length === 1, 'the answer');
  };
  it('while the consent status still loads', async () => {
    net.holdProbe = true;
    await page();
    expect(m.host.querySelector('main[aria-busy="true"]'), 'control: the status has not arrived').not.toBeNull();
    expectFooterLink();
  });
  it('first visit', async () => {
    await page();
    await until(() => button('Continue', m.host) !== null, 'the page');
    expectFooterLink();
  });
  it('with consent', async () => {
    await optIn('en');
    await page();
    await until(() => button('Go online', m.host) !== null, 'the strip');
    expectFooterLink();
  });
  it('opening the invite', async () => {
    net.answer = vi.fn(() => new Promise(() => undefined));
    await goOnlineAsGrandma();
    expect(text(m.host)).toContain('Opening the invite …');
    expectFooterLink();
  });
  it.each([['invalid'], ['none']] as const)('a fragment that is %s', async (kind) => {
    await page({ kind } as JoinState);
    await until(() => text(m.host.querySelector('h1')) === 'Invite not valid', 'the page');
    expectFooterLink();
  });
  it('contact limit', async () => {
    net.answer = vi.fn(async () => 'contact-limit');
    await goOnlineAsGrandma();
    await until(() => text(m.host).includes('You have 96 contacts and open invites'), 'the notice');
    expectFooterLink();
  });
  it('the pairing screens: waiting, comparison, added, invalid and used', async () => {
    await goOnlineAsGrandma();
    for (const [view, shows] of [
      [pview({ phase: 'answered' }), "Waiting for Grandma's device …"],
      [pview({ phase: 'comparing', code: '706251', acceptsEntries: true, triesLeft: 3 }), 'Compare codes with Grandma.'],
      [pview({ phase: 'added', text: 'C10' }), 'Contact added.'],
      [pview({ phase: 'ended', text: 'invalid-invite' }), 'Invite not valid'],
      [pview({ phase: 'ended', text: 'invite-used' }), 'Invite already used'],
    ] as const) {
      await emit([view]);
      expect(text(m.host)).toContain(shows);
      expectFooterLink();
    }
  });
  it('German', async () => {
    i18n.setLanguage('de');
    await page();
    await until(() => button('Weiter', m.host) !== null, 'the page');
    expectFooterLink('Datenschutz und Impressum');
  });
});
