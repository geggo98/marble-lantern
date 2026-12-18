/**
 * The parts that the challenge screens share: the label "New game" or "Continued game", the rows of the rules, the board of a start position, the notice or line about the IP address, and the
 * remaining seconds as plain text.
 *
 * Origin: UI spec, flow 7 (states 7.1 to 7.29); the gallery (`core.py`: `kind_marker`, `preview`, `facts`, `countdown`; `flows_b.py`: `w_ip`, `ip_line`); owner decision R5 (a challenge says first whether
 * the game is new or continued, and a continued game shows its position); owner decision R3 and design rule 3 of the gallery (a remaining time is plain text, never a live region).
 * Limits: the preview replays the moves of the start position and judges none: the engine has checked them before a challenge goes out or comes in (game spec, rules 4 and 13).
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { Side } from '../../game/board-state';
import { goalCells, replay } from '../../game/board-state';
import { withCamps, withRows } from '../../game/variant';
import type { Variant } from '../../game/variant';
import { Board } from '../../ui/Board';
import { useT } from '../../ui/texts';
import { useOnlineT } from '../i18n/index';
import type { OnlineVariant } from '../game/types.ts';
import { Ico } from './icons';

export const variantOf = (v: OnlineVariant, players: 2 | 3 = 2): Variant => withCamps(withRows({ jump: v.jump, players }, v.rows), v.camps);

/** The first line of every challenge (owner decision R5): an outlined label with a plus for a new game, a solid label with a fork and the ply for a continued one. */
export function KindMarker({ kind, ply }: { kind: 'new' | 'continued'; ply: number }): React.JSX.Element {
  const { t } = useOnlineT();
  if (kind === 'new') {
    return (
      <p className="ml-ol-kind ml-ol-kind--new">
        <Ico name="new" />
        <span>{t('online.challenge.kind_new')}</span>
      </p>
    );
  }
  return (
    <p className="ml-ol-kind ml-ol-kind--continued">
      <Ico name="branch" />
      <span>{t('online.challenge.kind_continued')}</span>{' '}
      <span className="ml-ol-kind__ply">{t('online.challenge.kind_ply', { k: ply })}</span>
    </p>
  );
}

/** The rules of the game as rows; the texts of the values are those of the start dialog. `begins` adds the row "Who begins" (a new game only). */
export function GameFacts({ variant, begins }: { variant: OnlineVariant; begins?: string }): React.JSX.Element {
  const { t } = useOnlineT();
  const { t: tx } = useT();
  const rows: [string, string][] = [
    [t('online.challenge.game_rows.board'), tx(variant.rows === 4 ? 'start_rows_4' : 'start_rows_5')],
    [t('online.challenge.game_rows.jump'), tx(variant.jump === 'adjacent' ? 'start_jump_adjacent' : 'start_jump_long')],
    [t('online.challenge.game_rows.camps'), tx(variant.camps === 'closed' ? 'start_camps_closed' : variant.camps === 'open' ? 'start_camps_open' : 'start_camps_pass')],
  ];
  if (begins !== undefined) rows.push([t('online.challenge.game_rows.begins'), begins]);
  return (
    <dl className="ml-ol-facts">
      {rows.map(([a, b]) => (
        <div key={a}>
          <dt>{a}</dt>
          <dd>{b}</dd>
        </div>
      ))}
    </dl>
  );
}

const noMove = (): void => undefined;

/** The board of the start position, small and inert, with a text alternative and its ply in the corner. `localSeat` is the seat that this player takes: its marbles are amber, as in a game. */
export function BoardPreview({ variant, start, localSeat, players = 2 }: { variant: OnlineVariant; start: readonly number[]; localSeat: 0 | 1 | 2; players?: 2 | 3 }): React.JSX.Element {
  const { t } = useOnlineT();
  const { t: tx } = useT();
  const v = variantOf(variant, players);
  const aSide = localSeat as Side;
  // three players: the board is never turned, and each seat keeps its own marble (the local seat amber, the others blue and the third colour in seat order)
  const three = players === 3;
  const style = (seat: number): 'a' | 'b' | 'c' => (seat === localSeat ? 'a' : seat === (localSeat + 1) % 3 ? 'b' : 'c');
  return (
    <figure className="ml-ol-preview" role="img" aria-label={t('online.challenge.preview_label', { k: start.length })}>
      <div className="ml-ol-preview__board" inert>
        <Board
          owner={replay(start, v)}
          legal={[]}
          interactive={false}
          inert
          over
          aSide={aSide}
          rotated={!three && aSide === 0}
          {...(three ? { seatStyle: style, goals: goalCells(v).map((cells, seat) => ({ cells, style: style(seat) })) } : {})}
          plies={start.length}
          last={null}
          halo={[]}
          sideLabel={(s) => tx(s === aSide ? 'cell_side_a' : 'cell_side_b')}
          onMove={noMove}
        />
      </div>
      <figcaption className="ml-ol-preview__ply" aria-hidden="true">
        {t('online.challenge.preview_ply', { k: start.length })}
      </figcaption>
    </figure>
  );
}

export type IpMode = 'first' | 'direct' | 'hidden' | 'global';

/** W-IP before the first game with a contact (with the box), or the one line of the stored choice (rows S7 and S8 of ADR 0007); the global setting shows no notice. */
export function IpBlock(props: { mode: IpMode; name: string; hide: boolean; onHide: (hide: boolean) => void; onChange: () => void }): React.JSX.Element {
  const { t } = useOnlineT();
  const id = useId(); // two notices on one screen (a game of three) need two boxes with two labels
  if (props.mode === 'first') {
    return (
      <div className="ml-ol-ip">
        <h3 className="ml-ol-ip__title">{t('online.ip.title', { name: props.name })}</h3>
        <p className="ml-ol-small">{t('online.ip.notice.text', { name: props.name })}</p>
        <label className="ml-ol-check" htmlFor={id}>
          <input type="checkbox" id={id} checked={props.hide} onChange={(e) => props.onHide(e.currentTarget.checked)} />
          <span>{t('online.ip.box', { name: props.name })}</span>
        </label>
        <p className="ml-ol-muted">{t('online.ip.notice.relay')}</p>
      </div>
    );
  }
  const key = props.mode === 'direct' ? 'online.ip.line_direct' : props.mode === 'hidden' ? 'online.ip.line_hidden' : 'online.ip.line_global';
  return (
    <p className="ml-ol-line">
      <Ico name={props.mode === 'direct' ? 'direct' : 'relay'} />
      <span>{t(key, { name: props.name })}</span>
      <button type="button" className="ml-ol-linkbtn" onClick={props.onChange}>
        {t('online.ip.change')}
      </button>
    </p>
  );
}

/** The seconds until `answerBy`, counted down once a second; never below zero. Plain text for the screen, never for the announcer. */
export function useSecondsLeft(answerBy: number, clock: () => number = Date.now): number {
  const c = useRef(clock).current;
  const [now, setNow] = useState(() => c());
  useEffect(() => {
    setNow(c());
    const id = setInterval(() => setNow(c()), 1000);
    return () => clearInterval(id);
  }, [c]);
  return Math.max(0, Math.ceil((answerBy - now) / 1000));
}

/** Calls `announce` once with the sentence of the first render (the starting value of a countdown, design rule 3 of the gallery). */
export function useAnnounceOnce(sentence: string, announce: ((s: string) => void) | undefined): void {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    announce?.(sentence);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, with the sentence of the first render
  }, []);
}
