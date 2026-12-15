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
  lantern: 'M9.5 4.8a2.5 2.5 0 0 1 5 0M8 4.8h8l1.6 2.7H6.4zM7.4 7.5h9.2v9.8a2.4 2.4 0 0 1-2.4 2.4H9.8a2.4 2.4 0 0 1-2.4-2.4zM9 21.2h6',
  'p-online': 'M6 12a6 6 0 1 0 12 0 6 6 0 1 0-12 0',
  'p-offline': 'M6 12a6 6 0 1 0 12 0 6 6 0 1 0-12 0',
  'p-probing': 'M6 12a6 6 0 1 0 12 0 6 6 0 1 0-12 0',
  'p-unavailable': 'M5 12a7 7 0 1 0 14 0 7 7 0 1 0-14 0M8 12h8',
  'p-hidden': 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM9.5 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M4 4l16 16',
  'p-unknown': 'M6 12a6 6 0 1 0 12 0 6 6 0 1 0-12 0M9.5 12h5',
} as const;
export type IconName = keyof typeof PATHS;

export function Ico({ name, fill = false, dashed = false }: { name: IconName; fill?: boolean; dashed?: boolean }): React.JSX.Element {
  return (
    <svg className="ml-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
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
