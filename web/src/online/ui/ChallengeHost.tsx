/**
 * The container of the challenge screens (network tier): it reads the view of the online game and shows the screen that the state calls for, and every answer of the player starts here, in a click
 * handler, with the call that the spec names.
 *
 * Origin: UI spec, flow 7 and "Results of `challenge()`"; the game spec, "API for P6" and rules 5, 6 and 9; ADR 0007, rows S7, S8 and S19: "When the player sends or accepts the challenge, the app
 * stores the choice for this contact: hidden if the box is ticked, direct if not. A player who leaves the challenge screen without sending or accepting stores nothing."
 * Rationale: one container owns the pending state, the questions and the dismissed cards, so that each screen stays a picture of its state. The incoming dialog stands only while the lobby shows;
 * on every other screen the notice of the eager shell stands (state 7.10), so a challenge never covers a code comparison.
 * Limits: the screens of a loaded game (`syncing` on) belong to slice 4. An entry of `incoming` that leaves without an answer of this player reads as "ran out"; the view does not say whether the
 * window ended or the challenger withdrew.
 */
import { useEffect, useRef, useState } from 'react';
import { loadChoice } from '../../app/start-choice';
import { useOnlineT } from '../i18n/index';
import type { OnlineKey } from '../i18n/index';
import type { OnlineGames } from '../game/index.ts';
import type { GameView, OnlineGamesView, OnlineVariant, SeatChoice } from '../game/types.ts';
import { ChallengeDialog } from './ChallengeDialog';
import { ERROR_KEY } from './ChallengeDialog';
import type { ChallengeChoice, ChallengeError } from './ChallengeDialog';
import type { IpMode } from './challenge-parts';
import { ChallengeWaiting, NotStartedCard, RelayBusyDialog, StartingSteps, SuspendedConfirm } from './GameStates';
import type { NotStartedDetail } from './GameStates';
import { dismissCard, isDismissed } from './dismissed-cards';
import { IncomingChallengeDialog, RanOutDialog } from './IncomingChallenge';
import type { ThirdPlayer } from './IncomingChallenge';
import { SheetReturnFocus } from './OnlineDialog';

export interface HostContact {
  id: string;
  name: string;
  ipChoice: 'direct' | 'hidden' | null;
}
export interface ChallengeHostProps {
  games: OnlineGames;
  store: { setContactSettings(id: string, patch: { ipChoice: 'direct' | 'hidden' }): Promise<void> };
  contacts: readonly HostContact[];
  globalHideIp: boolean;
  /** The contact that the player tapped "Challenge" for, or `null`. */
  challengeTo: string | null;
  onChallengeClosed: () => void;
  /** The challenge went out (`challenge()` answered `sent`): the lobby drops the position of a continued challenge. */
  onSent?: () => void;
  /** Asks the page to open the challenge dialog of a contact (the "Challenge" button of the dialog that says a challenge ran out). */
  onChallengeFor: (contactId: string) => void;
  /** The start position of a challenge of a continued game (slice 5): empty for a new game. */
  start?: readonly number[];
  /** The number of players of that position (default 2): a continued game of three keeps its three seats. */
  startPlayers?: 2 | 3;
  /** The seats that the dialog starts on (a restart of a game of three). */
  initialSeats?: readonly SeatChoice[];
  /** The rules of a new game; default: the stored choice of the start dialog. */
  initialVariant?: OnlineVariant;
  strip: React.ReactNode;
  /** Where the focus returns when a screen of the player's own challenge closes: the tapped "Challenge" button. Without it a dialog returns to the control that had the focus when it opened. */
  returnFocus?: React.RefObject<HTMLElement | null>;
  /** The same for the dialog of a challenge that ran out, which nobody opened: the heading of the page. */
  returnFocusUnasked?: React.RefObject<HTMLElement | null>;
  /** The incoming dialog stands only while the lobby shows; elsewhere the notice of the shell stands. */
  showIncoming: boolean;
  onAnnounce: (sentence: string) => void;
  onChangeIp: (contactId: string, mode: IpMode) => void;
  clock?: () => number;
  timeZone?: string;
}

