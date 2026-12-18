// The online parts of "Continue this game?": loads the local tier when the dialog opens for a two-player link without `h`, and builds the parts that the dialog places (UI spec, "`StartDialog` in the eager shell", item 2).
// Eager shell file: it imports the loader of the local tier and types only; no online text, no online logic. While the tier loads, in an offline build (App calls it only behind `__ML_SIGNAL__`) and for every link that
// needs no online part, it returns nothing, and the dialog shows no online part (state 11.6).
import { useEffect, useState } from 'react';
import type { Variant } from '../game/variant';
import type { OnlineParts } from '../ui/StartDialog';
import { loadLocal } from './load-local';
import type { LocalEntry } from './load-local';

export function useContinueParts(enabled: boolean, ctx: { moves: readonly number[]; variant: Variant; address: string; fromPageLoad: boolean }): ((ply: number) => OnlineParts) | undefined {
  const [entry, setEntry] = useState<LocalEntry | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    loadLocal().then(
      (e) => live && setEntry(e),
      () => undefined, // a failed load leaves the dialog without its online part; the next dialog tries again
    );
    return () => {
      live = false;
    };
  }, [enabled]);
  if (!enabled || !entry) return undefined;
  return (ply) => ({
    source: <entry.ContinueSource address={ctx.address} ply={ply} />,
    notice: <entry.ContinueNotice fromPageLoad={ctx.fromPageLoad} />,
    challenge: <entry.ContinueChallenge moves={ctx.moves} variant={ctx.variant} ply={ply} address={ctx.address} />,
  });
}
