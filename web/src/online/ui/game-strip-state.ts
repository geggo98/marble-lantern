/**
 * What the strip of the game screen shows: one line per connection of the loaded game, each with its icon, title and the controls in its action slot (a pure function; the component only draws it).
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Shared components" (`GameStrip`), flow 8 (states 8.1 to 8.9, 8.13, 8.15 to 8.17, 8.24, 8.25), "The sync indicator", criteria 38, 39, 61, 62 and 63; the
 * gallery (`core.py`, `GAME_STRIP`) for the titles, icons and actions; the help spec, "Rebuild connection" (the phases, "Reconnect" in `waiting-for-opponent`, one control per link).
 * Rationale: a state is one id, so that the title, the note and the announcer follow the same decision; the view says what stands in the action slot and the screen calls the matching API.
 * Limits: a finished game and a challenge have no strip. A game of three people has one line per link (`links`); their layout is slice 7. The seconds of a connect delay are not here: the view gives the time
 * to count to, and the component reads the clock.
 */
import type { ConnectionState, GameView, LinkView } from '../game/types.ts';
import type { OnlineKey } from '../i18n/index';

export type StripIconName = 'direct' | 'relay' | 'interrupted' | 'broken' | 'hidden' | 'wait' | 'sync' | 'pause';
export type StripLineId = 'starting' | 'sync' | 'sync-paused' | 'direct' | 'relay' | 'interrupted' | 'lost' | 'session-traffic' | 'relay-limit' | 'hidden' | 'wait';

export interface StripLine {
  id: StripLineId;
  /** The co-player of this line: the game's contact, or the contact of a link. */
  contactId: string;
  icon: StripIconName;
  titleKey: OnlineKey;
  /** "Reconnect" stands in the action slot. */
  reconnect: boolean;
  /** The link "Contact page" stands in the action slot (state 8.17). */
  contactPage: boolean;
  /** "Rebuild connection": absent, active, or waiting for the budget of `room.open` (`rebuildAt` is set: the control keeps its slot with `aria-disabled`). */
  rebuild: null | 'ready' | 'waiting';
  /** The Unix time in ms that the connect delay counts down to. */
  countdownTo: number | null;
  /** A state in which the app cannot go on without the player: the strip gets its heavy edge (a shape, not a colour). */
  needsUser: boolean;
}
export interface GameStripView {
  lines: StripLine[];
}

const rebuildOf = (rebuildAt: number | null): 'ready' | 'waiting' => (rebuildAt === null ? 'ready' : 'waiting');

const WAITING: Record<'lost' | 'relay-limit' | 'traffic' | 'hidden', Pick<StripLine, 'id' | 'icon' | 'titleKey'>> = {
  lost: { id: 'lost', icon: 'broken', titleKey: 'online.game.strip.lost.title' },
  'relay-limit': { id: 'relay-limit', icon: 'broken', titleKey: 'online.game.strip.relay_limit.title' },
  traffic: { id: 'session-traffic', icon: 'broken', titleKey: 'online.game.strip.session_traffic.title' },
  hidden: { id: 'hidden', icon: 'hidden', titleKey: 'online.game.strip.hidden.title' },
};

function playingLine(path: 'direct' | 'relay' | 'ws' | null, interrupted: boolean): Pick<StripLine, 'id' | 'icon' | 'titleKey'> {
  if (interrupted) return { id: 'interrupted', icon: 'interrupted', titleKey: 'online.game.strip.interrupted.title' };
  if (path === 'relay' || path === 'ws') return { id: 'relay', icon: 'relay', titleKey: 'online.game.strip.relay.title' };
  return { id: 'direct', icon: 'direct', titleKey: 'online.game.strip.direct.title' };
}

function lineOfLink(l: LinkView): StripLine {
  const base = { contactId: l.contactId, contactPage: false, countdownTo: null, needsUser: false };
  if (l.phase === 'down') {
    const w = WAITING[l.cause ?? 'lost'];
    return { ...base, ...w, reconnect: l.cause !== 'hidden', contactPage: l.cause === 'hidden', rebuild: null, needsUser: true };
  }
  if (l.phase === 'syncing') {
    // the link's window stands still while a side holds a SYNC: "Sync paused" with the pause icon, no seconds; the phase stays `syncing`
    return l.syncPaused
      ? { ...base, id: 'sync-paused', icon: 'pause', titleKey: 'online.game.strip.sync_paused.title', reconnect: false, rebuild: rebuildOf(l.rebuildAt) }
      : { ...base, id: 'sync', icon: 'sync', titleKey: 'online.game.strip.sync.title', reconnect: false, rebuild: rebuildOf(l.rebuildAt) };
  }
  return { ...base, ...playingLine(l.path, l.interrupted), reconnect: false, rebuild: rebuildOf(l.rebuildAt) };
}

/** The strip of a loaded game, or `null` for a challenge (its own screens) and a finished game (no connection left to describe). */
export function gameStripViewOf(game: GameView, connection: ConnectionState | null): GameStripView | null {
  if (game.phase === 'challenging' || game.phase === 'over') return null;
  const base = { contactId: game.contactId, contactPage: false, countdownTo: null, needsUser: false };
  if (connection?.kind === 'delayed') {
    // the connect delay is a fixed element of the UI (owner decision D10): the short form of W-WAIT, the seconds as plain text (state 3.5)
    return { lines: [{ ...base, id: 'wait', icon: 'wait', titleKey: 'online.game.strip.wait.title', reconnect: false, rebuild: null, countdownTo: connection.readyAt }] };
  }
  if (game.links && game.links.length > 0) return { lines: game.links.map(lineOfLink) };
  switch (game.phase) {
    case 'starting':
      // "Rebuild connection" in `starting` only after the first START: the first attempt has a session
      return { lines: [{ ...base, id: 'starting', icon: 'wait', titleKey: 'online.game.starting', reconnect: false, rebuild: game.session === null ? null : rebuildOf(game.rebuildAt) }] };
    case 'syncing':
      return { lines: [{ ...base, id: 'sync', icon: 'sync', titleKey: 'online.game.strip.sync.title', reconnect: false, rebuild: rebuildOf(game.rebuildAt) }] };
    case 'playing': {
      // a direct game goes on while the signal service ended its connection: "Reconnect" connects to the server again (D11)
      const ended = connection?.kind === 'ended';
      return { lines: [{ ...base, ...playingLine(game.path, game.interrupted), reconnect: ended, rebuild: rebuildOf(game.rebuildAt) }] };
    }
    case 'waiting-for-opponent':
      // here "Reconnect" is the control; "Rebuild connection" has nothing to close
      return { lines: [{ ...base, ...WAITING[game.cause], reconnect: game.cause !== 'hidden', contactPage: game.cause === 'hidden', rebuild: null, needsUser: true }] };
  }
}
