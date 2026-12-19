// The cards of the play screen: status bar, controls, engine card, figures of the last engine move, move list,
// loading card, result card, error card. Class names are those of design/mockup.html.
import { isNetEngine } from '../engines/engine';
import type { ChooseResult, EngineInfo, Progress } from '../engines/engine';
import type { EngineWarning } from '../engines/warnings';
import { Icon, Swatch, Tag } from './primitives';
import { NetWarnings } from './net-warnings';
import type { WarningAction } from './net-warnings';
import type { SideStyle } from './primitives';
import { notation } from './board-model';
import type { MoveDescription } from './board-model';
import { useLive } from './live-regions';
import { useT } from './texts';
import type { TextKey } from './texts';

export const NODE_LEVELS = [1000, 5000, 20000, 100000, 500000] as const;
export const DEFAULT_LEVEL = 2;

export function levelKey(level: number): TextKey {
  if (level >= NODE_LEVELS.length) return 'level_custom'; // a custom node budget (skill/level.ts)
  return `level_${level + 1}` as TextKey;
}

export function StatusBar(props: {
  state: 'ready' | 'thinking';
  style: SideStyle;
  text: string;
  ply: number;
  limit: number;
}): React.JSX.Element {
  const { t } = useT();
  const live = useLive();
  return (
    <div className="ml-status" data-state={props.state} {...live}>
      <span className="ml-status__who">
        <Swatch style={props.style} />
        <span>{props.text}</span>
      </span>
      <span className="ml-status__ply">
        {t('ply')} {props.ply}/{props.limit}
      </span>
      {props.state === 'thinking' && <span className="ml-status__bar" aria-hidden="true" />}
    </div>
  );
}

export interface ControlsProps {
  disabled: boolean;
  canUndo: boolean;
  demoRunning: boolean;
  onNewGame: () => void;
  onUndo: () => void;
  onSwap: () => void;
  onDemo: () => void;
  /** The swap button is offered (default true): not with two human seats (hot-seat). */
  canSwap?: boolean;
  /** 'secondary': only swap sides and the demo; undo and new game stand in the bottom bar of a small screen. */
  part?: 'all' | 'secondary';
}

/** The app's "New game": in an online game it stands next to the game's own buttons and asks first (UI spec, criterion 41). */
export function NewGameButton(props: { disabled: boolean; onClick: () => void }): React.JSX.Element {
  const { t } = useT();
  return (
    <button type="button" className="ml-btn ml-btn--primary" disabled={props.disabled} onClick={props.onClick}>
      <Icon name="plus" />
      <span>{t('new_game')}</span>
    </button>
  );
}

export function Controls(props: ControlsProps): React.JSX.Element {
  const { t } = useT();
  return (
    <div className="ml-controls">
      {props.part !== 'secondary' && (
        <>
          <NewGameButton disabled={props.disabled} onClick={props.onNewGame} />
          <button type="button" className="ml-btn" disabled={props.disabled || !props.canUndo} onClick={props.onUndo}>
            <Icon name="undo" />
            <span>{t('undo')}</span>
          </button>
        </>
      )}
      {props.canSwap !== false && (
        <button type="button" className="ml-btn" disabled={props.disabled || props.demoRunning} onClick={props.onSwap}>
          <Icon name="swap" />
          <span>{t('swap_sides')}</span>
        </button>
      )}
      <button type="button" className="ml-btn" disabled={props.disabled && !props.demoRunning} onClick={props.onDemo}>
        <Icon name="play" />
        <span>{props.demoRunning ? t('demo_stop') : t('demo')}</span>
      </button>
    </div>
  );
}

const RUNTIME_TAG: Record<EngineInfo['runtime'], string> = { wasm: 'Wasm', 'wasm-gc': 'Wasm GC', js: 'JS', server: 'JVM' };
export const runtimeTag = (runtime: EngineInfo['runtime']): string => RUNTIME_TAG[runtime];

