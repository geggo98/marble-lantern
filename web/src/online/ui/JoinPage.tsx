/**
 * The join page: what a person sees who opened an invite link (UI spec states 5.7 to 5.11, 6.2, 6.3 and 6.11 to 6.13; criterion 22).
 *
 * Origin: the contacts spec, "Join page" (the page starts offline like every page; "Continue" opens layer 1, whose tap also goes online; with consent "Go online" opens the invite; the invite stays in
 * memory only); ADR 0006, "The invite page" and "Errors"; owner decision D8 (every page load starts offline; only a click connects); ADR 0007 row S1; the gallery (`join_page()`).
 * Rationale: the page is a container like the Online tab, with one job: answer the invite it shows. Every connection starts in a click handler of this file (`Continue` after the consent, `Go online`),
 * and the name is asked before either, so that the tap that connects can answer at once.
 * Every state carries the footer link to the privacy notice and imprint (ADR 0007, row R2: layer 3 reachable from the footer): the link of a consent sheet is there only while the sheet is open, and a visitor with consent gets none unless the consent text changed.
 * Limits: the page has no header and no navigation (it is not the app); its footer holds that one link. "Open the game" and the ways back go to the app's address. A fragment that is no invite, or none, shows state 5.10 (the spec
 * draws no other state for a page without an invite).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { JoinState } from '../../join-main';
import { activation, onActivation } from '../gate.ts';
import { optOut, probeConsent } from '../contacts/store.ts';
import type { PairingView } from '../contacts/pairing-runner.ts';
import type { OnlineState } from '../gate.ts';
import { useOnlineT } from '../i18n/index';
import { FooterPrivacyLink } from '../../online-shell/FooterPrivacyLink';
import { Announcer } from './Announcer';
import { consentStatusOf } from './consent-status';
import type { ConsentStatus } from './consent-status';
import { ConnectionStrip } from './ConnectionStrip';
import { ConsentChangeSheet } from './ConsentChangeSheet';
import { ConsentSheet } from './ConsentSheet';
import { recordConsent } from './consent-flow';
import { ErrorNotice } from './ErrorNotice';
import { IosStorageWarning } from './IosStorageWarning';
import { iosWarningDue, markIosWarningShown } from './ios';
import { JoinPageView } from './JoinPageView';
import { SheetReturnFocus } from './OnlineDialog';
import { goOffline, goOnline, onSession, session } from './load-network';
import { useActivationFailure } from './use-activation-failure';
import { MAX_ACTIVE_PAIRINGS_AND_CONTACTS } from '../contract.ts';
import type { PresenceKind } from './PresenceTag';
import './online.css';

type Sheet = null | 'ios' | 'layer1' | 'change';

/** The app's own address: the page lives at `<base>join/`. */
const appAddress = (hash = ''): string => `${import.meta.env.BASE_URL}${hash}`;
/** Layer 3, for every link of this page: in a new tab, because this page does not route the hash and must not leave. */
const noticeHref = appAddress('#/privacy-notice');

