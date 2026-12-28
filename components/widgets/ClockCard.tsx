"use client";

import { useEffect, useState } from "react";

/** Slim one-line clock: time on the left, day + date on the right (~50px tall). */
export default function ClockCard() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!now) {
    return (
      <div className="glass glass-glow clock-slim shrink-0">
        <span className="clock-slim-time neon-text font-mono">--:--:--</span>
        <span className="clock-slim-date">Karachi</span>
      </div>
    );
  }
  // Asia/Karachi time.
  const time = now.toLocaleTimeString("en-GB", {
    timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  const date = now.toLocaleDateString("en-GB", {
    timeZone: "Asia/Karachi", weekday: "long", month: "short", day: "numeric",
  });
  return (
    <div className="glass glass-glow clock-slim shrink-0">
      <span className="clock-slim-time neon-text font-mono">{time}</span>
      <span className="clock-slim-date">{date} · Karachi</span>
    </div>
  );
}
