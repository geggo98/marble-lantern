/**
 * A row of the online screens with a switch: label, the state in a word, the switch and its description (gallery `switch_row()`; used by "Online privacy", the lobby and the contact page).
 * `disabled` is `aria-disabled`: the switch stays in the tab order and says why it cannot change (state 4.5, the global setting wins).
 * Origin: UI spec, "Accessibility", rule 2 (a visible label that is also the accessible name; the description is `aria-describedby`); the state is a word as well as a position, never a colour alone.
 */
import { useId } from 'react';

export function SwitchRow(props: { label: string; desc: string; checked: boolean; state: string; onChange: (on: boolean) => void; extra?: React.ReactNode; paused?: boolean; disabled?: boolean }): React.JSX.Element {
  const id = useId();
  const descId = `${id}-d`;
  return (
    <div className="ml-ol-row" {...(props.paused ? { 'data-paused': '' } : {})}>
      <label className="ml-ol-row__label" htmlFor={id}>
        {props.label}
      </label>
      <span className="ml-ol-switchwrap">
        <span className="ml-ol-switchwrap__state" aria-hidden="true">
          {props.state}
        </span>
        <input id={id} type="checkbox" role="switch" className="ml-ol-switch" checked={props.checked} aria-describedby={descId} {...(props.disabled ? { 'aria-disabled': 'true' as const } : {})} onChange={(e) => !props.disabled && props.onChange(e.target.checked)} />
      </span>
      <p className="ml-ol-row__desc" id={descId}>
        {props.desc}
      </p>
      {props.extra}
    </div>
  );
}

