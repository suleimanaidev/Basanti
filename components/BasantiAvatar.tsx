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

import { preload } from "react-dom";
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

// Pre-generated responsive AVIF/WebP variants (public/avatars). Static files
// avoid on-demand image-optimizer latency and let the browser pick the exact
// width it needs for the 3:4 portrait frame.
const PORTRAIT_WIDTHS = [240, 320, 400, 480, 640, 720, 960];
const FRAME_WIDTHS = [240, 320, 400, 480, 640, 720];

function srcSet(base: string, widths: number[], ext: "avif" | "webp") {
  return widths.map((w) => `/avatars/${base}-${w}.${ext} ${w}w`).join(", ");
}

const PORTRAIT_AVIF = srcSet("basanti", PORTRAIT_WIDTHS, "avif");
const PORTRAIT_WEBP = srcSet("basanti", PORTRAIT_WIDTHS, "webp");
const BLINK_AVIF = srcSet("basanti-blink", FRAME_WIDTHS, "avif");
const BLINK_WEBP = srcSet("basanti-blink", FRAME_WIDTHS, "webp");
const MOUTH_HALF_AVIF = srcSet("basanti-mouth-half", FRAME_WIDTHS, "avif");
const MOUTH_HALF_WEBP = srcSet("basanti-mouth-half", FRAME_WIDTHS, "webp");
const MOUTH_OPEN_AVIF = srcSet("basanti-mouth-open", FRAME_WIDTHS, "avif");
const MOUTH_OPEN_WEBP = srcSet("basanti-mouth-open", FRAME_WIDTHS, "webp");

const VARIANTS = {
  blink: "/avatars/basanti-blink-640.webp",
  mouthHalf: "/avatars/basanti-mouth-half-640.webp",
  mouthOpen: "/avatars/basanti-mouth-open-640.webp",
} as const;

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

  // The portrait frame is a 3:4 box inside the stage, so its rendered width is
  // 0.75 × size. Passing the real rendered width lets next/image pick the
  // smallest AVIF/WebP candidate that still looks sharp on high-DPR screens.
  const portraitSizes = `${Math.round(size * 0.75)}px`;

  // Preload the main portrait (priority) and the blink / mouth frames so they
  // are ready before the first blink or lip-sync transition.
  const preloadKey = `${priority ? "p" : "l"}:${portraitSizes}`;
  const preloadedRef = useRef("");
  if (preloadedRef.current !== preloadKey) {
    preloadedRef.current = preloadKey;
    if (priority) {
      preload("/avatars/basanti-400.avif", {
        as: "image",
        type: "image/avif",
        imageSrcSet: PORTRAIT_AVIF,
        imageSizes: portraitSizes,
        fetchPriority: "high",
      });
    }
    for (const [name, imageSrcSet] of [
      ["basanti-blink", BLINK_AVIF],
      ["basanti-mouth-half", MOUTH_HALF_AVIF],
      ["basanti-mouth-open", MOUTH_OPEN_AVIF],
    ] as const) {
      preload(`/avatars/${name}-400.avif`, {
        as: "image",
        type: "image/avif",
        imageSrcSet,
        imageSizes: portraitSizes,
        fetchPriority: "low",
      });
    }
  }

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
      style={{ width: size, height: size, ["--amp" as string]: state === "speaking" ? amp : 0 }}
      data-state={state}
      data-mouth={effectiveMouth}
      data-blink={blinkOn ? "1" : "0"}
      data-amp={amp.toFixed(2)}
    >
      <div className="ba-ring-bloom" aria-hidden="true" />
      <div className="ba-ring-bloom ba-ring-bloom--2" aria-hidden="true" />
      <div className="basanti-ring" />
      <div className="basanti-ring basanti-ring--2" />
      <div className={`basanti-glow basanti-glow--${state}`} />
      <div className="basanti-outline-aura" aria-hidden="true" />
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
          <picture style={{ display: "contents" }}>
            <source type="image/avif" srcSet={PORTRAIT_AVIF} sizes={portraitSizes} />
            <img
              className="basanti-photo-img"
              src="/avatars/basanti-640.webp"
              srcSet={PORTRAIT_WEBP}
              sizes={portraitSizes}
              alt={`Basanti — ${state}`}
              width={1080}
              height={1440}
              loading={priority ? "eager" : "lazy"}
              fetchPriority={priority ? "high" : "auto"}
              decoding="async"
              style={photoStyle}
            />
          </picture>

          {/* feathered eye / mouth overlays cut from the variant frames.
              All three share the exact same coordinate box as the base
              portrait and are preloaded so blink / lip-sync never lag. */}
          <picture style={{ display: "contents" }}>
            <source type="image/avif" srcSet={BLINK_AVIF} sizes={portraitSizes} />
            <img
              className={`ba-overlay ba-overlay--blink ${blinkOn ? "is-on" : ""}`}
              src={VARIANTS.blink}
              srcSet={BLINK_WEBP}
              sizes={portraitSizes}
              alt=""
              aria-hidden="true"
              width={720}
              height={960}
              loading="eager"
              fetchPriority="low"
              decoding="async"
              draggable={false}
            />
          </picture>
          <picture style={{ display: "contents" }}>
            <source type="image/avif" srcSet={MOUTH_HALF_AVIF} sizes={portraitSizes} />
            <img
              className={`ba-overlay ba-overlay--mouth-half ${effectiveMouth === "half" ? "is-on" : ""}`}
              src={VARIANTS.mouthHalf}
              srcSet={MOUTH_HALF_WEBP}
              sizes={portraitSizes}
              alt=""
              aria-hidden="true"
              width={720}
              height={960}
              loading="eager"
              fetchPriority="low"
              decoding="async"
              draggable={false}
            />
          </picture>
          <picture style={{ display: "contents" }}>
            <source type="image/avif" srcSet={MOUTH_OPEN_AVIF} sizes={portraitSizes} />
            <img
              className={`ba-overlay ba-overlay--mouth-open ${effectiveMouth === "open" ? "is-on" : ""}`}
              src={VARIANTS.mouthOpen}
              srcSet={MOUTH_OPEN_WEBP}
              sizes={portraitSizes}
              alt=""
              aria-hidden="true"
              width={720}
              height={960}
              loading="eager"
              fetchPriority="low"
              decoding="async"
              draggable={false}
            />
          </picture>

          {/* emissive outline bloom (masked off her face so eyes/skin stay crisp) */}
          <picture style={{ display: "contents" }}>
            <source type="image/avif" srcSet={PORTRAIT_AVIF} sizes={portraitSizes} />
            <img
              className="ba-outline-bloom"
              src="/avatars/basanti-640.webp"
              srcSet={PORTRAIT_WEBP}
              sizes={portraitSizes}
              alt=""
              aria-hidden="true"
              width={1080}
              height={1440}
              loading={priority ? "eager" : "lazy"}
              fetchPriority="low"
              decoding="async"
              draggable={false}
            />
          </picture>
          <span className="ba-outline-rim" aria-hidden="true" />
        </div>

        {/* cinematic blue-teal color grade (feathered off her face) */}
        <span className="ba-grade-overlay" aria-hidden="true" />
        <span className="ba-grade-lift" aria-hidden="true" />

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
