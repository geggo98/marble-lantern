// @vitest-environment jsdom
// The screens of slice 1 as a player meets them: the Online tab, the consent, the activation click, the switch, the withdrawal and the delete (UI spec, flows 1 and 2; criteria 2, 4, 5, 6, 7, 8, 9
// (the part of a unit), 12 (no store access before a click, no activation by itself), 85).
// Oracle: the criteria and ADR 0007 rows S1 to S5, S11, S13; "What the app never does", items 1 and 13. The real store (fake IndexedDB) and the real gate run; the transport and the network tier
// are doubles that record what the screens do: a socket is never opened here, and what `createOnline` is asked is the whole network traffic.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../i18n/i18n';
import { translateIn } from '../i18n/index';
import { byText, click, mount, text } from '../../online-shell/testing/dom';
import type { Mounted } from '../../online-shell/testing/dom';
import { currentChipKind, setChipKind } from '../../online-shell/chip-state';
import { activation, leaveOnline } from '../gate.ts';
import { CONSENT_VERSION } from '../consent.ts';
import { freshIndexedDb, rawGet, rawPut } from '../contacts/testing.ts';
import { optIn, optOut, probeConsent as probeStore } from '../contacts/store.ts';
import type { OnlineState } from '../gate.ts';
import { resetIosWarningForTests } from './ios';
import { OnlineScreens } from './local-entry';
import { session as networkSession } from './load-network';

type Conn = OnlineState['connection'];
const net = vi.hoisted(() => ({
  created: [] as { signalUrl: string }[],
  online: null as null | { shutdown: ReturnType<typeof vi.fn>; takeOver: ReturnType<typeof vi.fn>; retryNow: ReturnType<typeof vi.fn> },
  connection: { kind: 'online' } as { kind: string; [k: string]: unknown },
  presence: {} as Record<string, string>,
  contacts: [] as { id: string; name: string; hidePresence: boolean }[],
  deleteBlocked: false,
  dialogsAtShutdown: [] as number[],
  pairingCloses: 0,
  pairingsCreated: 0,
  needs: [] as string[],
  heldNeeds: 0,
  createError: null as unknown,
}));
vi.mock('../transport/index.ts', () => ({
  ConsentRequiredError: class extends Error {},
  createOnline: vi.fn(async (d: { signalUrl: string }) => {
    net.created.push({ signalUrl: d.signalUrl });
    if (net.createError) throw net.createError;
    let state = { connection: net.connection as unknown as Conn, contacts: net.presence, sessions: [] } as unknown as OnlineState;
    const listeners = new Set<(s: OnlineState) => void>();
    const online = {
      mailbox: { fake: true },
      state: () => state,
      subscribe: (l: (s: OnlineState) => void) => (listeners.add(l), () => void listeners.delete(l)),
      need: (kind: string) => {
        net.needs.push(kind);
        net.heldNeeds++;
        let released = false;
        return () => {
          if (!released) (released = true), net.heldNeeds--;
        };
      },
      retryNow: vi.fn(),
      takeOver: vi.fn(async () => undefined),
      leaderGone: () => false,
      shutdown: vi.fn(() => {
        net.dialogsAtShutdown.push(document.querySelectorAll('[role="dialog"]').length);
        state = { ...state, connection: { kind: 'off' } };
        for (const l of [...listeners]) l(state);
      }),
    };
    net.online = online;
    return online;
  }),
}));
// The real store, with one change: `health()` answers "ok". In the jsdom realm the bytes that the fake IndexedDB hands back are no `Uint8Array` of the realm of the crypto code, so the check of
// the identity would report a damaged one although it is not (the same test with the node environment says "ok"). The same realm mismatch makes the validation of a contact record reject
// the records of the test kit, so `readContacts()` and `contacts()` answer with the contacts that a test plants in `net.contacts`. The screens' reaction to a damaged identity is tested with
// the notice itself.
vi.mock('../contacts/store.ts', async (orig) => {
  const real = await orig<typeof import('../contacts/store.ts')>();
  return {
    ...real,
    readContacts: async () => (await real.readContacts()) && (net.contacts as never),
    deleteAllOnlineData: async () => (net.deleteBlocked ? ('blocked' as const) : real.deleteAllOnlineData()),
    openStore: async (...a: Parameters<typeof real.openStore>) => {
      const store = await real.openStore(...a);
      store.health = async () => ({ state: 'ok' as const, skippedContacts: 0 });
      store.contacts = async () => net.contacts as never;
      return store;
    },
  };
});
vi.mock('./network-entry.ts', () => {
  return {
    createPairing: vi.fn(() => (net.pairingsCreated++, { start: vi.fn(async () => undefined), close: () => net.pairingCloses++, resetIdentity: vi.fn(async () => undefined), list: () => [], subscribe: () => () => undefined, watch: () => () => undefined })),
    createOnlineGames: vi.fn(),
  };
});

