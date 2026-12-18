// The icons of the online screens, drawn inline (so that the lazy tier needs no sprite and an offline build has none of them). Paths: the sprite of the design gallery
// (web/design/online/_tools/gen/core.py, `APP_SPRITE` and `NEW_SPRITE`). They follow the theme through `currentColor` and are hidden from screen readers: a text always names the state.
const PATHS = {
  alert: 'M12 3.5 2.5 20h19zM12 10v4.5M12 17.2v.3',
  info: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 11v5.5M12 7.8v.3',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  wait: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 7v5l3 2',
  back: 'M15 6l-6 6 6 6',
  chevron: 'M9 6l6 6-6 6',
  reconnect: 'M19.5 9.5A8 8 0 0 0 5.2 7.6L4 9M4 4.5V9h4.5M4.5 14.5a8 8 0 0 0 14.3 1.9L20 15M20 19.5V15h-4.5',
  trash: 'M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13',
  key: 'M4 15a4 4 0 1 0 8 0 4 4 0 1 0-8 0M11 12l8.5-8.5M16 7l2.5 2.5',
  phone: 'M7 4.5a2.5 2.5 0 0 1 2.5-2h5A2.5 2.5 0 0 1 17 4.5v15a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 7 19.5zM11 18.5h2',
  userplus: 'M6.5 8a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0M3.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6',
  paste: 'M5.5 6.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2zM9 4.5V3h6v1.5M9 11h6M9 15h4',
  copy: 'M10 10a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2zM16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2',
  share: 'M12 3.5v11M8 7.5l4-4 4 4M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7',
  edit: 'M4 20h4L19 9l-4-4L4 16z',
  play: 'M8 5l11 7-11 7z',
  new: 'M3.5 12a8.5 8.5 0 1 0 17 0 8.5 8.5 0 1 0-17 0M12 8v8M8 12h8',
  branch: 'M4 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M4 19a2 2 0 1 0 4 0 2 2 0 1 0-4 0M16 9a2 2 0 1 0 4 0 2 2 0 1 0-4 0M6 7v10M18 11c0 4-6 3-11.2 6.6',
  direct: 'M2 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M8 12h8',
  relay: 'M1.7 17a2.8 2.8 0 1 0 5.6 0 2.8 2.8 0 1 0-5.6 0M16.7 17a2.8 2.8 0 1 0 5.6 0 2.8 2.8 0 1 0-5.6 0M10.5 3.5h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1zM6.4 15l3.9-6.4M13.7 8.6l3.9 6.4',
  qr: 'M5 4h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM15 4h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM5 14h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zM14 14h2v2M20 14v6h-4M14 18v2',
  door: 'M13 4H6v16h7M10 12h10M17 9l3 3-3 3',
  shield: 'M12 3l7.5 3v5.5c0 4.5-3.3 8-7.5 9.5-4.2-1.5-7.5-5-7.5-9.5V6z',
  lantern: 'M9.5 4.8a2.5 2.5 0 0 1 5 0M8 4.8h8l1.6 2.7H6.4zM7.4 7.5h9.2v9.8a2.4 2.4 0 0 1-2.4 2.4H9.8a2.4 2.4 0 0 1-2.4-2.4zM9 21.2h6',
  broken: 'M2 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M8 12h2.2M13.8 12H16M10.6 16l2.8-8',
  interrupted: 'M2 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M8.2 12h1.4M11.3 12h1.4M14.4 12h1.4',
  // the two icons of the sync indicator (UI spec, "The sync indicator"): arrows that follow each other round a circle, and two bars; both draw on the theme through currentColor
  sync: 'M4 12a8 8 0 0 1 13.7-5.6L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.6L4 15.5M4 20v-4.5h4.5',
  pause: 'M8 5v14M16 5v14',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2',
  flag: 'M5 21V4M5 4.5h11l-2 4 2 4H5',
  undo: 'M9 7 4 12l5 5M4 12h11a5 5 0 0 1 0 10h-3',
  ext: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  hidden: 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM9.5 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M4 4l16 16',
  'p-online': 'M6 12a6 6 0 1 0 12 0 6 6 0 1 0-12 0',
  'p-offline': 'M6 12a6 6 0 1 0 12 0 6 6 0 1 0-12 0',
  'p-probing': 'M6 12a6 6 0 1 0 12 0 6 6 0 1 0-12 0',
  'p-unavailable': 'M5 12a7 7 0 1 0 14 0 7 7 0 1 0-14 0M8 12h8',
  'p-hidden': 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM9.5 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M4 4l16 16',
  'p-unknown': 'M6 12a6 6 0 1 0 12 0 6 6 0 1 0-12 0M9.5 12h5',
} as const;
export type IconName = keyof typeof PATHS;

export function Ico({ name, fill = false, dashed = false, spin = false }: { name: IconName; fill?: boolean; dashed?: boolean; spin?: boolean }): React.JSX.Element {
  return (
    <svg className={spin ? 'ml-icon ml-ol-spin' : 'ml-icon'} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} {...(fill ? { fill: 'currentColor' } : {})} {...(dashed ? { strokeDasharray: '2.4 2.4' } : {})} />
    </svg>
  );
}

/** The lantern of the strip: empty (offline), lit (online), slashed (not connected). */
export function Lantern({ state }: { state: 'off' | 'on' | 'out' }): React.JSX.Element {
  return (
    <svg className="ml-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS.lantern} />
      {state === 'on' ? <path d="M12 9.6c1.9 2 2.6 3.5 2.6 4.8a2.6 2.6 0 0 1-5.2 0c0-1.3.7-2.8 2.6-4.8z" fill="currentColor" /> : <path d="M12 14.6v2" />}
      {state === 'out' && <path d="M3 3.5l18 17" />}
    </svg>
  );
}

/** The ring of the waiting step: a track and a fill that grows with the time that has passed; the remaining seconds stand in it as plain text. */
export function Ring({ seconds, fraction }: { seconds: number; fraction: number }): React.JSX.Element {
  const c = 2 * Math.PI * 17;
  return (
    <>
      <svg className="ml-ol-ring" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        <circle className="ml-ol-ring__track" cx="20" cy="20" r="17" />
        <circle className="ml-ol-ring__fill" cx="20" cy="20" r="17" strokeDasharray={`${(c * fraction).toFixed(1)} ${c.toFixed(1)}`} />
      </svg>
      <span className="ml-ol-ring__num" aria-hidden="true">{seconds}</span>
    </>
  );
}

/** The marble of a side, from the sprite of the app (the app draws `Sprite` once). A component of its own, because the app's `Swatch` takes a prop named `style`, which the policy check of the markup refuses. */
export function Piece({ side }: { side: 'a' | 'b' }): React.JSX.Element {
  return (
    <svg className="ml-swatch" viewBox="-16 -16 32 32" aria-hidden="true">
      <use href={`#ml-piece-${side}`} />
    </svg>
  );
}
