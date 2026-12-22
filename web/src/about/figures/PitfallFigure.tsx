// The pitfall figure (figure 8.2): "proved, and still wrong". Panel 1 replays the abort of a pairing step by step and lets a reader of the view
// look at it between any two steps, for the code before commit 77ae02a, the first fix (77ae02a) and the current code (with the fixes of
// 2026-12-22), with and without a failed delete. Panel 2 shows nested boxes: what a proof covers, where the faults of the section sat, and what
// the pairing model still leaves out.
//
// How it is driven: by precomputed data, not by the pairing code. The offline build may hold no code of web/src/online/ (scripts/web/build.zsh,
// check 6), and the Info part is in that build. The cases in ../data/pairing-abort.json are a cut of the traces of the Dafny model of the abort
// (web/src/online/contacts/testing/pairing-figure.ts); web/src/online/contacts/pairing-figure.test.ts fails when the file and the traces
// differ. The figure decides nothing about the pairing: pitfall-model.ts only lays the recorded observations out.
//
// Motion: only the kit's stepper playback and a short colour transition; under reduced motion nothing moves and the kit shows no play button.
import { useEffect, useId, useMemo, useState } from 'react';
import data from '../data/pairing-abort.json';
import { makeAboutCatalog } from '../i18n/catalog';
import type { SameKeys } from '../i18n/catalog';
import { Chip, Figure, Legend, LegendItem, Manipulate, Checkbox, Segmented, Stepper, stepperLabels, useStepper } from '../kit';
import { Markup } from '../kit/markup';
import { sourceUrl } from '../kit/SourceChip';
import { figLabel, useFigText } from './common';
import type { Catalog, FigText } from './common';
import { LEVELS, SCOPES, caseAt, layoutScope, marks, observation, positionKey, timeline, verdict, viewState } from './pitfall-model';
import type { Algorithm, Level, Mark, Position, Scope, ViewState } from './pitfall-model';
import { ABORT_STEPS, POSITIONS } from './pitfall-types';
import type { AbortStep, PairingFigureData } from './pitfall-types';
import en from './pitfall.en.json';
import de from './pitfall.de.json';
import './pitfall.css';

export const catalogsMatch: SameKeys<typeof en, typeof de> = true;
/** The texts of the figure. They belong to the figure, not to a topic: any topic can embed it. */
export const pitfallCatalog = makeAboutCatalog({ en, de });
export type PitfallKey = keyof typeof en;

export const PAIRING_ABORT = data as unknown as PairingFigureData;

export interface PitfallFigureProps {
  /** The number of the topic and of the figure in it, for the label "Fig. 8.2". */
  number: readonly [number, number];
  /** The code of panel 1. Default `old`: the code before commit 77ae02a; `mid`: the first fix; `code`: the current code. */
  algorithm?: Algorithm;
  /** Where the reader of the view looks, after 0 to 4 steps. Default 2: the shortest counterexample (trace 4 of the model). */
  position?: Position;
  /** The delete of the record fails (finding PF1, fixed in the current code). Default false. */
  deleteFails?: boolean;
  /** The state of panel 2. Default `before`. */
  scope?: Scope;
}

const SOURCES = ['web/src/online/contacts/pairing-runner.ts', 'web/src/online/contacts/testing/pairing-figure.ts', 'docs/verification/online-pairing/README.md'];
const DATA = 'pairing-abort.json';
const ALGORITHMS: readonly Algorithm[] = ['old', 'mid', 'code'];

const key = (k: string): PitfallKey => `fig.pitfall.${k}` as PitfallKey;

function viewText(f: FigText, v: ViewState): string {
  return f.plain(key(`phase.${v}`));
}

/** The narration of one position: where the reader looks, what the view says, and the verdict. */
function narration(f: FigText, d: PairingFigureData, algorithm: Algorithm, deleteFails: boolean, position: Position): string {
  const c = caseAt(d, deleteFails, position);
  const o = observation(c, algorithm);
  return [
    f.plain(key('pos'), { where: f.plain(key(positionKey(position, deleteFails))) }),
    f.plain(key('seen'), { phase: viewText(f, viewState(c, algorithm)), stored: f.plain(key(o.stored ? 'stored.yes' : 'stored.no')), slots: o.usedSlots }),
    f.plain(key(`verdict.${verdict(c, algorithm)}`)),
  ].join(' ');
}

