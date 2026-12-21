// Topic page "network" (topic 8): the network version, how three peers keep their move histories in step, what the signalling service sees,
// and the formal model of the protocol (docs/verification/online-mesh). The texts come from about/i18n/{en,de}/network.json; every number in
// them cites a line of a document in data/network-facts.json (checked by data/network-facts.test.ts).
// Figure 8.1 is the mesh simulator in section `simulator`. It replays recorded traces and imports nothing of web/src/online/, because this page
// is part of the offline build too (scripts/web/build.zsh, check 6).
import { TopicPage, defineTopic } from '../TopicPage';
import type { TopicPageProps } from '../TopicPage';
import { MeshSim } from '../figures/MeshSim';
import { networkCatalog } from '../figures/network-catalog';
import { OUTLINE } from './outline';

export { catalogsMatch } from '../figures/network-catalog';

const FIGURES: Record<string, () => React.ReactNode> = {
  simulator: () => <MeshSim number={[8, 1]} />,
};

export const topic = defineTopic({
  id: 'network',
  catalog: networkCatalog,
  sections: OUTLINE.network.map((slug) => {
    const figure = FIGURES[slug];
    return figure ? { slug, figure } : { slug };
  }),
  reading: ['70', '71', '72', '73'],
});

export default function NetworkPage(props: TopicPageProps): React.JSX.Element {
  return <TopicPage {...props} def={topic} />;
}
