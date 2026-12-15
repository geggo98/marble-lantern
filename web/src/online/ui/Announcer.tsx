// The one polite live region of a page (UI spec, "Accessibility", rule 3; design rule 3 of the gallery): it gets one sentence per change of state, never a running number.
export function Announcer({ message }: { message: string }): React.JSX.Element {
  return (
    <p className="ml-visually-hidden" role="status">
      {message}
    </p>
  );
}
