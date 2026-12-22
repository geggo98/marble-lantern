// The pitfall figure behind its own lazy chunk: a topic page imports this small file, and the figure, its data (about 2 kB of JSON) and its texts
// load only when the page renders it. The props are those of PitfallFigure.
//
// For a topic author: `<Pitfall number={[8, 2]} />` shows the timeline of the pairing abort (the code before the fix, a reader after the second
// step) and the nested boxes of what a proof covers. `algorithm="mid"` or `"code"`, `position={4}`, `deleteFails`, `scope="after"` open it in
// another state.
// The figure brings its own title, captions and legend in both languages (pitfall.en.json, pitfall.de.json), so the topic catalog needs no key.
import { Suspense, lazy } from 'react';
import type { PitfallFigureProps } from './PitfallFigure';

export type { PitfallFigureProps } from './PitfallFigure';

const Lazy = lazy(() => import('./PitfallFigure').then((m) => ({ default: m.PitfallFigure })));

/** The place of the figure while its chunk loads: about the height of the first panel, so that the page jumps little. */
export function Pitfall(props: PitfallFigureProps): React.JSX.Element {
  return (
    <Suspense fallback={<div className="ml-fig" data-pitfall="loading" aria-busy="true" style={{ minHeight: '30rem' }} />}>
      <Lazy {...props} />
    </Suspense>
  );
}
