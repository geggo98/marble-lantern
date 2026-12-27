/**
 * The entry of the join page's interface (UI spec, "Where the code lives": `web/src/join-main.ts` is the page's entry with its own HTML page): it mounts `JoinPage` and follows a second invite that arrives
 * while the page is open. `join-ui.ts` loads it with `import()` after the first paint, so the join page costs no online code before it is needed (P4 criterion 3).
 * The page is its own HTML document, so it has only the stylesheets that this module and `JoinPage` import: `ui-extra.css` makes a sheet a modal (`.ml-overlay`), `mobile.css` holds the touch and safe-area
 * rules and `net.css` the warning box of layer 1. `e2e/online-ui-join.spec.ts` compares the page with the app's stylesheets.
 * Limits: the page has no header; the language of the page follows the app's choice (`i18n`).
 */
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../design/tokens.css';
import '../../ui/ui.css';
import '../../ui/ui-extra.css';
import '../../ui/mobile.css';
import '../../ui/net.css';
import { i18n } from '../../i18n/i18n';
import type { JoinState } from '../../join-main';
import { JoinPage } from './JoinPage';

function JoinApp({ first, read }: { first: JoinState; read: () => Promise<JoinState> }): React.JSX.Element {
  const [state, setState] = useState<{ n: number; value: JoinState }>({ n: 0, value: first });
  // The inline script announces a second invite that arrives by a same-document navigation: the page then acts on the invite it shows now, from the start.
  useEffect(() => {
    const on = (): void => void read().then((value) => setState((s) => ({ n: s.n + 1, value })));
    addEventListener('ml-join-fragment', on);
    return () => removeEventListener('ml-join-fragment', on);
  }, [read]);
  return <JoinPage key={state.n} state={state.value} />;
}

export async function mountJoinPage(root: HTMLElement, read: () => Promise<JoinState>): Promise<void> {
  const sync = (): void => {
    document.documentElement.lang = i18n.current;
  };
  sync();
  i18n.subscribe(sync);
  const first = await read();
  createRoot(root).render(
    <StrictMode>
      <JoinApp first={first} read={read} />
    </StrictMode>,
  );
}
