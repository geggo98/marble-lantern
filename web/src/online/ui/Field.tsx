/**
 * A text field of the online screens: a visible label that is the accessible name, an optional hint that describes it, and a message slot below (gallery `field()`).
 * Origin: UI spec, "Accessibility", rule 2 (every control has a visible label that is also its accessible name; the description is `aria-describedby`).
 */
import { useId } from 'react';

export interface FieldProps {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  autoComplete?: string;
  maxLength?: number;
  /** Ids of other elements that also describe the field (a message below it). */
  describedBy?: string;
  /** Next to the input, in one row (the button "Check" of the code comparison). */
  inline?: React.ReactNode;
  after?: React.ReactNode;
  className?: string;
  inputMode?: 'numeric' | 'text';
  disabled?: boolean;
}

export function Field(props: FieldProps): React.JSX.Element {
  const id = useId();
  const hintId = `${id}-h`;
  const described = [props.hint ? hintId : '', props.describedBy ?? ''].filter(Boolean).join(' ');
  const input = (
    <input
      id={id}
      ref={props.inputRef}
      className={`ml-ol-input${props.className ? ` ${props.className}` : ''}`}
      type="text"
      value={props.value}
      {...(props.invalid ? { 'aria-invalid': true } : {})}
      {...(described ? { 'aria-describedby': described } : {})}
      {...(props.autoComplete ? { autoComplete: props.autoComplete } : {})}
      {...(props.inputMode ? { inputMode: props.inputMode } : {})}
      {...(props.maxLength ? { maxLength: props.maxLength } : {})}
      {...(props.disabled ? { disabled: true } : {})}
      {...(props.onKeyDown ? { onKeyDown: props.onKeyDown } : {})}
      onChange={(e) => props.onChange(e.target.value)}
    />
  );
  return (
    <div className="ml-ol-field">
      <label className="ml-ol-field__label" htmlFor={id}>
        {props.label}
      </label>
      {props.inline ? (
        <div className="ml-ol-inline">
          {input}
          {props.inline}
        </div>
      ) : (
        input
      )}
      {props.hint && (
        <p className="ml-ol-field__hint" id={hintId}>
          {props.hint}
        </p>
      )}
      {props.after}
    </div>
  );
}
