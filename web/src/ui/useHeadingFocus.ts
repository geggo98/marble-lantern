// A link of the start dialog closes the dialog and shows another screen; the focus would fall to the page. It goes to the heading of that screen instead (WCAG 2.4.3).
// Some screens load their code first (the online mode, ADR 0007): the hook waits for the heading. It gives up when something else took the focus meanwhile, the person or a dialog of the new screen.
import { useEffect } from 'react';

/** `request` counts the wanted moves; 0 means none yet. */
export function useHeadingFocus(request: number): void {
  useEffect(() => {
    if (request === 0) return undefined;
    const before = document.activeElement; // read after the dialog has closed: React runs the cleanups of a commit first
    const take = (): boolean => {
      if (document.querySelector('[role="dialog"]') || document.activeElement !== before) return true;
      const heading = document.querySelector<HTMLElement>('.ml-app main h1');
      if (!heading) return false;
      if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      return true;
    };
    if (take()) return undefined;
    const observer = new MutationObserver(() => {
      if (take()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [request]);
}
