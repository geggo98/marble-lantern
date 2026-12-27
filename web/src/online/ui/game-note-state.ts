/**
 * The note below the action bar: which sentences explain the state of the strip (a pure function; the component fills the name and the time).
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, flow 8 (states 8.2, 8.4 to 8.9, 8.13 to 8.17, 8.24, 8.25), "A rebuild that waits" and criterion 63; the gallery (flows_b.py, flow 8: the notes and
 * the sentences that follow them); the game spec, "Draft texts for P6"; ADR 0007, W-RELAY (S9) and W-ENDED.
 * Rationale: the strip has one fixed row, so the explanation of a state stands in a note below the action bar and no change of state moves the board (design rule 4).
 * Limits: the order of the notes is this file's decision where two hold at once (a rebuild first, then the connection, then an unconfirmed move, last the relay notice). The path that a game had before it
 * waited comes from the caller (`lastPath`), because the view of `waiting-for-opponent` has no path. The note of "the first relayed game" stays while the setting says it was not shown; the caller
 * writes the setting (open question 9: the gallery's form, not the 5 seconds of ADR 0007).
 */
import type { ConnectionState, GameView, LinkView } from '../game/types.ts';
import type { OnlineKey } from '../i18n/index';
import type { IconName } from './icons';

export interface NoteContext {
  connection: ConnectionState | null;
  /** This player hides the IP address (globally or for this contact): W-RELAY adds its second sentence, if the view also says `relayOnly` (else the co-player has the address already). */
  hideIp: boolean;
  /** The setting `relayNoticeShown`: W-RELAY has been shown on this device. */
  relayNoticeShown: boolean;
  /** The path of the game before it waited (the view of `waiting-for-opponent` has none). */
  lastPath: 'direct' | 'relay' | 'ws' | null;
  /** The player pressed "Rebuild connection" and the view has not changed since. */
  rebuilding: boolean;
  /** The seat on turn (the controller's); with it a guest's note says that the AI seat thinks on the host's device, or cannot move. */
  turnSeat?: number;
}
export interface NoteView {
  icon: IconName;
  /** The keys of the sentences, in order; the component joins them with a space. */
  parts: OnlineKey[];
  /** The co-player the sentences name (`{name}`). */
  contactId: string;
}

const ENDED: Record<'idle' | 'traffic' | 'delay' | 'relay-limit', OnlineKey> = {
  idle: 'online.strip.ended.idle.detail',
  traffic: 'online.strip.ended.traffic.detail',
  delay: 'online.strip.ended.delay.detail',
  'relay-limit': 'online.strip.ended.relay_limit.detail',
};

export function gameNoteOf(game: GameView, ctx: NoteContext): NoteView | null {
  if (game.phase === 'challenging' || game.phase === 'starting' || game.phase === 'over') return null;
  const note = (icon: IconName, ...parts: OnlineKey[]): NoteView => ({ icon, parts, contactId: game.contactId });
  // a game of three people names the link that the sentence is about: the link that is down since the longest time, the one that is interrupted, the one that waits for an ACK
  const about = (pick: (l: LinkView) => boolean): string => game.links?.find(pick)?.contactId ?? game.contactId;
  // the AI seat of a guest plays on the host's device (`game.contactId` of a guest is the host)
  const aiOnTurn = game.role === 'guest' && ctx.turnSeat !== undefined && game.seats[ctx.turnSeat]?.who === 'ai';
  const waitingLink = game.links?.find((l) => l.rebuildAt !== null);
  if (game.rebuildAt !== null || waitingLink || ctx.rebuilding) {
    // no seconds: the help spec's draft "can be rebuilt in [n] seconds" is not used (UI spec, open question 1)
    return { icon: 'reconnect', parts: ['online.game.rebuilding'], contactId: game.rebuildAt === null && waitingLink ? waitingLink.contactId : game.contactId };
  }
  const ended = ctx.connection?.kind === 'ended' ? ctx.connection.cause : null;
  switch (game.phase) {
    case 'syncing':
      return note('wait', 'online.game.syncing');
    case 'playing':
      if (game.interrupted) return { ...note('interrupted', game.turn === 'local' ? 'online.game.note.interrupted' : 'online.game.note.move_waits'), contactId: about((l) => l.interrupted) };
      if (ended) return note('info', ENDED[ended], 'online.game.note.goes_on_directly');
      if (game.unconfirmed) return { ...note('wait', 'online.game.note.unconfirmed'), contactId: about((l) => l.unconfirmed) };
      if (aiOnTurn) return note('wait', 'online.three.ai_thinking');
      if ((game.path === 'relay' || game.path === 'ws') && !ctx.relayNoticeShown) return note('relay', 'online.relay.notice.first', ...(ctx.hideIp && game.relayOnly ? (['online.relay.notice.hidden'] as const) : []));
      return null;
    case 'waiting-for-opponent': {
      if (aiOnTurn && game.cause === 'lost') return note('broken', 'online.three.ai_waits');
      // the link that has waited longest is the one the view's `since` and `cause` describe
      const down = (game.links ?? []).filter((l) => l.phase === 'down').sort((a, b) => (a.since ?? 0) - (b.since ?? 0))[0];
      const named = (n: NoteView): NoteView => (down ? { ...n, contactId: down.contactId } : n);
      switch (game.cause) {
        case 'lost':
          if (ended && ctx.lastPath === 'ws') return named(note('broken', ENDED[ended], 'online.game.note.ws_server_ended'));
          return named(note('broken', game.auto ? 'online.game.note.lost_auto' : 'online.game.note.lost_stopped'));
        case 'relay-limit':
          return named(note('broken', ENDED['relay-limit'], 'online.game.note.waits'));
        case 'traffic':
          return named(note('broken', 'online.game.note.traffic', 'online.game.note.waits'));
        case 'hidden':
          return named(note('hidden', 'online.game.note.hidden'));
      }
    }
  }
}