export function EngineCard(props: {
  info: EngineInfo | null;
  level: number;
  onChange: () => void;
  /** Warnings of the net engine in use. Only their codes reach the DOM, as data-net-warnings (a hook for the e2e specs). */
  warnings?: readonly EngineWarning[];
  /** Net engines: the simulations per move and what plays the moves; they replace the node line. */
  net?: { sims: number; backend: 'wasm' | 'webgpu' | 'random' };
  /** The buttons of the warnings (choose a model: open the sheet; retry: load the model again). */
  onWarningAction?: Partial<Record<WarningAction, () => void>>;
  /** Adaptive strength: the line that replaces the level line ("Adaptive (currently Easy+) · Considerate"). */
  adaptiveText?: string | undefined;
  /** A play style other than classic on a manual level: its name, shown after the node line. */
  styleText?: string | undefined;
}): React.JSX.Element {
  const { t, n } = useT();
  const isNet = !!props.info && isNetEngine(props.info.id);
  const netWarnings = props.info && isNetEngine(props.info.id) && props.warnings ? props.warnings.map((w) => w.code).join(',') : undefined;
  return (
    <section className="ml-card ml-engine" aria-label={t('engine_heading')} {...(netWarnings === undefined ? {} : { 'data-net-warnings': netWarnings })}>
      <div className="ml-engine__head">
        <div>
          <p className="ml-kicker">{t('engine_heading')}</p>
          <h2 className="ml-card__title">{props.info ? t(props.info.labelKey as TextKey) : '—'}</h2>
        </div>
        {props.info && (
          <span className="ml-engine__tags">
            <Tag>{props.info.language}</Tag>
            <Tag>{runtimeTag(props.info.runtime)}</Tag>
          </span>
        )}
      </div>
      {isNet ? (
        <p className="ml-engine__level" data-net-level>
          <span>{t('net.sims.label')}</span>
          <strong>{n(props.net?.sims ?? 0)}</strong>
          {props.net && <Tag>{t(`net.backend.${props.net.backend}` as TextKey)}</Tag>}
        </p>
      ) : props.adaptiveText ? (
        <p className="ml-engine__level" data-engine-adaptive>
          <span>{props.adaptiveText}</span>
        </p>
      ) : (
        <p className="ml-engine__level">
          <span>{t(levelKey(props.level))}</span>
          <strong>{n(NODE_LEVELS[props.level] ?? props.level)}</strong>
          <span>{t('nodes_per_move')}</span>
          {props.styleText && <span data-engine-style>· {props.styleText}</span>}
        </p>
      )}
      {isNet && props.warnings && props.warnings.length > 0 && <NetWarnings warnings={props.warnings} {...(props.onWarningAction ? { onAction: props.onWarningAction } : {})} />}
      <button type="button" className="ml-btn" aria-haspopup="dialog" onClick={props.onChange}>
        <Icon name="tune" />
        <span>{t('engine_change')}</span>
      </button>
    </section>
  );
}

export function Telemetry(props: { result: ChooseResult | null; stale: boolean }): React.JSX.Element | null {
  const { t, n } = useT();
  const r = props.result;
  if (!r) return null;
  return (
    <dl
      className="ml-card ml-telemetry"
      aria-label={t('last_engine_move')}
      {...(props.stale ? { 'data-stale': 'true' } : {})}
      // Net engines: what really played the move (wasm, webgpu or random); a hook for the e2e specs, no visible effect.
      {...(r.net ? { 'data-net-backend': r.net.backend } : {})}
    >
      {/* A net engine has no node count, depth or classical score: its result.score is a mean value in [-1, 1], not shown. */}
      <div className="ml-telemetry__cell">
        <dt className="ml-kicker">{r.net ? t('net.sims.label') : t('nodes')}</dt>
        <dd className="ml-telemetry__value">{n(r.net ? r.net.sims : r.nodes)}</dd>
      </div>
      <div className="ml-telemetry__cell">
        <dt className="ml-kicker">{t('time')}</dt>
        <dd className="ml-telemetry__value">
          {n(Math.round(r.ms))} <small>ms</small>
        </dd>
      </div>
      {r.net ? (
        <div className="ml-telemetry__cell">
          <dt className="ml-kicker">{t('net.backend.label')}</dt>
          <dd className="ml-telemetry__value">
            <Tag>{t(`net.backend.${r.net.backend}` as TextKey)}</Tag>
          </dd>
        </div>
      ) : (
      <>
      <div className="ml-telemetry__cell">
        <dt className="ml-kicker">{t('depth')}</dt>
        <dd className="ml-telemetry__value">{r.raceMove ? '–' : n(r.depth)}</dd>
      </div>
      <div className="ml-telemetry__cell">
        <dt className="ml-kicker">{t('source')}</dt>
        <dd className="ml-telemetry__value">
          <Tag solid={r.raceMove}>{r.raceMove ? t('src_race') : t('src_search')}</Tag>
        </dd>
      </div>
      </>
      )}
    </dl>
  );
}

