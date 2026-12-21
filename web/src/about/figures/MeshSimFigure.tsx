// The mesh simulator: a game of three people, replayed message by message. A stage (three sides, three links, the messages on the way), a table
// with the same state as text, and the kit's stepper with a scenario picker and a speed switch.
//
// How it is driven: by recorded traces, not by the game code. The offline build may hold no code of web/src/online/ (scripts/web/build.zsh,
// check 6), and the Info part is in that build, so this figure cannot import the game. The traces in ../data/mesh-sim.json were recorded from
// three real game instances by web/src/online/game/testing/mesh-sim-trace.ts; web/src/online/game/mesh-sim-trace.test.ts runs the scenarios
// again and fails when the code no longer produces the committed file. The figure decides nothing about the protocol: it shows the recorded
// state of each step, and mesh-sim-model.ts only lays it out.
//
// Motion: a slip slides from its place on the way to the column of its receiver, and a new slip leaves its sender. Under reduced motion nothing
// moves and the kit shows no play button; every step still shows where each message stands. Each caption cites the formal model
// (docs/verification/online-mesh): mesh-sim-model.ts maps it, mesh-sim-model.test.ts checks every cited name against the files.
import { useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import traces from '../data/mesh-sim.json';
import { makeAboutCatalog } from '../i18n/catalog';
import type { SameKeys } from '../i18n/catalog';
import { Chip, Figure, Legend, LegendItem, Manipulate, Segmented, Select, Stepper, stepperLabels, useMeasuredWidth, useStepper } from '../kit';
import { sourceUrl } from '../kit/SourceChip';
import { figLabel, useFigText } from './common';
import type { Catalog, FigText } from './common';
import { CAPTIONS, COMPACT, PAIRS, SCENARIO_IDS, SPEEDS, WIDE, activeSides, arrowLine, arrows, edgeLine, edgeState, frameAt, placePackets, refPath, slipText, slipWidth } from './mesh-sim-model';
import type { EdgeState, Frame, Geometry, ModelRef, Pair, Placed, ScenarioId, Speed } from './mesh-sim-model';
import { PEERS } from './mesh-sim-types';
import type { Peer, SimLink, SimScenario, SimSide, SimTraces } from './mesh-sim-types';
import en from './mesh-sim.en.json';
import de from './mesh-sim.de.json';
import './mesh-sim.css';

export const catalogsMatch: SameKeys<typeof en, typeof de> = true;
/** The texts of the simulator, the captions of its steps included. They belong to the figure, not to a topic: any topic can embed it. */
export const meshSimCatalog = makeAboutCatalog({ en, de });
export type MeshSimKey = keyof typeof en;

export const MESH_SIM_TRACES = traces as unknown as SimTraces;

export interface MeshSimFigureProps {
  /** The number of the topic and of the figure in it, for the label "Fig. 1.4". */
  number: readonly [number, number];
  /** The scenario that the figure opens with. Default: `happy`. The reader can pick any other one. */
  scenario?: ScenarioId;
}

const SEAT: Record<Peer, number> = { A: 0, B: 1, C: 2 };
const SOURCES = ['web/src/online/game/mesh-game.ts', 'web/src/online/game/match.ts', 'web/src/online/game/testing/mesh-sim-trace.ts', 'docs/verification/online-mesh/README.md'];
const DATA = 'mesh-sim.json';
/** Below this width of the stage the triangle is drawn with fewer units, so that its text keeps its size. */
const WIDE_FROM_PX = 340;

const key = (k: string): MeshSimKey => `fig.meshsim.${k}` as MeshSimKey;

function refText(f: FigText, ref: ModelRef | null): string {
  if (ref === null) return f.plain(key('ref.none'));
  switch (ref.kind) {
    case 'lemma':
      return f.plain(key('ref.lemma'), { name: ref.name, file: ref.file });
    case 'def':
      return f.plain(key('ref.def'), { name: ref.name, file: ref.file });
    case 'ledger':
      return f.plain(key('ref.ledger'), { row: ref.row });
    case 'outside':
      return f.plain(key('ref.outside'));
  }
}

/** The glyph in the middle of an edge that is not simply playing: sync arrows, pause bars, or a break. Drawn, not an emoji, so it follows the theme. */
function EdgeMark({ state, x, y }: { state: EdgeState; x: number; y: number }): React.JSX.Element | null {
  if (state === 'playing') return null;
  return (
    <g className="ml-meshsim__mark" data-state={state} transform={`translate(${x} ${y})`}>
      <circle r="8.5" />
      {state === 'paused' && <path d="M-2.6-3.6v7.2M2.6-3.6v7.2" />}
      {state === 'syncing' && <path d="M-4.2-0.8a4.3 4.3 0 0 1 7.6-2.2M3.6-5.2v2.6h-2.6M4.2 0.8a4.3 4.3 0 0 1-7.6 2.2M-3.6 5.2v-2.6h2.6" />}
      {state === 'down' && <path d="M-3.4-3.4l6.8 6.8M3.4-3.4l-6.8 6.8" />}
    </g>
  );
}

function Slip({ g, placed, scenario }: { g: Geometry; placed: Placed; scenario: string }): React.JSX.Element {
  const p = placed.packet;
  const text = slipText(p);
  const w = slipWidth(g, text);
  const h = g.slipHeight;
  const from = g.node[p.from];
  const style = { transform: `translate(${placed.x.toFixed(1)}px, ${placed.y.toFixed(1)}px)`, '--from-x': `${from.x}px`, '--from-y': `${from.y}px` } as CSSProperties;
  const service = p.via === 'service';
  return (
    <g
      className="ml-meshsim__slip"
      key={`${scenario}-${p.id}`}
      style={style}
      data-packet={p.id}
      data-kind={p.kind}
      data-where={placed.where}
      {...(placed.fresh ? { 'data-fresh': '' } : {})}
      {...(p.stuck ? { 'data-stuck': '' } : {})}
      {...(p.copy ? { 'data-copy': '' } : {})}
      {...(service ? { 'data-service': '' } : {})}
    >
      {p.copy && <rect className="ml-meshsim__slip-shadow" x={-w / 2 + 3} y={-h / 2 - 3} width={w} height={h} rx="3" />}
      <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={service ? h / 2 : 3} />
      <text y={g.font * 0.36} fontSize={g.font} textAnchor="middle">
        {text}
      </text>
      {placed.where === 'lost' && <path className="ml-meshsim__strike" d={`M${-w / 2 + 3} 0H${w / 2 - 3}`} />}
    </g>
  );
}

function Stage({ g, frame, scenario, title, label }: { g: Geometry; frame: Frame; scenario: string; title: string; label: string }): React.JSX.Element {
  const uid = useId();
  const active = activeSides(frame);
  const placed = placePackets(g, frame);
  const marker = `meshsim-head-${g.width}`;
  return (
    <svg className="ml-meshsim__svg" viewBox={`0 0 ${g.width} ${g.height}`} role="img" aria-labelledby={`${uid}-t ${uid}-d`} data-geometry={g === COMPACT ? 'compact' : 'wide'}>
      <title id={`${uid}-t`}>{title}</title>
      <desc id={`${uid}-d`}>{label}</desc>
      <defs>
        <marker id={marker} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0.5 7.5 4 0 7.5z" className="ml-meshsim__head" />
        </marker>
      </defs>
      {PAIRS.map((pair: Pair) => {
        const line = edgeLine(g, pair);
        const state = edgeState(frame.state, pair);
        return (
          <g key={pair} className="ml-meshsim__edge" data-pair={pair} data-state={state} {...(frame.step?.link?.pair === pair ? { 'data-changed': frame.step.link.change } : {})}>
            <line x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} />
            <EdgeMark state={state} x={line.mx} y={line.my} />
          </g>
        );
      })}
      {arrows(frame).map(({ from, to }) => {
        const a = arrowLine(g, from, to);
        return <line key={`${from}${to}`} className="ml-meshsim__arrow" data-arrow={`${from}${to}`} x1={a.x1} y1={a.y1} x2={a.x2} y2={a.y2} markerEnd={`url(#${marker})`} />;
      })}
      {PEERS.map((name) => {
        const side = frame.state.sides[name];
        const at = g.node[name];
        return (
          <g key={name} className="ml-meshsim__node" data-side={name} data-phase={side.phase} transform={`translate(${at.x} ${at.y})`} {...(active.has(name) ? { 'data-active': '' } : {})}>
            {active.has(name) && <circle className="ml-meshsim__halo" r={g.radius + 4.5} />}
            <circle className="ml-meshsim__disc" r={g.radius} />
            <text className="ml-meshsim__name" y={side.phase === 'faulty' ? g.font * 0.45 : -1} fontSize={g.font * 1.35} textAnchor="middle">
              {name}
            </text>
            {side.phase !== 'faulty' && (
              <text className="ml-meshsim__count" y={g.font * 1.15} fontSize={g.font} textAnchor="middle">
                {side.moves}
              </text>
            )}
            {side.turn && <circle className="ml-meshsim__turn" cx={g.radius * 0.74} cy={-g.radius * 0.74} r="4.5" />}
          </g>
        );
      })}
      {placed.map((p) => Slip({ g, placed: p, scenario }))}
    </svg>
  );
}

