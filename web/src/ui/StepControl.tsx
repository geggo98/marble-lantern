// The step control of "Continue this game?": a small board of the chosen ply and the buttons Back and Forward (UI spec, flow 11, states 11.1, 11.2 and 12.8; the game spec, "Continuing a position", row "Move number").
// Origin: the gallery (`web/design/online/11-continue.html`, `.ml-ol-pick`: figure with the board, the group of `<output>` and the two buttons); `choosablePlies` of `web/src/game/continuation.ts` (a position with an
// outcome cannot be chosen).
// Rationale: the value is an `<output>`, so that a screen reader hears it after each step; the board is a picture with a text alternative and takes no move. Back and Forward are real buttons that are `disabled` at the ends
// (the gallery draws Forward disabled).
// Amended after the review of slice 5: they are `aria-disabled`, not `disabled`. A button that is `disabled` while it holds the focus drops the focus to <body> (SC 2.4.3; measured in Chromium 156), and the dialog's Tab handler
// no longer sees the keys. The click is ignored at the end, as in the rules panel's reset button.
// Limits: eager shell file (the dialog serves every two-player link, also in an offline build). It holds no online text. The board has no orientation of a player: side 0 stands at the bottom.
import { useId, useMemo } from 'react';
import { replay } from '../game/board-state';
import { choosablePlies } from '../game/continuation';
import type { Variant } from '../game/variant';
import { Board } from './Board';
import { useT } from './texts';

const noMove = (): void => undefined;

function Chevron({ dir }: { dir: 'back' | 'forward' }): React.JSX.Element {
  return (
    <svg className="ml-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={dir === 'back' ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6'} />
    </svg>
  );
}

/** The position after `ply` moves; a move that no piece can make shows the start position (the engine rejects such a history when the game loads). */
function ownersAt(moves: readonly number[], ply: number, variant: Variant): Int8Array {
  try {
    return replay(moves.slice(0, ply), variant);
  } catch (e) {
    if (e instanceof RangeError) return replay([], variant);
    throw e;
  }
}

export interface StepControlProps {
  moves: readonly number[];
  variant: Variant;
  ply: number;
  onPly: (ply: number) => void;
}

export function StepControl({ moves, variant, ply, onPly }: StepControlProps): React.JSX.Element {
  const { t } = useT();
  const labelId = useId();
  const plies = useMemo(() => choosablePlies({ moves, variant }), [moves, variant]);
  const at = plies.indexOf(ply);
  const atStart = at <= 0;
  const atEnd = at < 0 || at >= plies.length - 1;
  const owner = useMemo(() => ownersAt(moves, ply, variant), [moves, ply, variant]);
  return (
    <div className="ml-start__pick">
      <figure className="ml-start__preview" role="img" aria-label={t('link_position', { k: ply })}>
        <div className="ml-start__board" inert>
          <Board
            owner={owner}
            legal={[]}
            interactive={false}
            inert
            over
            aSide={0}
            rotated={false}
            plies={ply}
            last={null}
            halo={[]}
            sideLabel={(s) => t(s === 0 ? 'cell_side_a' : 'cell_side_b')}
            onMove={noMove}
          />
        </div>
        <figcaption className="ml-start__preview-ply" aria-hidden="true">
          {t('link_ply', { k: ply })}
        </figcaption>
      </figure>
      <span className="ml-visually-hidden" id={labelId}>
        {t('link_step_label')}
      </span>
      <div className="ml-start__stepper" role="group" aria-labelledby={labelId}>
        <output className="ml-start__stepper-value">{t('link_ply_of', { k: ply, n: moves.length })}</output>
        <button type="button" className="ml-btn ml-start__stepper-back" data-choice="step-back" aria-disabled={atStart} onClick={() => {
          if (!atStart) onPly(plies[at - 1]!);
        }}>
          <Chevron dir="back" />
          <span>{t('link_step_back')}</span>
        </button>
        <button type="button" className="ml-btn ml-start__stepper-fwd" data-choice="step-forward" aria-disabled={atEnd} onClick={() => {
          if (!atEnd) onPly(plies[at + 1]!);
        }}>
          <span>{t('link_step_forward')}</span>
          <Chevron dir="forward" />
        </button>
      </div>
    </div>
  );
}