export function MoveList(props: {
  moves: readonly MoveDescription[];
  styleOf: (side: number) => SideStyle;
  defaultOpen: boolean;
  /** Moves per row: one round of the game (2 or 3 players). */
  perRow?: number;
  /** Full ranking: the rank text of the seat that finished with move number `index` (0-based), e.g. the text of 1st place. */
  ranks?: ReadonlyMap<number, string>;
  /** An online game: after the move with that index, its mark (UI spec, slot `moveMark`). Absent offline. */
  mark?: ((index: number) => React.ReactNode) | undefined;
  /** An online game: a line below the list (UI spec, slot `moveListNote`). Absent offline. */
  note?: React.ReactNode;
}): React.JSX.Element {
  const per = props.perRow ?? 2;
  const { t } = useT();
  const rows: MoveDescription[][] = [];
  props.moves.forEach((m, i) => {
    if (i % per === 0) rows.push([m]);
    else rows[rows.length - 1]!.push(m);
  });
  const lastIndex = props.moves.length - 1;
  return (
    <details className="ml-card ml-moves" {...(props.defaultOpen ? { open: true } : {})}>
      <summary className="ml-moves__summary">
        <span>{t('moves_heading')}</span>
        <Tag>{props.moves.length}</Tag>
      </summary>
      <ol className="ml-moves__list" tabIndex={0}>
        {rows.map((row, r) => (
          <li key={r} className="ml-moves__row">
            <span className="ml-moves__no">{r + 1}.</span>
            {row.map((m, c) => (
              <span key={c} className="ml-moves__move" {...(r * per + c === lastIndex ? { 'aria-current': 'true' as const } : {})}>
                <Swatch style={props.styleOf(m.side)} />
                {notation(m).split(/([›»])/).map((part, i) =>
                  part === '»' ? (
                    <span key={i} className="ml-moves__jump">»</span>
                  ) : (
                    part
                  ),
                )}
                {props.ranks?.has(r * per + c) && <Tag solid>{props.ranks.get(r * per + c)}</Tag>}
                {props.mark?.(r * per + c)}
              </span>
            ))}
            {row.length === 1 && per === 2 && <span />}
          </li>
        ))}
      </ol>
      {props.note}
    </details>
  );
}

const PHASES: Progress['phase'][] = ['fetch', 'inflate', 'verify', 'instantiate', 'table'];

export function mb(bytes: number, n: (v: number) => string): string {
  return `${n(Math.round(bytes / 10_000) / 100)} MB`;
}

