/**
 * The modal dialog of the online screens: the overlay and the sheet of the app (as the start dialog), with `useDialog` (focus in, Tab inside, Escape, focus back, the rest of the page inert).
 *
 * Origin: UI spec, "Accessibility", rule 1 (every dialog uses `useDialog` or a native dialog; destructive confirmations start on "Cancel"; layer 1 and W-CHANGE start on no answer button).
 * Limits: `focus="none"` puts the focus on the sheet itself, so that Enter answers nothing until the player has moved to a button.
 */
import { createContext, useContext, useEffect, useId, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../../ui/useDialog';

/**
 * Where the focus goes when a dialog of this tree closes: the control that opened the first sheet of a chain (iOS warning, layer 1; W-OFF, delete-all), kept by the container, so that a sheet that
 * replaces another one does not take the vanished button of the first as its opener (UI spec, "Accessibility", rule 1; criteria 60 and 65). Without a provider each dialog returns to the element
 * that was focused when it opened.
 */
export const SheetReturnFocus = createContext<React.RefObject<HTMLElement | null> | undefined>(undefined);

export function OnlineDialog(props: {
  title: React.ReactNode;
  children: React.ReactNode;
  foot?: React.ReactNode;
  /// Called on Escape. Without it Escape does nothing.
  onEscape?: (() => void) | undefined;
  /// `none`: the focus stands on the sheet, not on a control. Default: the first control, or the one marked `data-autofocus`.
  focus?: 'none' | 'default';
  className?: string;
}): React.JSX.Element {
  const titleId = useId();
  const returnFocusTo = useContext(SheetReturnFocus);
  const { ref, onKeyDown } = useDialog<HTMLElement>({ onEscape: props.onEscape, isolate: true, returnFocusTo });
  useEffect(() => {
    if (props.focus === 'none') ref.current?.focus({ preventScroll: true }); // runs after the effect of useDialog, which focused the first control
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the dialog opens
  }, []);
  // A sticky foot (`.ml-ol-sticky`: the two answers of layer 1 and of W-CHANGE) lies over the end of the scrolling sheet. The sheet keeps free as much room as the foot takes at the bottom edge, so that what the
  // focus or a tap scrolls into view stands above the foot (WCAG 2.2 SC 2.4.11 Focus Not Obscured). The foot is as high as its wrapped text needs (about 330 px at 320 px, 200 % text and in German), so no
  // fixed value fits. The property is set through the CSSOM, which the page's policy allows (it forbids only the parsing of a `style` attribute); the first measurement comes before the first paint.
  useLayoutEffect(() => {
    const sheet = ref.current;
    const foot = props.foot === undefined ? null : sheet?.querySelector<HTMLElement>(':scope > .ml-ol-sticky');
    if (!sheet || !foot) return undefined;
    const reserve = (): void => sheet.style.setProperty('scroll-padding-block-end', `${foot.offsetHeight}px`);
    reserve();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(reserve);
    watch.observe(foot);
    return () => watch.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the foot exists from the first render to the last; its size is watched, not its identity
  }, []);
  return createPortal(
    <div className="ml-overlay ml-ol-overlay">
      <section ref={ref} className={`ml-sheet ml-ol-sheet${props.className ? ` ${props.className}` : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 className="ml-sheet__title" id={titleId}>
          {props.title}
        </h2>
        <div className="ml-ol-sheet__body">{props.children}</div>
        {props.foot}
      </section>
    </div>,
    document.body,
  );
}
