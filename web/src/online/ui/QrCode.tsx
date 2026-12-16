/**
 * The QR code of an invite as inline SVG: one path of horizontal runs of dark modules, a quiet zone of four modules, black on white.
 * Origin: UI spec, "Code splitting, network and build", rule 4 (the QR code is inline SVG built from `PairingView.qr`, because `img-src` is `'self'` and allows no `data:` image; no `style`
 * attribute) and criterion 20 (its modules equal `PairingView.qr.modules`); the gallery (`qr_svg()`, `ml-ol-qr`).
 * Rationale: the colours are presentation attributes, not a `style` attribute, so the policy of the page holds; the quiet zone is part of the picture because a scanner needs it on a dark theme too.
 * Limits: `modules` is the row-by-row grid of `contacts/qr.ts` (1 for dark); the drawing never reads anything else of the code.
 */
const QUIET = 4;

export function QrCode(props: { qr: { size: number; modules: Uint8Array }; label: string }): React.JSX.Element {
  const { size, modules } = props.qr;
  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; ) {
      if (!modules[y * size + x]) {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < size && modules[y * size + x + run]) run++;
      d += `M${x + QUIET} ${y + QUIET}h${run}v1h-${run}z`;
      x += run;
    }
  }
  const box = size + 2 * QUIET;
  return (
    <svg viewBox={`0 0 ${box} ${box}`} role="img" aria-label={props.label} xmlns="http://www.w3.org/2000/svg">
      <rect width={box} height={box} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}
