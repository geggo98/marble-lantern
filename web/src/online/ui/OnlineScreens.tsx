/**
 * The online screens of slice 1: what the routes `#/online`, `#/online/privacy` and `#/privacy-notice` show, and the flows between them: the consent (layers 1 and 2, W-CHANGE, W-IOS),
 * the activation click, the switch of the online mode, the withdrawal (W-OFF) and the delete of all online data.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, flows 1, 2, 3 and 9; ADR 0007, rows S1 to S5, S11, S13 and S14; owner decision D8 (offline at every page load; only a click connects).
 * Rationale: one container owns the data and the sheets, so that the pages stay pictures of a state; every write and every connection starts in a click handler of this file.
 * Limits: it reads the device (`probeConsent`, `readContacts`) before the first click and opens no connection by itself; finished games, contact pages and invites belong to later slices
 * (the route `games` shows the lobby until slice 5).
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { onContactRequest, takeContactRequest } from '../../online-shell/contact-request';
import { onLobbyRequest, setLobbyShowing, useNoticeAnnouncement } from '../../online-shell/incoming-store';
import { hrefOf } from '../../online-shell/routes';
import type { OnlineRoute } from '../../online-shell/routes';
import { activation, onActivation } from '../gate.ts';
import { deleteAllOnlineData, optIn, optOut, probeConsent, readContacts, readSavedGames, StoreUnavailableError } from '../contacts/store.ts';
import { MAX_ACTIVE_PAIRINGS_AND_CONTACTS } from '../contract.ts';
import type { PairingView } from '../contacts/pairing-runner.ts';
import { b64url } from '../contacts/records.ts';
import type { ParsedInvite } from '../crypto/index.ts';
import { storageRisk } from '../contacts/storage-risk.ts';
import type { ContactRecord } from '../contract.ts';
import type { OnlineState } from '../gate.ts';
import { useOnlineT } from '../i18n/index';
import { campsOf, rowsOf } from '../../game/variant';
import { Announcer } from './Announcer';
import { Ico } from './icons';
import { recordConsent } from './consent-flow';
import { ConfirmDialog } from './ConfirmDialog';
import { ConnectionStrip } from './ConnectionStrip';
import { ContactPage } from './ContactPage';
import { DeleteContactDialog } from './DeleteContactDialog';
import { InviteName } from './InviteName';
import { IosHintLine } from './IosHintLine';
import { JoinPageView } from './JoinPageView';
import { presenceKindOf } from './presence-kind';
import type { PresenceMode } from './presence-kind';
import { ConsentChangeSheet } from './ConsentChangeSheet';
import { ConsentSheet } from './ConsentSheet';
import { consentStatusOf } from './consent-status';
import type { ConsentStatus } from './consent-status';
import { ErrorNotice } from './ErrorNotice';
import { SheetReturnFocus } from './OnlineDialog';
import { IosStorageWarning } from './IosStorageWarning';
import { iosWarningDue, markIosWarningShown } from './ios';
import { goOffline, goOnline, onSession, session } from './load-network';
import { useActivationFailure } from './use-activation-failure';
import { Lobby } from './Lobby';
import type { AddingRow } from './Lobby';
import { OnlineOffPage } from './OnlineOffPage';
import { OnlinePrivacyPage } from './OnlinePrivacyPage';
import { PrivacyNoticePage } from './PrivacyNoticePage';
import { clearContinue, onContinue, peekContinue } from './continue-request';
import { SavedGamesScreen } from './SavedGamesScreen';
import { startSweep, sweepNoticeOnce } from './saved-sweep';
import { withStore, writeSettings } from './settings-write';
import { WithdrawSheet } from './WithdrawSheet';
import './online.css';

type Meta = Awaited<ReturnType<typeof probeConsent>>;
type Sheet = null | 'ios' | 'layer1' | 'change' | 'withdraw' | 'delete' | 'reset' | 'paste' | 'delete-contact' | 'go-offline' | 'end-stopped';
/** The screens of the contacts that replace the page of the route; which contact or pairing is open is memory only (no address names it). */
type FlowView =
  | null
  | { kind: 'contact'; id: string }
  | { kind: 'invite-name' }
  | { kind: 'limit' }
  | { kind: 'pairing'; id: string }
  | { kind: 'join'; invite: ParsedInvite; name: string };
const DAY_MS = 86_400_000;
type Problem = null | 'delete-blocked' | 'too-new' | 'identity-damaged';

/** The <h1> of the page as a focus target that script can reach and Tab cannot (tabindex -1). */
function stableHeading(): HTMLElement | null {
  const h = document.querySelector<HTMLElement>('main.ml-ol-page h1');
  h?.setAttribute('tabindex', '-1');
  return h;
}

/** The relay mode of the service is not exposed to the screens yet (gap G7): the committed default, `ws` (ADR 0008). */
const RELAY_MODE = 'ws' as const;

