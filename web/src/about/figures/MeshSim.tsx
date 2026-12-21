// The mesh simulator behind its own lazy chunk: a topic page imports this small file, and the figure, its traces (about 144 kB of JSON, 5 kB
// gzipped) and its texts load only when the page renders it. The props are those of MeshSimFigure.
//
// For a topic author: `<MeshSim number={[topicNo, figNo]} />` shows the simulator with the scenario picker; `scenario="outage"` (any id of
// SCENARIO_IDS in mesh-sim-model.ts: happy, lost, duplicate, outage, start, pause, desync, undo) opens it with that scenario. The figure brings
// its own title, captions and legend in both languages (mesh-sim.en.json, mesh-sim.de.json), so the topic catalog needs no key for it.
import { Suspense, lazy } from 'react';
import type { MeshSimFigureProps } from './MeshSimFigure';

export type { MeshSimFigureProps } from './MeshSimFigure';

const Lazy = lazy(() => import('./MeshSimFigure').then((m) => ({ default: m.MeshSimFigure })));

/** The place of the figure while its chunk loads: about the height of the stage, so that the page jumps little. */
export function MeshSim(props: MeshSimFigureProps): React.JSX.Element {
  return (
    <Suspense fallback={<div className="ml-fig" data-meshsim="loading" aria-busy="true" style={{ minHeight: '28rem' }} />}>
      <Lazy {...props} />
    </Suspense>
  );
}