export function JoinPage({ state }: { state: JoinState }): React.JSX.Element {
  const { language } = useOnlineT();
  const act = useSyncExternalStore(onActivation, activation);
  const failure = useActivationFailure();
  const sess = useSyncExternalStore(onSession, session);
  const [status, setStatus] = useState<ConsentStatus | null>(null);
  const [name, setName] = useState('');
  const [sheet, setSheet] = useState<Sheet>(null);
  const [announce, setAnnounce] = useState('');
  const [pairingId, setPairingId] = useState<string | null>(null);
  const [pairings, setPairings] = useState<PairingView[]>([]);
  const [limit, setLimit] = useState(false);
  const [online, setOnline] = useState<OnlineState | null>(null);
  const [newContactId, setNewContactId] = useState<string | null>(null);
  const invite = state.kind === 'invite' ? state.invite : null;
  const answering = useRef(false);
  // where the focus goes when the sheet closes, also after the storage warning gave way to layer 1: "Continue", which Safari's tap does not focus; without it, the control that has the focus
  const focusBack = useRef<HTMLElement | null>(null);

  const load = useCallback(async (): Promise<ConsentStatus> => {
    try {
      const s = consentStatusOf(await probeConsent());
      setStatus(s);
      return s;
    } catch {
      setStatus('none');
      return 'none';
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!sess) return undefined;
    setPairings(sess.pairing.list());
    return sess.pairing.subscribe(setPairings);
  }, [sess]);
  // The connection and the presence follow the transport, as in the app: a drop during the comparison must show the strip "lost" with "Reconnect" (criterion 16, state 6.14).
  useEffect(() => {
    if (!sess) {
      setOnline(null);
      return undefined;
    }
    setOnline(sess.online.state());
    return sess.online.subscribe(setOnline);
  }, [sess]);
  useEffect(() => {
    if (!sess || pairingId === null) return undefined;
    return sess.pairing.watch(pairingId);
  }, [sess, pairingId]);

  /** Answers the invite with the tab that is online now; the one place that does. */
  const answer = async (s: NonNullable<typeof sess>, who: string): Promise<void> => {
    if (!invite || answering.current) return;
    answering.current = true;
    try {
      const r = await s.pairing.answerInvite(invite as never, who);
      if (r === 'contact-limit') setLimit(true);
      else {
        setPairings(s.pairing.list());
        setPairingId(r.id);
      }
    } finally {
      answering.current = false;
    }
  };
  /** "Go online" and the tap on "Turn on online mode": the activation click of this page load; the invite is answered as soon as the tab is online. */
  const connect = async (who: string): Promise<void> => {
    const r = await goOnline();
    if (r.kind === 'ready') await answer(r.session, who);
    else if (r.kind === 'consent-required') openConsent(await load());
  };
  const openConsent = (s: ConsentStatus | null): void => {
    focusBack.current = document.querySelector<HTMLElement>('main .ml-ol-stack .ml-btn') ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    if (s === 'change') return setSheet('change');
    if (iosWarningDue()) {
      markIosWarningShown();
      return setSheet('ios');
    }
    setSheet('layer1');
  };
  const onTurnOn = async (): Promise<void> => {
    setSheet(null);
    await recordConsent(language);
    await load();
    await connect(name.trim());
  };
  const onTurnOff = async (): Promise<void> => {
    setSheet(null);
    await optOut(); // W-CHANGE: "Turn it off" withdraws the consent; the page stays and offers the first visit again
    await load();
  };
  const onKeep = async (): Promise<void> => {
    setSheet(null);
    await recordConsent(language);
    await load();
    await connect(name.trim());
  };

  const connection = online?.connection ?? null;
  const shown = sess && pairingId !== null ? pairings.find((p) => p.id === pairingId) : undefined;
  // the presence word of the new contact: the store knows the contact once the pairing is added; the word follows the transport
  useEffect(() => {
    if (!sess || shown?.phase !== 'added') return;
    let alive = true;
    void sess.store.contacts().then((cs) => {
      const c = cs.filter((k) => k.name === shown.name).sort((a, b) => b.createdAt - a.createdAt)[0];
      if (alive) setNewContactId(c?.id ?? null);
    });
    return () => {
      alive = false;
    };
  }, [sess, shown?.phase, shown?.name]);
  const presence: PresenceKind = (newContactId !== null ? online?.contacts[newContactId] : undefined) ?? 'unknown';

  const strip = (compact: boolean): React.JSX.Element => (
    <ConnectionStrip
      activation={act}
      connection={connection}
      failure={failure}
      compact={compact}
      onAnnounce={setAnnounce}
      onGoOnline={() => {
        if (name.trim() === '') document.querySelector<HTMLInputElement>('main input')?.focus(); // the invite needs a name before anything connects
        else void connect(name.trim());
      }}
      onGoOffline={goOffline}
      onReconnect={() => sess?.online.retryNow()}
      onPlayHere={() => void sess?.online.takeOver()}
      onConnectThisTab={() => void sess?.online.takeOver()}
    />
  );
  const standalone = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  const toApp = (): void => window.location.assign(appAddress('#/online'));
  const openGame = (): void => window.location.assign(appAddress());

  let page: React.JSX.Element;
  if (invite === null) {
    page = <JoinPageView stage="invalid" name="" onName={() => undefined} onContinue={() => undefined} strip={null} originCheck={false} onOpenGame={openGame} />;
  } else if (limit) {
    page = (
      <main className="ml-ol-page">
        <div className="ml-ol-cols ml-ol-cols--narrow">
          <div className="ml-ol-col">
            <ErrorNotice kind="contact-limit" count={MAX_ACTIVE_PAIRINGS_AND_CONTACTS} />
          </div>
        </div>
      </main>
    );
  } else if (sess && shown) {
    page = (
      <sess.screens.PairingScreen
        view={shown}
        strip={strip(true)}
        disconnected={connection !== null && connection.kind !== 'online' && connection.kind !== 'follower'}
        host={window.location.host}
        standalone={standalone}
        oldName={null}
        presenceKind={presence}
        onBack={toApp}
        onCancel={() => void sess.pairing.cancel(shown.id).then(toApp)}
        onEnter={(typed) => sess.pairing.enterCode(shown.id, typed)}
        onDecideReplace={(replace) => void sess.pairing.decideReplace(shown.id, replace)}
        onNewInvite={toApp}
        onAnnounce={setAnnounce}
        onOpenGame={openGame}
      />
    );
  } else if (sess || act.kind === 'activating') {
    page = <JoinPageView stage="opening" name={name} onName={setName} onContinue={() => undefined} strip={strip(false)} originCheck={false} onOpenGame={openGame} />;
  } else {
    const consented = status === 'current';
    page = (
      <JoinPageView
        stage={consented ? 'consented' : 'name'}
        name={name}
        onName={setName}
        onContinue={(who) => {
          setName(who);
          openConsent(status);
        }}
        strip={strip(false)}
        originCheck={!standalone}
        onOpenGame={openGame}
      />
    );
  }
  return (
    <div className="ml-app">
      {status !== null || invite === null ? page : <main className="ml-ol-page" aria-busy="true" />}
      <footer className="ml-footer">
        <div className="ml-ol-links">
          <FooterPrivacyLink newTabHref={noticeHref} />
        </div>
      </footer>
      <Announcer message={announce} />
      <SheetReturnFocus.Provider value={focusBack}>
        {sheet === 'ios' && <IosStorageWarning onContinue={() => setSheet('layer1')} onClose={() => setSheet(null)} noticeHref={noticeHref} />}
        {sheet === 'layer1' && <ConsentSheet onTurnOn={() => void onTurnOn()} onNotNow={() => setSheet(null)} noticeHref={noticeHref} />}
        {sheet === 'change' && <ConsentChangeSheet onKeep={() => void onKeep()} onTurnOff={() => void onTurnOff()} noticeHref={noticeHref} />}
      </SheetReturnFocus.Provider>
    </div>
  );
}
