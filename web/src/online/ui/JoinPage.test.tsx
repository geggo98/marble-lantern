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
import { JoinPage } from './JoinPage';
import type { JoinState } from '../../join-main';
import { resetIosWarningForTests } from './ios';

const net = vi.hoisted(() => ({
  created: 0,
  views: [] as unknown[],
  listeners: new Set<(v: unknown[]) => void>(),
  answer: null as unknown as ReturnType<typeof vi.fn>,
  watches: 0,
  cancel: null as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock('../transport/index.ts', () => ({
  ConsentRequiredError: class extends Error {},
  createOnline: vi.fn(async () => {
    net.created++;
    const state = { connection: { kind: 'online' }, contacts: {}, sessions: [] } as unknown as OnlineState;
    return { mailbox: {}, state: () => state, subscribe: () => () => undefined, need: () => () => undefined, retryNow: vi.fn(), takeOver: vi.fn(), leaderGone: () => false, shutdown: vi.fn() };
  }),
}));
vi.mock('../contacts/store.ts', async (orig) => {
  const real = await orig<typeof import('../contacts/store.ts')>();
  return {
    ...real,
    openStore: async (...a: Parameters<typeof real.openStore>) => {
      const store = await real.openStore(...a);
      store.health = async () => ({ state: 'ok' as const, skippedContacts: 0 });
      store.contacts = async () => [] as never;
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
  net.views = [];
  net.watches = 0;
  net.listeners.clear();
  net.answer = vi.fn(async () => ((net.views = [pview()]), net.views[0]));
  net.cancel = vi.fn(async () => undefined);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
});
afterEach(async () => {
  leaveOnline();
  await act(async () => undefined);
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
    expect(text(m.host.querySelector('[role="alert"]'))).toBe('This invite is invalid or has expired. Ask for a new invite.');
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
