// The harness page of the mesh simulator (meshsim.html): the figure alone inside the frame of a topic page, with the styles that the app loads.
// Query: `lang` (en, de), `theme` (light, dark; default: the system's), `scenario` (an id of SCENARIO_IDS). Not part of any build.
import { createRoot } from 'react-dom/client';
import '../../design/tokens.css';
import '../../src/ui/ui.css';
import '../../src/ui/ui-extra.css';
import '../../src/about/about.css';
import '../../src/about/kit/topic.css';
import { i18n } from '../../src/i18n/i18n';
import { MeshSim } from '../../src/about/figures/MeshSim';
import { SCENARIO_IDS } from '../../src/about/figures/mesh-sim-model';
import type { ScenarioId } from '../../src/about/figures/mesh-sim-model';

const query = new URLSearchParams(location.search);
const lang = query.get('lang') === 'de' ? 'de' : 'en';
i18n.setLanguage(lang);
document.documentElement.lang = lang;
const theme = query.get('theme');
if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);
const wanted = query.get('scenario');
const scenario = (SCENARIO_IDS as readonly string[]).includes(wanted ?? '') ? (wanted as ScenarioId) : undefined;

createRoot(document.getElementById('root')!).render(
  <main className="ml-page ml-about" data-topic="architecture">
    <div className="ml-about__layout">
      <div className="ml-about__body">
        <h1>Mesh simulator</h1>
        <h2>The figure</h2>
        <MeshSim number={[1, 9]} {...(scenario ? { scenario } : {})} />
      </div>
    </div>
  </main>,
);
