/**
 * Two answers that weigh the same: one component, one variant, side by side, neither primary, neither the default button of its dialog.
 *
 * Origin: ADR 0007, design rule 3 ("The two answers weigh the same") and "Notes for phase P6" ("The two buttons of layer 1 get the same component and variant, and so do the two
 * buttons of W-CHANGE"); "What the app never does", item 2; UI spec, criterion 3.
 */
export function AnswerPair(props: { first: { label: string; onClick: () => void }; second: { label: string; onClick: () => void } }): React.JSX.Element {
  return (
    <div className="ml-ol-pair">
      {[props.first, props.second].map((a) => (
        <button key={a.label} type="button" className="ml-btn" onClick={a.onClick}>
          <span>{a.label}</span>
        </button>
      ))}
    </div>
  );
}
