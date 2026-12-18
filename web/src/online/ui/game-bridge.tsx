/**
 * The bridge between the online game and the play screen: it reads the view of the game and sets the slots of the play screen (`play-slots.ts`); every control in those slots calls the API that the spec names.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Online parts inside eager components" (the slot table), flow 8 (states 8.1 to 8.25), "The sync indicator", "A rebuild that waits" and criteria 33 to 43, 61 to 63
 * and 67; the game spec, "Interplay with the offline default and the app shell" (rule 1: the board's moves go to `playLocal`; the app asks before "New game") and "Hints and analysis" (`setHelpLevel`, `continueFromHere`);
 * the help spec, "What each side shows" and "Rebuild connection".
 * Rationale: the eager play screen must not know the online game, so the network tier fills its slots; one function builds all of them from one snapshot (the view, the connection, the names, the settings, the level that
 * the play screen reported and the questions that stand), so the strip, the note, the status line and the announcer never disagree. The announcer gets one sentence per change of state, never a running number.
 * Limits: a game of three people shows one strip line per link, but its seat names, badges and result words are slice 7. The relay notice (W-RELAY) stands for the whole first relayed game and is written as shown when
 * that game ends (open question 9: the gallery's form, not the 5 seconds of ADR 0007). The slots stand only while a game owns the board: from `syncing` on.
 */
import type { GameController } from '../../game/game';
import { engineOutputAllowed } from '../../game/hints-policy';
import type { HelpLevel } from '../../game/hints-policy';
import { i18n } from '../../i18n/i18n';
import type { MessageKey } from '../../i18n/keys';
import { playCommands, setPlaySlots } from '../../online-shell/play-slots';
import type { PlaySlots } from '../../online-shell/play-slots';
import type { OnlineCore } from '../gate.ts';
import type { OnlineGames } from '../game/index.ts';
import type { GameView, SeatChoice } from '../game/types.ts';
import type { OnlineSettings } from '../contract.ts';
import { translateIn, translatePlural } from '../i18n/index';
import type { OnlineKey, PluralBase } from '../i18n/index';
import type { CopyOutcome } from '../contacts/share.ts';
import { ContinueRow } from './ContinueRow';
import { undoPoint } from '../game/undo.ts';
import { GameNote } from './GameNote';
import { GameStrip } from './GameStrip';
import { HelpBadge } from './HelpBadge';
import { GuidesLine, HelpMark, ListNote, StripLine } from './HelpLines';
import { OnlineActionBar } from './OnlineActionBar';
import { OnlineResultCard } from './OnlineResultCard';
import { rememberOpenedGame } from './opened-game';
import { RelayBusyDialog } from './GameStates';
import { gameNoteOf } from './game-note-state';
import { gameStripViewOf } from './game-strip-state';
import { overWords } from './over-text';
import type { BoardEnd, Translators } from './over-text';
import { formatLocalTime, nextUtcMidnight } from './time';

export interface GameBridgeDeps {
  games: Pick<OnlineGames, 'view' | 'subscribe' | 'playLocal' | 'resign' | 'undo' | 'leave' | 'reconnect' | 'rebuild' | 'setHelpLevel' | 'continueFromHere' | 'relayChoice' | 'restartOffer'>;
  online: Pick<OnlineCore, 'state' | 'subscribe' | 'retryNow'>;
  store: {
    contacts(): Promise<readonly { id: string; name: string; ipChoice: 'direct' | 'hidden' | null }[]>;
    settings(): Promise<OnlineSettings>;
    setRelayNoticeShown(): Promise<void>;
    onChange(listener: (what: string) => void): () => void;
  };
  /** The app's controller: the outcome of a game that ended on the board, and whose turn it is. */
  controller: Pick<GameController, 'state' | 'subscribe'>;
  /** Goes to the online lobby; with `challenge` it asks that screen to open the challenge dialog of the contact. */
  goLobby: (contactId: string, then?: 'challenge') => void;
  openContactPage: (contactId: string) => void;
  /** Opens the address in a new tab (a tab starts offline: owner decision D8). */
  openNewTab: (href: string) => void;
  /** The address of the page: the game's address, which the app keeps current. */
  href: () => string;
  copy: (url: string) => Promise<CopyOutcome>;
  /** The help level of the guide level that is stored (the play screen reads the same): reported when a game shows up, so that the first HELLO carries it. */
  storedHelpLevel?: () => HelpLevel;
  clock?: () => number;
  timeZone?: string;
}

