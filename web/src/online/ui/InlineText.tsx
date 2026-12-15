/**
 * The inline marks of the privacy page file: `**bold**` is drawn bold, `` `code` `` (the operator's details in angle brackets) is drawn as plain text. Nothing else is interpreted;
 * the text is never HTML (docs/online-privacy-page.md uses these two marks only).
 */
export function InlineText({ text }: { text: string }): React.JSX.Element {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <>
      {parts.map((p, i) => {
        if (p.startsWith('**') && p.endsWith('**') && p.length > 4) return <strong key={i}>{p.slice(2, -2).replaceAll('`', '')}</strong>; // the file nests code in bold: **`<host of the app>`**
        if (p.startsWith('`') && p.endsWith('`') && p.length > 2) return <span key={i}>{p.slice(1, -1)}</span>;
        return <span key={i}>{p}</span>;
      })}
    </>
  );
}
