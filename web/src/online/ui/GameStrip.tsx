/**
 * The strip of the game screen: one row of a fixed height above the board, with an icon, a short title and the controls of the state.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Shared components" (`GameStrip`), flow 8, "The sync indicator" and criteria 38, 39, 61 to 63; the gallery (`core.py`, `game_conn()`): a region named
 * by its title, the icon, the title of at most two lines, one action slot; the explanation of a state stands in the note below the action bar (`GameNote`), so no change of state moves the board.
 * Rationale: the seconds of the connect delay are plain text in the title, never in a live region (design rule 3); the page's one announcer gets one sentence per change of state from the bridge.
 * "Rebuild connection" that waits for the budget stays in its slot with `aria-disabled` (a click adds nothing, and the control keeps its focus); the sync icon turns only while the motion is allowed
 * (the stylesheet stops it under `prefers-reduced-motion: reduce`).
 * Limits: a game of three people has one such row per link; their layout is slice 7.
 */
import { useId, useRef } from 'react';
import { useOnlineT } from '../i18n/index';
import { useSecondsLeft } from './challenge-parts';
import type { GameStripView, StripLine } from './game-strip-state';
import { Ico, Ring } from './icons';

export interface GameStripProps {
  view: GameStripView;
  /** The name of a contact, as the store has it. */
  nameOf: (contactId: string) => string;
  clock?: () => number;
  onReconnect: (contactId: string) => void;
  onRebuild: (contactId: string) => void;
  onContactPage: (contactId: string) => void;
}

function Line(props: Omit<GameStripProps, 'view'> & { line: StripLine }): React.JSX.Element {
  const { line } = props;
  const { t, tn } = useOnlineT();
  const titleId = useId();
  const seconds = useSecondsLeft(line.countdownTo ?? 0, props.clock);
  const total = useRef(seconds); // the starting value of this wait: the ring fills towards it
  const name = props.nameOf(line.contactId);
  const title = line.id === 'wait' ? tn('online.game.strip.wait.title', seconds, { name }) : t(line.titleKey, { name });
  return (
    <section className="ml-ol-conn ml-ol-conn--game" aria-labelledby={titleId} data-state={line.id} {...(line.needsUser ? { 'data-needs-user': '' } : {})}>
      <span className="ml-ol-conn__icon">
        {line.id === 'wait' ? <Ring seconds={seconds} fraction={total.current > 0 ? 1 - seconds / total.current : 1} /> : <Ico name={line.icon} spin={line.id === 'sync'} />}
      </span>
      <span className="ml-ol-conn__text">
        <span className="ml-ol-conn__title" id={titleId}>
          {title}
        </span>
      </span>
      <div className="ml-ol-conn__act">
        {line.reconnect && (
          <button type="button" className="ml-btn ml-btn--primary" onClick={() => props.onReconnect(line.contactId)}>
            <Ico name="reconnect" />
            <span>{t('online.game.reconnect')}</span>
          </button>
        )}
        {line.contactPage && (
          <a
            className="ml-btn"
            href="#/online"
            onClick={(e) => {
              e.preventDefault();
              props.onContactPage(line.contactId);
            }}
          >
            <span>{t('online.game.contact_page')}</span>
          </a>
        )}
        {line.rebuild !== null && (
          <button
            type="button"
            className="ml-btn"
            {...(line.rebuild === 'waiting' ? { 'aria-disabled': 'true' as const } : {})}
            onClick={() => {
              if (line.rebuild === 'ready') props.onRebuild(line.contactId);
            }}
          >
            <Ico name="reconnect" />
            <span>{t('online.game.rebuild')}</span>
          </button>
        )}
      </div>
    </section>
  );
}

export function GameStrip({ view, ...rest }: GameStripProps): React.JSX.Element {
  return (
    <>
      {view.lines.map((line) => (
        <Line key={`${line.contactId}:${line.id === 'wait' ? 'wait' : 'line'}`} line={line} {...rest} />
      ))}
    </>
  );
}
