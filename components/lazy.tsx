"use client";

/**
 * Shared lazy-loaded wrappers for the client-only visual components.
 *
 * Each component is split into its own chunk via next/dynamic so the initial
 * route bundle stays small. HeroBackground (Three.js) skips SSR entirely and
 * shows the CSS gradient placeholder until its chunk loads; the rest are
 * wrapped in Suspense with lightweight placeholders.
 */

import { Suspense, useEffect, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";

const HeroBackground = dynamic(() => import("./HeroBackground"), {
  ssr: false,
  loading: () => (
    <div className="landing-hero-bg landing-hero-bg--placeholder" aria-hidden="true" />
  ),
});
const EffectsToggle = dynamic(() => import("./EffectsToggle"));
const TechOverlay = dynamic(() => import("./TechOverlay"));
const TiltCard = dynamic(() => import("./TiltCard"));

/**
 * Three.js is heavy, so the 3D hero background waits for idle time after the
 * first paint (the CSS gradient placeholder shows meanwhile).
 */
export function LazyHeroBackground({ className }: { className?: string }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const start = () => {
      if (!cancelled) setReady(true);
    };
    const w = window as unknown as {
      requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(start, { timeout: 2500 });
      return () => {
        cancelled = true;
        w.cancelIdleCallback?.(id);
      };
    }
    const id = window.setTimeout(start, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, []);

  if (!ready) {
    return (
      <div
        className={`${className ?? ""} landing-hero-bg--placeholder`.trim()}
        aria-hidden="true"
      />
    );
  }
  return <HeroBackground className={className} />;
}

export function LazyEffectsToggle({ compact = false }: { compact?: boolean }) {
  return (
    <Suspense
      fallback={
        <span
          className={`holo-toggle${compact ? " holo-toggle--compact" : ""}`}
          aria-hidden="true"
        />
      }
    >
      <EffectsToggle compact={compact} />
    </Suspense>
  );
}

export function LazyTechOverlay({
  className,
  noRings = false,
}: {
  className?: string;
  noRings?: boolean;
}) {
  return (
    <Suspense fallback={<div className={className} aria-hidden="true" />}>
      <TechOverlay className={className} noRings={noRings} />
    </Suspense>
  );
}

export function LazyTiltCard({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <Suspense
      fallback={
        <div className="landing-float-card">
          <span className="fc-ic" aria-hidden="true">{icon}</span>
          <h3>{title}</h3>
          {children}
        </div>
      }
    >
      <TiltCard icon={icon} title={title}>{children}</TiltCard>
    </Suspense>
  );
}