/**
 * A text whose place keeps the height of the tallest text that it ever holds in this scenario: the other texts stand in the same grid cell, hidden from the eye and
 * from screen readers (the kit's narration line does the same), so that no step makes the figure jump.
 */
function Stable({ className, text, all }: { className?: string; text: string; all: readonly string[] }): React.JSX.Element {
  return (
    <span className={className ? `ml-meshsim__stable ${className}` : 'ml-meshsim__stable'}>
      <span>{text}</span>
      {[...new Set(all)].filter((t) => t !== text).map((t) => (
        <span key={t} aria-hidden="true" className="ml-meshsim__ghost">
          {t}
        </span>
      ))}
    </span>
  );
}

function linkText(f: FigText, l: SimLink): string {
  if (l.phase === 'down') return f.plain(key('link.down'));
  if (l.paused) return f.plain(key('link.paused'));
  if (l.phase === 'syncing') return f.plain(key('link.syncing'));
  return f.plain(key(l.unconfirmed ? 'link.unconfirmed' : 'link.playing'));
}

function sideFacts(f: FigText, s: SimSide): string[] {
  if (s.phase === 'faulty') return [];
  const out = [f.plain(key('moves'), { n: s.moves })];
  if (s.stored !== s.moves) out.push(f.plain(key('stored'), { n: s.stored }));
  if (s.turn) out.push(f.plain(key('turn')));
  if (s.help > 0) out.push(f.plain(key('help'), { n: s.help }));
  if (s.over?.commonPly != null) out.push(f.plain(key('common'), { k: s.over.commonPly }));
  if (s.over?.undoPly != null) out.push(f.plain(key('undone'), { k: s.over.undoPly }));
  return out;
}

