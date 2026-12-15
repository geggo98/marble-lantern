// A confirmation of an irreversible action: it starts on "Cancel" and Escape cancels (UI spec, "Accessibility", rule 1; criterion 8; ADR 0007, "What the app never does", item 7).
import { OnlineDialog } from './OnlineDialog';
import { AnswerPair } from './AnswerPair';

export function ConfirmDialog(props: { title: string; text: string; confirm: string; cancel: string; onConfirm: () => void; onCancel: () => void }): React.JSX.Element {
  return (
    <OnlineDialog title={props.title} onEscape={props.onCancel} foot={<ConfirmButtons {...props} />}>
      <p>{props.text}</p>
    </OnlineDialog>
  );
}

function ConfirmButtons(props: { confirm: string; cancel: string; onConfirm: () => void; onCancel: () => void }): React.JSX.Element {
  // the same pair as everywhere; the focus mark sits on the safe answer
  return (
    <div className="ml-ol-pair">
      <button type="button" className="ml-btn" onClick={props.onConfirm}>
        <span>{props.confirm}</span>
      </button>
      <button type="button" className="ml-btn" data-autofocus="" onClick={props.onCancel}>
        <span>{props.cancel}</span>
      </button>
    </div>
  );
}
