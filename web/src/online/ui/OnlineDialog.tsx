/**
 * The modal dialog of the online screens: the overlay and the sheet of the app (as the start dialog), with `useDialog` (focus in, Tab inside, Escape, focus back, the rest of the page inert).
 *
 * Origin: UI spec, "Accessibility", rule 1 (every dialog uses `useDialog` or a native dialog; destructive confirmations start on "Cancel"; layer 1 and W-CHANGE start on no answer button).
 * Limits: `focus="none"` puts the focus on the sheet itself, so that Enter answers nothing until the player has moved to a button.
 */
import { createContext, useContext, useEffect, useId } from 'react';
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
