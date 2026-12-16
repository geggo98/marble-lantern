// The place of the online screens in the app: loads the local tier when the player opens one of them (UI spec, "Loading the tiers"). Eager shell file.
// Origin: UI spec "Code splitting, network and build", tier table: the local tier loads when the player opens the Online tab, "Online privacy", "Finished games" or layer 3.
// Limits: it renders nothing but an empty, busy `main` while the tier loads; the tier's own screens bring every text. It lends the game host of the app to the tier once it has loaded (slice 3).
import { useEffect, useState } from 'react';
import { loadLocal } from './load-local';
import type { LocalEntry } from './load-local';
import type { OnlineRoute } from './routes';

export function OnlineScreenHost({ route, gameHost }: { route: OnlineRoute; gameHost?: Parameters<LocalEntry['setGameHost']>[0] }): React.JSX.Element {
  const [entry, setEntry] = useState<LocalEntry | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    loadLocal().then(
      (e) => {
        if (gameHost) e.setGameHost(gameHost); // the online game needs the controller and the engine hooks of the app (UI spec, "Loading the tiers", item 2)
        if (live) setEntry(e);
      },
      () => live && setFailed(true), // a failed load leaves the page empty; the next visit tries again
    );
    return () => {
      live = false;
    };
  }, []);
  if (entry) return <entry.OnlineScreens route={route} />;
  return <main className="ml-page" aria-busy={!failed} />;
}
