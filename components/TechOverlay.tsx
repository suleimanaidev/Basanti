"use client";

/**
 * Pure-CSS futuristic technology overlay for the hero.
 *
 * Renders layered holographic effects behind/around the avatar that do NOT
 * depend on WebGL, so they always animate even in headless or low-end browsers:
 *  - rotating dashed orbital rings
 *  - a vertical scan line sweeping the frame
 *  - floating data particles drifting upward
 *  - a subtle grid floor perspective
 *  - corner HUD brackets
 */
export default function TechOverlay({
  className,
  noRings = false,
}: {
  className?: string;
  noRings?: boolean;
}) {
  return (
    <div className={className} aria-hidden="true">
      {/* perspective grid floor */}
      <div className="tech-grid" />

      {/* rotating orbital rings (hidden when rendered separately by AvatarRings) */}
      {!noRings && (
        <>
          <div className="tech-orbit-bloom" />
          <div className="tech-orbit tech-orbit--1" />
          <div className="tech-orbit tech-orbit--2" />
          <div className="tech-orbit tech-orbit--3" />
        </>
      )}

      {/* sweeping scan line */}
      <div className="tech-scan" />

      {/* corner HUD brackets */}
      <span className="tech-hud tech-hud--tl" />
      <span className="tech-hud tech-hud--tr" />
      <span className="tech-hud tech-hud--bl" />
      <span className="tech-hud tech-hud--br" />

      {/* floating data particles */}
      <div className="tech-particles">
        {Array.from({ length: 14 }).map((_, i) => (
          <span
            key={i}
            className="tech-particle"
            style={{
              left: `${(i * 7.3) % 100}%`,
              animationDelay: `${(i * 0.9) % 6}s`,
              animationDuration: `${7 + (i % 5)}s`,
            }}
          />
        ))}
      </div>
    </div>
  );
}
