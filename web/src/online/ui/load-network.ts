/**
 * The only dynamic `import()` of the network tier outside `gate.ts`, and the only caller of `openOnline()`: every activation click calls `goOnline()`.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Loading the tiers", item 2, and criterion 85; owner decision D8 (offline is the default; only an explicit click connects).
 * `goOnline()` calls `openOnline()` before its first `await`, so the call stays in the task of the click. After `ready` it loads `network-entry.ts` and creates the instances of this
 * activation: one pairing and, when the app has registered its game host, one games instance. They end when the tab is `offline-default` again.
 * Limits: the games instance needs the controller and the engine hooks of the app (`GameHost`); until the game screen of slice 3 or 4 registers one, `session().games` is `null`.
 */
import { activation, leaveOnline, onActivation, openOnline } from '../gate.ts';
import type { ActivationFailure, OpenOnlineResult } from '../gate.ts';
import { announceNotice } from '../../online-shell/incoming-store';
import { clearDismissed } from './dismissed-cards.ts';
import type { OnlineGames, OnlineGamesDeps, Pairing } from './network-entry.ts';
import type { ContactsStore } from '../contacts/store.ts';
import type { OnlineCore } from '../gate.ts';

/** What the app lends the online game: its controller and the hooks of the engine (the rest of `OnlineGamesDeps` comes from the session). */
export type GameHost = Omit<OnlineGamesDeps, 'online' | 'store'>;

export interface NetworkSession {
  online: OnlineCore;
  store: ContactsStore;
  pairing: Pairing;
  games: OnlineGames | null;
  /** The screens of the network tier (`network-entry.ts`): the local tier renders them only once a session exists. */
  screens: typeof import('./network-entry.ts');
}
export type GoOnlineResult = Exclude<OpenOnlineResult, { kind: 'ready' }> | { kind: 'ready'; session: NetworkSession };

/** What `create()` returns when `network-entry.ts` does not load: the activation is over and `goOnline()` reports `network-tier`. */
const NOT_LOADED = Symbol('network-entry did not load');

let current: NetworkSession | null = null;
/** The session being created for one `ready` instance: a second click while it loads gets the same one. */
let creating: { online: OnlineCore; promise: Promise<NetworkSession | null | typeof NOT_LOADED> } | null = null;
let host: GameHost | null = null;
/** Stops the notice of an incoming challenge of this activation (state 7.10). */
let stopNotice: (() => void) | null = null;
/** Stops the bridge of the game screen of this activation: the slots of the play screen (UI slice 4). */
let stopGameBridge: (() => void) | null = null;
let watching = false;
const listeners = new Set<(s: NetworkSession | null) => void>();
/** The reason of the last activation click that failed; the next activation click clears it (UI spec, "States the gallery does not draw", row "a failed Go online"). */
let failure: ActivationFailure | null = null;
const failureListeners = new Set<() => void>();

function setFailure(f: ActivationFailure | null): void {
  if (failure === f) return;
  failure = f;
  for (const l of [...failureListeners]) l();
}

/** The reason that the last activation click failed, or `null`: the strips show it in place of the offline line, with "Try again". */
export function activationFailure(): ActivationFailure | null {
  return failure;
}
export function onActivationFailure(listener: () => void): () => void {
  failureListeners.add(listener);
  return () => void failureListeners.delete(listener);
}

const notify = (): void => {
  for (const l of [...listeners]) l(current);
};

