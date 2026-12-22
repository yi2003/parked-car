// Inline SVG icons (no emoji: they render inconsistently across platforms).
const PATHS = {
  camera: 'M3 7h3l2-2h8l2 2h3v12H3z M12 10a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7',
  sound: 'M4 9h4l5-4v14l-5-4H4z M16 8.5a5 5 0 0 1 0 7 M18.5 6a8.5 8.5 0 0 1 0 12',
  mute: 'M4 9h4l5-4v14l-5-4H4z M16 9l5 6 M21 9l-5 6',
  reset: 'M5 12a7 7 0 1 0 2-5 M5 4v4h4',
  menu: 'M4 6h16 M4 12h16 M4 18h16',
  guides: 'M7 21L10 3 M17 21L14 3 M12 5v2 M12 11v2 M12 17v2',
  backup: 'M4 6h16v12H4z M8 15l4-5 4 5',
  fullscreen: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  close: 'M6 6l12 12 M18 6L6 18',
} as const;

export function Icon({ name, size = 16 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ verticalAlign: '-3px' }}>
      <path d={PATHS[name]} />
    </svg>
  );
}
