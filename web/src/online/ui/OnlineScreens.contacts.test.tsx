// @vitest-environment jsdom
// The screens of slice 2 as a player meets them: contacts, the contact page, the question when deleting, invite, paste, code comparison, the notices, the lobby switch and the reset of the
// identity (UI spec flows 4, 5, 6, 9 and 10; criteria 18, 24 (the question comes every time, a running game ends first), 19, 26 (the writes of the switches), 82, 83 and state 9.5).
// Oracle: the spec's state tables; ADR 0007, "Controls" and W-DELETE-CONTACT (the answer decides what happens to the games; "a game that runs with this contact ends first"); ADR 0006 (the pairing
// states); the contacts spec, "Pairing API for P6" (`createInvite` answers a view or 'contact-limit'; `watch` while the screen is visible). The real store (fake IndexedDB) and the real gate run;
// the transport, the pairing runner and the online game are doubles that record what the screens do. The contact writes go to spies on the store, because the planted contact records of the
// test kit do not validate in the jsdom realm (see OnlineScreens.test.tsx).
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { setChipKind } from '../../online-shell/chip-state';
import { announceNotice } from '../../online-shell/incoming-store';
import { requestContact, takeContactRequest } from '../../online-shell/contact-request';
import { activation, leaveOnline } from '../gate.ts';
import { freshIndexedDb, rawGet, rawPut } from '../contacts/testing.ts';
import { optIn } from '../contacts/store.ts';
import type { OnlineState } from '../gate.ts';
import type { PairingView } from '../contacts/pairing-runner.ts';
import { resetInviteCapabilitiesForTests } from './InviteOpen';
import { resetIosWarningForTests } from './ios';
import { OnlineScreens } from './local-entry';
import { setGameHost } from './load-network';
import { clearContinue, peekContinue, requestContinue } from './continue-request';
import { startMoves } from './testing/start-moves';

type Conn = OnlineState['connection'];
const net = vi.hoisted(() => ({
  connection: { kind: 'online' } as { kind: string; [k: string]: unknown },
  presence: {} as Record<string, string>,
  contacts: [] as { id: string; name: string; hidePresence: boolean; ipChoice: 'direct' | 'hidden' | null; createdAt: number }[],
  games: [] as { contactIds: string[]; status: string }[],
  skipped: 0,
  writes: [] as unknown[][],
  order: [] as string[],
  views: [] as unknown[],
  listeners: new Set<(v: unknown[]) => void>(),
  watches: 0,
  released: 0,
  pairingRecord: null as unknown,
  pairing: {} as Record<'resetIdentity' | 'createInvite' | 'answerInvite' | 'enterCode' | 'cancel' | 'decideReplace', ReturnType<typeof vi.fn>>,
  gameView: { game: null } as { game: null | { phase: string; contactId: string } } & Record<string, unknown>,
  gameListeners: new Set<(v: unknown) => void>(),
  gamesApi: {} as Record<'challenge' | 'answer' | 'cancelChallenge' | 'relayChoice' | 'resume' | 'leave', ReturnType<typeof vi.fn>>,
}));
vi.mock('../transport/index.ts', () => ({
  ConsentRequiredError: class extends Error {},
  createOnline: vi.fn(async () => {
    const state = { connection: net.connection as unknown as Conn, contacts: net.presence, sessions: [] } as unknown as OnlineState;
    return {
      mailbox: {}, state: () => state, subscribe: () => () => undefined, need: () => () => undefined, retryNow: vi.fn(), takeOver: vi.fn(async () => undefined), leaderGone: () => false, shutdown: vi.fn(),
    };
  }),
}));
vi.mock('../contacts/store.ts', async (orig) => {
  const real = await orig<typeof import('../contacts/store.ts')>();
  const spy = (name: string) => async (...a: unknown[]) => void (net.writes.push([name, ...a]), net.order.push(name));
  return {
    ...real,
    readContacts: async () => (await real.readContacts()) && (net.contacts as never),
    readSavedGames: async () => (net.games as never),
    openStore: async (...a: Parameters<typeof real.openStore>) => {
      const store = await real.openStore(...a);
      store.health = async () => ({ state: 'ok' as const, skippedContacts: net.skipped });
      store.contacts = async () => net.contacts as never;
      store.renameContact = spy('renameContact') as never;
      store.deleteContact = spy('deleteContact') as never;
      store.setContactSettings = spy('setContactSettings') as never;
      store.setSettings = spy('setSettings') as never;
      store.pairing = (async () => net.pairingRecord) as never;
      return store;
    },
  };
});
vi.mock('./network-entry.ts', async (orig) => ({
  ...(await orig<typeof import('./network-entry.ts')>()),
  createPairing: vi.fn(() => ({
    start: vi.fn(async () => undefined),
    close: vi.fn(),
    resetIdentity: net.pairing.resetIdentity,
    list: () => net.views,
    subscribe: (l: (v: unknown[]) => void) => (net.listeners.add(l), () => void net.listeners.delete(l)),
    watch: () => (net.watches++, () => void net.released++),
    createInvite: net.pairing.createInvite,
    answerInvite: net.pairing.answerInvite,
    enterCode: net.pairing.enterCode,
    cancel: net.pairing.cancel,
    decideReplace: net.pairing.decideReplace,
  })),
  // the bridge of the game screen needs the controller of the app: these tests lend a bare host, and the bridge has its own tests (game-bridge.test.tsx)
  startGameBridge: vi.fn(() => () => undefined),
  createOnlineGames: vi.fn(async () => ({
    shutdown: vi.fn(),
    view: () => ({ incoming: [], suspended: [], ...net.gameView }),
    subscribe: (l: (v: unknown) => void) => (net.gameListeners.add(l), () => void net.gameListeners.delete(l)),
    leave: (...a: unknown[]) => (net.gamesApi.leave as unknown as (...x: unknown[]) => unknown)(...a),
    resume: (...a: unknown[]) => (net.gamesApi.resume as unknown as (...x: unknown[]) => unknown)(...a),
    challenge: net.gamesApi.challenge, answer: net.gamesApi.answer, cancelChallenge: net.gamesApi.cancelChallenge, relayChoice: net.gamesApi.relayChoice,
  })),
}));