type Pending = { kind: 'challenge'; contactId: string; choice: ChallengeChoice } | { kind: 'accept'; contactId: string; hide: boolean; coContactId?: string; coHide?: boolean };

function useGames(games: OnlineGames): OnlineGamesView {
  const [view, setView] = useState(() => games.view());
  useEffect(() => {
    setView(games.view());
    return games.subscribe(setView);
  }, [games]);
  return view;
}

const ipModeOf = (c: HostContact | undefined, global: boolean): IpMode => (global ? 'global' : c?.ipChoice === 'direct' ? 'direct' : c?.ipChoice === 'hidden' ? 'hidden' : 'first');
const endOf = (g: Extract<GameView, { phase: 'over' }>): NotStartedDetail => (g.detail && ['declined', 'busy', 'unsupported', 'no-answer', 'cancelled', 'opponent-cancelled', 'start-failed', 'crossed'].includes(g.detail) ? (g.detail as NotStartedDetail) : 'cancelled');

export function ChallengeHost(props: ChallengeHostProps): React.JSX.Element | null {
  const { games, store } = props;
  const view = useGames(games);
  const name = (id: string): string => props.contacts.find((c) => c.id === id)?.name ?? '';
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [error, setError] = useState<ChallengeError | null>(null);
  const { t } = useOnlineT();
  const [aiError, setAiError] = useState<{ key: OnlineKey; name: string } | null>(null);
  const [offlineFor, setOfflineFor] = useState<{ contactId: string; coName?: string } | null>(null);
  const [, redraw] = useState(0); // the closed cards live in `dismissed-cards.ts`, which outlives this component
  const [confirm, setConfirm] = useState<Pending | null>(null);
  const [ranOut, setRanOut] = useState<string | null>(null);
  const [showing, setShowing] = useState<string | null>(null); // the incoming entry (game ID) that the dialog has shown
  const answered = useRef(new Set<string>());
  const initialVariant = props.initialVariant ?? (() => {
    const c = loadChoice();
    return { jump: c.jump, rows: c.rows, camps: c.camps } satisfies OnlineVariant;
  })();

  const g = view.game;
  const incoming = view.incoming[0];
  // the dialog of a challenge that is on its way closes when the game shows `challenging` (state 7.29: whichever comes first)
  useEffect(() => {
    if (props.challengeTo !== null && g?.phase === 'challenging') {
      setSending(false);
      sendingRef.current = false;
      props.onChallengeClosed();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the phase changes
  }, [g?.phase, props.challengeTo]);
  // Every opening and every closing of the dialog ends the attempt before it: its late result is dropped, and the dialog starts clean (spec: "An error result after the dialog closed shows nothing")
  const attempt = useRef(0);
  useEffect(() => {
    attempt.current++;
    sendingRef.current = false;
    setSending(false);
    setError(null);
  }, [props.challengeTo]);
  // an incoming challenge that the dialog showed and that left without an answer of this player: it ran out (state 7.19)
  useEffect(() => {
    if (incoming && props.showIncoming) setShowing(incoming.gameId);
    else if (!incoming && showing !== null) {
      if (!answered.current.has(showing) && !(g && g.phase !== 'over')) setRanOut(showing);
      setShowing(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on a change of the entry
  }, [incoming?.gameId, props.showIncoming]);
  const ranOutContact = useRef<string>('');
  if (incoming) ranOutContact.current = incoming.contactId;

  const startContext = view.suspended;
  const toStorageChoice = (mode: IpMode, hide: boolean): 'direct' | 'hidden' | null => (mode === 'first' ? (hide ? 'hidden' : 'direct') : null);

  const doChallenge = async (contactId: string, choice: ChallengeChoice): Promise<void> => {
    const mine = attempt.current;
    // sending stores the choice for each guest that gets the address (ADR 0007, row S7; help spec, "The host sends its address only to the two guests whom it chose")
    const guests = choice.three ? choice.three.seats.flatMap((x) => (x.kind === 'contact' ? [x.contactId] : [])) : [contactId];
    for (const id of guests) {
      const ip = toStorageChoice(ipModeOf(props.contacts.find((c) => c.id === id), props.globalHideIp), choice.three ? (choice.three.hide[id] ?? false) : choice.hide);
      try {
        if (ip) await store.setContactSettings(id, { ipChoice: ip });
      } catch {
        // a refused write (consent gone): the challenge still goes out or fails on its own
      }
    }
    const seats = choice.three ? choice.three.seats : choice.hostSeat === 0 ? ([{ kind: 'me' }, { kind: 'contact', contactId }] as const) : ([{ kind: 'contact', contactId }, { kind: 'me' }] as const);
    let r: Awaited<ReturnType<OnlineGames['challenge']>>;
    try {
      r = await games.challenge({ variant: choice.variant, seats, start: props.start ?? [] });
    } catch {
      r = 'not-connected';
    }
    if (!live.current || mine !== attempt.current) return; // the dialog closed or opened again meanwhile: this result belongs to no dialog
    sendingRef.current = false;
    setSending(false);
    if (r === 'sent') {
      props.onChallengeClosed();
      props.onSent?.();
    }
    else if (r === 'offline') {
      props.onChallengeClosed();
      const second = guests[1];
      setOfflineFor({ contactId, ...(second !== undefined ? { coName: name(second) } : {}) });
    } else setError(r);
  };
  /** "Play with the AI instead of [name]": the guest that accepted must accept again, so this is a new challenge with the seats of the offer. */
  const playWithAi = async (gameId: string, offer: NonNullable<ReturnType<OnlineGames['aiOffer']>>): Promise<void> => {
    setAiError(null);
    let r: Awaited<ReturnType<OnlineGames['challenge']>>;
    try {
      r = await games.challenge(offer);
    } catch {
      r = 'not-connected';
    }
    if (!live.current) return;
    if (r === 'sent') {
      dismissCard(gameId);
      redraw((n) => n + 1);
    } else {
      // the guest that accepted is the contact of the offer: only an `offline` result names it
      const guest = offer.seats.find((x) => x.kind === 'contact');
      setAiError(r === 'offline' ? { key: 'online.challenge.offline', name: guest?.kind === 'contact' ? name(guest.contactId) : '' } : { key: ERROR_KEY[r], name: '' });
    }
  };
  const send = (contactId: string, choice: ChallengeChoice): void => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    if (startContext.length > 0) {
      sendingRef.current = false;
      setSending(false);
      setConfirm({ kind: 'challenge', contactId, choice });
      return;
    }
    void doChallenge(contactId, choice);
  };
  const doAccept = async (contactId: string, hide: boolean, co?: { contactId: string; hide: boolean }): Promise<void> => {
    // accepting stores the choice for each contact that gets the address: the challenger and, in a game of three, the co-guest (ADR 0007, row S7; help spec, "The IP address in a game of three people")
    for (const [id, h] of [[contactId, hide], ...(co ? [[co.contactId, co.hide] as const] : [])] as const) {
      const ip = toStorageChoice(ipModeOf(props.contacts.find((c) => c.id === id), props.globalHideIp), h);
      try {
        if (ip) await store.setContactSettings(id, { ipChoice: ip });
      } catch {
        // as above
      }
    }
    await games.answer(contactId, true);
  };
  const accept = (contactId: string, gameId: string, hide: boolean, co?: { contactId: string; hide: boolean }): void => {
    answered.current.add(gameId);
    if (startContext.length > 0) {
      setConfirm({ kind: 'accept', contactId, hide, ...(co ? { coContactId: co.contactId, coHide: co.hide } : {}) });
      return;
    }
    void doAccept(contactId, hide, co);
  };
  const confirmEnd = async (p: Pending): Promise<void> => {
    setConfirm(null);
    for (const s of startContext) {
      try {
        await games.leave(s.gameId); // a stopped game ends as `left` before a new one starts (game spec, rule 6)
      } catch {
        // a game that cannot leave is gone with its connection
      }
    }
    if (p.kind === 'challenge') {
      sendingRef.current = true;
      setSending(true);
      await doChallenge(p.contactId, p.choice);
    } else await doAccept(p.contactId, p.hide, p.coContactId !== undefined ? { contactId: p.coContactId, hide: p.coHide ?? false } : undefined);
  };

  // ---- which screen
  // The screens of the player's own challenge return the focus to the tapped button; the dialog of an incoming challenge to the control that had the focus (it came unasked); the one that says a challenge ran out
  // to the heading. None of them inherits the return target of a sheet of the page (criteria 60 and 65).
  const own = (node: React.JSX.Element): React.JSX.Element => <SheetReturnFocus.Provider value={props.returnFocus}>{node}</SheetReturnFocus.Provider>;
  if (confirm) {
    const other = view.suspended[0] ? name(view.suspended[0].contactId) : '';
    return own(<SuspendedConfirm suspendedName={other} targetName={name(confirm.contactId)} action={confirm.kind} onConfirm={() => void confirmEnd(confirm)} onCancel={() => setConfirm(null)} />);
  }
  if (g && g.phase === 'challenging') {
    return own(
      <ChallengeWaiting
        name={name(g.contactId)}
        {...(g.links && g.links.length === 2 ? { coName: name(g.links[1]!.contactId) } : {})}
        strip={props.strip}
        kind={g.kind}
        startPly={g.startPly}
        variant={g.variant}
        answerBy={g.answerBy}
        {...(props.clock ? { clock: props.clock } : {})}
        onWithdraw={() => games.cancelChallenge()}
        onAnnounce={props.onAnnounce}
      />
    );
  }
  if (g && g.phase === 'starting') {
    if (g.relayBusy) {
      return own(
        <RelayBusyDialog
          line={g.relayBusy}
          name={name(g.contactId)}
          restartAt={g.relayRestartAt}
          {...(props.clock ? { clock: props.clock } : {})}
          {...(props.timeZone ? { timeZone: props.timeZone } : {})}
          onTryLater={() => games.relayChoice('try-later')}
          onDirectOnce={() => games.relayChoice('direct-once')}
        />
      );
    }
    return own(<StartingSteps name={name(g.contactId)} strip={props.strip} session={g.session} onCancel={() => void games.leave()} />);
  }
  const overCard = g && g.phase === 'over' && g.reason === 'not-started' && !isDismissed(g.gameId) ? g : null;
  // a challenge that arrives while a card stands is shown first: the card waits (7.28 is the case in which the card is the crossed challenge itself)
  if (overCard && !(incoming && (props.showIncoming || overCard.detail === 'crossed'))) {
    // a game of three: the card names the guest that is missing (`by` is its seat) and offers the AI in its place; the title names both guests
    const missing = overCard.players === 3 && overCard.by !== null ? (overCard.seats[overCard.by]?.contactId ?? undefined) : undefined;
    const aiOffer = missing !== undefined ? games.aiOffer() : null;
    const guests = overCard.players === 3 ? (overCard.links ?? []).map((l) => name(l.contactId)) : [];
    return own(
      <NotStartedCard
        name={name(missing ?? overCard.contactId)}
        {...(guests.length === 2 ? { both: [guests[0]!, guests[1]!] as const } : {})}
        {...(aiOffer && missing !== undefined
          ? {
              aiInstead: {
                name: name(missing),
                error: aiError ? t(aiError.key, { name: aiError.name }) : null,
                onPlay: () => void playWithAi(overCard.gameId, aiOffer),
              },
            }
          : {})}
        strip={props.strip}
        kind={overCard.kind}
        startPly={overCard.startPly}
        variant={overCard.variant}
        detail={endOf(overCard)}
        onClose={() => {
          dismissCard(overCard.gameId);
          redraw((n) => n + 1);
        }}
        onAnnounce={props.onAnnounce}
      />
    );
  }
  if (props.challengeTo !== null) {
    const c = props.contacts.find((x) => x.id === props.challengeTo);
    if (c) {
      return own(
        <ChallengeDialog
          name={c.name}
          strip={props.strip}
          contactId={c.id}
          others={props.contacts.filter((x) => x.id !== c.id).map((x) => ({ id: x.id, name: x.name, ipMode: ipModeOf(x, props.globalHideIp) }))}
          {...(props.startPlayers ? { startPlayers: props.startPlayers } : {})}
          {...(props.initialSeats ? { initialSeats: props.initialSeats } : {})}
          onChangeIpFor={(id) => props.onChangeIp(id, ipModeOf(props.contacts.find((x) => x.id === id), props.globalHideIp))}
          start={props.start ?? []}
          initialVariant={initialVariant}
          ipMode={ipModeOf(c, props.globalHideIp)}
          pending={sending}
          error={error}
          onSend={(choice) => send(c.id, choice)}
          onCancel={props.onChallengeClosed}
          onChangeIp={() => props.onChangeIp(c.id, ipModeOf(c, props.globalHideIp))}
          onAnnounce={props.onAnnounce}
        />
      );
    }
  }
  if (incoming && props.showIncoming) {
    const c = props.contacts.find((x) => x.id === incoming.contactId);
    // a game of three: the co-guest by the contact that this side has under the fingerprint, else by the name that the view carries (`null`: no contact)
    const t3 = incoming.third;
    const co = t3.kind === 'person' ? props.contacts.find((x) => x.id === t3.contactId) : undefined;
    const third: ThirdPlayer =
      t3.kind === 'person'
        ? { kind: 'person', name: co?.name ?? t3.name, ipMode: ipModeOf(co, props.globalHideIp), onChangeIp: () => props.onChangeIp(t3.contactId, ipModeOf(co, props.globalHideIp)) }
        : t3;
    return (
      <IncomingChallengeDialog
        key={incoming.gameId}
        name={c?.name ?? ''}
        strip={props.strip}
        kind={incoming.kind}
        start={incoming.start}
        variant={incoming.variant}
        seat={incoming.seat}
        hostSeat={incoming.hostSeat}
        third={third}
        blocked={incoming.blocked}
        answerBy={incoming.answerBy}
        {...(props.clock ? { clock: props.clock } : {})}
        ipMode={ipModeOf(c, props.globalHideIp)}
        crossed={overCard?.detail === 'crossed'}
        onAccept={({ hide, coHide }) => accept(incoming.contactId, incoming.gameId, hide, t3.kind === 'person' ? { contactId: t3.contactId, hide: coHide ?? false } : undefined)}
        onDecline={() => {
          answered.current.add(incoming.gameId);
          void games.answer(incoming.contactId, false);
        }}
        onChangeIp={() => props.onChangeIp(incoming.contactId, ipModeOf(c, props.globalHideIp))}
        onAnnounce={props.onAnnounce}
      />
    );
  }
  if (ranOut !== null) {
    const id = ranOutContact.current;
    return (
      <SheetReturnFocus.Provider value={props.returnFocusUnasked}>
        <RanOutDialog
          name={name(id)}
          strip={props.strip}
          onChallenge={() => {
            setRanOut(null);
            props.onChallengeFor(id);
          }}
          onClose={() => setRanOut(null)}
        />
      </SheetReturnFocus.Provider>
    );
  }
  if (offlineFor !== null) {
    return own(
      <NotStartedCard
        name={name(offlineFor.contactId)}
        {...(offlineFor.coName !== undefined ? { coName: offlineFor.coName } : {})}
        strip={props.strip}
        kind="new"
        startPly={0}
        variant={initialVariant}
        detail={offlineFor.coName !== undefined ? 'offline-three' : 'offline'}
        onClose={() => setOfflineFor(null)}
        onAnnounce={props.onAnnounce}
      />,
    );
  }
  return null;
}
