/**
 * What the connection strip shows: one state per activation state and kind of `ConnectionState` (a pure function; the component only draws it).
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Shared components" (`ConnectionStrip`), flows 1, 3 and 10, criteria 15 and 16; owner decisions D10 (the waiting step is a
 * fixed element) and D11 ("Reconnect" in every state in which the tab is online but not connected, "Go offline" in every activated state); ADR 0007 rows S13 to S18, W-TAB, W-WAIT and
 * W-ENDED; the gallery (`core.py`, `_strip_spec`) for titles and for the state "replaced", which offers "Connect this tab" instead of "Reconnect".
 * Rationale: D8 makes every page load offline, so `offline-default` is the first state of every tab; a connection value that arrives without an activated tab never shows as online.
 * Limits: the seconds of a countdown are not here: the view gives the time to count to, and the component reads the clock.
 */
import type { Activation, ActivationFailure } from '../gate.ts';
import type { OnlineKey } from '../i18n/index';
import type { ConnectionState } from '../gate.ts';

export type StripId = 'offline' | 'leader-gone' | 'activation-failed' | 'shared-origin' | 'connecting' | 'wait' | 'online' | 'online-lobby' | 'follower' | 'lost' | 'unreachable' | 'idle' | 'traffic' | 'delay' | 'relay-limit' | 'replaced';
export type StripAction = 'go-online' | 'try-again' | 'go-offline' | 'reconnect' | 'play-here' | 'connect-this-tab';

export interface StripView {
  id: StripId;
  titleKey: OnlineKey;
  detailKey: OnlineKey | null;
  /** The sentence for the announcer: a key of its own, or title and detail one after the other. It holds the starting value of a countdown, never a running one. */
  announce: { key: OnlineKey } | { compose: [OnlineKey, OnlineKey | null] };
  actions: StripAction[];
  /** The action drawn as the primary button, if any. */
  primary: StripAction | null;
  /** A state in which the app cannot go on without the player: the strip gets its heavy edge (shape, not colour). */
  needsUser: boolean;
  /** The Unix time in ms that the waiting step or the retry counts down to. */
  countdownTo: number | null;
}

const view = (v: Omit<StripView, 'needsUser' | 'countdownTo' | 'primary'> & Partial<Pick<StripView, 'needsUser' | 'countdownTo' | 'primary'>>): StripView => ({ needsUser: false, countdownTo: null, primary: null, ...v });

const OFFLINE = view({
  id: 'offline',
  titleKey: 'online.strip.offline.title',
  detailKey: 'online.strip.offline.detail',
  announce: { key: 'online.strip.offline.announce' },
  actions: ['go-online'],
  primary: 'go-online',
});

const FAILURE_DETAIL = {
  'network-tier': 'online.strip.activation_failed.network_tier',
  'consent-probe': 'online.strip.activation_failed.consent_probe',
  store: 'online.strip.activation_failed.store',
} as const satisfies Record<Exclude<ActivationFailure, 'shared-origin'>, OnlineKey>;

/**
 * `failure` is the result of the last activation click that failed (`load-network.ts`, `activationFailure()`): a tab that is offline shows it in place of the offline line, with "Try again"
 * (not for `shared-origin`, which offers no button). A tab that is `activating` or `online` shows its own state (UI spec, "States the gallery does not draw", rows "a failed Go online" and "a shared origin").
 */
export function stripViewOf(input: { activation: Activation; connection: ConnectionState | null; lobbyOnly: boolean; failure?: ActivationFailure | null }): StripView {
  const { activation, connection, lobbyOnly, failure = null } = input;
  if (failure !== null && (activation.kind === 'offline-default' || activation.kind === 'leaving')) {
    if (failure === 'shared-origin') {
      const compose: [OnlineKey, OnlineKey] = ['online.strip.shared_origin.title', 'online.strip.shared_origin.detail'];
      return view({ id: 'shared-origin', titleKey: compose[0], detailKey: compose[1], announce: { compose }, actions: [], needsUser: true });
    }
    const compose: [OnlineKey, OnlineKey] = ['online.strip.activation_failed.title', FAILURE_DETAIL[failure]];
    return view({ id: 'activation-failed', titleKey: compose[0], detailKey: compose[1], announce: { compose }, actions: ['try-again'], primary: 'try-again', needsUser: true });
  }
  if (activation.kind === 'offline-default' && activation.leaderGone) {
    return view({
      id: 'leader-gone',
      titleKey: 'online.strip.leader_gone.title',
      detailKey: 'online.strip.leader_gone.detail',
      announce: { key: 'online.strip.leader_gone.announce' },
      actions: ['go-online'],
      primary: 'go-online',
      needsUser: true,
    });
  }
  if (activation.kind === 'offline-default' || activation.kind === 'leaving') return OFFLINE;
  const connecting = view({ id: 'connecting', titleKey: 'online.strip.connecting.title', detailKey: null, announce: { key: 'online.strip.connecting.announce' }, actions: ['go-offline'] });
  if (activation.kind === 'activating' || connection === null) return connecting;
  const off: StripAction = 'go-offline';
  switch (connection.kind) {
    case 'off':
    case 'not-configured':
      return OFFLINE;
    case 'connecting':
    case 'idle': // no socket is open (consent, but no need holds): no drawn state, the title is "Connecting" (UI spec, flow 3, below table 3.1 to 3.5)
      return connecting;
    case 'delayed':
      return view({
        id: 'wait',
        titleKey: 'online.strip.wait.title',
        detailKey: 'online.strip.wait.detail',
        announce: { key: 'online.strip.wait.announce' },
        actions: [off],
        countdownTo: connection.readyAt,
      });
    case 'online': {
      const id = lobbyOnly ? 'online-lobby' : 'online';
      const key = lobbyOnly ? 'online_lobby' : 'online';
      return view({ id, titleKey: `online.strip.${key}.title`, detailKey: `online.strip.${key}.detail`, announce: { key: `online.strip.${key}.announce` }, actions: [off] });
    }
    case 'follower':
      return view({ id: 'follower', titleKey: 'online.strip.follower.title', detailKey: 'online.strip.follower.detail', announce: { key: 'online.strip.follower.announce' }, actions: ['play-here', off], primary: 'play-here' });
    case 'waiting':
      return view({
        id: 'lost',
        titleKey: 'online.strip.lost.title',
        detailKey: 'online.strip.lost.detail',
        announce: { key: 'online.strip.lost.announce' },
        actions: ['reconnect', off],
        primary: 'reconnect',
        needsUser: true,
        countdownTo: connection.retryAt,
      });
    case 'unreachable':
      return view({ id: 'unreachable', titleKey: 'online.strip.unreachable.title', detailKey: 'online.strip.unreachable.detail', announce: { key: 'online.strip.unreachable.announce' }, actions: ['reconnect', off], primary: 'reconnect', needsUser: true });
    case 'replaced':
      return view({ id: 'replaced', titleKey: 'online.strip.replaced.title', detailKey: 'online.strip.replaced.detail', announce: { key: 'online.strip.replaced.announce' }, actions: ['connect-this-tab', off], primary: 'connect-this-tab', needsUser: true });
    case 'ended': {
      const cause = connection.cause;
      const detail = `online.strip.ended.${cause === 'relay-limit' ? 'relay_limit' : cause}.detail` as OnlineKey;
      return view({
        id: cause,
        titleKey: 'online.strip.ended.title',
        detailKey: detail,
        announce: { compose: ['online.strip.ended.title', detail] },
        actions: ['reconnect', off],
        primary: 'reconnect',
        needsUser: true,
      });
    }
  }
}
