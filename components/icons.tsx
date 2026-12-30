/**
 * Modern stroke SVG icons for the landing page cards (Lucide-style,
 * 24px grid, currentColor so they inherit the card's neon tint).
 */
type IconProps = { size?: number; strokeWidth?: number };

function Svg({
  size = 20,
  strokeWidth = 1.7,
  children,
}: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** Live voice call — audio waveform bars. */
export function IconVoice(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M3 10v4" />
      <path d="M7 7v10" />
      <path d="M11 4v16" />
      <path d="M15 8v8" />
      <path d="M19 10.5v3" />
      <path d="M22 11.5v1" />
    </Svg>
  );
}

/** Microphone — natural voice conversation. */
export function IconMic(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="9" y="2.5" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3.5" />
    </Svg>
  );
}

/** Full duplex — waves radiating both ways from a centre dot. */
export function IconDuplex(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <path d="M8.5 8.5a5 5 0 0 0 0 7" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M5.5 5.5a9.2 9.2 0 0 0 0 13" />
      <path d="M18.5 5.5a9.2 9.2 0 0 1 0 13" />
    </Svg>
  );
}

/** Scheduled task — clock. */
export function IconSchedule(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.2 2" />
    </Svg>
  );
}

/** Chat threads — two overlapping speech bubbles. */
export function IconChat(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2Z" />
      <path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1" />
    </Svg>
  );
}

/** To-do agent — checklist with ticks. */
export function IconTodo(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M10 6h11" />
      <path d="M10 12h11" />
      <path d="M10 18h11" />
      <path d="m3 6 1.4 1.4L7 4.8" />
      <path d="m3 12 1.4 1.4L7 10.8" />
      <path d="m3 18 1.4 1.4L7 16.8" />
    </Svg>
  );
}

/** Weather + day planning — sun over a small cloud. */
export function IconWeather(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="8.5" cy="8.5" r="3.4" />
      <path d="M8.5 2.2v1.4M8.5 13.4v1.4M2.2 8.5h1.4M13.4 8.5h1.4M4.1 4.1l1 1M11.9 11.9l1 1M12.9 4.1l-1 1M5.1 11.9l-1 1" />
      <path d="M13 20.5h5.6a2.9 2.9 0 0 0 .4-5.8 4 4 0 0 0-7.7-1 3.4 3.4 0 0 0 1.7 6.8Z" />
    </Svg>
  );
}

/** Runs in your browser — globe. */
export function IconBrowser(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a13.5 13.5 0 0 1 0 18a13.5 13.5 0 0 1 0-18" />
    </Svg>
  );
}

/** Sparkle — hands-free intelligence. */
export function IconSparkle(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z" />
      <path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7Z" />
    </Svg>
  );
}
