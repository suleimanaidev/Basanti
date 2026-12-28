"use client";

/**
 * Basanti — the holographic character portrait inside the holo stage.
 *
 * Uses the portrait (public/basanti.png), shown at its natural 3:4 aspect
 * ratio (no cropping, no stretching) inside the holo frame. The blink and
 * mouth variants are overlaid in the SAME percentage coordinate box with
 * feathered masks, so they stay aligned at every screen size. Variants are
 * preloaded; if a file is missing that overlay is skipped.
 *
 * States: idle / listening / thinking / speaking / done / error.
 *  - Blink: random every 3–6s for ~150ms in every state.
 *  - Lip sync: amplitude (from the audio analyser) is smoothed into
 *    closed / half / open mouth states while speaking.
 */

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

export type AvatarState =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "done"
  | "error";

type MouthState = "closed" | "half" | "open";

const VARIANTS = {
  blink: "/basanti-blink.png",
  mouthHalf: "/basanti-mouth-half.png",
  mouthOpen: "/basanti-mouth-open.png",
} as const;

type VariantKey = keyof typeof VARIANTS;

export type FaceOverride = "blink" | "half" | "open";

export default function BasantiAvatar({
  state,
  size = 220,
  amplitude = 0,
  priority = true,
  faceOverride = null,
}: {
  state: AvatarState;
  size?: number;
  amplitude?: number;
  priority?: boolean;
  faceOverride?: FaceOverride | null;
}) {
  const amp = Math.max(0, Math.min(1, amplitude));
  const ampRef = useRef(amp);
  useEffect(() => {
    ampRef.current = amp;
  }, [amp]);

  // Preload the blink / mouth variant images once. Missing files are ignored
  // (their overlay simply never appears).
  const [variants, setVariants] = useState<Partial<Record<VariantKey, boolean>>>({});
  useEffect(() => {
    let alive = true;
    for (const key of Object.keys(VARIANTS) as VariantKey[]) {
      const img = new window.Image();
      img.onload = () => {
        if (alive) setVariants((v) => (v[key] ? v : { ...v, [key]: true }));
      };
      img.onerror = () => {
        /* variant file missing — keep base portrait */
      };
      img.src = VARIANTS[key];
    }
    return () => {
      alive = false;
    };
  }, []);

  // Blink: random interval 3–6s, held ~150ms, in every state.
  const [blink, setBlink] = useState(false);
  useEffect(() => {
    let openTimer = 0;
    let closeTimer = 0;
    let stopped = false;
    const schedule = () => {
      if (stopped) return;
      openTimer = window.setTimeout(() => {
        setBlink(true);
        closeTimer = window.setTimeout(() => {
          setBlink(false);
          schedule();
        }, 150);
      }, 3000 + Math.random() * 3000);
    };
    schedule();
    return () => {
      stopped = true;
      window.clearTimeout(openTimer);
      window.clearTimeout(closeTimer);
    };
  }, []);

  // Lip sync: smooth the live amplitude into closed / half / open.
  const [mouth, setMouth] = useState<MouthState>("closed");
  useEffect(() => {
    if (state !== "speaking") {
      setMouth("closed");
      return;
    }
    let raf = 0;
    let smooth = 0;
    const tick = () => {
      const target = ampRef.current;
      // Rise a bit faster than fall so syllables read clearly but never flicker.
      smooth += (target - smooth) * (target > smooth ? 0.5 : 0.35);
      if (smooth < 0.005) smooth = 0;
      const next: MouthState = smooth < 0.07 ? "closed" : smooth < 0.38 ? "half" : "open";
      setMouth((m) => (m === next ? m : next));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state]);

  const photoStyle: CSSProperties = {
    width: "100%",
    height: "100%",
    objectFit: "contain",
    display: "block",
  };

  // Temporary "Test face" override: forces blink / half / open mouth.
  const effectiveMouth: MouthState =
    faceOverride === "half" ? "half" : faceOverride === "open" ? "open" : faceOverride === "blink" ? "closed" : mouth;
  const blinkOn = blink || faceOverride === "blink";

  return (
    <div
      className={`basanti-stage basanti-stage--${state}`}
      style={{ width: size, height: size, ["--amp" as string]: amp }}
      data-state={state}
      data-mouth={effectiveMouth}
      data-blink={blinkOn ? "1" : "0"}
      data-amp={amp.toFixed(2)}
      data-variants={Object.keys(variants).join(",")}
    >
      <div className="basanti-ring" />
      <div className="basanti-ring basanti-ring--2" />
      <div className={`basanti-glow basanti-glow--${state}`} />
      {(state === "listening" || state === "speaking") && (
        <>
          <span className="basanti-ping" aria-hidden="true" />
          <span className="basanti-ping basanti-ping--2" aria-hidden="true" />
        </>
      )}
      {state === "thinking" && (
        <div className="basanti-particles" aria-hidden="true" />
      )}

      {/* the character — natural 3:4 frame, full portrait, no crop */}
      <div className="basanti-portrait-frame">
        {/* base + overlays share one animated wrapper so they stay aligned */}
        <div className="basanti-face">
          <Image
            className="basanti-photo-img"
            src="/basanti.png"
            alt={`Basanti — ${state}`}
            width={1080}
            height={1440}
            priority={priority}
            sizes={`${size}px`}
            style={photoStyle}
          />

          {/* feathered eye / mouth overlays cut from the variant frames */}
          {variants.blink && (
            <img
              className={`ba-overlay ba-overlay--blink ${blinkOn ? "is-on" : ""}`}
              src={VARIANTS.blink}
              alt=""
              aria-hidden="true"
              draggable={false}
            />
          )}
          {variants.mouthHalf && (
            <img
              className={`ba-overlay ba-overlay--mouth-half ${effectiveMouth === "half" ? "is-on" : ""}`}
              src={VARIANTS.mouthHalf}
              alt=""
              aria-hidden="true"
              draggable={false}
            />
          )}
          {variants.mouthOpen && (
            <img
              className={`ba-overlay ba-overlay--mouth-open ${effectiveMouth === "open" ? "is-on" : ""}`}
              src={VARIANTS.mouthOpen}
              alt=""
              aria-hidden="true"
              draggable={false}
            />
          )}
        </div>

        <span className="ba-scanlines-overlay" aria-hidden="true" />
        <span className="ba-scanbeam" aria-hidden="true" />
        {state === "speaking" && (
          <>
            <span className="ba-voice-glow" aria-hidden="true" />
            <span className="ba-eq" aria-hidden="true">
              <i style={{ ["--k" as string]: 0.55 }} />
              <i style={{ ["--k" as string]: 0.85 }} />
              <i style={{ ["--k" as string]: 1 }} />
              <i style={{ ["--k" as string]: 0.75 }} />
              <i style={{ ["--k" as string]: 0.5 }} />
            </span>
          </>
        )}
      </div>

      {/* holographic overlay above the portrait */}
      <svg
        viewBox="0 0 240 240"
        width={size}
        height={size}
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          overflow: "visible",
          pointerEvents: "none",
          zIndex: 3,
        }}
      >
        <HoloRing state={state} />
      </svg>

      {/* listening sound waves */}
      {state === "listening" && <ListenCues />}
    </div>
  );
}