let m: Mounted;
const SIGNAL = 'ws://127.0.0.1:8787/v2/ws';
const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="dialog"]');
const dialogTitle = (): string => text(document.getElementById(dialog()?.getAttribute('aria-labelledby') ?? 'none'));
const button = (label: string, root: ParentNode = document): HTMLElement | null => byText(root, 'button', label);
/** Reads the consent meta of the device inside act: the mounted page reads the same store at the same time, and its updates land while this read waits. */
async function probeConsent(): Promise<Awaited<ReturnType<typeof probeStore>>> {
  let meta: Awaited<ReturnType<typeof probeStore>>;
  await act(async () => {
    meta = await probeStore();
  });
  return meta!;
}
async function until(cond: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timeout waiting for: ${what}`);
    await act(async () => new Promise((r) => setTimeout(r, 5)));
  }
}
const open = async (route: 'lobby' | 'privacy' | 'notice' | 'games'): Promise<void> => m.render(<OnlineScreens route={route} />);
const dbOpens = vi.fn();

beforeEach(() => {
  freshIndexedDb();
  vi.stubEnv('VITE_ML_SIGNAL_URL', SIGNAL);
  m = mount();
  i18n.setLanguage('en');
  setChipKind('offline');
  resetIosWarningForTests();
  net.created = [];
  net.online = null;
  net.connection = { kind: 'online' };
  net.presence = {};
  net.contacts = [];
  net.deleteBlocked = false;
  net.dialogsAtShutdown = [];
  net.pairingCloses = 0;
  net.pairingsCreated = 0;
  net.needs = [];
  net.heldNeeds = 0;
  net.createError = null;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  window.location.hash = '';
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

describe('the Online tab without consent (criterion 2)', () => {
  it('shows layer 1 at once over the page of state 1.3, without a request', async () => {
    await open('lobby');
    await until(() => dialog() !== null, 'layer 1');
    expect(dialogTitle()).toBe('Play online with your contacts');
    expect(text(m.host)).toContain('Online mode is off. Before you turn it on, the app shows what it sends where.');
    expect(net.created).toEqual([]);
    expect(activation().kind).toBe('offline-default');
    expect(currentChipKind()).toBe('offline');
  });
  it('"Not now" leaves the page 1.3 and stores nothing; the page offers the way back to layer 1', async () => {
    await open('lobby');
    await until(() => dialog() !== null, 'layer 1');
    await click(button('Not now'));
    expect(dialog()).toBeNull();
    expect(text(m.host)).toContain('Offline play works as before.');
    expect(await probeConsent()).toBeNull(); // no database was created
    expect(net.created).toEqual([]);
    await click(button('Turn on online mode …', m.host));
    await until(() => dialog() !== null, 'layer 1 again');
    expect(dialogTitle()).toBe('Play online with your contacts');
  });
  it('Escape on layer 1 counts as "Not now"', async () => {
    await open('lobby');
    await until(() => dialog() !== null, 'layer 1');
    await act(async () => void dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(dialog()).toBeNull();
    expect(await probeConsent()).toBeNull();
  });
});

describe('"Turn on online mode" (criterion 4; owner decision D8: the tap is the activation click)', () => {
  it('writes the consent record and takes this tab online; before the tap no request leaves', async () => {
    await open('lobby');
    await until(() => dialog() !== null, 'layer 1');
    expect(net.created).toEqual([]);
    await act(async () => i18n.setLanguage('de')); // the mounted page follows the language: the update belongs in act
    await click(button('Online-Modus einschalten'));
    await until(() => activation().kind === 'online', 'the activation');
    const meta = await probeConsent();
    expect(meta?.record).toMatchObject({ consentVersion: CONSENT_VERSION, textRevision: 0, language: 'de', withdrawnAt: null });
    expect(meta?.settings?.onlineMode).toBe(true);
    expect(net.created).toEqual([{ signalUrl: SIGNAL }]);
    expect(dialog()).toBeNull();
    await until(() => text(m.host).includes('Du bist online'), 'the strip');
    expect(currentChipKind()).toBe('online');
    expect(networkSession()).not.toBeNull();
  });
});

describe('a request for persistent storage that stays pending (Firefox asks the player)', () => {
  afterEach(() => void delete (navigator as unknown as { storage?: unknown }).storage);
  it('does not hold back the tap on "Turn on online mode": the tab goes online once the consent is recorded', async () => {
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persist: () => new Promise<boolean>(() => undefined) } });
    await open('lobby');
    await until(() => dialog() !== null, 'layer 1');
    await click(button('Turn on online mode'));
    await until(() => activation().kind === 'online', 'the activation');
    expect(net.created).toHaveLength(1);
  });
  it('the same for "Keep online mode on": the new record is stored and the page follows', async () => {
    await optIn('en');
    const record = (await rawGet<{ consentVersion: number }>('meta', 'consent'))!;
    await rawPut('meta', { ...record, consentVersion: CONSENT_VERSION - 1 }, 'consent');
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persist: () => new Promise<boolean>(() => undefined) } }); // from here on the request stays pending
    await open('privacy');
    await until(() => text(m.host).includes('Paused'), 'paused');
    await click(button('Review the change', m.host));
    await click(button('Keep online mode on'));
    await until(() => !text(m.host).includes('Paused until'), 'no longer paused');
    expect((await probeConsent())?.record?.consentVersion).toBe(CONSENT_VERSION);
  });
});

describe('data of a newer version of the app (state 10.8)', () => {
  it('says so and connects nothing when the consent cannot be stored', async () => {
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.open('marble-lantern-online', 99); // a database that a newer app wrote
      r.onsuccess = () => (r.result.close(), resolve());
      r.onerror = () => reject(r.error);
    });
    await open('lobby');
    await until(() => dialog() !== null, 'layer 1');
    await click(button('Turn on online mode'));
    await until(() => text(m.host).includes('come from a newer version of the app.'), 'the notice');
    expect(dialog()).toBeNull();
    expect(net.created).toEqual([]);
    expect(activation().kind).toBe('offline-default');
    expect(button('Reload', m.host)).not.toBeNull();
  });
});

describe('a visit with consent (owner decision D8, ADR 0007 "What the app never does", item 13)', () => {
  beforeEach(async () => {
    await optIn('en');
  });
  it('shows the offline lobby with "Go online" and sends nothing, however long it stays', async () => {
    await open('lobby');
    await until(() => text(m.host).includes('You are offline'), 'the strip');
    expect(dialog()).toBeNull();
    expect(button('Go online', m.host)).not.toBeNull();
    for (const ev of ['visibilitychange', 'focus', 'online']) window.dispatchEvent(new Event(ev));
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(net.created).toEqual([]);
    expect(net.pairingsCreated).toBe(0); // the network tier did nothing
    expect(activation().kind).toBe('offline-default');
  });
  it('"Go online" connects once, loads the network tier, and the strip and the chip follow; "Go offline" goes back', async () => {
    await open('lobby');
    await until(() => button('Go online', m.host) !== null, 'the button');
    await click(button('Go online', m.host));
    await until(() => text(m.host).includes('You are online'), 'online');
    expect(net.created).toHaveLength(1);
    expect(net.pairingsCreated).toBe(1);
    expect(currentChipKind()).toBe('online');
    await click(button('Go offline', m.host));
    await until(() => text(m.host).includes('You are offline'), 'offline again');
    expect(net.online!.shutdown).toHaveBeenCalled();
    expect(net.pairingCloses).toBe(1);
    expect(currentChipKind()).toBe('offline');
    expect(networkSession()).toBeNull();
  });
  // Owner's answer to open question 22 (2026-12-18); UI spec, criterion 89: "the strip ... show the title, the line of that reason and 'Try again'; the tab is `offline-default`; 'Try again' calls `goOnline()`
  // once from the click; no chunk of the network tier loads before a later `ready`". The test compares with the catalog entries, not with literals.
  // Contribution: the strip of the Online page shows the failure of the gate and "Try again" is an activation click.
  it('a failed "Go online" shows the title, the line of the reason and "Try again"; the network tier does not load; "Try again" makes one new activation that goes online', async () => {
    net.createError = new Error('socket layer broke');
    await open('lobby');
    await until(() => button('Go online', m.host) !== null, 'the button');
    await click(button('Go online', m.host));
    const retry = translateIn('en', 'online.strip.activation_failed.retry');
    await until(() => button(retry, m.host) !== null, 'the failure');
    expect(text(m.host)).toContain(translateIn('en', 'online.strip.activation_failed.title'));
    expect(text(m.host)).toContain(translateIn('en', 'online.strip.activation_failed.network_tier'));
    expect(button('Go online', m.host), '"Try again" stands in place of "Go online"').toBeNull();
    expect(activation().kind).toBe('offline-default');
    expect(networkSession()).toBeNull();
    expect(net.created).toHaveLength(1);
    expect(net.pairingsCreated, 'no chunk of the network tier loaded').toBe(0);
    net.createError = null;
    await click(button(retry, m.host));
    await until(() => text(m.host).includes('You are online'), 'online');
    expect(net.created, 'one click, one more activation').toHaveLength(2);
    expect(text(m.host)).not.toContain(translateIn('en', 'online.strip.activation_failed.title'));
    expect(net.pairingsCreated).toBe(1);
  });
  it('in a second tab that is online through the first one the lobby is a follower: "Play online in this tab" takes the connection over (criterion 9)', async () => {
    net.connection = { kind: 'follower' };
    await open('lobby');
    await until(() => button('Go online', m.host) !== null, 'the button');
    await click(button('Go online', m.host));
    await until(() => text(m.host).includes('Online through another tab'), 'follower');
    expect(text(m.host)).toContain('Games run in that tab.');
    expect(button('Challenge', m.host)).toBeNull();
    await click(button('Play online in this tab', m.host));
    expect(net.online!.takeOver).toHaveBeenCalledTimes(1);
  });
  it('"Reconnect" calls retryNow() of the instance', async () => {
    net.connection = { kind: 'unreachable' };
    await open('lobby');
    await until(() => button('Go online', m.host) !== null, 'the button');
    await click(button('Go online', m.host));
    await until(() => button('Reconnect', m.host) !== null, 'reconnect');
    await click(button('Reconnect', m.host));
    expect(net.online!.retryNow).toHaveBeenCalledTimes(1);
  });
  it('lists the contacts that the device holds: presence unknown while the tab is offline, the presence of the instance once it is connected, and "Hidden" for a hidden contact', async () => {
    const a = { id: 'id-grandma', name: 'Grandma', hidePresence: false };
    const b = { id: 'id-office', name: 'Office', hidePresence: false };
    const c = { id: 'id-uncle', name: 'Uncle', hidePresence: true };
    net.contacts = [a, b, c];
    net.presence = { [a.id]: 'online', [b.id]: 'offline', [c.id]: 'online' };
    await open('lobby');
    await until(() => text(m.host).includes('Grandma'), 'the names');
    const row = (name: string): string => text([...m.host.querySelectorAll('.ml-ol-item')].find((r) => text(r).includes(name)));
    expect(row('Grandma')).toContain('Not known while you are offline');
    expect(row('Uncle')).toContain('Hidden from each other');
    await click(button('Go online', m.host));
    await until(() => row('Grandma').includes('Online'), 'presence');
    expect(row('Office')).toContain('Offline');
    expect(row('Uncle')).toContain('Hidden from each other'); // hiding wins over what the instance reports
    expect(button('Challenge', m.host)).toBeNull(); // slice 3 adds the button
  });
  it('a tab that is activated but not connected shows "Not known while you are not connected"', async () => {
    net.contacts = [{ id: 'id-grandma', name: 'Grandma', hidePresence: false }];
    net.connection = { kind: 'unreachable' };
    await open('lobby');
    await until(() => button('Go online', m.host) !== null, 'the button');
    await click(button('Go online', m.host));
    await until(() => text(m.host).includes('Not known while you are not connected'), 'not connected');
  });
});

describe('the lobby holds the need "lobby" while it is visible (UI spec, state 4.2; review finding: the setting "only in the lobby" took no presence need, so the tab never connected)', () => {
  beforeEach(async () => {
    await optIn('en');
  });
  // Oracle: UI spec, flow 4, state 4.2: "the lobby holds `need('lobby')` while it is visible"; transport/index.ts applyPresenceNeed: with `lobbyOnly` the transport takes no presence need itself.
  it('takes one need of the kind "lobby" once the tab is online, and gives it back when the tab goes offline', async () => {
    await open('lobby');
    await until(() => button('Go online', m.host) !== null, 'the button');
    expect(net.needs).toEqual([]); // a tab that is offline holds nothing
    await click(button('Go online', m.host));
    await until(() => net.needs.length > 0, 'the need');
    expect(net.needs).toEqual(['lobby']);
    expect(net.heldNeeds).toBe(1);
    await click(button('Go offline', m.host));
    await until(() => net.heldNeeds === 0, 'the need is given back');
    expect(net.needs).toEqual(['lobby']);
  });
  it('does not hold it on "Online privacy", which is no lobby, and gives it back when the player leaves the lobby', async () => {
    await open('privacy');
    await until(() => button('Go online', m.host) !== null, 'go online');
    await click(button('Go online', m.host));
    await until(() => activation().kind === 'online', 'online');
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(net.needs).toEqual([]);
    await open('lobby');
    await until(() => net.heldNeeds === 1, 'the need of the lobby');
    await open('privacy');
    await until(() => net.heldNeeds === 0, 'the need is given back');
  });
  it('with "Show me online only in the lobby" on, "Go online" does not end in "You are online" while the instance holds no connection (idle)', async () => {
    await open('privacy');
    await until(() => m.host.querySelectorAll('input[role="switch"]').length === 3, 'three switches');
    const lobbySwitch = [...m.host.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find((i) => text(m.host.querySelector(`label[for="${i.id}"]`)) === 'Show me online only in the lobby')!;
    await click(lobbySwitch);
    await until(() => lobbySwitch.checked, 'the switch');
    expect((await probeConsent())!.settings!.lobbyOnly).toBe(true);
    net.connection = { kind: 'idle' };
    await open('lobby');
    await until(() => button('Go online', m.host) !== null, 'the button');
    await click(button('Go online', m.host));
    await until(() => activation().kind === 'online', 'online');
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(text(m.host)).not.toContain('You are online');
    expect(text(m.host)).toContain('Connecting');
    expect(currentChipKind()).toBe('connecting');
    expect(net.needs).toEqual(['lobby']); // the lobby takes the need that the setting leaves out, so the transport connects
  });
});

describe('what the page learns while it is open', () => {
  beforeEach(async () => {
    await optIn('en');
  });
  it('a "Go online" after the consent was withdrawn in another tab asks again instead of connecting', async () => {
    await open('lobby');
    await until(() => button('Go online', m.host) !== null, 'the button');
    await act(async () => optOut()); // another tab turned the online mode off; the mounted page reads the same store meanwhile
    await click(button('Go online', m.host));
    await until(() => dialog() !== null, 'layer 1');
    expect(dialogTitle()).toBe('Play online with your contacts');
    expect(net.created).toEqual([]);
    expect(activation().kind).toBe('offline-default');
  });
  it('in a follower tab the contacts show the presence that the instance mirrors', async () => {
    net.contacts = [{ id: 'id-grandma', name: 'Grandma', hidePresence: false }];
    net.presence = { 'id-grandma': 'online' };
    net.connection = { kind: 'follower' };
    await open('lobby');
    await until(() => button('Go online', m.host) !== null, 'the button');
    await click(button('Go online', m.host));
    await until(() => text(m.host).includes('Online through another tab'), 'follower');
    expect(text(m.host.querySelector('.ml-ol-item'))).toContain('Online');
    expect(text(m.host.querySelector('.ml-ol-item'))).not.toContain('Not known');
  });
  it('"Reset online identity" waits while the tab is offline and acts once it is online, with a confirmation that starts on "Cancel"', async () => {
    await open('privacy');
    await until(() => button('Reset online identity', m.host) !== null, 'the button');
    expect(button('Reset online identity', m.host)!.getAttribute('aria-disabled')).toBe('true');
    await click(button('Reset online identity', m.host));
    expect(dialog()).toBeNull();
    await click(button('Go online', m.host));
    await until(() => activation().kind === 'online' && button('Reset online identity', m.host)?.getAttribute('aria-disabled') === null, 'enabled');
    await click(button('Reset online identity', m.host));
    expect(dialogTitle()).toBe('Reset online identity');
    expect(text(document.activeElement)).toBe('Cancel');
    await click(button('Reset'));
    await until(() => dialog() === null, 'closed');
  });
});

describe('the consent text changed (criterion 6, ADR 0007 row S4)', () => {
  beforeEach(async () => {
    await optIn('en');
    const record = (await rawGet<{ consentVersion: number }>('meta', 'consent'))!;
    await rawPut('meta', { ...record, consentVersion: CONSENT_VERSION - 1 }, 'consent');
  });
  it('the Online tab shows W-CHANGE instead of layer 1 and connects nothing', async () => {
    await open('lobby');
    await until(() => dialog() !== null, 'W-CHANGE');
    expect(dialogTitle()).toBe('Online mode has changed');
    expect(net.created).toEqual([]);
  });
  it('"Online privacy" shows the paused state; "Review the change" opens W-CHANGE; "Keep online mode on" stores the new record and goes online by no means', async () => {
    await open('privacy');
    await until(() => text(m.host).includes('Paused'), 'paused');
    expect(dialog()).toBeNull();
    await click(button('Review the change', m.host));
    expect(dialogTitle()).toBe('Online mode has changed');
    await click(button('Keep online mode on'));
    await until(() => dialog() === null && !text(m.host).includes('Paused until'), 'closed and no longer paused');
    expect((await probeConsent())?.record?.consentVersion).toBe(CONSENT_VERSION);
    expect(net.created).toEqual([]);
    expect(activation().kind).toBe('offline-default');
  });
  it('"Turn it off" turns the mode off and shows W-OFF', async () => {
    await open('lobby');
    await until(() => dialog() !== null, 'W-CHANGE');
    await click(button('Turn it off'));
    await until(() => dialogTitle() === 'Online mode is off.', 'W-OFF');
    const meta = await probeConsent();
    expect(meta?.settings?.onlineMode).toBe(false);
    expect(meta?.record?.withdrawnAt).not.toBeNull();
  });
});

describe('the iPhone storage warning (criterion 5)', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  it('shows before layer 1 in a Safari tab, once per app start; "Continue in Safari" shows layer 1; Escape counts as "Not now"', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
    await open('lobby');
    await until(() => dialog() !== null, 'W-IOS');
    expect(dialogTitle()).toBe('Add the app to your Home Screen first');
    await click(button('Continue in Safari'));
    expect(dialogTitle()).toBe('Play online with your contacts');
    await click(button('Not now'));
    // a second visit in the same app start: no W-IOS again
    await m.render(<div />);
    await open('lobby');
    await until(() => dialog() !== null, 'layer 1');
    expect(dialogTitle()).toBe('Play online with your contacts');
  });
  it('closing W-IOS with Escape counts as "Not now": layer 1 does not follow', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
    await open('lobby');
    await until(() => dialog() !== null, 'W-IOS');
    await act(async () => void dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(dialog()).toBeNull();
    expect(await probeConsent()).toBeNull();
  });
  it('a desktop browser gets no W-IOS', async () => {
    await open('lobby');
    await until(() => dialog() !== null, 'layer 1');
    expect(dialogTitle()).toBe('Play online with your contacts');
  });
});

describe('turning the mode off (criterion 7) and deleting (criterion 8)', () => {
  beforeEach(async () => {
    await optIn('en');
  });
  async function onlinePrivacyPage(): Promise<void> {
    await open('privacy');
    await until(() => text(m.host).includes('Online mode'), 'the page');
    // go online through the strip of the page
    await until(() => button('Go online', m.host) !== null, 'go online');
    await click(button('Go online', m.host));
    await until(() => activation().kind === 'online', 'online');
  }
  it('the switch closes every connection before W-OFF shows; closing W-OFF keeps the data', async () => {
    await onlinePrivacyPage();
    const sw = m.host.querySelector<HTMLInputElement>('input[role="switch"]')!;
    expect(sw.checked).toBe(true);
    await click(sw);
    await until(() => dialogTitle() === 'Online mode is off.', 'W-OFF');
    expect(net.online!.shutdown).toHaveBeenCalledTimes(1);
    expect(net.dialogsAtShutdown).toEqual([0]); // no dialog was open when the connections were closed
    expect(activation().kind).toBe('offline-default');
    expect(currentChipKind()).toBe('offline');
    await act(async () => void dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(dialog()).toBeNull();
    const meta = await probeConsent();
    expect(meta).not.toBeNull(); // kept
    expect(meta?.settings?.onlineMode).toBe(false);
    await until(() => text(m.host).includes('Your online identity and your contacts are still saved on this device.'), 'state 2.10');
    expect(button('Delete all online data', m.host)).not.toBeNull();
    expect(m.host.querySelector('input[role="switch"]')).not.toBeNull();
  });
  it('"Delete all online data" starts on Cancel; Cancel keeps everything; Delete removes the database and the page shows state 2.11', async () => {
    await open('privacy');
    await until(() => button('Delete all online data', m.host) !== null, 'the button');
    await click(button('Delete all online data', m.host));
    expect(dialogTitle()).toBe('Delete all online data?');
    expect(text(document.activeElement)).toBe('Cancel');
    await click(button('Cancel'));
    expect(dialog()).toBeNull();
    expect(await probeConsent()).not.toBeNull();
    await click(button('Delete all online data', m.host));
    await click(button('Delete'));
    await until(() => text(m.host).includes('All online data on this device are deleted.'), 'state 2.11');
    expect(await probeConsent()).toBeNull();
    expect(button('Delete all online data', m.host)).toBeNull();
  });
  it('"Delete all online data" in an activated tab closes the connections first and then deletes', async () => {
    await onlinePrivacyPage();
    await click(button('Delete all online data', m.host));
    await click(button('Delete'));
    await until(() => text(m.host).includes('All online data on this device are deleted.'), 'deleted');
    expect(net.online!.shutdown).toHaveBeenCalledTimes(1);
    expect(activation().kind).toBe('offline-default');
    expect(networkSession()).toBeNull();
  });
  it('a delete that another tab blocks says so and keeps the data (state 10.6)', async () => {
    net.deleteBlocked = true;
    await open('privacy');
    await until(() => button('Delete all online data', m.host) !== null, 'the button');
    await click(button('Delete all online data', m.host));
    await click(button('Delete'));
    await until(() => text(m.host).includes('Deleting is not finished yet: another tab of this app still uses the data.'), 'the notice');
    expect(await probeConsent()).not.toBeNull();
    expect(text(m.host)).not.toContain('All online data on this device are deleted.');
  });
  it('W-OFF "Delete now" leads to the same confirmation, which also starts on Cancel', async () => {
    await open('privacy');
    await until(() => m.host.querySelector('input[role="switch"]') !== null, 'the page');
    await click(m.host.querySelector('input[role="switch"]')!);
    await until(() => dialogTitle() === 'Online mode is off.', 'W-OFF');
    await click(button('Delete now'));
    expect(dialogTitle()).toBe('Delete all online data?');
    expect(text(document.activeElement)).toBe('Cancel');
  });
  it('the switch turned on again after "Keep for later" shows layer 1 again (ADR 0007: a new consent needs the information again)', async () => {
    await open('privacy');
    await until(() => m.host.querySelector('input[role="switch"]') !== null, 'the page');
    await click(m.host.querySelector('input[role="switch"]')!);
    await until(() => dialogTitle() === 'Online mode is off.', 'W-OFF');
    await click(button('Keep for later'));
    await click(m.host.querySelector('input[role="switch"]')!);
    await until(() => dialogTitle() === 'Play online with your contacts', 'layer 1');
  });
});

describe('where the focus goes when a dialog closes (UI spec, "Accessibility", rule 1; WCAG 2.4.3; criteria 60 and 65: every dialog returns the focus to its opener)', () => {
  // Oracle: UI spec, "Accessibility", rule 1 and criterion 60: "every dialog returns the focus to its opener"; when the opener is gone the focus goes to a stable target, the <h1> of the page.
  // Review finding: a chain of sheets took the previous sheet's button as its opener, and a flow that replaces the page removed the opener; the focus then fell to <body>.
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  const heading = (): Element | null => m.host.querySelector('h1');
  const mainSwitch = (): HTMLInputElement => m.host.querySelector<HTMLInputElement>('input[role="switch"]')!;
  it('delete-all: "Cancel" returns the focus to "Delete all online data"', async () => {
    await optIn('en');
    await open('privacy');
    await until(() => button('Delete all online data', m.host) !== null, 'the button');
    const opener = button('Delete all online data', m.host)!;
    opener.focus();
    await click(opener);
    await click(button('Cancel'));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
  it('delete-all: "Delete" removes the opener with the data section, and the focus goes to the <h1> of the page', async () => {
    await optIn('en');
    await open('privacy');
    await until(() => button('Delete all online data', m.host) !== null, 'the button');
    const opener = button('Delete all online data', m.host)!;
    opener.focus();
    await click(opener);
    await click(button('Delete'));
    await until(() => text(m.host).includes('All online data on this device are deleted.'), 'state 2.11');
    expect(opener.isConnected).toBe(false);
    expect(document.activeElement).toBe(heading());
    expect(heading()!.getAttribute('tabindex')).toBe('-1');
  });
  it('W-OFF "Delete now", then "Cancel": the focus goes back to the switch that opened W-OFF, not to the vanished "Delete now"', async () => {
    await optIn('en');
    await open('privacy');
    await until(() => mainSwitch() !== null, 'the page');
    mainSwitch().focus();
    await click(mainSwitch());
    await until(() => dialogTitle() === 'Online mode is off.', 'W-OFF');
    await click(button('Delete now'));
    expect(dialogTitle()).toBe('Delete all online data?');
    await click(button('Cancel'));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(mainSwitch());
  });
  it('W-OFF "Keep for later": the focus goes back to the switch', async () => {
    await optIn('en');
    await open('privacy');
    await until(() => mainSwitch() !== null, 'the page');
    mainSwitch().focus();
    await click(mainSwitch());
    await until(() => dialogTitle() === 'Online mode is off.', 'W-OFF');
    await click(button('Keep for later'));
    expect(document.activeElement).toBe(mainSwitch());
  });
  it('W-IOS "Continue in Safari" opens layer 1; "Not now" there returns the focus to the button that started the chain', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
    await open('lobby');
    await until(() => dialog() !== null, 'W-IOS');
    await act(async () => void dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); // "Not now" on W-IOS; the page 1.3 stays
    expect(dialog()).toBeNull();
    resetIosWarningForTests();
    const opener = button('Turn on online mode …', m.host)!;
    opener.focus();
    await click(opener);
    expect(dialogTitle()).toBe('Add the app to your Home Screen first');
    await click(button('Continue in Safari'));
    expect(dialogTitle()).toBe('Play online with your contacts');
    await click(button('Not now'));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
  it('"Online privacy", switch turned on again: layer 1 and "Turn on online mode" keep the focus on the switch, which is still there (the page does not move it to the <h1>)', async () => {
    await optOut();
    await open('privacy');
    await until(() => mainSwitch() !== null && !mainSwitch().checked, 'the page, mode off');
    const sw = mainSwitch();
    sw.focus();
    await click(sw);
    await until(() => dialogTitle() === 'Play online with your contacts', 'layer 1');
    await click(button('Turn on online mode'));
    await until(() => activation().kind === 'online', 'online');
    await until(() => mainSwitch().checked, 'the switch');
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(document.activeElement).toBe(sw);
  });
  it('a sheet that opens by itself (the Online tab asks at once) has no opener: "Not now" puts the focus on the <h1>', async () => {
    await open('lobby');
    await until(() => dialog() !== null, 'layer 1');
    await click(button('Not now'));
    expect(document.activeElement).toBe(heading());
  });
  it('off page: "Turn on online mode …", then "Turn on online mode" replaces the page with the lobby; the focus goes to the <h1> of the lobby', async () => {
    await open('lobby');
    await until(() => dialog() !== null, 'layer 1');
    await click(button('Not now'));
    const opener = button('Turn on online mode …', m.host)!;
    opener.focus();
    await click(opener);
    await click(button('Turn on online mode'));
    await until(() => opener.isConnected === false && button('Go offline', m.host) !== null, 'the lobby');
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(document.activeElement).toBe(heading());
    expect(text(heading())).toBe('Online');
  });
});

describe('the settings of "Online privacy" are written only by a click (UI spec, "Code splitting", rule 6)', () => {
  beforeEach(async () => {
    await optIn('en');
  });
  it('the switch "Hide your IP address in all games" writes the setting', async () => {
    await open('privacy');
    await until(() => m.host.querySelectorAll('input[role="switch"]').length === 3, 'three switches');
    const before = (await probeConsent())!.settings!;
    expect(before.hideIp).toBe(false);
    const hide = [...m.host.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find((i) => text(m.host.querySelector(`label[for="${i.id}"]`)) === 'Hide your IP address in all games')!;
    await click(hide);
    await until(() => (hide as HTMLInputElement).checked, 'the switch');
    expect((await probeConsent())!.settings!.hideIp).toBe(true);
  });
  it('showing the page changes nothing in the database', async () => {
    const before = JSON.stringify(await probeConsent());
    await open('privacy');
    await until(() => m.host.querySelectorAll('input[role="switch"]').length === 3, 'the switches');
    await act(async () => new Promise((r) => setTimeout(r, 30)));
    expect(JSON.stringify(await probeConsent())).toBe(before);
  });
});

describe('layer 3 opens without the online mode and without a store (criterion 56)', () => {
  it('shows the notice and never opens the database', async () => {
    const spy = vi.spyOn(indexedDB, 'open').mockImplementation(dbOpens as never);
    await open('notice');
    expect(text(m.host.querySelector('h1'))).toBe('Privacy notice');
    expect(spy).not.toHaveBeenCalled();
    expect(net.created).toEqual([]);
    expect(dialog()).toBeNull();
  });
});

describe('the page has one announcer', () => {
  it('exactly one element with role="status" on the lobby, and none with role="alert"', async () => {
    await optIn('en');
    await open('lobby');
    await until(() => text(m.host).includes('You are offline'), 'lobby');
    expect(m.host.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(m.host.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(text(m.host.querySelector('[role="status"]'))).toContain('You are offline. The app starts offline each time you open it.');
  });
});