export function LoadingCard(props: { engineLabel: string; progress: Progress | null }): React.JSX.Element {
  const { t, n } = useT();
  const current = props.progress ? PHASES.indexOf(props.progress.phase) : -1;
  const fraction =
    props.progress && props.progress.total > 0 ? Math.min(1, props.progress.loaded / props.progress.total) : 0;
  const percent = Math.round(((Math.max(current, 0) + fraction) / PHASES.length) * 100);
  return (
    <section className="ml-card ml-loading" aria-busy="true">
      <div>
        <p className="ml-kicker">{props.engineLabel}</p>
        <h2 className="ml-card__title">{t('loading_title')}</h2>
      </div>
      <div
        className="ml-progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label={t('loading_title')}
      >
        <div className="ml-progress__fill" style={{ width: `${percent}%` }} />
      </div>
      <ol className="ml-phases">
        {PHASES.map((phase, i) => {
          const state = i < current ? 'done' : i === current ? 'active' : 'pending';
          const detail =
            state === 'active' && props.progress && phase === 'fetch' && props.progress.total > 0
              ? `${mb(props.progress.loaded, n)} / ${mb(props.progress.total, n)}`
              : '';
          return (
            <li key={phase} className="ml-phase" data-state={state} {...(state === 'active' ? { 'aria-current': 'step' as const } : {})}>
              {state === 'done' ? <Icon name="check" /> : state === 'active' ? <span className="ml-spinner" /> : <span className="ml-phase__dot" />}
              <span>{t(`phase_${phase}` as TextKey)}</span>
              <span className="ml-data">{detail}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function ResultCard(props: {
  winner: SideStyle | null;
  headline: string;
  plies: number;
  distances?: { style: SideStyle; label: string; value: number; ahead: boolean }[];
  note?: string;
  /** The marker of the leading row (default: "ahead"; three players: "closest"). */
  leadText?: string | undefined;
  /** Present on a small screen, where the card lies over the board: a close button. */
  onClose?: (() => void) | undefined;
  /** Full ranking: the seats by rank, first place first; `value` is the distance of a seat that still played when the game ended. */
  ranking?: { style: SideStyle; label: string; rank: string; value?: number }[];
  /** The estimated distance of the result (docs/web-ui.md, "Distance of the result"): a line while it is computed, then its text. Absent: no line. */
  distance?: { state: 'estimating' } | { state: 'done'; text: string } | undefined;
  /** Present when "Play on for 2nd place" is offered (a three-player win under first-winner rules). */
  onPlayOn?: (() => void) | undefined;
  /** Adaptive strength: what the game did to the rating ("Next game: slightly stronger"), the recent record, or why it did not count. */
  strengthLines?: { kind: 'next' | 'recent' | 'not-counted'; text: string }[] | undefined;
}): React.JSX.Element {
  const { t, n } = useT();
  return (
    <section className="ml-card ml-result" role="status">
      <h2 className="ml-result__headline">
        {props.winner && <Swatch style={props.winner} />}
        <span>{props.headline}</span>
      </h2>
      {props.onClose && (
        <button type="button" className="ml-btn ml-btn--icon ml-btn--quiet ml-result__close" aria-label={t('result_close')} data-result-close onClick={props.onClose}>
          <Icon name="close" />
        </button>
      )}
      <p className="ml-result__meta">
        {props.note ?? t('result_after')} <span className="ml-data">{n(props.plies)}</span> {t('plies')}
      </p>
      {props.distance && (
        <p className="ml-result__distance" data-result-distance={props.distance.state}>
          {props.distance.state === 'estimating' ? t('result_distance_estimating') : props.distance.text}
        </p>
      )}
      {props.strengthLines?.map((l) => (
        <p key={l.kind} className="ml-result__strength" data-result-strength={l.kind}>
          {l.text}
        </p>
      ))}
      {props.ranking && (
        <ol className="ml-score ml-ranking" aria-label={t('ranking_heading')}>
          {props.ranking.map((r, i) => (
            <li key={r.label} className="ml-score__row" data-rank={i + 1} {...(i === 0 ? { 'data-ahead': 'true' } : {})}>
              <Swatch style={r.style} />
              <span>
                <span className="ml-ranking__rank">{r.rank}</span> · {r.label}
              </span>
              <span className="ml-score__value">{r.value === undefined ? '' : n(r.value)}</span>
            </li>
          ))}
        </ol>
      )}
      {props.onPlayOn && (
        <div className="ml-result__actions">
          <button type="button" className="ml-btn" data-play-on onClick={props.onPlayOn}>
            <Icon name="play" />
            <span>{t('play_on')}</span>
          </button>
        </div>
      )}
      {props.distances && (
        <div className="ml-score" role="list" aria-label={t('distance_heading')}>
          {props.distances.map((d) => (
            <div key={d.label} className="ml-score__row" role="listitem" {...(d.ahead ? { 'data-ahead': 'true' } : {})}>
              <Swatch style={d.style} />
              <span>
                {d.label}
                {d.ahead ? ` · ${props.leadText ?? t('ahead')}` : ''}
              </span>
              <span className="ml-score__value">{n(d.value)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export interface AlertAction {
  label: string;
  primary?: boolean;
  onClick: () => void;
}

export function AlertCard(props: { title: string; body: string; code: string; actions: AlertAction[] }): React.JSX.Element {
  return (
    <section className="ml-alert" role="alert">
      <Icon name="alert" />
      <div className="ml-alert__body">
        <h2 className="ml-alert__title">{props.title}</h2>
        <p>{props.body}</p>
        <p className="ml-alert__code">{props.code}</p>
        <div className="ml-alert__actions">
          {props.actions.map((a) => (
            <button key={a.label} type="button" className={a.primary ? 'ml-btn ml-btn--primary' : 'ml-btn'} onClick={a.onClick}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

/** The seats of a three-player game: marble, name and whose turn it is. */
export function SeatsCard(props: {
  seats: readonly { style: SideStyle; name: string; onMove: boolean; rank?: string; seat?: number }[];
  hotSeat: boolean;
  /** An online game: next to each name, the help badge of that seat (UI spec, slot `seatBadge`). Absent offline. */
  badge?: ((seat: number) => React.ReactNode) | undefined;
}): React.JSX.Element {
  const { t } = useT();
  return (
    <section className="ml-card ml-seats" aria-label={t('seats_heading')}>
      <p className="ml-kicker">{t('seats_heading')}</p>
      <ul className="ml-seats__list">
        {props.seats.map((seat, index) => (
          <li key={`${index}:${seat.name}`} className="ml-seats__row" {...(seat.rank !== undefined ? { 'data-rank-text': seat.rank } : {})} {...(seat.onMove ? { 'aria-current': 'true' as const, 'data-on-move': '' } : {})}>
            <Swatch style={seat.style} />
            <span>{seat.name}</span>
            {props.badge?.(seat.seat ?? index)}
            {seat.rank !== undefined && <Tag solid>{seat.rank}</Tag>}
            {seat.onMove && <Tag solid>{t('seat_on_move')}</Tag>}
          </li>
        ))}
      </ul>
      {props.hotSeat && <p className="ml-hint">{t('hotseat_note')}</p>}
    </section>
  );
}
