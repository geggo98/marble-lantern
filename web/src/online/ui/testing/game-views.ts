// Not shipped: views of the online game for the tests of the game screen. A view is what `OnlineGames.view()` returns; the tests build the ones they need and never run the game.
import type { ConnectionState, GameView, LinkView, OnlineGamesView, SeatView } from '../../game/types.ts';

export const CLOSED4 = { jump: 'adjacent', rows: 4, camps: 'closed' } as const;
export const seatsOf = (local: SeatView['help'] = 'none', other: SeatView['help'] = 'none', lastKnown = false): SeatView[] => [
  { seat: 0, who: 'local', contactId: null, strength: null, help: local, lastKnown: false },
  { seat: 1, who: 'contact', contactId: 'contact-a', strength: null, help: other, lastKnown },
];
type Phase = GameView['phase'];
type Extra<P extends Phase> = Partial<Extract<GameView, { phase: P }>>;

/** A view of a game of two in `phase`, with the fields of that phase at their quiet values; `extra` overrides any of them. */
export function gameView<P extends Phase>(phase: P, extra: Extra<P> = {}): Extract<GameView, { phase: P }> {
  const base = {
    contactId: 'contact-a',
    gameId: 'game-1',
    role: 'host' as const,
    variant: CLOSED4,
    players: 2 as const,
    localSeat: 0 as const,
    hostSeat: 0 as const,
    kind: 'new' as const,
    startPly: 0,
    seats: seatsOf(),
    levels: [] as GameView['levels'],
    rebuildAt: null,
    relayOnly: false,
  };
  const phased: Record<Phase, object> = {
    challenging: { answerBy: 0 },
    starting: { session: null, relayBusy: null, relayRestartAt: null },
    syncing: {},
    playing: { turn: 'local', path: 'direct', interrupted: false, unconfirmed: false },
    'waiting-for-opponent': { cause: 'lost', since: 0, auto: true, relayBusy: null, relayRestartAt: null },
    over: { reason: 'resigned', detail: null, saved: true, by: null, commonPly: null, cause: null, undoPly: null },
  };
  return { ...base, phase, ...phased[phase], ...extra } as unknown as Extract<GameView, { phase: P }>;
}
export const link = (extra: Partial<LinkView> = {}): LinkView => ({
  seat: 1, contactId: 'contact-a', phase: 'playing', session: null, cause: null, since: null, auto: true, relayBusy: null, path: 'direct', interrupted: false, unconfirmed: false, rebuildAt: null, syncPaused: false, ...extra,
});
export const online: ConnectionState = { kind: 'online' };
export const gamesView = (game: GameView | null, extra: Partial<OnlineGamesView> = {}): OnlineGamesView => ({ active: true, connection: online, incoming: [], game, suspended: [], ...extra });
