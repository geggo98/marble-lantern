/**
 * The connection strip: the fixed element of owner decisions D10 (the waiting step) and D11 (reconnect and go offline), on every screen that holds the connection.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Components that show states of both tiers" and flows 1, 3 and 10, criteria 15 to 17; the gallery (`core.py`, `conn()`):
 * a region named by its title, an icon, a title, a detail and a button slot that is always there; ADR 0007 W-WAIT, W-ENDED, W-TAB.
 * Rationale: a countdown inside a live region would interrupt a screen reader every second (WCAG 2.1 SC 4.1.3); the strip is therefore a region, not a live region, and the page's one
 * announcer gets one sentence per change of state, with the starting value of a countdown.
 * Limits: a local-tier shell: it takes the network part as props (`connection`, callbacks) and imports `ConnectionState` as a type only.
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { Activation, ActivationFailure } from '../gate.ts';
import type { ConnectionState } from '../gate.ts';
import { useOnlineT } from '../i18n/index';
import { Ico, Lantern, Ring } from './icons';
import { stripViewOf } from './strip-state';
import type { StripAction, StripId } from './strip-state';
import { formatLocalTime, nextUtcMidnight } from './time';

export interface ConnectionStripProps {
  activation: Activation;
  /** `null` until `goOnline()` returned a session. */
  connection: ConnectionState | null;
  lobbyOnly?: boolean;
  /** The failure of the last activation click (`activationFailure()` of `load-network.ts`); a tab that is offline shows it in place of the offline line. */
  failure?: ActivationFailure | null;
  /** The compact form under the title of the invite, comparison and challenge screens. */
  compact?: boolean;
  /** The clock of the countdown (default: `Date.now`). */
  clock?: () => number;
  /** The time zone of the relay-limit time (default: the device's). */
  timeZone?: string;
  /** Called once per change of state with the sentence for the page's announcer. */
  onAnnounce?: (sentence: string) => void;
  onGoOnline: () => void;
  onGoOffline: () => void;
  onReconnect: () => void;
  onPlayHere: () => void;
  onConnectThisTab: () => void;
}

/** A wait longer than this many seconds is drawn in dashes ("longer than usual", state 3.2: a shape, not a colour). */
const BUSY_AFTER_S = 3;

function useNow(clock: () => number, running: boolean): number {
  const [now, setNow] = useState(() => clock());
  useEffect(() => {
    if (!running) return undefined;
    setNow(clock());
    const id = setInterval(() => setNow(clock()), 1000);
    return () => clearInterval(id);
  }, [running, clock]);
  return now;
}

const LABEL: Record<StripAction, 'online.strip.go_online' | 'online.strip.activation_failed.retry' | 'online.strip.go_offline' | 'online.strip.reconnect' | 'online.strip.play_here' | 'online.strip.connect_this_tab'> = {
  'go-online': 'online.strip.go_online',
  'try-again': 'online.strip.activation_failed.retry',
  'go-offline': 'online.strip.go_offline',
  reconnect: 'online.strip.reconnect',
  'play-here': 'online.strip.play_here',
  'connect-this-tab': 'online.strip.connect_this_tab',
};

const ICON_STATE: Partial<Record<StripId, 'off' | 'on' | 'out'>> = {
  offline: 'off',
  'leader-gone': 'off',
  online: 'on',
  'online-lobby': 'on',
  follower: 'on',
  lost: 'out',
  unreachable: 'out',
  idle: 'out',
  traffic: 'out',
  delay: 'out',
  'relay-limit': 'out',
  replaced: 'out',
};

export function ConnectionStrip(props: ConnectionStripProps): React.JSX.Element {
  const { activation, connection, lobbyOnly = false, failure = null, compact = false, onAnnounce } = props;
  const { t, language } = useOnlineT();
  const titleId = useId();
  const clock = useRef(props.clock ?? Date.now).current;
  const view = stripViewOf({ activation, connection, lobbyOnly, failure });
  const counting = view.countdownTo !== null;
  const now = useNow(clock, counting);
  const seconds = view.countdownTo === null ? 0 : Math.max(0, Math.ceil((view.countdownTo - now) / 1000));
  // The starting value of this countdown: taken when the state begins, never again while it lasts.
  const total = useRef<{ id: StripId; to: number | null; seconds: number }>({ id: view.id, to: view.countdownTo, seconds });
  if (total.current.id !== view.id || total.current.to !== view.countdownTo) {
    // a new state, or a new wait of the same state (a new `readyAt`): its first value is its starting value
    total.current = { id: view.id, to: view.countdownTo, seconds: view.countdownTo === null ? 0 : Math.max(0, Math.ceil((view.countdownTo - clock()) / 1000)) };
  }
  const start = total.current.seconds;
  const timeText = (): string => formatLocalTime(nextUtcMidnight(clock()), language, props.timeZone);
  const fill = (key: Parameters<typeof t>[0], n: number): string => t(key, { n, time: timeText() });
  const sentence = (): string =>
    'key' in view.announce ? fill(view.announce.key, start) : view.announce.compose.map((k) => (k === null ? '' : fill(k, start))).filter((s) => s !== '').join('. ');

  // one sentence per change of state (or of a new wait), with the starting value; the running seconds never go here
  const announced = useRef<string | null>(null);
  const announceKey = `${view.id}|${view.countdownTo ?? ''}|${language}`;
  useEffect(() => {
    if (announced.current === announceKey) return;
    announced.current = announceKey;
    onAnnounce?.(sentence());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the sentence is a function of the key
  }, [announceKey]);

  const iconState = ICON_STATE[view.id];
  const busy = view.id === 'wait' && start > BUSY_AFTER_S;
  const detail = view.detailKey ? fill(view.detailKey, seconds) : '';
  const handler: Record<StripAction, () => void> = {
    'go-online': props.onGoOnline,
    'try-again': props.onGoOnline, // "Try again" is an activation click like "Go online"
    'go-offline': props.onGoOffline,
    reconnect: props.onReconnect,
    'play-here': props.onPlayHere,
    'connect-this-tab': props.onConnectThisTab,
  };
  return (
    <section
      className={compact ? 'ml-ol-conn ml-ol-conn--compact' : 'ml-ol-conn'}
      aria-labelledby={titleId}
      data-state={view.id}
      {...(view.needsUser ? { 'data-needs-user': '' } : {})}
      {...(busy ? { 'data-busy': '' } : {})}
    >
      <span className="ml-ol-conn__icon">
        {view.id === 'wait' ? <Ring seconds={seconds} fraction={start > 0 ? 1 - seconds / start : 1} /> : iconState ? <Lantern state={iconState} /> : <Ico name="wait" />}
      </span>
      <span className="ml-ol-conn__text">
        <span className="ml-ol-conn__title" id={titleId}>
          {t(view.titleKey)}
        </span>
        {detail !== '' && (
          <span className="ml-ol-conn__detail">
            {view.id === 'wait' ? (
              <span className="ml-ol-wait">
                {detail}
                <progress className="ml-ol-progress" max={start} value={Math.max(0, start - seconds)} aria-hidden="true" />
              </span>
            ) : (
              detail
            )}
          </span>
        )}
      </span>
      <div className="ml-ol-conn__act">
        {view.actions.map((a) => (
          <button key={a} type="button" className={a === view.primary ? 'ml-btn ml-btn--primary' : 'ml-btn'} onClick={handler[a]}>
            {a === 'reconnect' && <Ico name="reconnect" />}
            <span>{t(LABEL[a])}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