export function session(): NetworkSession | null {
  return current;
}
export function onSession(listener: (s: NetworkSession | null) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
/** The app lends its game host here (the game screen of a later slice does); `null` takes it back. */
export function setGameHost(h: GameHost | null): void {
  host = h;
}

function dispose(): void {
  const s = current;
  current = null;
  creating = null;
  stopGameBridge?.(); // the play screen gets its slots back before the game that fills them shuts down
  stopGameBridge = null;
  stopNotice?.();
  stopNotice = null;
  clearDismissed();
  if (s) {
    s.pairing.close();
    s.games?.shutdown();
    notify();
  }
}

function watch(): void {
  if (watching) return;
  watching = true;
  // A page restored from the back/forward cache keeps the memory of this module, so it would still be `online` and its client would reconnect by itself, without a click (owner decision D8:
  // offline after every page load). `pagehide` with `persisted` closes every connection before the page is frozen; `pageshow` with `persisted` is the second guard.
  // `globalThis.addEventListener` is absent outside a browser (the unit tests of other files run in node).
  const leaveWhenCached = (e: Event): void => {
    if ((e as PageTransitionEvent).persisted) goOffline();
  };
  globalThis.addEventListener?.('pagehide', leaveWhenCached);
  globalThis.addEventListener?.('pageshow', leaveWhenCached);
  onActivation((a) => {
    if (a.kind === 'offline-default') dispose();
  });
}

async function create(online: OnlineCore, store: ContactsStore): Promise<NetworkSession | null | typeof NOT_LOADED> {
  let net: typeof import('./network-entry.ts');
  try {
    net = await import('./network-entry.ts');
  } catch {
    // no pairing, no games: the tab is offline again, so that "Try again" starts a new activation (as for the failures of the gate)
    if (creating?.online === online) creating = null;
    if (activation().kind === 'online') leaveOnline();
    return NOT_LOADED;
  }
  if (activation().kind !== 'online') return null; // the tab went offline while the tier loaded: nothing is created
  const pairing = net.createPairing({ store, mailbox: online.mailbox });
  // The runner picks up the pairings of earlier page loads (an invite that is still open, a comparison that waits) and writes their stored blobs again once the tab is connected. A failure leaves
  // the runner without them, not the session without a runner: the screens of a new invite work without the start.
  await pairing.start().catch(() => undefined);
  // the screens of a game of three people exist (UI spec, slice 7: the incoming prompt with the co-guest, the seats of the challenge, the waiting and the ends, the play screen), so this build no longer declines such a challenge as `unsupported`
  const games = host ? await net.createOnlineGames({ ...host, online, store, threePeople: true }) : null;
  if (activation().kind !== 'online') {
    pairing.close();
    games?.shutdown();
    return null;
  }
  const s: NetworkSession = { online, store, pairing, games, screens: net };
  // while no lobby shows, a challenge that arrives is a notice over the page; the challenge itself is answered in the lobby (UI spec, state 7.10)
  if (games) stopNotice = net.startNoticeBridge({ games, contacts: () => store.contacts(), onAnnounce: announceNotice });
  // the game that takes the app's controller shows on the play screen: its strip, note, badges, marks, action bar and result stand in the slots of `PlayScreen` (UI spec, "Online parts inside eager components")
  if (games && host) stopGameBridge = net.startGameBridge({ games, online, store, controller: host.controller, ...net.browserBridgeDeps() });
  current = s;
  notify();
  return s;
}

/** "Go online" and every other activation click: the only call of `openOnline()`. */
export function goOnline(): Promise<GoOnlineResult> {
  const opened = openOnline(); // in the task of the click, before the first await
  setFailure(null); // the line of an earlier failure ends with the next activation click
  watch();
  return (async (): Promise<GoOnlineResult> => {
    const r = await opened;
    if (r.kind === 'failed') setFailure(r.reason);
    if (r.kind !== 'ready') return r;
    if (current?.online === r.online) return { kind: 'ready', session: current };
    const mine = creating?.online === r.online ? creating : (creating = { online: r.online, promise: create(r.online, r.store) });
    const s = await mine.promise;
    if (s === NOT_LOADED) {
      setFailure('network-tier');
      return { kind: 'failed', reason: 'network-tier' };
    }
    return s ? { kind: 'ready', session: s } : { kind: 'cancelled' };
  })();
}

/** "Go offline": the games stop first, then the connections close and the tab returns to offline. */
export function goOffline(): void {
  current?.games?.shutdown();
  leaveOnline();
}