let m: Mounted;
const SIGNAL = 'ws://127.0.0.1:8787/v2/ws';
const DAY = 86_400_000;
const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string, root: ParentNode = document): HTMLElement | null => byText(root, 'button', label);
async function until(cond: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timeout waiting for: ${what}\n${text(document.body).slice(0, 600)}`);
    await act(async () => new Promise((r) => setTimeout(r, 5)));
  }
}
const emit = (views: Partial<PairingView>[]): Promise<void> =>
  act(async () => {
    net.views = views;
    for (const l of [...net.listeners]) l(views);
  });
const pview = (extra: Partial<PairingView> = {}): PairingView => ({
  id: 'p1', side: 'inviter', name: 'Choir', phase: 'invite-open', acceptsEntries: false, needsReplaceDecision: false, waitingForServer: false, deadline: Date.now() + 2 * DAY, ...extra,
});
const type = (el: HTMLInputElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const GRANDMA = { id: 'a', name: 'Grandma', hidePresence: false, ipChoice: null, createdAt: Date.UTC(2026, 11, 3) };
const OFFICE = { id: 'b', name: 'Office', hidePresence: false, ipChoice: null, createdAt: Date.UTC(2026, 11, 4) };

/** Opens the lobby with consent and, when asked, goes online with a click. */
async function lobby(online = true): Promise<void> {
  await m.render(<OnlineScreens route="lobby" />);
  await until(() => button('Go online', m.host) !== null, 'the offline strip');
  if (online) {
    await click(button('Go online', m.host));
    await until(() => text(m.host).includes('You are online'), 'online');
  }
}
const nameLink = (name: string): HTMLElement => [...m.host.querySelectorAll<HTMLElement>('a.ml-ol-item__name')].find((a) => text(a) === name)!;

beforeEach(async () => {
  freshIndexedDb();
  vi.stubEnv('VITE_ML_SIGNAL_URL', SIGNAL);
  m = mount();
  i18n.setLanguage('en');
  setChipKind('offline');
  resetIosWarningForTests();
  resetInviteCapabilitiesForTests();
  Object.assign(net, { connection: { kind: 'online' }, presence: {}, contacts: [GRANDMA, OFFICE], games: [], skipped: 0, writes: [], order: [], views: [], watches: 0, released: 0, pairingRecord: null, gameView: { game: null } });
  net.listeners.clear();
  net.gameListeners.clear();
  net.gamesApi.challenge = vi.fn(async () => (net.order.push('challenge'), 'sent'));
  net.gamesApi.answer = vi.fn(async () => void net.order.push('answer'));
  net.gamesApi.cancelChallenge = vi.fn();
  net.gamesApi.leave = vi.fn(async () => void net.order.push('leave'));
  net.gamesApi.resume = vi.fn(async () => void net.order.push('resume'));
  net.gamesApi.relayChoice = vi.fn();
  net.pairing.resetIdentity = vi.fn(async () => undefined);
  // the runner lists a pairing as soon as it returns its view (`adopt` emits before `createInvite` resolves)
  net.pairing.createInvite = vi.fn(async () => ((net.views = [pview({ phase: 'preparing' })]), net.views[0]));
  net.pairing.answerInvite = vi.fn(async () => ((net.views = [pview({ side: 'invitee', phase: 'reading-offer' })]), net.views[0]));
  net.pairing.enterCode = vi.fn(async () => 'wrong');
  net.pairing.cancel = vi.fn(async () => undefined);
  net.pairing.decideReplace = vi.fn(async () => undefined);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  window.location.hash = '';
  await optIn('en');
});
afterEach(async () => {
  setGameHost(null);
  await act(async () => {
    leaveOnline(); // the mounted screens subscribe to the gate, so the teardown update belongs in act
  });
  await m.unmount();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  i18n.setLanguage('en');
});

describe('the lobby of a tab that is offline and of a tab that is online (criterion 18)', () => {
  it('offline: the contacts read "Not known while you are offline", there is no "Invite a contact" (it needs a session), and the switch of the lobby is there', async () => {
    await lobby(false);
    await until(() => nameLink('Grandma') !== undefined, 'the contacts');
    expect(text(m.host)).toContain('Not known while you are offline');
    expect(button('Invite a contact', m.host)).toBeNull();
    expect(m.host.querySelector('input[role="switch"]')).not.toBeNull();
    expect(net.pairing.createInvite).not.toHaveBeenCalled();
  });
  it('online: the buttons "Invite a contact" and "Paste an invite link" are there; the presence of the transport shows', async () => {
    net.presence = { a: 'online', b: 'offline' };
    await lobby();
    expect(button('Invite a contact', m.host)).not.toBeNull();
    expect(button('Paste an invite link', m.host)).not.toBeNull();
    await until(() => [...m.host.querySelectorAll('.ml-ol-presence')].map((p) => text(p)).join() === 'Online,Offline', 'the presence');
  });
  it('"Adding contacts" lists what the runner holds: an open invite and a pairing at the comparison; an ended or added one is not listed', async () => {
    await lobby();
    await emit([pview({ id: 'x1', name: 'Choir', phase: 'invite-open' }), pview({ id: 'x2', name: 'Sister', phase: 'comparing', side: 'invitee', deadline: Date.now() + 2 * DAY }), pview({ id: 'x3', name: 'Gone', phase: 'ended' }), pview({ id: 'x4', name: 'Done', phase: 'added' })]);
    const rows = [...m.host.querySelectorAll('section')].find((s) => text(s.querySelector('h2')) === 'Adding contacts')!;
    expect([...rows.querySelectorAll('.ml-ol-item__name')].map((a) => text(a))).toEqual(['Choir', 'Sister']);
    expect(text(rows)).toContain('Invite open until tomorrow, '); // the invite is valid until the day before the pairing deadline (deadline in two days)
    expect(text(rows)).toContain('Compare codes before');
  });
  it('"Show me online only in the lobby" writes the setting', async () => {
    await lobby(false);
    await until(() => m.host.querySelector('input[role="switch"]') !== null, 'the switch');
    await click(m.host.querySelector('input[role="switch"]'));
    await until(() => net.writes.some((w) => w[0] === 'setSettings'), 'the write');
    expect(net.writes.find((w) => w[0] === 'setSettings')).toEqual(['setSettings', { lobbyOnly: true }]);
  });
  it('while the consent text is paused (W-CHANGE) the lobby behind the sheet has no switch, because the write needs current consent', async () => {
    const record = (await rawGet<{ consentVersion: number }>('meta', 'consent'))!;
    await rawPut('meta', { ...record, consentVersion: 0 }, 'consent');
    await m.render(<OnlineScreens route="lobby" />);
    await until(() => dialog() !== null, 'W-CHANGE');
    expect(text(dialog()!.querySelector('h2'))).toBe('Online mode has changed');
    expect(m.host.querySelector('input[role="switch"]')).toBeNull();
  });
  it('a damaged contact shows the notice of state 10.9 with the count', async () => {
    net.skipped = 2;
    await lobby();
    await until(() => text(m.host).includes('2 contacts on this device are damaged'), 'the notice');
  });
});

describe('the contact page (criterion 26 and state 4.4 to 4.7)', () => {
  const openGrandma = async (): Promise<void> => {
    await lobby();
    await click(nameLink('Grandma'));
    await until(() => text(m.host.querySelector('h1')) === 'Grandma', 'the contact page');
  };
  it('opens from the lobby and from "Online privacy" and goes back; no address names the contact', async () => {
    await openGrandma();
    expect(window.location.hash).toBe('');
    await click(m.host.querySelector('.ml-ol-back'));
    await until(() => text(m.host.querySelector('h1')) === 'Online', 'the lobby');
  });
  it('the switches write the per-contact settings: "hidden" or "direct" for the IP address, and the presence flag', async () => {
    await openGrandma();
    const [ip, hide] = [...m.host.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
    await click(ip!);
    await until(() => net.writes.length === 1, 'the first write');
    await click(hide!);
    await until(() => net.writes.length === 2, 'the second write');
    expect(net.writes).toEqual([['setContactSettings', 'a', { ipChoice: 'hidden' }], ['setContactSettings', 'a', { hidePresence: true }]]);
  });
  // characterised, not derived: ADR 0007 gives no value for a switch turned off again; the page stores the explicit choice "direct", so that W-IP does not ask again at the next challenge
  it('characterised, not derived: the IP switch turned off again stores the choice "direct", not "no choice"', async () => {
    net.contacts = [{ ...GRANDMA, ipChoice: 'hidden' }, OFFICE];
    await openGrandma();
    await click(m.host.querySelector('input[role="switch"]'));
    await until(() => net.writes.length === 1, 'the write');
    expect(net.writes).toEqual([['setContactSettings', 'a', { ipChoice: 'direct' }]]);
  });
  it('under the global setting the per-contact IP switch writes nothing', async () => {
    await rawPut('meta', { ...(await rawGet<object>('meta', 'settings')), hideIp: true }, 'settings');
    await openGrandma();
    await until(() => m.host.querySelector('input[role="switch"]')?.getAttribute('aria-disabled') === 'true', 'the disabled switch');
    await click(m.host.querySelector('input[role="switch"]'));
    expect(net.writes).toEqual([]);
  });
  it('rename writes the trimmed name through the store', async () => {
    await openGrandma();
    await click(button('Rename contact', m.host));
    await type(m.host.querySelector('input')!, ' Oma ');
    await click(button('Save', m.host));
    await until(() => net.writes.length === 1, 'the write');
    expect(net.writes).toEqual([['renameContact', 'a', 'Oma']]);
  });
  it('"Online privacy" lists the contacts and opens their pages', async () => {
    await m.render(<OnlineScreens route="privacy" />);
    await until(() => text(m.host).includes('Online mode'), 'the page');
    await until(() => [...m.host.querySelectorAll('a.ml-ol-row--link')].some((a) => text(a) === 'Office'), 'the contact links');
    await click([...m.host.querySelectorAll('a.ml-ol-row--link')].find((a) => text(a) === 'Office')!);
    await until(() => text(m.host.querySelector('h1')) === 'Office', 'the contact page');
    expect(text(m.host.querySelector('.ml-ol-back'))).toBe('Online privacy');
    await click(m.host.querySelector('.ml-ol-back'));
    await until(() => text(m.host.querySelector('h1')) === 'Online privacy', 'back on the page');
  });
});

describe('deleting a contact (criterion 24; owner decision R6)', () => {
  const askDelete = async (): Promise<void> => {
    await lobby();
    await click(nameLink('Grandma'));
    await click(button('Delete this contact', m.host));
    await until(() => dialog() !== null, 'the question');
  };
  it('asks with the count of the saved games with this contact, games of three people included, and "Keep the games" has the focus', async () => {
    net.games = [{ contactIds: ['a'], status: 'over' }, { contactIds: ['b', 'a'], status: 'over' }, { contactIds: ['b'], status: 'over' }, { contactIds: ['a', 'c'], status: 'playing' }];
    await askDelete();
    expect(text(dialog())).toContain('You have 3 saved games with Grandma.');
    expect(document.activeElement).toBe(button('Keep the games'));
  });
  it('"Keep the games" and "Delete the games too" write their answer and return to the lobby, without the contact', async () => {
    net.games = [{ contactIds: ['a'], status: 'over' }, { contactIds: ['a'], status: 'over' }];
    await askDelete();
    await click(button('Keep the games'));
    await until(() => net.writes.length === 1, 'the write');
    expect(net.writes).toEqual([['deleteContact', 'a', { games: 'keep' }]]);
    expect(dialog()).toBeNull();
    await until(() => text(m.host.querySelector('h1')) === 'Online', 'the lobby');
    net.writes = [];
    await click(nameLink('Grandma'));
    await click(button('Delete this contact', m.host));
    await until(() => dialog() !== null, 'the question again');
    await click(button('Delete the games too'));
    await until(() => net.writes.length === 1, 'the second write');
    expect(net.writes).toEqual([['deleteContact', 'a', { games: 'delete' }]]);
  });
  it('asks every time: without saved games it still asks, with [Delete] and [Cancel], and "Cancel" writes nothing', async () => {
    await askDelete();
    expect([...dialog()!.querySelectorAll('button')].map((b) => text(b))).toEqual(['Delete', 'Cancel']);
    await click(button('Cancel'));
    expect(dialog()).toBeNull();
    expect(net.writes).toEqual([]);
    await click(button('Delete this contact', m.host));
    await until(() => dialog() !== null, 'the question a second time');
    await click(button('Delete'));
    await until(() => net.writes.length === 1, 'the write');
    expect(net.writes[0]![0]).toBe('deleteContact');
  });
  it('a game that is not over with this contact ends first: the games instance leaves before the contact is deleted, and the dialog says so', async () => {
    setGameHost({} as never);
    net.gameView = { game: { phase: 'playing', contactId: 'a' } };
    await askDelete();
    expect(text(dialog())).toContain('Your running game with Grandma ends first.');
    await click(button('Delete'));
    await until(() => net.order.includes('deleteContact'), 'the delete');
    expect(net.order).toEqual(['leave', 'deleteContact']);
  });
  it('a finished game with this contact, or a game with another contact, does not end anything', async () => {
    setGameHost({} as never);
    net.gameView = { game: { phase: 'over', contactId: 'a' } };
    await askDelete();
    expect(text(dialog())).not.toContain('ends first');
    await click(button('Cancel'));
    net.gameView = { game: { phase: 'playing', contactId: 'b' } };
    await click(button('Delete this contact', m.host));
    await until(() => dialog() !== null, 'the question');
    expect(text(dialog())).not.toContain('ends first');
  });
});

describe('inviting (states 5.1 to 5.5, 10.3, 10.4; criteria 19 and 82)', () => {
  const startInvite = async (): Promise<void> => {
    await lobby();
    await click(button('Invite a contact', m.host));
    await until(() => text(m.host.querySelector('h1')) === 'Invite a contact', 'the name step');
    await type(m.host.querySelector('input')!, 'Choir');
    await click(button('Create invite', m.host));
  };
  it('the name step creates the invite with the name; the screen shows "Preparing" and watches the pairing while it is visible; leaving releases the watch', async () => {
    await startInvite();
    await until(() => text(m.host.querySelector('h1')) === 'Invite for Choir', 'the invite screen');
    expect(net.pairing.createInvite).toHaveBeenCalledExactlyOnceWith('Choir');
    expect(text(m.host)).toContain('Preparing the invite …');
    expect(net.watches).toBe(1);
    expect(net.released).toBe(0);
    await click(m.host.querySelector('.ml-ol-back'));
    await until(() => text(m.host.querySelector('h1')) === 'Online', 'the lobby');
    expect(net.released).toBe(1);
  });
  // Review finding 1 (UI slice 2): the real runner resolves `createInvite` only after the first write of the offer to the signal service (`await drive(e, false)`, up to 20 s or 30 s), and it
  // emits the new entry (`adopt`) before that write. Oracle: contacts spec, "Pairing API for P6" (`createInvite`, `list`, `subscribe`); UI spec state 5.2 ("Preparing") and the limit of
  // MAX_ACTIVE_PAIRINGS_AND_CONTACTS slots (one invite is one mailbox and one slot). Contribution: the name step during the wait, no invite twice, no jump after "Back", a rejection.
  describe('while the runner is still writing the offer (review finding 1)', () => {
    type Deferred = { promise: Promise<unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void };
    const deferred = (): Deferred => {
      let resolve!: (v: unknown) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
      return { promise, resolve, reject };
    };
    const nameStep = async (): Promise<void> => {
      await lobby();
      await click(button('Invite a contact', m.host));
      await until(() => text(m.host.querySelector('h1')) === 'Invite a contact', 'the name step');
      await type(m.host.querySelector('input')!, 'Choir');
    };
    it('a second tap and Enter create no second invite, and "Create invite" says it is busy', async () => {
      const d = deferred();
      net.pairing.createInvite = vi.fn(() => d.promise);
      await nameStep();
      await click(button('Create invite', m.host));
      await click(button('Create invite', m.host));
      await act(async () => void m.host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
      expect(net.pairing.createInvite).toHaveBeenCalledExactlyOnceWith('Choir');
      expect(button('Create invite', m.host)?.getAttribute('aria-disabled'), 'a pending "Create invite" is aria-disabled').toBe('true');
      await act(async () => d.resolve(((net.views = [pview({ phase: 'preparing' })]), net.views[0])));
      await until(() => text(m.host.querySelector('h1')) === 'Invite for Choir', 'the invite screen');
      expect(net.pairing.createInvite).toHaveBeenCalledTimes(1);
    });
    it('the entry that the runner adopts shows the "Preparing" screen at once, before `createInvite` resolves, and the late result changes nothing', async () => {
      const d = deferred();
      net.pairing.createInvite = vi.fn(() => d.promise);
      await nameStep();
      await click(button('Create invite', m.host));
      await emit([pview({ id: 'n1', phase: 'preparing' })]);
      await until(() => text(m.host.querySelector('h1')) === 'Invite for Choir', 'the invite screen while the write is pending');
      expect(text(m.host)).toContain('Preparing the invite …');
      expect(net.watches).toBe(1);
      await act(async () => d.resolve(net.views[0]));
      expect(text(m.host.querySelector('h1'))).toBe('Invite for Choir');
      expect(net.watches).toBe(1);
      expect(net.released).toBe(0);
    });
    it('an older invite of the same name in the list is not taken for the new one: only an entry that is new after the tap shows the "Preparing" screen', async () => {
      const d = deferred();
      net.pairing.createInvite = vi.fn(() => d.promise);
      const old = pview({ id: 'old', name: 'Choir', phase: 'ended', text: 'C11' });
      net.views = [old];
      await nameStep();
      await click(button('Create invite', m.host));
      await emit([old]);
      expect(text(m.host.querySelector('h1'))).toBe('Invite a contact');
      await emit([old, pview({ id: 'n2', name: 'Choir', phase: 'preparing' })]);
      await until(() => text(m.host.querySelector('h1')) === 'Invite for Choir', 'the new invite');
      expect(text(m.host)).toContain('Preparing the invite …');
    });
    it('"Back" during the wait is not undone when the result arrives later', async () => {
      const d = deferred();
      net.pairing.createInvite = vi.fn(() => d.promise);
      await nameStep();
      await click(button('Create invite', m.host));
      await click(m.host.querySelector('.ml-ol-back'));
      await until(() => text(m.host.querySelector('h1')) === 'Online', 'the lobby');
      await act(async () => d.resolve(((net.views = [pview({ phase: 'preparing' })]), net.views[0])));
      expect(text(m.host.querySelector('h1'))).toBe('Online');
    });
    it('a rejected `createInvite` (consent gone) is handled: no unhandled rejection, the name step can try again', async () => {
      const d = deferred();
      net.pairing.createInvite = vi.fn(() => d.promise);
      await nameStep();
      await click(button('Create invite', m.host));
      await act(async () => d.reject(new Error('consent required')));
      await until(() => button('Create invite', m.host)?.getAttribute('aria-disabled') !== 'true', 'the button free again');
      expect(text(m.host.querySelector('h1'))).toBe('Invite a contact');
    });
  });
  it('the view of the runner decides: the QR code and the link appear when it says the invite is open (criterion 19)', async () => {
    await startInvite();
    await until(() => text(m.host).includes('Preparing'), 'preparing');
    expect(m.host.querySelector('svg[role="img"]')).toBeNull();
    await emit([pview({ phase: 'invite-open', link: 'https://game.example/join/#i=v1.x', qr: { version: 1, size: 21, modules: new Uint8Array(441) } })]);
    expect(m.host.querySelector('svg[role="img"]')).not.toBeNull();
    expect(text(m.host.querySelector('.ml-ol-linkbox'))).toBe('https://game.example/join/#i=v1.x'); // jsdom has neither clipboard nor share: state 5.5
  });
  it('a server that is full shows the line of state 10.3 (gap G8)', async () => {
    await startInvite();
    await emit([pview({ phase: 'preparing', waitingForServer: true })]);
    expect(text(m.host)).toContain('The server is busy. The app keeps trying to create the invite.');
  });
  it.each([
    ['traffic', 'The server ended the connection because the app sent more data than a game needs.'],
    ['idle', 'You were disconnected after 30 minutes without activity.'],
  ] as const)('state 5.12: when the service ended the connection (%s) the invite screen shows the compact strip "Not connected" with its line and "Reconnect", and says that the invite still works', async (cause, line) => {
    // Oracle: UI spec, row 5.12 ("InviteScreen with compact strip ended", `connection: { kind: ended, cause: traffic }`, keys `strip.ended.traffic.*`, `invite.still_works`), owner decision D11 ("Reconnect" in every
    // state in which the tab is online but not connected) and ADR 0007 W-ENDED (the two lines). Contribution: the wiring of the connection state of the container into the compact strip of the invite screen.
    await lobby(); // online first: the strip of the lobby is not what is under test
    Object.assign(net.connection, { kind: 'ended', cause }); // the instance's state object changes in place; a screen that opens now reads it
    await click(button('Invite a contact', m.host));
    await until(() => text(m.host.querySelector('h1')) === 'Invite a contact', 'the name step');
    await type(m.host.querySelector('input')!, 'Choir');
    await click(button('Create invite', m.host));
    await until(() => text(m.host.querySelector('h1')) === 'Invite for Choir', 'the invite screen');
    await emit([pview({ phase: 'invite-open', link: 'https://game.example/join/#i=v1.x', qr: { version: 1, size: 21, modules: new Uint8Array(441) } })]);
    const strip = m.host.querySelector('.ml-ol-conn--compact')!;
    expect(strip).not.toBeNull();
    expect(text(strip.querySelector('.ml-ol-conn__title'))).toBe('Not connected');
    expect(text(strip.querySelector('.ml-ol-conn__detail'))).toBe(line);
    expect([...strip.querySelectorAll('button')].map((b) => text(b))).toEqual(['Reconnect', 'Go offline']);
    expect(text(m.host)).toContain('Choir can still open it.');
  });
  it('"Cancel invite" cancels the pairing and returns to the lobby', async () => {
    await startInvite();
    await click(button('Cancel invite', m.host));
    expect(net.pairing.cancel).toHaveBeenCalledExactlyOnceWith('p1');
    await until(() => text(m.host.querySelector('h1')) === 'Online', 'the lobby');
  });
  it('"contact-limit" shows the notice of state 10.4 with the way back', async () => {
    net.pairing.createInvite = vi.fn(async () => 'contact-limit');
    await startInvite();
    await until(() => text(m.host).includes('You have 96 contacts and open invites'), 'the notice');
    await click(button('Back to the lobby', m.host));
    await until(() => text(m.host.querySelector('h1')) === 'Online', 'the lobby');
  });
  it('a pairing of the lobby list opens on its screen: the comparison, with the check passed to the runner; the third wrong entry shows C8', async () => {
    await lobby();
    await emit([pview({ id: 'p9', name: 'Sister', phase: 'comparing', side: 'invitee', code: '482913', acceptsEntries: true, triesLeft: 3 })]);
    await click([...m.host.querySelectorAll<HTMLElement>('a.ml-ol-item__name')].find((a) => text(a) === 'Sister')!);
    await until(() => text(m.host.querySelector('h1')) === 'Add Sister', 'the comparison');
    expect(net.watches).toBe(1);
    await type(m.host.querySelector('input')!, '706215');
    await click(button('Check', m.host));
    expect(net.pairing.enterCode).toHaveBeenCalledExactlyOnceWith('p9', '706215');
    await emit([pview({ id: 'p9', name: 'Sister', phase: 'ended', text: 'C8' })]);
    expect(text(m.host.querySelector('[role="alert"]'))).toContain('The codes did not match');
  });
  it('the replace question names the old contact that the stored comparison belongs to, and the answer goes to the runner', async () => {
    net.pairingRecord = { record: { kind: 'comparing', comparison: { fpPeer: Buffer.from('a') } } }; // base64url('a') is 'YQ'
    net.contacts = [{ ...GRANDMA, id: 'YQ', name: 'Gran' }];
    await lobby();
    await emit([pview({ id: 'p9', name: 'Sister', phase: 'comparing', side: 'invitee', code: '482913', acceptsEntries: true, triesLeft: 3, needsReplaceDecision: true })]);
    await click([...m.host.querySelectorAll<HTMLElement>('a.ml-ol-item__name')].find((a) => text(a) === 'Sister')!);
    await until(() => dialog() !== null, 'the replace question');
    expect(text(dialog()!.querySelector('h2'))).toBe('Replace the contact “Gran”?');
    await click(button('Replace contact'));
    expect(net.pairing.decideReplace).toHaveBeenCalledExactlyOnceWith('p9', true);
  });
  it('"Cancel adding" cancels the pairing and returns to the lobby', async () => {
    await lobby();
    await emit([pview({ id: 'p9', name: 'Sister', phase: 'comparing', side: 'invitee', code: '482913', acceptsEntries: true, triesLeft: 3 })]);
    await click([...m.host.querySelectorAll<HTMLElement>('a.ml-ol-item__name')].find((a) => text(a) === 'Sister')!);
    await click(button('Cancel adding', m.host));
    expect(net.pairing.cancel).toHaveBeenCalledExactlyOnceWith('p9');
    await until(() => text(m.host.querySelector('h1')) === 'Online', 'the lobby');
  });
});

describe('the paste field (state 5.6)', () => {
  const FULL = 'https://game.example/join/#i=v1.' + Buffer.alloc(64, 7).toString('base64url');
  it('a complete link opens the name step, and "Continue" answers the invite with the parsed invite and the name', async () => {
    await lobby();
    await click(button('Paste an invite link', m.host));
    await until(() => dialog() !== null, 'the paste dialog');
    await type(dialog()!.querySelector('input')!, FULL);
    await click(button('Open invite'));
    await until(() => text(m.host.querySelector('h1')) === 'You are invited to play online', 'the name step');
    expect(text(m.host)).not.toContain('This page must come from'); // inside the app there is no address to check here
    await type(m.host.querySelector('input')!, 'Grandma');
    await click(button('Continue', m.host));
    await until(() => net.pairing.answerInvite!.mock.calls.length === 1, 'the answer');
    const [invite, name] = net.pairing.answerInvite!.mock.calls[0] as [{ fp: Uint8Array }, string];
    expect(name).toBe('Grandma');
    expect(Array.from(invite.fp)).toEqual(Array(32).fill(7));
  });
});

describe('the reset of the online identity (state 9.5, gap G10)', () => {
  it('in an activated tab it resets through the runner, and the lobby then lists the contacts that the store still holds (none after the reset)', async () => {
    await m.render(<OnlineScreens route="privacy" />);
    await until(() => button('Go online', m.host) !== null, 'the page');
    await click(button('Go online', m.host));
    await until(() => text(m.host).includes('You are online'), 'online');
    net.contacts = [];
    await click(button('Reset online identity', m.host));
    await until(() => dialog() !== null, 'the question');
    expect(document.activeElement).toBe(button('Cancel'));
    await click(button('Reset'));
    await until(() => net.pairing.resetIdentity!.mock.calls.length === 1, 'the reset');
    await until(() => !text(m.host).includes('Grandma'), 'the contact links are gone');
  });
});

describe('one announcer per page, and alerts only where the spec lists them (criterion 67)', () => {
  const statuses = (): number => document.querySelectorAll('[role="status"]').length;
  const alerts = (): string[] => [...document.querySelectorAll('[role="alert"]')].map((a) => text(a).slice(0, 30));
  it('the lobby, the contact page, the name step, the open invite and the comparison each have exactly one status region and no alert', async () => {
    await lobby();
    expect(statuses()).toBe(1);
    await click(nameLink('Grandma'));
    await until(() => text(m.host.querySelector('h1')) === 'Grandma', 'the contact page');
    expect(statuses()).toBe(1);
    await click(m.host.querySelector('.ml-ol-back'));
    await click(button('Invite a contact', m.host));
    await until(() => text(m.host.querySelector('h1')) === 'Invite a contact', 'the name step');
    expect(statuses()).toBe(1);
    await type(m.host.querySelector('input')!, 'Choir');
    await click(button('Create invite', m.host));
    await until(() => text(m.host.querySelector('h1')) === 'Invite for Choir', 'the invite');
    await emit([pview({ phase: 'invite-open', link: 'https://game.example/join/#i=v1.x', qr: { version: 1, size: 21, modules: new Uint8Array(441) } })]);
    expect(statuses()).toBe(1);
    await emit([pview({ phase: 'comparing', side: 'invitee', code: '482913', acceptsEntries: true, triesLeft: 3, text: 'C9' })]);
    expect(statuses()).toBe(1);
    expect(alerts()).toEqual([]);
  });
  it('the alerts of the comparison are the form errors only', async () => {
    await lobby();
    await emit([pview({ id: 'p9', name: 'Sister', phase: 'comparing', side: 'invitee', code: '482913', acceptsEntries: true, triesLeft: 2, text: 'C7' })]);
    await click([...m.host.querySelectorAll<HTMLElement>('a.ml-ol-item__name')].find((a) => text(a) === 'Sister')!);
    expect(alerts().length).toBe(1);
    expect(statuses()).toBe(1);
  });
});

// ---- slice 3: the challenge in the lobby (UI spec, flow 7; criteria 28 and 30; states 4.1, 7.1, 7.9, 7.10)
const emitGames = (v: Record<string, unknown>): Promise<void> =>
  act(async () => {
    Object.assign(net.gameView, v);
    for (const l of [...net.gameListeners]) l({ incoming: [], suspended: [], ...net.gameView }); // as the view of the real instance: every field is there
  });
const challengeButtons = (): HTMLElement[] => [...m.host.querySelectorAll<HTMLElement>('.ml-ol-item__acts button')];
const incomingEntry = () => ({
  contactId: 'a', gameId: 'in-1', variant: { jump: 'adjacent', rows: 4, camps: 'closed' }, players: 2, hostSeat: 0, seat: 1, third: { kind: 'none' }, blocked: null, kind: 'new', start: [], arrivedAt: Date.now(), answerBy: Date.now() + 120_000,
});

describe('challenging a contact from the lobby (state 4.1: "Challenge" only for a contact that is online; state 7.1)', () => {
  it('a contact that is online has a button whose name carries the contact; one that is offline has none; a tab without the games of the app has none', async () => {
    net.presence = { a: 'online', b: 'offline' };
    setGameHost({} as never);
    await lobby();
    await until(() => challengeButtons().length > 0, 'the challenge button');
    expect(challengeButtons().map((b) => [text(b), b.getAttribute('aria-label')])).toEqual([['Challenge', 'Challenge Grandma']]);
    expect(challengeButtons()[0]!.closest('li')!.textContent).toContain('Grandma');
  });
  it('without a game host (a page that lent none) the lobby has no "Challenge"', async () => {
    net.presence = { a: 'online' };
    await lobby();
    await until(() => text(m.host).includes('Grandma'), 'the contacts');
    expect(challengeButtons()).toHaveLength(0);
  });
  it('a second tab that is online through another tab has none either (design rule 2)', async () => {
    net.connection = { kind: 'follower' };
    net.presence = { a: 'online' };
    setGameHost({} as never);
    await lobby();
    await until(() => text(m.host).includes('Online through another tab'), 'the follower strip');
    expect(challengeButtons()).toHaveLength(0);
  });
  it('the button opens the challenge dialog; "Send challenge" stores the IP choice first and then calls challenge() with the seats and the stored rules (criterion 28)', async () => {
    net.presence = { a: 'online' };
    setGameHost({} as never);
    await lobby();
    await until(() => challengeButtons().length === 1, 'the challenge button');
    await click(challengeButtons()[0]!);
    expect(text(dialog()!)).toContain('Your IP address in games with Grandma');
    await click(button('Send challenge', dialog()!));
    await until(() => net.gamesApi.challenge.mock.calls.length === 1, 'the call');
    expect(net.order.filter((o) => o === 'setContactSettings' || o === 'challenge')).toEqual(['setContactSettings', 'challenge']);
    expect(net.writes.find((w) => w[0] === 'setContactSettings')).toEqual(['setContactSettings', 'a', { ipChoice: 'direct' }]);
    const offer = net.gamesApi.challenge.mock.calls[0]![0] as { seats: unknown[]; start: unknown[]; variant: Record<string, unknown> };
    expect(offer.seats).toEqual([{ kind: 'me' }, { kind: 'contact', contactId: 'a' }]);
    expect(offer.start).toEqual([]);
    expect(offer.variant).toMatchObject({ jump: 'adjacent', camps: 'closed' });
    await until(() => dialog() === null, 'the dialog closes after "sent"');
  });
  it('"Change" in the line of a stored choice opens the page of the contact', async () => {
    net.contacts = [{ ...GRANDMA, ipChoice: 'hidden' }, OFFICE];
    net.presence = { a: 'online' };
    setGameHost({} as never);
    await lobby();
    await until(() => challengeButtons().length === 1, 'the challenge button');
    await click(challengeButtons()[0]!);
    expect(text(dialog()!)).toContain('Hidden: through a Cloudflare server');
    await click(button('Change', dialog()!));
    await until(() => text(m.host.querySelector('h1')) === 'Grandma', 'the contact page');
    expect(dialog()).toBeNull();
  });
});

describe('a challenge that arrives (states 7.9 and 7.10; criterion 30)', () => {
  it('while the lobby shows, it stands as the dialog; "Accept" answers the contact; the dialog goes with the entry', async () => {
    setGameHost({} as never);
    await lobby();
    await until(() => nameLink('Grandma') !== undefined, 'the lobby');
    await emitGames({ incoming: [incomingEntry()] });
    await until(() => dialog() !== null, 'the dialog');
    expect(text(dialog()!)).toContain('Grandma challenges you to a new game. Grandma begins.');
    await click(button('Accept', dialog()!));
    await until(() => net.gamesApi.answer.mock.calls.length === 1, 'the answer');
    expect(net.gamesApi.answer).toHaveBeenCalledWith('a', true);
  });
  it('while another page shows ("Online privacy") the dialog does not stand: the notice of the shell stands there', async () => {
    setGameHost({} as never);
    await m.render(<OnlineScreens route="privacy" />);
    await until(() => button('Go online', m.host) !== null, 'the privacy page');
    await click(button('Go online', m.host));
    await until(() => text(m.host).includes('You are online'), 'online');
    await emitGames({ incoming: [incomingEntry()] });
    await act(async () => new Promise((r) => setTimeout(r, 30)));
    expect(dialog()).toBeNull();
  });
  it('a request of the notice ("Show") takes a page that is not the lobby back to the lobby, where the dialog stands', async () => {
    setGameHost({} as never);
    await lobby();
    await until(() => nameLink('Grandma') !== undefined, 'the lobby');
    await click(nameLink('Grandma'));
    await until(() => text(m.host.querySelector('h1')) === 'Grandma', 'the contact page');
    await emitGames({ incoming: [incomingEntry()] });
    expect(dialog()).toBeNull(); // the contact page is no lobby: no dialog over it
    const { requestLobby } = await import('../../online-shell/incoming-store');
    await act(async () => requestLobby());
    await until(() => dialog() !== null, 'the dialog in the lobby');
    expect(text(m.host.querySelector('h1'))).not.toBe('Grandma');
  });
});

// ---- review of slice 3: where the focus returns when a challenge screen closes (UI spec, "Accessibility", rule 1; criteria 60 and 65)
// Oracle: rule 1: "focus returns to the control that opened the dialog"; the control that opened 7.1 is the button "Challenge [name]" that the player tapped, also when an earlier sheet of the same page life
// (here "Paste an invite link") has left its own return target behind. A dialog that nobody asked for (7.19) returns to the heading of the page: its opener is gone.
// Contribution: kills "the challenge screens inherit the return target of the sheet chain" and "the tapped button is not remembered when the browser does not focus it" (Safari).
describe('the focus returns to the "Challenge" button that opened the dialog (criteria 60 and 65)', () => {
  /** An earlier sheet of this page life: "Paste an invite link" and its "Cancel", which leaves the paste button as the return target of the sheet chain. */
  async function useASheetFirst(): Promise<HTMLElement> {
    const paste = button('Paste an invite link', m.host)!;
    paste.focus(); // a keyboard or a mouse in Chrome focuses the control; the sheet then returns here
    await click(paste);
    await until(() => dialog() !== null, 'the paste sheet');
    await click(button('Cancel', dialog()!));
    await until(() => dialog() === null, 'the sheet closes');
    return paste;
  }
  async function toTheLobby(): Promise<void> {
    net.presence = { a: 'online' };
    setGameHost({} as never);
    await lobby();
    await until(() => challengeButtons().length === 1, 'the challenge button');
  }
  it('Cancel of 7.1 returns to the tapped button after an earlier sheet', async () => {
    await toTheLobby();
    const paste = await useASheetFirst();
    const challenge = challengeButtons()[0]!;
    await click(challenge); // the click handler does not focus the button (Safari does not either)
    await click(button('Cancel', dialog()!));
    await until(() => dialog() === null, 'the dialog closes');
    expect(document.activeElement).toBe(challenge);
    expect(document.activeElement).not.toBe(paste);
  });
  it('Escape of 7.1 returns to the tapped button after an earlier sheet', async () => {
    await toTheLobby();
    await useASheetFirst();
    const challenge = challengeButtons()[0]!;
    await click(challenge);
    await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await until(() => dialog() === null, 'the dialog closes');
    expect(document.activeElement).toBe(challenge);
  });
  it('7.6: "Back to the lobby" of the card of an ended challenge returns to the tapped button after an earlier sheet', async () => {
    await toTheLobby();
    await useASheetFirst();
    const challenge = challengeButtons()[0]!;
    await click(challenge);
    await click(button('Send challenge', dialog()!));
    await until(() => dialog() === null, 'the dialog closes after "sent"');
    await emitGames({ game: { phase: 'over', reason: 'not-started', detail: 'declined', contactId: 'a', gameId: 'g1', kind: 'new', startPly: 0, variant: { jump: 'adjacent', rows: 4, camps: 'closed' } } });
    await until(() => dialog() !== null, 'the card');
    await click(button('Back to the lobby', dialog()!));
    await until(() => dialog() === null, 'the card closes');
    expect(document.activeElement).toBe(challenge);
  });
  it('7.19: "Close" of the dialog that says a challenge ran out returns to the heading of the page, not to the control of an earlier sheet', async () => {
    await toTheLobby();
    const paste = await useASheetFirst();
    await emitGames({ incoming: [incomingEntry()] });
    await until(() => dialog() !== null, 'the incoming dialog');
    await emitGames({ incoming: [] });
    await until(() => text(dialog()).includes('has ended'), 'the dialog that says it ran out');
    await click(button('Close', dialog()!));
    await until(() => dialog() === null, 'the dialog closes');
    expect(document.activeElement).toBe(m.host.querySelector('main.ml-ol-page h1'));
    expect(document.activeElement).not.toBe(paste);
  });
});

describe('what the game screen asks of the online screens (UI slice 4: state 8.17, the end actions of flow 8; "Go offline" in a game, state 8.20)', () => {
  // Oracle: state 8.17 ("a link to the contact page"), the end actions of the gallery ("New challenge" opens the challenge to the same contact; the contact page is reached from the game), the game spec,
  // "Interplay with the offline default", rule 1 and the draft rows "confirmation before Go offline ... while a game is loaded and not over". Contribution: kills a request that is ignored, one that is taken
  // twice, and a "Go offline" that ends a live game without asking.
  afterEach(() => void takeContactRequest());
  it('a request for the page of a contact opens it, also when the lobby was not there when the request was made', async () => {
    requestContact({ contactId: 'a', then: 'page' });
    await m.render(<OnlineScreens route="lobby" />);
    await until(() => text(m.host.querySelector('h1')) === 'Grandma', 'the contact page');
    expect(takeContactRequest()).toBeNull(); // taken once
  });
  it('a request to challenge a contact again opens the challenge dialog of that contact', async () => {
    net.presence = { a: 'online' };
    setGameHost({} as never);
    requestContact({ contactId: 'a', then: 'challenge' });
    await lobby();
    await until(() => dialog() !== null, 'the challenge dialog');
    expect(text(dialog()!.querySelector('h2'))).toBe('Challenge Grandma');
  });
  const live = (phase: string) => Object.assign(net.gameView, { game: { phase, contactId: 'a' } });
  it('"Go offline" while a game is loaded and not over asks first: Cancel keeps the connection, the confirmation leaves the game and goes offline', async () => {
    setGameHost({} as never);
    live('playing');
    await lobby();
    await click(button('Go offline', m.host));
    expect(text(dialog()!.querySelector('h2'))).toBe('End the game with Grandma?');
    expect(text(dialog()!)).toContain('This ends your game with Grandma. Grandma sees that you left.');
    expect(activation().kind).toBe('online');
    await click(button('Cancel', dialog()!));
    expect(dialog()).toBeNull();
    expect(activation().kind).toBe('online');
    await click(button('Go offline', m.host));
    await click(button('End game', dialog()!));
    await until(() => activation().kind === 'offline-default', 'offline');
    expect(net.order).toContain('leave');
  });
  it('before the game has started the question says that it cancels the game', async () => {
    setGameHost({} as never);
    live('starting');
    await lobby();
    await click(button('Go offline', m.host));
    const question = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!; // the steps of the start stand under it
    expect(text(question)).toContain('This cancels your game with Grandma before it starts.');
  });
  it.each(['over', undefined] as const)('a game that has ended, or none, goes offline at once (%s)', async (phase) => {
    setGameHost({} as never);
    if (phase) live(phase);
    await lobby();
    await click(button('Go offline', m.host));
    expect(dialog()).toBeNull();
    await until(() => activation().kind === 'offline-default', 'offline');
  });
});


// ---- slice 5: continue a position with a contact (states 11.7, 11.8, 11.9) and a stopped game in the lobby (states 8.19, 8.20)
const V4 = { jump: 'adjacent', players: 2 } as const;
describe('"Challenge a contact" from the dialog "Continue this game?": the lobby with a banner (states 11.7 to 11.9; criterion 51)', () => {
  beforeEach(() => clearContinue());
  afterEach(async () => act(async () => clearContinue())); // the lobby of the test is still mounted and reads the request
  it('offline (11.7): the banner names the ply and keeps the purpose in view, the strip offers "Go online", and nobody can be challenged yet', async () => {
    requestContinue({ moves: startMoves(2), variant: V4 });
    await lobby(false);
    await until(() => nameLink('Grandma') !== undefined, 'the contacts');
    const banner = m.host.querySelector('.ml-ol-banner')!;
    expect(text(banner.querySelector('h2'))).toBe('Continue from ply 2 with a contact');
    expect(text(banner)).toContain('Choose the contact you want to challenge. The game starts when the contact accepts.');
    expect(button('Go online', m.host)).not.toBeNull();
    expect(challengeButtons()).toHaveLength(0);
    expect(banner.compareDocumentPosition(m.host.querySelector('.ml-ol-conn')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // the banner stands above the strip
  });
  it('without a request there is no banner (the lobby as before)', async () => {
    await lobby(false);
    await until(() => nameLink('Grandma') !== undefined, 'the contacts');
    expect(m.host.querySelector('.ml-ol-banner')).toBeNull();
  });
  it('the banner stands in the lobby only: on "Online privacy" the position waits and no banner shows', async () => {
    requestContinue({ moves: startMoves(2), variant: V4 });
    await m.render(<OnlineScreens route="privacy" />);
    await until(() => text(m.host.querySelector('h1')) === 'Online privacy', 'the page');
    expect(m.host.querySelector('.ml-ol-banner')).toBeNull();
    expect(peekContinue()).not.toBeNull();
  });
  it('"Cancel" drops the request and goes back to the address that the dialog stood on', async () => {
    requestContinue({ moves: startMoves(2), variant: V4 });
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    await lobby(false);
    await click(button('Cancel', m.host.querySelector('.ml-ol-banner')!));
    expect(peekContinue()).toBeNull();
    expect(m.host.querySelector('.ml-ol-banner')).toBeNull();
    expect(back).toHaveBeenCalledTimes(1);
  });
  it('online (11.9): "Challenge" opens the continued challenge with the position (7.25), and "Send challenge" offers that start position; after "sent" the banner goes', async () => {
    net.presence = { a: 'online' };
    setGameHost({} as never);
    const start = startMoves(2);
    requestContinue({ moves: start, variant: { jump: 'long', players: 2, rows: 5 } });
    await lobby();
    await until(() => challengeButtons().length === 1, 'the challenge button');
    await click(challengeButtons()[0]!);
    expect(text(dialog()!.querySelector('.ml-ol-kind'))).toContain('Continued game');
    expect(text(dialog()!)).toContain('from ply 2');
    await click(button('Send challenge', dialog()!));
    await until(() => net.gamesApi.challenge.mock.calls.length === 1, 'the call');
    const offer = net.gamesApi.challenge.mock.calls[0]![0] as { start: number[]; variant: Record<string, unknown>; seats: unknown[] };
    expect(offer.start).toEqual(start);
    expect(offer.variant).toMatchObject({ jump: 'long', rows: 5 }); // the rules of the position, not the stored choice of the start dialog
    await until(() => peekContinue() === null, 'the banner goes after "sent"');
    expect(m.host.querySelector('.ml-ol-banner')).toBeNull();
  });
  // UI spec, slice 7 ("Slice 5 built no dialog for a link of three players; slice 7 owns it"): a position of three players stays a game of three: three seats, no choice of the number of players
  it('a position of three players opens the challenge with three seats, and "Send challenge" offers the position with three seats', async () => {
    net.presence = { a: 'online' };
    net.contacts = [GRANDMA, OFFICE];
    setGameHost({} as never);
    const start = startMoves(6, { jump: 'adjacent', rows: 4, camps: 'closed' }, 3);
    requestContinue({ moves: start, variant: { jump: 'adjacent', players: 3 } });
    await lobby();
    await until(() => challengeButtons().length >= 1, 'the challenge button');
    await click(challengeButtons()[0]!);
    expect(dialog()!.querySelector('input[name="players"]')).toBeNull();
    expect(dialog()!.querySelectorAll('select[data-seat]')).toHaveLength(3);
    await click(button('Send challenge', dialog()!));
    await until(() => net.gamesApi.challenge.mock.calls.length === 1, 'the call');
    const offer = net.gamesApi.challenge.mock.calls[0]![0] as { start: number[]; seats: unknown[] };
    expect(offer.start).toEqual(start);
    expect(offer.seats).toHaveLength(3);
  });
  it('the seats of a restart start the lists of the challenge (the AI in the place of the link that failed)', async () => {
    net.presence = { a: 'online' };
    net.contacts = [GRANDMA, OFFICE];
    setGameHost({} as never);
    requestContinue({ moves: startMoves(6, { jump: 'adjacent', rows: 4, camps: 'closed' }, 3), variant: { jump: 'adjacent', players: 3 }, seats: [{ kind: 'me' }, { kind: 'contact', contactId: 'a' }, { kind: 'ai', strength: 1 }] });
    await lobby();
    await until(() => challengeButtons().length >= 1, 'the challenge button');
    await click(challengeButtons()[0]!);
    const sels = [...dialog()!.querySelectorAll<HTMLSelectElement>('select[data-seat]')];
    expect(sels.map((s) => text(s.selectedOptions[0]))).toEqual(['You', 'Grandma', 'AI player']);
    expect(dialog()!.querySelector<HTMLSelectElement>('select[data-strength]')!.value).toBe('1');
  });
  it('leaving the online screens drops the position: a later visit to the lobby shows no banner and challenges a new game', async () => {
    requestContinue({ moves: startMoves(2), variant: V4 });
    await lobby(false);
    expect(peekContinue()).not.toBeNull();
    await m.unmount();
    await new Promise((r) => setTimeout(r, 10));
    expect(peekContinue()).toBeNull();
    m = mount(); // the afterEach unmounts this one
  });
  it('a component that is mounted again at once (a development build does that) keeps the position', async () => {
    requestContinue({ moves: startMoves(2), variant: V4 });
    const { StrictMode } = await import('react');
    await m.render(
      <StrictMode>
        <OnlineScreens route="lobby" />
      </StrictMode>,
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(peekContinue()).not.toBeNull();
  });
  it('a request for a start of 0 plies is a new game (the dialog sends none, but the lobby is robust)', async () => {
    net.presence = { a: 'online' };
    setGameHost({} as never);
    requestContinue({ moves: [], variant: V4 });
    await lobby();
    await until(() => challengeButtons().length === 1, 'the challenge button');
    await click(challengeButtons()[0]!);
    expect(text(dialog()!.querySelector('.ml-ol-kind'))).toContain('New game');
  });
  it('a second tab (11.8) keeps the banner and offers no "Challenge", and the line says why', async () => {
    net.connection = { kind: 'follower' };
    net.presence = { a: 'online' };
    setGameHost({} as never);
    requestContinue({ moves: startMoves(2), variant: V4 });
    await lobby();
    await until(() => text(m.host).includes('Online through another tab'), 'the follower strip');
    expect(m.host.querySelector('.ml-ol-banner')).not.toBeNull();
    expect(challengeButtons()).toHaveLength(0);
    expect(text(m.host)).toContain('Games run in the other tab.');
  });
});

// Review finding of the browser test of slice 5 (criterion 67, one polite region per page): the online screens hold the page's one region, so the sentence of the notice of an incoming challenge goes through it.
describe('the one announcer of the online screens (criterion 67)', () => {
  it('the page has one element with role="status", and it says the sentence of a notice that arrives', async () => {
    await lobby(false);
    expect(m.host.querySelectorAll('[role="status"]')).toHaveLength(1);
    await act(async () => announceNotice('Grandma challenges you.'));
    expect(text(m.host.querySelector('[role="status"]'))).toBe('Grandma challenges you.');
    await act(async () => announceNotice(''));
  });
});

describe('a game that stopped when the page closed or reloaded (states 8.19 and 8.20; criterion 52)', () => {
  const stopped = { contactId: 'a', gameId: 'game-77', updatedAt: Date.now() - 3600_000 };
  it('shows in the lobby after "Go online" with "Resume" and "End game"; before the click nothing of it shows', async () => {
    setGameHost({} as never);
    Object.assign(net.gameView, { suspended: [stopped] });
    await lobby(false);
    await until(() => nameLink('Grandma') !== undefined, 'the contacts');
    expect(m.host.querySelector('.ml-ol-suspended')).toBeNull();
    await click(button('Go online', m.host));
    await until(() => m.host.querySelector('.ml-ol-suspended') !== null, 'the card');
    const card = m.host.querySelector('.ml-ol-suspended')!;
    expect(text(card.querySelector('h2'))).toBe('Game with Grandma');
    expect(text(card)).toContain('Your game with Grandma stopped when this page closed or reloaded.');
    expect(button('Resume', card)).not.toBeNull();
    expect(button('End game', card)).not.toBeNull();
    expect(net.gamesApi.resume).not.toHaveBeenCalled();
  });
  it('only "Resume" calls resume(), with the game of the card, from the click; nothing else does', async () => {
    setGameHost({} as never);
    Object.assign(net.gameView, { suspended: [stopped] });
    await lobby();
    await until(() => m.host.querySelector('.ml-ol-suspended') !== null, 'the card');
    expect(net.gamesApi.resume).not.toHaveBeenCalled();
    await click(button('Resume', m.host.querySelector('.ml-ol-suspended')!));
    expect(net.gamesApi.resume).toHaveBeenCalledTimes(1);
    expect(net.gamesApi.resume).toHaveBeenCalledWith('game-77');
    expect(net.gamesApi.leave).not.toHaveBeenCalled();
  });
  it('"End game" asks first (8.20) and starts on "Cancel"; "Cancel" leaves the game stopped; the answer ends exactly that game', async () => {
    setGameHost({} as never);
    Object.assign(net.gameView, { suspended: [stopped] });
    await lobby();
    await until(() => m.host.querySelector('.ml-ol-suspended') !== null, 'the card');
    await click(button('End game', m.host.querySelector('.ml-ol-suspended')!));
    expect(text(dialog()!.querySelector('h2'))).toBe('End the game with Grandma?');
    expect(text(dialog()!)).toContain('This ends your game with Grandma. Grandma sees that you left.');
    expect(document.activeElement).toBe(button('Cancel', dialog()!));
    await click(button('Cancel', dialog()!));
    expect(dialog()).toBeNull();
    expect(net.gamesApi.leave).not.toHaveBeenCalled();
    await click(button('End game', m.host.querySelector('.ml-ol-suspended')!));
    await click(button('End game', dialog()!));
    await until(() => net.gamesApi.leave.mock.calls.length === 1, 'the call');
    expect(net.gamesApi.leave).toHaveBeenCalledWith('game-77');
  });
  it('a game that is ended from the card is a finished game at once: the row "Finished games" in the lobby counts it', async () => {
    setGameHost({} as never);
    Object.assign(net.gameView, { suspended: [stopped] });
    net.gamesApi.leave = vi.fn(async () => {
      net.games = [{ contactIds: ['a'], status: 'over' }]; // what the runner wrote
      await emitGames({ suspended: [] });
    });
    await lobby();
    await until(() => m.host.querySelector('.ml-ol-suspended') !== null, 'the card');
    expect(m.host.querySelector('a[href="#/online/games"]')).toBeNull();
    await click(button('End game', m.host.querySelector('.ml-ol-suspended')!));
    await click(button('End game', dialog()!));
    await until(() => m.host.querySelector('a[href="#/online/games"]') !== null, 'the row');
    expect(text(m.host.querySelector('a[href="#/online/games"]'))).toContain('1 game on this device');
    expect(m.host.querySelector('.ml-ol-suspended')).toBeNull();
  });
  // Oracle: WCAG 2.2 SC 2.4.3 and UI spec criterion 60 (every dialog returns the focus; the opener of the dialog is gone after the answer) and the review of slice 5: after "End game" the card leaves the lobby, and the
  // focus goes to the next card's first button, or to the heading of the page when no card is left.
  // Contribution: the end of the `end-stopped` answer in `OnlineScreens` (focus after the card has gone).
  it('after "End game" the focus goes to the heading of the lobby when no card is left, not to <body>', async () => {
    setGameHost({} as never);
    Object.assign(net.gameView, { suspended: [stopped] });
    net.gamesApi.leave = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 30)); // the runner writes first; the card goes after the dialog has closed and the focus has returned to the card's button
      await emitGames({ suspended: [] });
    });
    await lobby();
    await until(() => m.host.querySelector('.ml-ol-suspended') !== null, 'the card');
    button('End game', m.host.querySelector('.ml-ol-suspended')!)!.focus(); // a click in a browser focuses the button that opens the dialog
    await click(button('End game', m.host.querySelector('.ml-ol-suspended')!));
    await click(button('End game', dialog()!));
    await until(() => m.host.querySelector('.ml-ol-suspended') === null, 'the card to go');
    await until(() => document.activeElement === m.host.querySelector('main.ml-ol-page h1'), `the focus on the heading (it is on ${document.activeElement?.tagName})`);
  });
  it('after "End game" the focus goes to the first button of the card that is left', async () => {
    setGameHost({} as never);
    const other = { contactId: 'b', gameId: 'game-78', updatedAt: Date.now() - 7200_000 };
    Object.assign(net.gameView, { suspended: [stopped, other] });
    net.gamesApi.leave = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 30));
      await emitGames({ suspended: [other] });
    });
    await lobby();
    await until(() => m.host.querySelectorAll('.ml-ol-suspended').length === 2, 'both cards');
    button('End game', m.host.querySelectorAll('.ml-ol-suspended')[0]!)!.focus(); // a click in a browser focuses the button that opens the dialog
    await click(button('End game', m.host.querySelectorAll('.ml-ol-suspended')[0]!));
    await click(button('End game', dialog()!));
    await until(() => m.host.querySelectorAll('.ml-ol-suspended').length === 1, 'one card to go');
    await until(() => document.activeElement === button('Resume', m.host.querySelector('.ml-ol-suspended')!), `the focus on "Resume" of the card that is left (it is on ${document.activeElement?.tagName})`);
  });
  it('a tab without the games of the app, or without a stopped game, shows no card', async () => {
    await lobby();
    await until(() => nameLink('Grandma') !== undefined, 'the contacts');
    expect(m.host.querySelector('.ml-ol-suspended')).toBeNull();
    setGameHost({} as never);
    await act(async () => undefined);
  });
});