function ListenCues() {
  return (
    <svg
      viewBox="0 0 240 240"
      width={220}
      height={220}
      aria-hidden="true"
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        overflow: "visible",
        pointerEvents: "none",
        zIndex: 4,
      }}
    >
      <g
        className="basanti-waves"
        stroke="#22d3ee"
        strokeWidth="2"
        fill="none"
        strokeLinecap="round"
        opacity="0.85"
      >
        <path d="M40 104 Q 32 112, 40 120" />
        <path d="M30 98 Q 18 112, 30 126" opacity="0.55" />
        <path d="M200 104 Q 208 112, 200 120" />
        <path d="M210 98 Q 222 112, 210 126" opacity="0.55" />
      </g>
    </svg>
  );
}

/**
 * Holographic outer ring — a futuristic data ring with tick marks, a sweeping
 * radar arc, and short orbiting data nodes. Purely decorative; animates via CSS.
 */
function HoloRing({ state }: { state: AvatarState }) {
  const arcColor =
    state === "listening"
      ? "#22d3ee"
      : state === "speaking"
        ? "#38bdf8"
        : state === "done"
          ? "#e2589a"
          : state === "error"
            ? "#f87171"
            : "#7c5cff";
  return (
    <g className="ba-holo" aria-hidden="true">
      {/* faint full circle outline */}
      <circle cx="120" cy="120" r="113" fill="none" stroke="rgba(124,92,255,0.22)" strokeWidth="0.6" />
      {/* tick marks around the ring */}
      <g stroke="rgba(34,211,238,0.5)" strokeWidth="1">
        {Array.from({ length: 48 }).map((_, i) => {
          const a = (i / 48) * Math.PI * 2;
          const r1 = 110;
          const r2 = i % 4 === 0 ? 104 : 107;
          // Round to 2 decimals so SSR and client markup match exactly (no
          // hydration mismatch from float precision).
          return (
            <line
              key={i}
              x1={Number((120 + Math.cos(a) * r1).toFixed(2))}
              y1={Number((120 + Math.sin(a) * r1).toFixed(2))}
              x2={Number((120 + Math.cos(a) * r2).toFixed(2))}
              y2={Number((120 + Math.sin(a) * r2).toFixed(2))}
            />
          );
        })}
      </g>
      {/* sweeping radar arc */}
      <circle
        cx="120"
        cy="120"
        r="109"
        fill="none"
        stroke={arcColor}
        strokeWidth="2"
        strokeDasharray="60 624"
        strokeLinecap="round"
        opacity="0.7"
        className="ba-holo-sweep"
        style={{ filter: `drop-shadow(0 0 5px ${arcColor})` }}
      />
      {/* orbiting data nodes */}
      <g className="ba-holo-orbit">
        <circle cx="120" cy="11" r="2.4" fill="#22d3ee" style={{ filter: "drop-shadow(0 0 4px #22d3ee)" }} />
      </g>
      <g className="ba-holo-orbit ba-holo-orbit--rev">
        <circle cx="120" cy="11" r="1.8" fill="#e2589a" style={{ filter: "drop-shadow(0 0 4px #e2589a)" }} />
      </g>
    </g>
  );
}