function Glyph({ verdictOf }: { verdictOf: string }): React.JSX.Element {
  return (
    <svg className="ml-pitfall__eye" viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-verdict={verdictOf}>
      <path className="ml-pitfall__eye-lid" d="M2 12c2.6-4.4 6-6.5 10-6.5s7.4 2.1 10 6.5c-2.6 4.4-6 6.5-10 6.5S4.6 16.4 2 12z" />
      <circle className="ml-pitfall__eye-pupil" cx="12" cy="12" r="3" />
      {verdictOf === 'bad' || verdictOf === 'pf1' ? <path className="ml-pitfall__eye-mark" d="M17.5 3.5l4 4M21.5 3.5l-4 4" /> : <path className="ml-pitfall__eye-mark" d="M17.5 5.5l1.8 1.8 3.2-3.8" />}
    </svg>
  );
}

function Node({ done, fails }: { done: boolean; fails: boolean }): React.JSX.Element {
  return (
    <svg className="ml-pitfall__node" viewBox="0 0 16 16" aria-hidden="true" focusable="false" data-done={done ? '' : undefined} data-fails={fails ? '' : undefined}>
      <circle cx="8" cy="8" r="5.5" />
      {fails && <path d="M5.5 5.5l5 5M10.5 5.5l-5 5" />}
    </svg>
  );
}

interface TimelineProps {
  f: FigText;
  d: PairingFigureData;
  algorithm: Algorithm;
  deleteFails: boolean;
  position: Position;
}

function Timeline({ f, d, algorithm, deleteFails, position }: TimelineProps): React.JSX.Element {
  const cases = timeline(d, deleteFails);
  const bars = (p: Position): React.JSX.Element => {
    const c = cases[p]!;
    return (
      <>
        <span className="ml-pitfall__bar" data-bar="view" data-view={viewState(c, algorithm)} aria-hidden="true" />
        <span className="ml-pitfall__bar" data-bar="record" data-stored={observation(c, algorithm).stored ? 'yes' : 'no'} aria-hidden="true" />
      </>
    );
  };
  const v = verdict(cases[position]!, algorithm);
  const rows: React.JSX.Element[] = [];
  for (const p of POSITIONS) {
    rows.push(
      <li key={`slot${p}`} className="ml-pitfall__slot" data-slot={p} {...(p === position ? { 'data-here': '', 'data-verdict': v } : {})} aria-hidden="true">
        {bars(p)}
        <span className="ml-pitfall__cell">
          {p === position && (
            <>
              <Glyph verdictOf={v} />
              <span className="ml-pitfall__lane-name">{f.plain(key('timeline.lane.observer'))}</span>
            </>
          )}
        </span>
      </li>,
    );
    const step = (ABORT_STEPS as readonly AbortStep[])[p];
    if (step === undefined) continue;
    const fails = step === 'delete' && deleteFails;
    // after a failed delete the last step only finishes the abort: the current code shows no end there (fix 258a740)
    const label = fails ? 'step.delete.fails' : step === 'show' && deleteFails ? 'step.show.fails' : `step.${step}`;
    rows.push(
      <li key={step} className="ml-pitfall__step" data-step={step} data-done={p < position ? '' : undefined} {...(fails ? { 'data-fails': '' } : {})}>
        {bars(p)}
        <span className="ml-pitfall__cell">
          <Node done={p < position} fails={fails} />
          <span className="ml-pitfall__step-text">
            <span>{f.plain(key(label))}</span>
            {step === 'readSend' && (
              <>
                {' '}
                <span className="ml-pitfall__note">{f.plain(key('step.readSend.note'))}</span>
              </>
            )}
          </span>
        </span>
      </li>,
    );
  }
  return (
    <ol className="ml-pitfall__tl" aria-label={f.plain(key('timeline.title'))} data-algorithm={algorithm}>
      {rows}
    </ol>
  );
}

