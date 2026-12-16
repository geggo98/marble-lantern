/**
 * The online screens of slice 1: what the routes `#/online`, `#/online/privacy` and `#/privacy-notice` show, and the flows between them: the consent (layers 1 and 2, W-CHANGE, W-IOS),
 * the activation click, the switch of the online mode, the withdrawal (W-OFF) and the delete of all online data.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, flows 1, 2, 3 and 9; ADR 0007, rows S1 to S5, S11, S13 and S14; owner decision D8 (offline at every page load; only a click connects).
 * Rationale: one container owns the data and the sheets, so that the pages stay pictures of a state; every write and every connection starts in a click handler of this file.
 * Limits: it reads the device (`probeConsent`, `readContacts`) before the first click and opens no connection by itself; finished games, contact pages and invites belong to later slices
 * (the route `games` shows the lobby until slice 5).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { OnlineRoute } from '../../online-shell/routes';
import { activation, onActivation } from '../gate.ts';
import { deleteAllOnlineData, optIn, optOut, probeConsent, readContacts, StoreUnavailableError } from '../contacts/store.ts';
import { storageRisk } from '../contacts/storage-risk.ts';
import type { ContactRecord } from '../contract.ts';
import type { OnlineState } from '../gate.ts';
import { useOnlineT } from '../i18n/index';
import { Announcer } from './Announcer';
import { ConfirmDialog } from './ConfirmDialog';
import { ConnectionStrip } from './ConnectionStrip';
import { ConsentChangeSheet } from './ConsentChangeSheet';
import { ConsentSheet } from './ConsentSheet';
import { consentStatusOf } from './consent-status';
import type { ConsentStatus } from './consent-status';
import { ErrorNotice } from './ErrorNotice';
import { SheetReturnFocus } from './OnlineDialog';
import { IosStorageWarning } from './IosStorageWarning';
import { iosWarningDue, markIosWarningShown } from './ios';
import { goOffline, goOnline, onSession, session } from './load-network';
import { Lobby } from './Lobby';
import { OnlineOffPage } from './OnlineOffPage';
import { OnlinePrivacyPage } from './OnlinePrivacyPage';
import { PrivacyNoticePage } from './PrivacyNoticePage';
import { writeSettings } from './settings-write';
import { WithdrawSheet } from './WithdrawSheet';
import './online.css';

type Meta = Awaited<ReturnType<typeof probeConsent>>;
type Sheet = null | 'ios' | 'layer1' | 'change' | 'withdraw' | 'delete' | 'reset';
type Problem = null | 'delete-blocked' | 'too-new' | 'identity-damaged';

/**
 * Stores the consent and goes on as soon as it is recorded: the request for persistent storage that `optIn()` makes afterwards can stay pending (Firefox asks the player), and the tap on
 * "Turn on online mode" must not wait for that answer (found by the browser test `criterion 4` in Firefox).
 */
async function recordConsent(language: 'en' | 'de'): Promise<void> {
  let recorded!: () => void;
  const recordedSignal = new Promise<void>((resolve) => (recorded = resolve));
  const done = optIn(language, undefined, { onRecorded: recorded });
  void done.catch(() => undefined); // a failure after the record is of no interest; a failure before it comes out of the race
  await Promise.race([recordedSignal, done]);
}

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
  const sess = useSyncExternalStore(onSession, session);
  const [meta, setMeta] = useState<Meta | undefined>(undefined); // undefined: not read yet
  const [problem, setProblem] = useState<Problem>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [deleted, setDeleted] = useState(false);
  const [announce, setAnnounce] = useState('');
  const [state, setState] = useState<OnlineState | null>(null);
  const [contacts, setContacts] = useState<ContactRecord[] | null>(null);
  const [risk, setRisk] = useState(false);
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
  }, [sess, status]);
  useEffect(() => {
    void storageRisk().then((r) => live.current && setRisk(r === 'ios-safari-tab'));
  }, []);
  // The identity of an activated tab: a damaged one is shown with its way out (state 10.7).
  useEffect(() => {
    if (!sess) return;
    void sess.store.health().then((h) => live.current && h.state === 'identity-damaged' && setProblem('identity-damaged'));
  }, [sess]);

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
    await load();
  };
  const onSwitch = (on: boolean): void => {
    if (on) return openConsent(status);
    void switchOff();
  };
  const onSetting = (patch: { hideIp?: boolean; lobbyOnly?: boolean }): void => {
    void writeSettings(patch, session()).then(load);
  };
  const strip = (compact = false): React.JSX.Element => (
    <ConnectionStrip
      activation={act}
      connection={connection}
      lobbyOnly={lobbyOnly}
      compact={compact}
      onAnnounce={setAnnounce}
      onGoOnline={onGoOnline}
      onGoOffline={goOffline}
      onReconnect={() => sess?.online.retryNow()}
      onPlayHere={() => void sess?.online.takeOver()}
      onConnectThisTab={() => void sess?.online.takeOver()}
    />
  );

  const notice = problem ? <ErrorNotice kind={problem} {...(problem === 'identity-damaged' ? { onReset: () => openSheet('reset') } : {})} {...(problem === 'too-new' ? { onReload: () => window.location.reload() } : {})} /> : undefined;
  const presenceMode = act.kind !== 'online' ? (act.kind === 'activating' ? 'not-connected' : 'offline') : connection?.kind === 'online' || connection?.kind === 'follower' ? 'live' : 'not-connected';

  let page: React.JSX.Element;
  if (status === null) {
    page = <main className="ml-ol-page" aria-busy="true" />;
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
        canReset={sess !== null}
        notice={notice}
        onSwitch={onSwitch}
        onSetting={onSetting}
        onReview={() => openSheet('change')}
        onDeleteAll={() => openSheet('delete')}
        onReset={() => openSheet('reset')}
      />
    );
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
        notice={notice}
      />
    );
  }

  return (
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
  );
}