export function OnlineScreens({ route }: { route: OnlineRoute }): React.JSX.Element {
  if (route === 'notice') return <PrivacyNoticePage />;
  return <OnlineApp route={route} />;
}

function OnlineApp({ route }: { route: OnlineRoute }): React.JSX.Element {
  const { t, language } = useOnlineT();
  const act = useSyncExternalStore(onActivation, activation);
  const failure = useActivationFailure();
  const sess = useSyncExternalStore(onSession, session);
  const [meta, setMeta] = useState<Meta | undefined>(undefined); // undefined: not read yet
  const [problem, setProblem] = useState<Problem>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [deleted, setDeleted] = useState(false);
  const [announce, setAnnounce] = useState('');
  const [state, setState] = useState<OnlineState | null>(null);
  const [contacts, setContacts] = useState<ContactRecord[] | null>(null);
  const [risk, setRisk] = useState(false);
  /** How many finished games the device holds (the row "Finished games"); read from the device, with or without consent and an activation. */
  const [finished, setFinished] = useState(0);
  const [swept, setSwept] = useState(0);
  /** The position that "Challenge a contact" of the dialog "Continue this game?" handed over: the lobby shows the banner and starts a continued challenge from it. */
  const continuing = useSyncExternalStore(onContinue, peekContinue);
  /** The games that stopped when the page closed or reloaded; only a tab that has the games instance lists them (state 8.19). */
  const [stopped, setStopped] = useState<{ contactId: string; gameId: string }[]>([]);
  const [endAsk, setEndAsk] = useState<{ gameId: string; name: string } | null>(null);
  const bannerId = useId();
  // the position of a continued challenge is the purpose of this visit to the lobby: whoever leaves the online screens drops it
  // (a development build mounts, unmounts and mounts a component again at once: the drop waits one task, and a component that is back by then keeps the position)
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setTimeout(() => {
        if (!mounted.current) clearContinue();
      }, 0);
    };
  }, []);
  /** The sentence of the notice of an incoming challenge: the page's one polite region says it too, because the shell holds none beside it (criterion 67). */
  const noticeSentence = useNoticeAnnouncement();
  useEffect(() => {
    if (noticeSentence !== '') setAnnounce(noticeSentence);
  }, [noticeSentence]);
  const [view, setView] = useState<FlowView>(null);
  const [skipped, setSkipped] = useState(0);
  const [pairings, setPairings] = useState<PairingView[]>([]);
  const [contactsTick, setContactsTick] = useState(0);
  const [deleting, setDeleting] = useState<{ id: string; games: number; running: boolean } | null>(null);
  const [oldName, setOldName] = useState<string | null>(null);
  /** The contact that the player tapped "Challenge" for (state 7.1); memory only, no address names it. */
  const [challengeTo, setChallengeTo] = useState<string | null>(null);
  // Where the focus returns when a screen of the player's own challenge closes (7.1, the wait, the ends): the button "Challenge [name]" of the contact, found when the screen closes (the button leaves the lobby
  // while the contact is in a game and comes back as a new element); not the return target of the sheet chain, which an earlier sheet of this page life leaves behind (UI spec, "Accessibility", rule 1;
  // criteria 60 and 65).
  const challengeFor = useRef<string | null>(null);
  const challengeBack = useMemo<React.RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        const id = challengeFor.current;
        return (id !== null ? [...document.querySelectorAll<HTMLElement>('button[data-challenge-for]')].find((b) => b.dataset.challengeFor === id) : undefined) ?? stableHeading();
      },
      set current(_v) {
        // read only
      },
    }),
    [],
  );
  // A dialog that nobody asked for (7.19) has no opener of its own: it returns to the heading of the page.
  const headingBack = useMemo<React.RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        return stableHeading();
      },
      set current(_v) {
        // read only
      },
    }),
    [],
  );
  const openChallenge = (id: string): void => {
    challengeFor.current = id;
    setChallengeTo(id);
  };
  // The invite that the name step has asked the runner for and that has not come back yet: the runner resolves `createInvite` only after the first write of the offer, which can wait for the server.
  const creating = useRef<{ name: string; known: Set<string> } | null>(null);
  const [createPending, setCreatePending] = useState(false);
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);

  // Focus after a sheet: the control that opened the first sheet of a chain is kept for every sheet that follows (a sheet that replaces another one would otherwise take the vanished button of the
  // first as its opener); without such a control, or when it is gone, the focus goes to the <h1> of the page (UI spec, "Accessibility", rule 1; WCAG 2.4.3).
  const focusBack = useRef<HTMLElement | null>(null);
  const sheetOpen = useRef(false);
  const [focusTick, setFocusTick] = useState(0);
  const openSheet = useCallback((next: Sheet): void => {
    if (next !== null && !sheetOpen.current) {
      const a = document.activeElement;
      focusBack.current = a instanceof HTMLElement && a !== document.body && a.isConnected ? a : stableHeading();
    }
    sheetOpen.current = next !== null;
    setSheet(next);
  }, []);
  // A flow that replaces the page (turn on, delete all) may remove the control that has the focus: then the focus goes to the <h1>; a control that is still there keeps it.
  const settleFocus = (): void => setFocusTick((n) => n + 1);
  useEffect(() => {
    if (focusTick === 0) return;
    const a = document.activeElement;
    if (a && a !== document.body && a.isConnected) return;
    stableHeading()?.focus();
  }, [focusTick]);

  const status: ConsentStatus | null = meta === undefined ? null : consentStatusOf(meta);

  const load = useCallback(async (): Promise<Meta> => {
    try {
      const m = await probeConsent();
      if (live.current) {
        setMeta(m);
        setProblem((p) => (p === 'too-new' ? null : p));
      }
      return m;
    } catch (e) {
      if (live.current && e instanceof StoreUnavailableError && e.reason === 'too-new') setProblem('too-new');
      if (live.current) setMeta(null);
      return null;
    }
  }, []);

  // The device is read once when a screen opens (and again after every write): this opens an existing database and sends nothing.
  useEffect(() => {
    void load();
  }, [load]);
  // Another tab that changes the consent or deletes the data tells this one (the store's channel).
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return undefined;
    const ch = new BroadcastChannel('marble-lantern-online-store');
    ch.onmessage = () => void load();
    return () => ch.close();
  }, [load]);
  useEffect(() => {
    if (!sess) {
      setState(null);
      return undefined;
    }
    setState(sess.online.state());
    return sess.online.subscribe(setState);
  }, [sess]);
  useEffect(() => {
    let alive = true;
    const read = async (): Promise<void> => {
      if (sess) setContacts(await sess.store.contacts());
      else if (status === 'current' || status === 'change') setContacts((await readContacts()) ?? []);
      else setContacts(null);
    };
    void read().catch(() => alive && setContacts([]));
    const off = sess?.store.onChange((w) => void (w === 'contacts' && read()));
    return () => {
      alive = false;
      off?.();
    };
  }, [sess, status, contactsTick]);
  const countFinished = useCallback(async (): Promise<void> => {
    const list = await readSavedGames().catch(() => null);
    if (live.current) setFinished((list ?? []).filter((g) => g.status === 'over').length);
  }, []);
  useEffect(() => {
    void countFinished();
    void startSweep().then(() => countFinished()); // the sweep of this page load may have deleted games
  }, [countFinished, route, meta]);
  // the notice of state 12.5 shows once per page load, the first time the list opens
  useEffect(() => {
    if (route !== 'games') return undefined;
    let open = true;
    void sweepNoticeOnce().then((n) => open && live.current && n > 0 && setSwept(n));
    return () => {
      open = false;
      setSwept(0); // the notice belongs to this visit of the list: a later visit in the same page load shows none
    };
  }, [route]);
  useEffect(() => {
    void storageRisk().then((r) => live.current && setRisk(r === 'ios-safari-tab'));
  }, []);
  // The identity of an activated tab: a damaged one is shown with its way out (state 10.7).
  useEffect(() => {
    if (!sess) return;
    void sess.store.health().then((h) => {
      if (!live.current) return;
      if (h.state === 'identity-damaged') setProblem('identity-damaged');
      setSkipped(h.skippedContacts);
    });
  }, [sess, contactsTick]);
  useEffect(() => {
    if (!sess) setSkipped(0);
  }, [sess]);
  // The pairings of the runner: the lobby lists them, and the screen of one watches it while it is visible (the runner reads its mailbox only then).
  useEffect(() => {
    if (!sess) {
      setPairings([]);
      return undefined;
    }
    setPairings(sess.pairing.list());
    return sess.pairing.subscribe(setPairings);
  }, [sess]);
  // The game that the player just ended from its card (state 8.20): when the card is gone, the focus goes to the first button of the next card, or to the heading of the page (SC 2.4.3; criterion 60).
  const endedCard = useRef<string | null>(null);
  useEffect(() => {
    const id = endedCard.current;
    if (id === null || stopped.some((g) => g.gameId === id)) return;
    endedCard.current = null;
    (document.querySelector<HTMLElement>('.ml-ol-suspended button') ?? stableHeading())?.focus();
  }, [stopped]);
  // a game that was stopped and is ended now is a finished game: the row "Finished games" counts it
  useEffect(() => {
    void countFinished();
  }, [stopped.length, countFinished]);
  useEffect(() => {
    const games = sess?.games;
    if (!games) {
      setStopped([]);
      return undefined;
    }
    setStopped(games.view().suspended);
    return games.subscribe((v) => setStopped(v.suspended));
  }, [sess]);
  const pairingId = view?.kind === 'pairing' ? view.id : null;
  useEffect(() => {
    if (!sess || pairingId === null) return undefined;
    return sess.pairing.watch(pairingId);
  }, [sess, pairingId]);
  // A page of the route replaces the screen of a contact or pairing; a tab that went offline loses the screens that need the runner.
  useEffect(() => setView(null), [route]);
  useEffect(() => setView((v) => (!sess && v && v.kind !== 'contact' ? null : v)), [sess]);
  // "Show" of the notice of an incoming challenge: leave the contact page or the invite for the lobby, where the dialog stands (state 7.10)
  useEffect(() => onLobbyRequest(() => setView(null)), []);
  // The game screen asks the online screens for a contact page ("Contact page" of state 8.17) or for the challenge of a contact ("New challenge" of the result card): the request waits in memory until a page of
  // the online mode shows (no address names a contact: criterion 78).
  useEffect(() => {
    const take = (): void => {
      const r = takeContactRequest();
      if (!r) return;
      if (r.then === 'page') setView({ kind: 'contact', id: r.contactId });
      else openChallenge(r.contactId);
    };
    take();
    return onContactRequest(take);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one subscription for the life of the page
  }, []);
  // The new screen takes the focus on its heading (the control that opened the old one is gone).
  const viewKey = view === null ? '' : `${view.kind}:${'id' in view ? view.id : ''}`;
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    stableHeading()?.focus();
  }, [viewKey]);
  // The runner lists the new entry before it writes the offer: that is the screen "Preparing", and the late result of `createInvite` is then ignored.
  useEffect(() => {
    const c = creating.current;
    if (!c || view?.kind !== 'invite-name') return;
    const adopted = pairings.find((p) => p.side === 'inviter' && p.name === c.name && !c.known.has(p.id));
    if (!adopted) return;
    creating.current = null;
    setCreatePending(false);
    setView({ kind: 'pairing', id: adopted.id });
  }, [pairings, view]);
  // Whoever leaves the name step (Back, another page, a tab that went offline) abandons the wait: a result that comes later must not pull the player into a screen.
  useEffect(() => {
    if (view?.kind === 'invite-name') return;
    creating.current = null;
    setCreatePending(false);
  }, [view]);
  const shown = view?.kind === 'pairing' ? pairings.find((p) => p.id === view.id) : undefined;
  // The contact that a pairing would replace: the stored comparison names the fingerprint of the other device.
  useEffect(() => {
    setOldName(null);
    if (!sess || !shown?.needsReplaceDecision) return undefined;
    let alive = true;
    void (async () => {
      const p = await sess.store.pairing(shown.id);
      const rec = p?.record;
      if (!rec || rec.kind !== 'comparing') return;
      const id = b64url(rec.comparison.fpPeer);
      const c = (await sess.store.contacts()).find((k) => k.id === id);
      if (alive && c) setOldName(c.name);
    })().catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [sess, shown?.id, shown?.needsReplaceDecision]);

  /** S1: the player opens an online feature or turns the switch on: the iOS warning first (once), then layer 1, or W-CHANGE after a material change. */
  const openConsent = useCallback((s: ConsentStatus | null) => {
    if (s === 'change') return openSheet('change');
    if (iosWarningDue()) {
      markIosWarningShown();
      return openSheet('ios');
    }
    openSheet('layer1');
  }, [openSheet]);
  // The Online tab asks at once, without consent (criterion 2). "Online privacy" never asks by itself.
  const asked = useRef(false);
  useEffect(() => {
    if (route !== 'lobby' || status === null || asked.current) return;
    asked.current = true;
    if (status !== 'current') openConsent(status);
  }, [route, status, openConsent]);

  // The lobby holds `need('lobby')` while it is visible (UI spec, state 4.2): with "only in the lobby" the transport takes no presence need itself, so without this the tab never connects.
  const lobbyShown = status !== null && status !== 'none' && status !== 'off' && route !== 'privacy';
  useEffect(() => {
    if (!lobbyShown || !sess) return undefined;
    let release: () => void;
    try {
      release = sess.online.need('lobby');
    } catch {
      return undefined; // the instance is shut down or the consent is gone: there is nothing to hold
    }
    return release;
  }, [lobbyShown, sess]);

  const lobbyOnly = meta?.settings?.lobbyOnly ?? false;
  const connection = state?.connection ?? null;

  // ---- the click handlers: the only places that write or connect
  const onGoOnline = (): void => {
    void goOnline().then(async (r) => {
      if (r.kind === 'consent-required') openConsent(consentStatusOf(await load()));
      else await load();
    });
  };
  const onTurnOn = async (): Promise<void> => {
    openSheet(null);
    try {
      await recordConsent(language);
    } catch (e) {
      if (e instanceof StoreUnavailableError) setProblem('too-new');
      return;
    }
    await goOnline(); // the tap on "Turn on online mode" is the activation click of this page load (ADR 0007, row S1)
    await load();
    settleFocus();
  };
  const onKeep = async (): Promise<void> => {
    openSheet(null);
    await recordConsent(language); // W-CHANGE: the new record replaces the old one; the tap is no activation click
    await load();
    settleFocus();
  };
  const switchOff = async (): Promise<void> => {
    openSheet(null);
    const s = session();
    try {
      await s?.games?.leave();
    } catch {
      // a game that cannot leave is gone with its connection
    }
    goOffline(); // every connection of this tab closes before W-OFF shows
    await optOut();
    await load();
    openSheet('withdraw');
  };
  const deleteAll = async (): Promise<void> => {
    openSheet(null);
    goOffline();
    if ((await deleteAllOnlineData()) === 'blocked') {
      setProblem('delete-blocked');
      return;
    }
    setProblem((p) => (p === 'delete-blocked' ? null : p));
    setDeleted(true);
    await load();
    settleFocus();
  };
  const reset = async (): Promise<void> => {
    openSheet(null);
    await session()?.pairing.resetIdentity();
    setProblem((p) => (p === 'identity-damaged' ? null : p));
    setContactsTick((n) => n + 1); // the contacts are gone: the lobby and the links of "Online privacy" read the store again
    setView(null);
    await load();
  };
  const onSwitch = (on: boolean): void => {
    if (on) return openConsent(status);
    void switchOff();
  };
  const onSetting = (patch: { hideIp?: boolean; lobbyOnly?: boolean }): void => {
    void writeSettings(patch, session()).then(load);
  };
  // ---- the contacts: every write starts in a click handler (UI spec, "Code splitting", rule 6); afterwards the page reads what the store holds
  const afterWrite = async (): Promise<void> => {
    setContactsTick((n) => n + 1);
    await load();
  };
  const writeContact = async (fn: Parameters<typeof withStore>[1]): Promise<void> => {
    try {
      await withStore(session(), fn);
    } catch {
      // a refused write (consent gone, a closed store): the page shows what is stored
    }
    await afterWrite();
  };
  const askDelete = async (id: string): Promise<void> => {
    const saved = (await readSavedGames().catch(() => null)) ?? [];
    const game = session()?.games?.view().game ?? null;
    const running = game !== null && game.phase !== 'over' && (game.contactId === id || (game.links?.some((l) => l.contactId === id) ?? false));
    setDeleting({ id, games: saved.filter((g) => g.contactIds.includes(id)).length, running });
    openSheet('delete-contact');
  };
  const confirmDelete = async (games: 'keep' | 'delete'): Promise<void> => {
    const d = deleting;
    openSheet(null);
    if (!d) return;
    if (d.running) {
      try {
        await session()?.games?.leave(); // a game that runs with this contact ends first; the other player sees that the player left
      } catch {
        // a game that cannot leave is gone with its connection
      }
    }
    setDeleting(null);
    await writeContact((store) => store.deleteContact(d.id, { games }));
    setView(null);
  };
  const toPairing = (r: PairingView | 'contact-limit'): void => {
    if (r === 'contact-limit') return setView({ kind: 'limit' });
    if (sess) setPairings(sess.pairing.list());
    setView({ kind: 'pairing', id: r.id });
  };
  const createInvite = (s: NonNullable<typeof sess>, name: string): void => {
    if (creating.current) return; // a second tap or Enter while the first invite is on its way
    const attempt = { name, known: new Set(s.pairing.list().map((p) => p.id)) };
    creating.current = attempt;
    setCreatePending(true);
    s.pairing.createInvite(name).then(
      (r) => {
        if (creating.current !== attempt || !live.current) return;
        creating.current = null;
        setCreatePending(false);
        toPairing(r);
      },
      () => {
        // the consent is gone (or the runner refused): the name step is free again, and the page reads the consent from the device
        if (creating.current !== attempt || !live.current) return;
        creating.current = null;
        setCreatePending(false);
        void load();
      },
    );
  };
  // "Go offline" ends a game that is loaded and not over: the other side sees that the player left, so the app asks first (state 8.20; the game spec, "Interplay with the offline default", rule 1)
  const loadedGame = session()?.games?.view().game ?? null;
  const askGoOffline = (): void => {
    const g = session()?.games?.view().game ?? null;
    if (g && g.phase !== 'over') openSheet('go-offline');
    else goOffline();
  };
  const standalone = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  const strip = (compact = false, announceIt = true): React.JSX.Element => (
    <ConnectionStrip
      activation={act}
      connection={connection}
      lobbyOnly={lobbyOnly}
      failure={failure}
      compact={compact}
      {...(announceIt ? { onAnnounce: setAnnounce } : {})}
      onGoOnline={onGoOnline}
      onGoOffline={askGoOffline}
      onReconnect={() => sess?.online.retryNow()}
      onPlayHere={() => void sess?.online.takeOver()}
      onConnectThisTab={() => void sess?.online.takeOver()}
    />
  );

  const notice = problem ? <ErrorNotice kind={problem} {...(problem === 'identity-damaged' ? { onReset: () => openSheet('reset') } : {})} {...(problem === 'too-new' ? { onReload: () => window.location.reload() } : {})} /> : undefined;
  const presenceMode = act.kind !== 'online' ? (act.kind === 'activating' ? 'not-connected' : 'offline') : connection?.kind === 'online' || connection?.kind === 'follower' ? 'live' : 'not-connected';

  const contactOf = view?.kind === 'contact' ? contacts?.find((c) => c.id === view.id) : undefined;
  const newest = (name: string) => (contacts ?? []).filter((c) => c.name === name).sort((a, b) => b.createdAt - a.createdAt)[0];
  const mode: PresenceMode = presenceMode;
  const flowStatus = status === 'current' || status === 'change';

  let page: React.JSX.Element;
  let lobbyPage = false;
  if (status === null) {
    page = <main className="ml-ol-page" aria-busy="true" />;
  } else if (flowStatus && contactOf) {
    page = (
      <ContactPage
        contact={{ id: contactOf.id, name: contactOf.name, createdAt: contactOf.createdAt, hidePresence: contactOf.hidePresence, ipChoice: contactOf.ipChoice }}
        presenceKind={presenceKindOf(contactOf, mode, state?.contacts ?? {})}
        globalHideIp={meta?.settings?.hideIp ?? false}
        {...(route === 'privacy' ? { backLabel: t('online.privacy.title') } : {})}
        notice={notice}
        onBack={() => setView(null)}
        onRename={(name) => void writeContact((store) => store.renameContact(contactOf.id, name))}
        onSetIpHidden={(hidden) => void writeContact((store) => store.setContactSettings(contactOf.id, { ipChoice: hidden ? 'hidden' : 'direct' }))}
        onSetHidePresence={(hide) => void writeContact((store) => store.setContactSettings(contactOf.id, { hidePresence: hide }))}
        onDelete={() => void askDelete(contactOf.id)}
      />
    );
  } else if (flowStatus && sess && view?.kind === 'invite-name') {
    page = (
      <InviteName
        strip={strip(true)}
        notice={notice}
        pending={createPending}
        onBack={() => setView(null)}
        onCreate={(name) => createInvite(sess, name)}
      />
    );
  } else if (flowStatus && view?.kind === 'limit') {
    page = (
      <main className="ml-ol-page">
        <h1 className="ml-ol-page__title">{t('online.invite.title')}</h1>
        <div className="ml-ol-cols ml-ol-cols--narrow">
          <div className="ml-ol-col">
            <ErrorNotice kind="contact-limit" count={MAX_ACTIVE_PAIRINGS_AND_CONTACTS} />
            <div className="ml-ol-stack">
              <button type="button" className="ml-btn" onClick={() => setView(null)}>
                <span>{t('online.pair.back')}</span>
              </button>
            </div>
          </div>
        </div>
      </main>
    );
  } else if (flowStatus && sess && view?.kind === 'join') {
    page = (
      <JoinPageView
        stage="name"
        name={view.name}
        onName={() => undefined}
        strip={null}
        originCheck={false}
        onBack={() => setView(null)}
        onOpenGame={() => setView(null)}
        onContinue={(name) => void sess.pairing.answerInvite(view.invite, name).then(toPairing)}
      />
    );
  } else if (flowStatus && sess && shown) {
    page = (
      <sess.screens.PairingScreen
        view={shown}
        strip={strip(true)}
        disconnected={connection !== null && connection.kind !== 'online' && connection.kind !== 'follower'}
        host={window.location.host}
        standalone={standalone}
        oldName={oldName}
        presenceKind={(() => {
          const c = newest(shown.name);
          return c ? presenceKindOf(c, mode, state?.contacts ?? {}) : 'unknown';
        })()}
        onBack={() => setView(null)}
        onCancel={() => void sess.pairing.cancel(shown.id).then(() => setView(null))}
        onEnter={(typed) => sess.pairing.enterCode(shown.id, typed)}
        onDecideReplace={(replace) => void sess.pairing.decideReplace(shown.id, replace)}
        onNewInvite={() => setView({ kind: 'invite-name' })}
        onAnnounce={setAnnounce}
        onOpenGame={() => setView(null)}
      />
    );
  } else if (route === 'privacy') {
    const mode = status === 'none' ? 'nothing' : status === 'off' ? 'off' : status === 'change' ? 'paused' : 'on';
    page = (
      <OnlinePrivacyPage
        mode={mode}
        settings={meta?.settings ? { hideIp: meta.settings.hideIp, lobbyOnly: meta.settings.lobbyOnly } : null}
        strip={strip()}
        iosRisk={risk}
        relayMode={RELAY_MODE}
        deleted={deleted && mode === 'nothing'}
        finished={finished}
        canReset={sess !== null}
        notice={notice}
        onSwitch={onSwitch}
        onSetting={onSetting}
        onReview={() => openSheet('change')}
        onDeleteAll={() => openSheet('delete')}
        onReset={() => openSheet('reset')}
        contacts={(contacts ?? []).map((c) => ({ id: c.id, name: c.name }))}
        onOpenContact={(id) => setView({ kind: 'contact', id })}
      />
    );
  } else if (route === 'games') {
    page = <SavedGamesScreen strip={strip(true)} notice={notice} swept={swept} onAnnounce={setAnnounce} onWritten={() => void countFinished()} />;
  } else if (status === 'none' || status === 'off') {
    page = <OnlineOffPage onTurnOn={() => openConsent(status)} notice={notice} />;
  } else {
    page = (
      <Lobby
        strip={strip()}
        contacts={contacts?.map((c) => ({ id: c.id, name: c.name, hidePresence: c.hidePresence })) ?? null}
        presenceMode={presenceMode}
        presence={state?.contacts ?? {}}
        follower={connection?.kind === 'follower'}
        finished={{ count: finished }}
        {...(continuing
          ? {
              banner: (
                <section className="ml-ol-msg ml-ol-banner" aria-labelledby={bannerId}>
                  <Ico name="branch" />
                  <div className="ml-ol-msg__body">
                    <h2 className="ml-ol-ip__title" id={bannerId}>
                      {t('online.continue.banner.title', { k: continuing.moves.length })}
                    </h2>
                    <p>{t('online.continue.banner.text')}</p>
                    <div>
                      <button
                        type="button"
                        className="ml-btn"
                        onClick={() => {
                          clearContinue();
                          window.history.back(); // to the address that the dialog stood on
                        }}
                      >
                        <span>{t('online.common.cancel')}</span>
                      </button>
                    </div>
                  </div>
                </section>
              ),
            }
          : {})}
        {...(sess?.games && stopped.length > 0
          ? {
              suspended: (
                <>
                  {stopped.map((g) => {
                    const name = contacts?.find((c) => c.id === g.contactId)?.name ?? '';
                    return (
                      <sess.screens.SuspendedCard
                        key={g.gameId}
                        name={name}
                        onResume={() => void sess.games?.resume(g.gameId).catch(() => undefined)}
                        onEnd={() => {
                          setEndAsk({ gameId: g.gameId, name });
                          openSheet('end-stopped');
                        }}
                      />
                    );
                  })}
                </>
              ),
            }
          : {})}
        notice={
          <>
            {notice}
            {skipped > 0 && <ErrorNotice kind="skipped-contacts" count={skipped} />}
          </>
        }
        onOpenContact={(id) => setView({ kind: 'contact', id })}
        adding={pairings.flatMap((p): AddingRow[] =>
          p.phase === 'preparing' || p.phase === 'invite-open'
            ? [{ id: p.id, name: p.name, kind: 'invite' as const, until: p.deadline - DAY_MS }] // the invite lives 24 hours; the pairing deadline follows a day after it
            : p.phase === 'answered' || p.phase === 'comparing' || p.phase === 'waiting'
              ? [{ id: p.id, name: p.name, kind: 'compare' as const, until: p.deadline }]
              : [],
        )}
        onOpenPairing={(id) => setView({ kind: 'pairing', id })}
        invite={sess ? { onInvite: () => setView({ kind: 'invite-name' }), onPaste: () => openSheet('paste') } : null}
        lobbyOnly={status === 'current' ? { checked: lobbyOnly, onChange: (v) => onSetting({ lobbyOnly: v }) } : null}
        {...(risk ? { sideTop: <IosHintLine /> } : {})}
        challengeAction={
          sess?.games
            ? (id) => (
                <button type="button" className="ml-btn ml-btn--primary" data-challenge-for={id} aria-label={t('online.challenge.title', { name: contacts?.find((c) => c.id === id)?.name ?? '' })} onClick={() => openChallenge(id)}>
                  <Ico name="play" />
                  <span>{t('online.lobby.challenge')}</span>
                </button>
              )
            : null
        }
      />
    );
    lobbyPage = true;
  }

  // The lobby tells the shell that it shows: the dialog of an incoming challenge stands here, the notice of the shell everywhere else (state 7.10)
  const incomingHere = lobbyPage && sheet === null;
  useEffect(() => {
    setLobbyShowing(incomingHere);
    return () => setLobbyShowing(false);
  }, [incomingHere]);
  const ipChoiceOf = (c: ContactRecord): 'direct' | 'hidden' | null => c.ipChoice;
  return (
    <>
      <SheetReturnFocus.Provider value={focusBack}>
        {page}
        <Announcer message={announce} />
        {sheet === 'ios' && <IosStorageWarning onContinue={() => openSheet('layer1')} onClose={() => openSheet(null)} />}
        {sheet === 'layer1' && <ConsentSheet onTurnOn={() => void onTurnOn()} onNotNow={() => openSheet(null)} />}
        {sheet === 'change' && <ConsentChangeSheet onKeep={() => void onKeep()} onTurnOff={() => void switchOff()} />}
        {sheet === 'withdraw' && <WithdrawSheet onKeep={() => openSheet(null)} onDelete={() => openSheet('delete')} />}
        {sheet === 'delete' && (
          <ConfirmDialog
            title={t('online.privacy.delete_all.title')}
            text={t('online.privacy.delete_all.text')}
            confirm={t('online.privacy.delete_all.confirm')}
            cancel={t('online.common.cancel')}
            onConfirm={() => void deleteAll()}
            onCancel={() => openSheet(null)}
          />
        )}
        {sheet === 'paste' && sess && (
          <sess.screens.PasteInvite
            onOpen={(invite) => {
              openSheet(null);
              setView({ kind: 'join', invite, name: '' });
            }}
            onCancel={() => openSheet(null)}
          />
        )}
        {sheet === 'delete-contact' && deleting && (
          <DeleteContactDialog
            name={contacts?.find((c) => c.id === deleting.id)?.name ?? ''}
            games={deleting.games}
            runningGame={deleting.running}
            onKeep={() => void confirmDelete('keep')}
            onDeleteGames={() => void confirmDelete('delete')}
            onDelete={() => void confirmDelete('keep')}
            onCancel={() => openSheet(null)}
          />
        )}
        {sheet === 'go-offline' && loadedGame && (
          <ConfirmDialog
            title={t('online.game.confirm_end.title', { name: contacts?.find((c) => c.id === loadedGame.contactId)?.name ?? '' })}
            text={t(loadedGame.phase === 'challenging' || loadedGame.phase === 'starting' ? 'online.game.confirm_cancel.text' : 'online.game.confirm_end.text', { name: contacts?.find((c) => c.id === loadedGame.contactId)?.name ?? '' })}
            confirm={t('online.game.end')}
            cancel={t('online.common.cancel')}
            onConfirm={() => {
              openSheet(null);
              void (async () => {
                try {
                  await session()?.games?.leave(); // the other player sees that this one left
                } catch {
                  // a game that cannot leave is gone with its connection
                }
                goOffline();
              })();
            }}
            onCancel={() => openSheet(null)}
          />
        )}
        {sheet === 'end-stopped' && endAsk && (
          <ConfirmDialog
            title={t('online.game.confirm_end.title', { name: endAsk.name })}
            text={t('online.game.confirm_end.text', { name: endAsk.name })}
            confirm={t('online.game.end')}
            cancel={t('online.common.cancel')}
            onConfirm={() => {
              const ask = endAsk;
              openSheet(null);
              setEndAsk(null);
              endedCard.current = ask.gameId; // the card leaves the lobby when the game has ended, and with it the button that holds the focus
              void sess?.games?.leave(ask.gameId).catch(() => {
                if (endedCard.current === ask.gameId) endedCard.current = null; // the card stays: the focus stays where the dialog returned it
              }); // the other player sees that this one left
            }}
            onCancel={() => {
              openSheet(null);
              setEndAsk(null);
            }}
          />
        )}
        {sheet === 'reset' && (
          <ConfirmDialog
            title={t('online.privacy.reset.title')}
            text={t('online.privacy.reset.text')}
            confirm={t('online.privacy.reset.confirm')}
            cancel={t('online.common.cancel')}
            onConfirm={() => void reset()}
            onCancel={() => openSheet(null)}
          />
        )}
      </SheetReturnFocus.Provider>
      {sess?.games && (
        <sess.screens.ChallengeHost
          games={sess.games}
          store={sess.store}
          contacts={(contacts ?? []).map((c) => ({ id: c.id, name: c.name, ipChoice: ipChoiceOf(c) }))}
          globalHideIp={meta?.settings?.hideIp ?? false}
          challengeTo={challengeTo}
          onChallengeClosed={() => setChallengeTo(null)}
          onSent={() => clearContinue()}
          {...(continuing ? { start: continuing.moves, startPlayers: continuing.variant.players, ...(continuing.seats ? { initialSeats: continuing.seats } : {}), initialVariant: { jump: continuing.variant.jump, rows: rowsOf(continuing.variant), camps: campsOf(continuing.variant) } } : {})}
          onChallengeFor={openChallenge}
          returnFocus={challengeBack}
          returnFocusUnasked={headingBack}
          strip={strip(true, false)}
          showIncoming={incomingHere}
          onAnnounce={setAnnounce}
          onChangeIp={(id, mode) => {
            setChallengeTo(null);
            if (mode === 'global') window.location.hash = hrefOf('privacy');
            else setView({ kind: 'contact', id });
          }}
        />
      )}
    </>
  );
}