function Swatch({ kind, value }: { kind: 'view' | 'record'; value: string }): React.JSX.Element {
  return (
    <g className="ml-pitfall__sw" data-bar={kind} {...(kind === 'view' ? { 'data-view': value } : { 'data-stored': value })}>
      <rect x="8" y="1" width="16" height="14" rx="2" />
      {value === 'frozen' && <path d="M9 15 17 1M14 15 22 1M19 15 24 7" />}
    </g>
  );
}

function MarkGlyph({ mark }: { mark: Mark }): React.JSX.Element {
  return (
    <svg className="ml-pitfall__mark-glyph" viewBox="-8 -8 16 16" aria-hidden="true" focusable="false" data-mark={mark.id} data-dashed={mark.dashed ? '' : undefined}>
      {mark.id === 'pairing' && <path d="M0-6.5 6.5 0 0 6.5-6.5 0z" />}
      {mark.id === 'outside' && <path d="M0-6.5 6.5 5.5H-6.5z" />}
      {mark.id === 'aiseat' && <rect x="-5.5" y="-5.5" width="11" height="11" rx="1.5" />}
      {mark.id === 'a12' && <circle r="6" />}
    </svg>
  );
}

function ScopePanel({ f, scope }: { f: FigText; scope: Scope }): React.JSX.Element {
  const uid = useId();
  const labels = useMemo(() => Object.fromEntries(LEVELS.map((l) => [l, f.plain(key(`scope.${l}`))])) as Record<Level, string>, [f]);
  const layout = useMemo(() => layoutScope(labels), [labels]);
  const here = marks(scope);
  return (
    <div className="ml-pitfall__scope" data-scope={scope}>
      <svg className="ml-pitfall__svg" viewBox={`0 0 ${layout.width} ${layout.height}`} role="img" aria-labelledby={`${uid}-t ${uid}-d`}>
        <title id={`${uid}-t`}>{f.plain(key('scope.title'))}</title>
        <desc id={`${uid}-d`}>{f.plain(key('scope.alt'))}</desc>
        {layout.boxes.map((b) => (
          <g key={b.level} className="ml-pitfall__box" data-level={b.level}>
            <rect x={b.x} y={b.y} width={b.width} height={b.height} rx="6" />
            <text x={b.x + 8} y={b.textY} fontSize={layout.font}>
              {b.lines.map((line, i) => (
                <tspan key={i} x={b.x + 8} dy={i === 0 ? 0 : layout.lineHeight}>
                  {line}
                </tspan>
              ))}
            </text>
            {here
              .filter((m) => m.level === b.level)
              .map((m) => (
                <g key={m.id} className="ml-pitfall__mark" data-mark={m.id} data-dashed={m.dashed ? '' : undefined} transform={`translate(${b.slot.x} ${b.slot.y})`}>
                  {m.id === 'pairing' && <path d="M0-8 8 0 0 8-8 0z" />}
                  {m.id === 'outside' && <path d="M0-8 8 7H-8z" />}
                  {m.id === 'aiseat' && <rect x="-7" y="-7" width="14" height="14" rx="2" />}
                  {m.id === 'a12' && <circle r="7.5" />}
                </g>
              ))}
          </g>
        ))}
      </svg>
      <ol className="ml-pitfall__levels">
        {LEVELS.map((l) => (
          <li key={l} data-level={l}>
            <span className="ml-pitfall__level-name">{labels[l]}</span>{' '}
            {here
              .filter((m) => m.level === l)
              .map((m) => (
                <span key={m.id} className="ml-pitfall__mark-text" data-mark={m.id}>
                  <MarkGlyph mark={m} />
                  <span>
                    <Markup text={f.t(key(`mark.${m.text}`))} />
                  </span>
                </span>
              ))}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function PitfallFigure({ number, algorithm: initialAlgorithm = 'old', position: initialPosition = 2, deleteFails: initialFails = false, scope: initialScope = 'before' }: PitfallFigureProps): React.JSX.Element {
  const f = useFigText(pitfallCatalog as unknown as Catalog);
  const { kit } = f;
  const [algorithm, setAlgorithm] = useState<Algorithm>(initialAlgorithm);
  const [fails, setFails] = useState(initialFails);
  const [scope, setScope] = useState<Scope>(initialScope);
  const { state, dispatch } = useStepper(POSITIONS.length - 1);
  useEffect(() => dispatch({ type: 'set', step: initialPosition }), [dispatch, initialPosition]);
  const position = state.step as Position;
  const c = caseAt(PAIRING_ABORT, fails, position);
  const v = verdict(c, algorithm);
  const text = narration(f, PAIRING_ABORT, algorithm, fails, position);
  const ids = useId();
  const all = ALGORITHMS.flatMap((a) => [false, true].flatMap((x) => POSITIONS.map((p) => ({ text: narration(f, PAIRING_ABORT, a, x, p) }))));

  return (
    <Figure
      id="fig-pitfall"
      labelWord={figLabel(kit, number[0], number[1])}
      title={f.plain(key('title'))}
      panel={
        <Manipulate>
          <Segmented<Algorithm> label={f.plain(key('algo'))} value={algorithm} onChange={setAlgorithm} options={ALGORITHMS.map((a) => ({ value: a, label: f.plain(key(`algo.${a}`)) }))} />
          <Checkbox label={f.plain(key('fails'))} checked={fails} onChange={setFails} />
          <Stepper state={state} dispatch={dispatch} labels={stepperLabels(f.kitT, f.plain(key('stepper')))} />
        </Manipulate>
      }
      status={{ text, live: !state.playing, all }}
      caption={f.plain(key('caption'))}
      foot={
        <>
          {SOURCES.map((p) => (
            <Chip key={p} prefix={kit('kit.chip.src')} href={sourceUrl(p)}>
              {p}
            </Chip>
          ))}
          <Chip data prefix={kit('kit.chip.data')} href={sourceUrl(`web/src/about/data/${DATA}`)}>
            {DATA}
          </Chip>
        </>
      }
    >
      <div className="ml-pitfall" data-algorithm={algorithm} data-fails={fails ? 'yes' : 'no'} data-position={position} data-verdict={v}>
        <section className="ml-pitfall__panel" data-panel="timeline" aria-labelledby={`${ids}-tl`}>
          <h4 className="ml-pitfall__h" id={`${ids}-tl`}>
            {f.plain(key('timeline.title'))}
          </h4>
          <p className="ml-pitfall__lane-head">{f.plain(key('timeline.lane.runner'))}</p>
          <Timeline f={f} d={PAIRING_ABORT} algorithm={algorithm} deleteFails={fails} position={position} />
          <Legend>
            <LegendItem mark={<Swatch kind="view" value="live" />}>{viewText(f, 'live')}</LegendItem>
            <LegendItem mark={<Swatch kind="view" value="frozen" />}>{viewText(f, 'frozen')}</LegendItem>
            <LegendItem mark={<Swatch kind="view" value="ended" />}>{viewText(f, 'ended')}</LegendItem>
            <LegendItem mark={<Swatch kind="record" value="yes" />}>{f.plain(key('stored.yes'))}</LegendItem>
            <LegendItem mark={<Swatch kind="record" value="no" />}>{f.plain(key('stored.no'))}</LegendItem>
          </Legend>
          <p className="ml-pitfall__trace">{f.plain(key('trace'), { id: c.trace })}</p>
        </section>
        <section className="ml-pitfall__panel" data-panel="scope" aria-labelledby={`${ids}-sc`}>
          <h4 className="ml-pitfall__h" id={`${ids}-sc`}>
            {f.plain(key('scope.title'))}
          </h4>
          <Manipulate>
            <Segmented<Scope> label={f.plain(key('scope.when'))} value={scope} onChange={setScope} options={SCOPES.map((s) => ({ value: s, label: f.plain(key(`scope.when.${s}`)) }))} />
          </Manipulate>
          <ScopePanel f={f} scope={scope} />
        </section>
      </div>
    </Figure>
  );
}