const RANK: Record<HelpLevel, number> = { none: 0, targets: 1, ai: 2 };
type Ui = {
  confirm: null | { kind: 'undo' } | { kind: 'end' } | { kind: 'new'; proceed: () => void };
  continueAsk: boolean;
  copy: null | CopyOutcome;
  /** The player pressed "Rebuild connection" and the view has not changed since. */
  rebuilding: boolean;
  /** The player confirmed "End game": its opener is disabled once the game is over, so the focus goes to the card that says how it ended. */
  focusResult: boolean;
};
const freshUi = (): Ui => ({ confirm: null, continueAsk: false, copy: null, rebuilding: false, focusResult: false });

/** The outcome of the controller as the result card words it. */
function boardEndOf(outcome: unknown, localSeat: number, seatName?: (seat: number) => string): BoardEnd | null {
  const o = outcome as { kind?: string; winner?: number } | null;
  if (!o || !o.kind) return null;
  if (o.kind === 'win') return o.winner === localSeat ? { winner: 'local' } : { winner: 'contact', ...(seatName && o.winner !== undefined ? { name: seatName(o.winner) } : {}) };
  return { winner: null, why: o.kind === 'move-limit' ? 'limit' : 'no-moves' };
}

/** Starts the bridge; the returned function stops it and takes the slots back. */
export function startGameBridge(deps: GameBridgeDeps): () => void {
  let names = new Map<string, { name: string; hidden: boolean }>();
  let settings: Pick<OnlineSettings, 'hideIp' | 'relayNoticeShown'> = { hideIp: false, relayNoticeShown: true };
  /** The level that the play screen reported last, and the one whose raise the game has stored: engine output may show for the second only. */
  let reported: HelpLevel = 'none';
  let confirmed: HelpLevel = 'none';
  let ui = freshUi();
  let gameId: string | null = null;
  let lastPath: 'direct' | 'relay' | 'ws' | null = null;
  let phaseKey = '';
  let stateKey = '';
  let announcement: string | undefined;
  let helpOf = new Map<number, HelpLevel | null>();
  let relayPending: string | null = null;
  let sighted: string | null = null;
  let stopped = false;

  const lang = (): 'en' | 'de' => i18n.current;
  const t = (key: OnlineKey, values?: Record<string, string | number>): string => translateIn(lang(), key, values);
  const tn = (base: PluralBase, n: number, values?: Record<string, string | number>): string => translatePlural(lang(), base, n, values);
  const eager = (key: MessageKey, values?: Record<string, string | number>): string => i18n.t(key, values);
  const translators: Translators = { t, tn: (base, n) => tn(base, n), eager };
  const nameOf = (id: string): string => names.get(id)?.name ?? '';

  async function loadNames(): Promise<void> {
    const list = await deps.store.contacts().catch(() => []);
    names = new Map(list.map((c) => [c.id, { name: c.name, hidden: c.ipChoice === 'hidden' }]));
    refresh();
  }
  async function loadSettings(): Promise<void> {
    const s = await deps.store.settings().catch(() => null);
    if (s) settings = { hideIp: s.hideIp, relayNoticeShown: s.relayNoticeShown };
    refresh();
  }

  const reportHelp = async (level: HelpLevel): Promise<void> => {
    reported = level;
    // a lowered level takes the engine output away at once; a raised one waits until the game has stored it (spec, "The level of a move")
    if (RANK[level] <= RANK[confirmed]) {
      confirmed = level;
      refresh();
    }
    await deps.games.setHelpLevel(level);
    if (reported === level) confirmed = level;
    refresh();
  };

  function refresh(): void {
    if (stopped) return;
    const view = deps.games.view();
    const g = view.game;
    // the game shows up (challenging, starting or later): the level that the player has stored goes to the game before the first HELLO leaves, so that the co-player never reads a level that was not the player's
    if (g && g.gameId !== sighted) {
      sighted = g.gameId;
      if (deps.storedHelpLevel) void reportHelp(deps.storedHelpLevel()).catch(() => undefined);
    }
    // the game owns the board only while the controller holds it: an offline game that the player starts takes the slots back (P5 spec, rule 4)
    const holds = deps.controller.state.seats.includes('remote') && g !== null && (g.phase === 'syncing' || g.phase === 'playing' || g.phase === 'waiting-for-opponent' || (g.phase === 'over' && g.reason !== 'not-started'));
    // W-RELAY: written as shown once the game that showed it has ended or gone
    if (relayPending !== null && (!g || g.gameId !== relayPending || g.phase === 'over')) {
      relayPending = null;
      settings = { ...settings, relayNoticeShown: true };
      void deps.store.setRelayNoticeShown().catch(() => undefined);
    }
    if (!holds || !g) {
      gameId = null;
      ui = freshUi();
      stateKey = '';
      helpOf = new Map();
      lastPath = null;
      setPlaySlots(null);
      return;
    }
    if (g.gameId !== gameId) {
      gameId = g.gameId;
      ui = freshUi();
      stateKey = '';
      helpOf = new Map();
      lastPath = null;
    }
    const connection = deps.online.state().connection;
    if (g.phase === 'playing') lastPath = g.path;
    const key = `${g.phase}|${g.phase === 'playing' ? `${g.path}|${g.interrupted}` : ''}|${g.phase === 'waiting-for-opponent' ? g.cause : ''}`;
    if (key !== phaseKey) {
      phaseKey = key;
      ui = { ...ui, rebuilding: false };
    }
    const name = nameOf(g.contactId);
    const contact = names.get(g.contactId);
    const live = g.phase !== 'over';
    const iAm = g.localSeat;
    const hideIp = settings.hideIp || (contact?.hidden ?? false);
    if (g.phase === 'playing' && (g.path === 'relay' || g.path === 'ws') && !settings.relayNoticeShown) relayPending = g.gameId;

    const strip = gameStripViewOf(g, connection);
    const turnSeat = deps.controller.state.sideToMove;
    const note = gameNoteOf(g, { connection, hideIp, relayNoticeShown: settings.relayNoticeShown, lastPath, rebuilding: ui.rebuilding, turnSeat });
    // a game of three: a seat is named by its own contact, never by the first one
    const seatName = (seat: number): string => {
      const s = g.seats[seat];
      return s?.who === 'local' ? t('online.game.seat.you') : s?.who === 'contact' ? nameOf(s.contactId ?? g.contactId) : name;
    };
    const coName = g.players === 3 && g.links && g.links.length === 2 ? nameOf(g.links[1]!.contactId) : undefined;

    // ---- the announcer: one sentence per change of state, and one for a co-player's change of level
    const sentenceOf = (): string => {
      if (!live) {
        const words = overWords(g, name, boardEndOf(deps.controller.state.outcome, iAm, seatName), translators, seatName);
        if (words) return words.headline;
        if (g.reason === 'undone') return t('online.game.over.undone');
        if (g.reason === 'opponent-undid') return t('online.game.over.opponent_undid', { name: g.players === 3 && g.by !== null ? seatName(g.by) : name });
        return g.reason === 'desync' ? t('online.game.over.desync', { name }) : g.reason === 'local-error' ? t('online.game.over.local_error') : t('online.game.over.ended_title');
      }
      const titles = (strip?.lines ?? []).map((l) => {
        if (l.id === 'sync-paused') return t('online.game.strip.sync_paused.announce');
        if (l.id === 'wait') return tn('online.game.strip.wait.title', Math.max(0, Math.ceil(((l.countdownTo ?? 0) - (deps.clock ?? Date.now)()) / 1000)));
        return t(l.titleKey, { name: nameOf(l.contactId) });
      });
      // the note says the same words as `GameNote` shows, the local time of the relay limit included
      const time = formatLocalTime(nextUtcMidnight((deps.clock ?? Date.now)()), lang(), deps.timeZone);
      const noteText = note ? note.parts.map((p) => t(p, { name: nameOf(note.contactId), time })).join(' ') : '';
      // a title without an end mark gets a full stop; one that ends with "." or "…" keeps its own
      return [...titles, ...(noteText ? [noteText] : [])].map((s, i, all) => (i < all.length - 1 && !/[.…!?]$/.test(s) ? `${s}.` : s)).join(' ');
    };
    const nextKey = live ? `${(strip?.lines ?? []).map((l) => `${l.contactId}:${l.id}`).join('+')}|${note?.parts.join(',') ?? ''}` : `over:${g.reason}`;
    if (nextKey !== stateKey) {
      stateKey = nextKey;
      announcement = sentenceOf();
    }
    for (const s of g.seats) {
      if (s.who !== 'contact') continue;
      const before = helpOf.get(s.seat);
      if (before !== undefined && before !== null && s.help !== null && s.help !== before) announcement = t(`online.help.announce.${s.help}` as const, { name: nameOf(s.contactId ?? g.contactId) });
      helpOf.set(s.seat, s.help);
    }

    // ---- the controls
    const leave = async (): Promise<void> => {
      try {
        await deps.games.leave();
      } catch {
        // a game that cannot leave is gone with its connection
      }
    };
    const patch = (p: Partial<Ui>): void => {
      ui = { ...ui, ...p };
      refresh();
    };
    const onReconnect = (contactId: string): void => {
      deps.games.reconnect(contactId); // the game asks the signal service to connect again itself when it has ended (owner decision D11)
    };
    const onRebuild = (contactId: string): void => {
      patch({ rebuilding: true });
      deps.games.rebuild(contactId);
    };
    const relayBusy = g.phase === 'waiting-for-opponent' ? g.relayBusy : null;
    const canResign = g.phase === 'syncing' || g.phase === 'playing' || g.phase === 'waiting-for-opponent';
    // R15: Undo where the game would allow `undo()` (help spec, criterion 52): `playing` or `waiting-for-opponent`, with an own move at or after the start ply; `levels` holds one entry per move
    const canUndo = (g.phase === 'playing' || g.phase === 'waiting-for-opponent') && undoPoint({ players: g.players, localSeat: g.localSeat, startPly: g.startPly, length: g.levels.length }) !== null;
    const asking = ui.confirm?.kind === 'undo' && !canUndo ? null : (ui.confirm?.kind ?? null); // a question about a take-back that is no longer possible is gone
    const turnLocal = deps.controller.state.sideToMove === iAm;

    // after a desync or a take-back: the two offers of a new game (the common position or the position after the take-back, and this side's own); each button remembers the levels of its position under its address and opens "Continue this game?" there
    const restartable = g.phase === 'over' && (g.reason === 'desync' || g.reason === 'undone' || g.reason === 'opponent-undid');
    const common = restartable ? deps.games.restartOffer('common') : null;
    const mine = restartable ? deps.games.restartOffer('mine') : null;
    const restartAt = (offer: { address: string; ply: number; seats?: readonly SeatChoice[] }): void => {
      rememberOpenedGame({ address: offer.address, levels: g.levels.slice(0, offer.ply), sourceName: name, ...(offer.seats ? { seats: offer.seats } : {}) });
      playCommands().continueAt?.(offer.address);
    };

    const slots: PlaySlots = {
      game: { live },
      announcement,
      boardInert: g.phase !== 'playing' && g.phase !== 'waiting-for-opponent',
      statusText: !live ? eager('status_over') : g.phase === 'syncing' ? t('online.game.syncing') : turnLocal ? undefined : t('online.game.status.waiting_for', { name: g.players === 3 && g.seats[turnSeat]?.who === 'contact' ? seatName(turnSeat) : name }),
      ...(strip ? { strip: <GameStrip view={strip} nameOf={nameOf} {...(deps.clock ? { clock: deps.clock } : {})} onReconnect={onReconnect} onRebuild={onRebuild} onContactPage={deps.openContactPage} /> } : {}),
      ...(note ? { note: <GameNote note={note} nameOf={nameOf} {...(deps.clock ? { clock: deps.clock } : {})} {...(deps.timeZone ? { timeZone: deps.timeZone } : {})} /> } : {}),
      seatBadge: (seat) => {
        const s = g.seats[seat];
        return s ? <HelpBadge seat={s} strengthName={s.strength === null ? '' : eager(`level_${s.strength + 1}` as MessageKey)} /> : null;
      },
      seatName: (seat) => {
        const s = g.seats[seat];
        return s?.who === 'local' ? t('online.game.seat.you') : s?.who === 'contact' ? nameOf(s.contactId ?? g.contactId) : null;
      },
      moveMark: (index) => (g.levels[index] === 2 ? <HelpMark /> : null),
      ...(g.startPly > 0 || g.levels.includes(2) ? { moveListNote: <ListNote startPly={g.startPly} marks={g.levels.includes(2)} /> } : {}),
      ...(live ? { guidesLine: <GuidesLine level={reported} />, engineOutput: { allowed: engineOutputAllowed(g, confirmed), line: <StripLine /> } } : {}),
      actionBar: (
        <>
          <OnlineActionBar
            name={name}
            {...(coName !== undefined ? { coName } : {})}
            live={live}
            canResign={canResign}
            canUndo={canUndo}
            confirm={asking}
            cancelsStart={false}
            onUndo={() => patch({ confirm: { kind: 'undo' } })}
            onResign={() => void deps.games.resign().catch(() => undefined)}
            onEnd={() => patch({ confirm: { kind: 'end' } })}
            onCancel={() => patch({ confirm: null })}
            onConfirm={() => {
              const c = ui.confirm;
              patch({ confirm: null, focusResult: c?.kind === 'end' || c?.kind === 'undo' });
              if (c?.kind === 'undo') void deps.games.undo().catch(() => undefined); // a take-back that is no longer allowed answers `not-allowed` and changes nothing
              else void leave().then(() => c?.kind === 'new' && c.proceed());
            }}
          />
          {relayBusy && g.phase === 'waiting-for-opponent' && (
            <RelayBusyDialog
              line={relayBusy}
              name={name}
              restartAt={g.relayRestartAt}
              {...(deps.clock ? { clock: deps.clock } : {})}
              {...(deps.timeZone ? { timeZone: deps.timeZone } : {})}
              onTryLater={() => deps.games.relayChoice('try-later')}
              onDirectOnce={() => deps.games.relayChoice('direct-once')}
            />
          )}
        </>
      ),
      ...(live
        ? {
            menuRows: (
              <ContinueRow
                name={name}
                confirming={ui.continueAsk}
                onAsk={() => patch({ continueAsk: true })}
                onCancel={() => patch({ continueAsk: false })}
                onConfirm={() => {
                  patch({ continueAsk: false });
                  // the tab opens in the task of the click: `continueFromHere()` forces the level to `ai` before its first wait, and a popup that opens after the wait for the database is blocked where the activation of the click does not last (WebKit)
                  const started = deps.games.continueFromHere();
                  deps.openNewTab(deps.href());
                  void started.catch(() => undefined);
                }}
              />
            ),
          }
        : {
            result: (
              <OnlineResultCard
                game={g as Extract<GameView, { phase: 'over' }>}
                name={name}
                seatName={seatName}
                {...(coName !== undefined ? { coName } : {})}
                board={boardEndOf(deps.controller.state.outcome, iAm, seatName)}
                copy={ui.copy}
                focusHeading={ui.focusResult}
                link={deps.href()}
                {...(common && mine ? { restart: { commonPly: common.ply, ownPly: mine.ply, onCommon: () => restartAt(common), onMine: () => restartAt(mine) } } : {})}
                onNewChallenge={() => deps.goLobby(g.contactId, 'challenge')}
                onContinue={() => playCommands().continueHere?.()}
                onBack={() => deps.goLobby(g.contactId)}
                onCopy={() => {
                  void deps.copy(deps.href()).then((r) => {
                    announcement = r === 'copied' ? t('online.invite.copied') : r === 'failed' ? t('online.common.copy_failed') : t('online.invite.no_copy');
                    patch({ copy: r });
                  });
                }}
              />
            ),
          }),
      playMove: (move) => deps.games.playLocal(move),
      reportHelp,
      newGame: (proceed) => {
        if (live) patch({ confirm: { kind: 'new', proceed } });
        else proceed();
      },
    };
    setPlaySlots(slots);
  }

  const offs = [
    deps.games.subscribe(() => refresh()),
    deps.online.subscribe(() => refresh()),
    deps.controller.subscribe(() => refresh()),
    i18n.subscribe(() => refresh()),
    deps.store.onChange((what) => {
      if (what === 'contacts') void loadNames();
      if (what === 'settings') void loadSettings();
    }),
  ];
  void loadNames();
  void loadSettings();
  refresh();
  return () => {
    stopped = true;
    for (const off of offs) off();
    setPlaySlots(null);
  };
}
