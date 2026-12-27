import { ReactNode } from 'react'

// Ein durchgängiges Linien-Icon-Set (24er-Raster, einfarbig über currentColor).
// Ersetzt die früher als Icons genutzten Emojis – Icons übernehmen damit die
// Farbe ihrer Umgebung und sehen auf jedem Gerät gleich aus.
const P: Record<string, ReactNode> = {
  home: <><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /></>,
  dumbbell: <path d="M7.5 8v8M4.5 10v4M19.5 10v4M16.5 8v8M7.5 12h9" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  food: <><path d="M7 3v7a2 2 0 0 0 2 2v9M5 3v5M9 3v5" /><path d="M17 21v-8m0 0c-2 0-3-2-3-5s1-5 3-5v10Z" /></>,
  scale: <><rect x="4" y="4" width="16" height="16" rx="4" /><path d="M9 9.5a4.2 4.2 0 0 1 6 0M12 9.5l1.5-2" /></>,
  flame: <path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5.3 1.6 1.2 2.4 2 2.5.4-2.3-.2-5 1-8Z" />,
  scan: <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M8 9v6M11 9v6M14 9v6M17 9v6" />,
  play: <path d="M8 5.5v13l10-6.5-10-6.5Z" />,
  pause: <path d="M8.5 5.5v13M15.5 5.5v13" />,
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2" />,
  spark: <path d="M12 4l1.8 4.7 4.7 1.8-4.7 1.8L12 17l-1.8-4.7-4.7-1.8 4.7-1.8L12 4ZM18.5 16.5v3M17 18h3" />,
  search: <><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></>,
  timer: <><circle cx="12" cy="13.5" r="7" /><path d="M12 13.5V10M10 3.5h4" /></>,
  clock: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4.5l3 1.5" /></>,
  trash: <path d="M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7" />,
  pencil: <path d="M5 19l1-4L16.5 4.5l3 3L9 18l-4 1Z" />,
  run: <><circle cx="14.5" cy="5" r="1.8" /><path d="M6 12.5l3.5-3 3.5 1 2 3.5 3 .5M10.5 13.5 12 17l-2.5 4M12 17l4 1.5" /></>,
  note: <><rect x="5" y="4" width="14" height="16" rx="2.5" /><path d="M9 9h6M9 13h6M9 17h3" /></>,
  camera: <><path d="M4 8.5h3l1.5-2.5h7L17 8.5h3V19H4V8.5Z" /><circle cx="12" cy="13.5" r="3.2" /></>,
  trophy: <path d="M8 4h8v5a4 4 0 0 1-8 0V4ZM8 6H5c0 3 1.5 4 3 4M16 6h3c0 3-1.5 4-3 4M12 13v4M8.5 20h7" />,
  chart: <><path d="M4 20h16" /><path d="M7 20v-7M12 20V6M17 20v-10" /></>,
  calendar: <><rect x="4" y="5" width="16" height="15" rx="2.5" /><path d="M4 10h16M8.5 3v4M15.5 3v4" /></>,
  user: <><circle cx="12" cy="8.5" r="3.5" /><path d="M5 20c.6-3.5 3.4-5.5 7-5.5s6.4 2 7 5.5" /></>,
  right: <path d="m9 5.5 6.5 6.5L9 18.5" />,
  left: <path d="M15 5.5 8.5 12l6.5 6.5" />,
  down: <path d="m5.5 9 6.5 6.5L18.5 9" />,
  up: <path d="m5.5 15 6.5-6.5L18.5 15" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  heart: <path d="M12 20s-7-4.3-7-9.5A3.8 3.8 0 0 1 12 8a3.8 3.8 0 0 1 7 2.5c0 5.2-7 9.5-7 9.5Z" />,
  bolt: <path d="M13 3 5.5 13.5H12L11 21l7.5-10.5H12L13 3Z" />,
  target: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r=".8" /></>,
  more: <path d="M6 12h.01M12 12h.01M18 12h.01" />,
  grip: <path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" />,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M12 3.5v2.5M12 18v2.5M3.5 12H6M18 12h2.5M6 6l1.8 1.8M16.2 16.2 18 18M6 18l1.8-1.8M16.2 7.8 18 6" /></>,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></>,
  warn: <path d="M12 4 3 19.5h18L12 4ZM12 10v4.5M12 17h.01" />,
  undo: <path d="M8 6 4 10l4 4M4 10h10a5 5 0 0 1 0 10h-3" />,
  logout: <path d="M10 4.5H6a1.5 1.5 0 0 0-1.5 1.5v12A1.5 1.5 0 0 0 6 19.5h4M15 8l4 4-4 4M19 12H9.5" />,
  list: <path d="M8.5 6.5H20M8.5 12H20M8.5 17.5H20M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" />,
  sound: <path d="M4.5 9.5v5h3l4.5 4v-13l-4.5 4h-3ZM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" />,
  mute: <path d="M4.5 9.5v5h3l4.5 4v-13l-4.5 4h-3ZM16 9.5l5 5M21 9.5l-5 5" />,
  stairs: <path d="M4 19.5h4.5V15H13v-4.5h4.5V6H20" />,
  bike: <><circle cx="6.5" cy="16" r="3.5" /><circle cx="17.5" cy="16" r="3.5" /><path d="m6.5 16 3.5-7h5l2.5 7M10 9l3.5 7M9 6.5h2.5" /></>,
  row: <path d="M3 17c2 1.3 4 1.3 6 0s4-1.3 6 0 4 1.3 6 0M7 13l5-7 3 4M14 6h.01" />,
  moon: <path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5Z" />,
  lock: <><rect x="5.5" y="10.5" width="13" height="9.5" rx="2" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></>,
  bell: <path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5l1.5-1.5ZM10 20.5h4" />,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 5.5v-1h-11v11h1" /></>,
  trendUp: <path d="M4 16.5 9.5 11l3.5 3.5L20 7.5M15 7.5h5v5" />,
  trendDown: <path d="M4 7.5 9.5 13l3.5-3.5 7 7M15 16.5h5v-5" />,
  cloudOff: <path d="M7 18.5a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 16.9 9.6 4.5 4.5 0 0 1 17 18.5H7ZM4 4l16 16" />,
  cloudOk: <path d="M7 18.5a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 16.9 9.6 4.5 4.5 0 0 1 17 18.5H7ZM9.5 13.5l2 2 3.5-3.5" />,
  refresh: <path d="M19.5 12a7.5 7.5 0 0 1-13.3 4.7M4.5 12a7.5 7.5 0 0 1 13.3-4.7M18 3.5v4h-4M6 20.5v-4h4" />,
  share: <path d="M12 15V4M8 7.5 12 3.5l4 4M5.5 12.5v6A1.5 1.5 0 0 0 7 20h10a1.5 1.5 0 0 0 1.5-1.5v-6" />,
  bluetooth: <path d="m7 8 10 8-5 4V4l5 4-10 8" />,
  ruler: <path d="M3.5 15.5 15.5 3.5l5 5-12 12-5-5ZM8 11l1.5 1.5M11 8l1.5 1.5M14 5l1.5 1.5" />,
  medal: <><circle cx="12" cy="14.5" r="5" /><path d="M9 10 6.5 3.5h11L15 10M12 12.5v4" /></>,
  arrowUp: <path d="M12 19V5.5M6 11l6-6 6 6" />,
  arrowDown: <path d="M12 5v13.5M6 13l6 6 6-6" />,
  swap: <path d="M7 7h12M16 4l3 3-3 3M17 17H5M8 14l-3 3 3 3" />
}

export type IconName = keyof typeof P

export function Icon({ name, className, size = 22, strokeWidth = 1.8 }: {
  name: string; className?: string; size?: number; strokeWidth?: number
}) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      className={className} aria-hidden="true" style={{ flex: 'none' }}>
      {P[name] ?? P.info}
    </svg>
  )
}

// Geräte-Icons für die Ausdauer-Vorlagen
export const MACHINE_ICON: Record<string, string> = {
  treppensteiger: 'stairs', laufband: 'run', ergometer: 'bike', 'rudergerät': 'row', crosstrainer: 'swap'
}
export const machineIcon = (machine: string) => MACHINE_ICON[machine.trim().toLowerCase()] ?? 'heart'