const sidePhase = (f: FigText, s: SimSide): string => (s.over ? `${f.plain(key('phase.over'))}: ${f.plain(key(`over.${s.over.reason}`))}` : f.plain(key(`phase.${s.phase}`)));

function StateTable({ f, frame, scenario }: { f: FigText; frame: Frame; scenario: SimScenario }): React.JSX.Element {
  const none = f.plain(key('none'));
  const states = [scenario.start, ...scenario.steps.map((x) => x.state)];
  const cells = (l: SimLink | undefined): [string, string, string] => [l ? linkText(f, l) : none, l && l.queue.length > 0 ? l.queue.join(', ') : none, l && l.waiting.length > 0 ? l.waiting.map((w) => slipText(w)).join(', ') : none];
  return (
    <table className="ml-meshsim__table">
      <caption className="ml-visually-hidden">{f.plain(key('table'))}</caption>
      <thead>
        <tr>
          {(['link', 'state', 'queue', 'waiting'] as const).map((c) => (
            <th key={c} scope="col">
              {f.plain(key(`col.${c}`))}
            </th>
          ))}
        </tr>
      </thead>
      {PEERS.map((name) => {
        const s = frame.state.sides[name];
        return (
          <tbody key={name} data-side={name} data-phase={s.phase}>
            <tr className="ml-meshsim__side">
              <th colSpan={4} scope="rowgroup">
                <span className="ml-meshsim__side-name">{f.plain(key(name === 'A' ? 'side.host' : 'side'), { name, seat: SEAT[name] })}</span>
                <Stable className="ml-meshsim__side-phase" text={sidePhase(f, s)} all={states.map((st) => sidePhase(f, st.sides[name]))} />
                <Stable className="ml-meshsim__side-facts" text={sideFacts(f, s).join(' · ')} all={states.map((st) => sideFacts(f, st.sides[name]).join(' · '))} />
              </th>
            </tr>
            {PEERS.filter((p) => p !== name).map((peer) => {
              const now = cells(s.links[peer]);
              const ever = states.map((st) => cells(st.sides[name].links[peer]));
              return (
                <tr key={peer} data-link={`${name}${peer}`}>
                  <th scope="row">
                    {name}–{peer}
                  </th>
                  {now.map((value, column) => (
                    <td key={column}>
                      <Stable text={value} all={ever.map((e) => e[column]!)} />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        );
      })}
    </table>
  );
}

export function MeshSimFigure({ number, scenario: initial = 'happy' }: MeshSimFigureProps): React.JSX.Element {
  const f = useFigText(meshSimCatalog as unknown as Catalog);
  const { kit } = f;
  const [scenarioId, setScenarioId] = useState<ScenarioId>(initial);
  const [speed, setSpeed] = useState<Speed>('normal');
  const scenario = useMemo<SimScenario>(() => MESH_SIM_TRACES.scenarios.find((s) => s.id === scenarioId) ?? MESH_SIM_TRACES.scenarios[0]!, [scenarioId]);
  const count = scenario.steps.length;
  const { state, dispatch } = useStepper(count, SPEEDS[speed]);
  const frame = frameAt(scenario, state.step);
  const wrap = useRef<HTMLDivElement>(null);
  const width = useMeasuredWidth(wrap);
  const g = width >= WIDE_FROM_PX ? WIDE : COMPACT;

  const captionOf = (k: number): string => (k === 0 ? f.plain(key(`intro.${scenario.id}`)) : f.plain(key(`cap.${scenario.steps[k - 1]!.cap}`), scenario.steps[k - 1]!.args));
  const stepLabel = (k: number): string => kit('kit.stepper.step', { k, n: count });
  const ref = frame.step ? (CAPTIONS[frame.step.cap] ?? null) : null;
  const title = f.plain(key('title'));

  const pick = (id: string): void => {
    setScenarioId(id as ScenarioId);
    dispatch({ type: 'reset' });
  };

  return (
    <Figure
      id="fig-meshsim"
      labelWord={figLabel(kit, number[0], number[1])}
      title={title}
      split
      panel={
        <Manipulate>
          <Select label={f.plain(key('scenario'))} value={scenarioId} onChange={pick} options={SCENARIO_IDS.map((id) => ({ value: id, label: f.plain(key(`scenario.${id}`)) }))} />
          <Stepper state={state} dispatch={dispatch} labels={stepperLabels(f.kitT, f.plain(key('stepper')))} />
          {state.canPlay && (
            <Segmented<Speed> label={f.plain(key('speed'))} value={speed} onChange={setSpeed} options={(Object.keys(SPEEDS) as Speed[]).map((s) => ({ value: s, label: f.plain(key(`speed.${s}`)) }))} />
          )}
        </Manipulate>
      }
      status={{
        ...(state.step > 0 ? { step: stepLabel(state.step) } : {}),
        text: captionOf(state.step),
        live: !state.playing,
        all: Array.from({ length: count + 1 }, (_, k) => (k === 0 ? { text: captionOf(0) } : { step: stepLabel(k), text: captionOf(k) })),
      }}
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
      <div className="ml-meshsim__view" ref={wrap} data-scenario={scenario.id} data-step={state.step} data-cap={frame.step?.cap ?? 'intro'}>
        <p className="ml-meshsim__ref ml-meshsim__stable">
          <span>
            <span className="ml-meshsim__ref-label">{f.plain(key('ref.label'))}</span>{' '}
            {ref ? (
              <a href={sourceUrl(refPath(ref))} rel="noreferrer" data-ref={ref.kind}>
                {refText(f, ref)}
              </a>
            ) : (
              <span data-ref="none">{refText(f, null)}</span>
            )}
          </span>
          {[...new Set(scenario.steps.map((x) => refText(f, CAPTIONS[x.cap] ?? null)))].map((t) => (
            <span key={t} aria-hidden="true" className="ml-meshsim__ghost">
              <span className="ml-meshsim__ref-label">{f.plain(key('ref.label'))}</span> <span className="ml-meshsim__ref-ghost">{t}</span>
            </span>
          ))}
        </p>
        <Stage g={g} frame={frame} scenario={scenario.id} title={f.plain(key('title'))} label={f.plain(key('stage'))} />
        <Legend>
          <LegendItem mark={<g className="ml-meshsim__slip" data-where="flight"><rect x="1" y="2" width="30" height="12" rx="3" /></g>}>{f.plain(key('legend.flight'))}</LegendItem>
          <LegendItem mark={<g className="ml-meshsim__slip" data-where="arrived"><rect x="1" y="2" width="30" height="12" rx="3" /></g>}>{f.plain(key('legend.arrived'))}</LegendItem>
          <LegendItem mark={<g className="ml-meshsim__slip" data-where="flight" data-stuck=""><rect x="1" y="2" width="30" height="12" rx="3" /></g>}>{f.plain(key('legend.stuck'))}</LegendItem>
          <LegendItem mark={<g className="ml-meshsim__slip" data-where="lost"><rect x="1" y="2" width="30" height="12" rx="3" /><path className="ml-meshsim__strike" d="M4 8H28" /></g>}>{f.plain(key('legend.lost'))}</LegendItem>
          <LegendItem mark={<g className="ml-meshsim__slip" data-where="flight" data-copy=""><rect className="ml-meshsim__slip-shadow" x="4" y="1" width="27" height="11" rx="3" /><rect x="1" y="4" width="27" height="11" rx="3" /></g>}>{f.plain(key('legend.copy'))}</LegendItem>
          <LegendItem mark={<g className="ml-meshsim__slip" data-where="flight" data-service=""><rect x="1" y="2" width="30" height="12" rx="6" /></g>}>{f.plain(key('legend.service'))}</LegendItem>
          <LegendItem mark={<g className="ml-meshsim__node" data-phase="playing" transform="translate(16 8)"><circle className="ml-meshsim__disc" r="6.5" /><circle className="ml-meshsim__turn" cx="6" cy="-5" r="3" /></g>}>{f.plain(key('legend.turn'))}</LegendItem>
          {(['syncing', 'paused', 'down'] as const).map((s) => (
            <LegendItem key={s} mark={<g className="ml-meshsim__edge" data-state={s}><line x1="0" y1="8" x2="32" y2="8" /><g transform="scale(0.8)" style={{ transformOrigin: '16px 8px' }}><EdgeMark state={s} x={16} y={8} /></g></g>}>
              {f.plain(key(`legend.${s === 'syncing' ? 'sync' : s}`))}
            </LegendItem>
          ))}
        </Legend>
      </div>
      <StateTable f={f} frame={frame} scenario={scenario} />
    </Figure>
  );
}
