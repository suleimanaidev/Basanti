"use client";

/**
 * Basanti — modern flat-vector AI voice assistant character.
 *
 * A stylized cartoon woman: straight dark-brown shoulder-length hair with full
 * bangs and a center part, modern two-tone top (violet body + periwinkle-blue
 * shoulders), and a thin headset — a dark headband arcing over the hair with a
 * slender boom arm coming down the viewer's right ending in a magenta mic tip.
 *
 * A glowing purple/violet halo ring surrounds her head and shoulders.
 *
 * Her expression changes by state:
 *   idle      — relaxed soft smile, natural blinking, gentle breathing
 *   listening — attentive eyes, raised brows, mic tip glows bright magenta
 *   thinking  — eyes glance up, brows together, lips pressed
 *   speaking  — mouth opens in sync with audio amplitude
 *   done      — brighter smile
 *   error     — concerned expression
 */

export type AvatarState =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "done"
  | "error";

export default function BasantiAvatar({
  state,
  size = 220,
  amplitude = 0,
}: {
  state: AvatarState;
  size?: number;
  amplitude?: number;
}) {
  const mouthOpen =
    state === "speaking" ? 0.2 + Math.min(amplitude, 1) * 0.5 : 0;

  return (
    <div
      className={`basanti-stage basanti-stage--${state}`}
      style={{ width: size, height: size }}
      data-state={state}
    >
      <div className="basanti-ring" />
      <div className="basanti-ring basanti-ring--2" />
      <div className={`basanti-glow basanti-glow--${state}`} />
      {state === "thinking" && (
        <div className="basanti-particles" aria-hidden="true" />
      )}

      <svg
        viewBox="0 0 240 240"
        width={size}
        height={size}
        role="img"
        aria-label={`Basanti — ${state}`}
        style={{ display: "block", overflow: "visible", position: "relative", zIndex: 2 }}
      >
        <defs>
          <linearGradient id="ba-skin" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f8d0a8" />
            <stop offset="55%" stopColor="#eebc92" />
            <stop offset="100%" stopColor="#d99a6c" />
          </linearGradient>
          {/* 3D volumetric face shading: top-left light, right/bottom shadow */}
          <radialGradient id="ba-face-shade" cx="38%" cy="32%" r="75%">
            <stop offset="0%" stopColor="#fff2e2" stopOpacity="0.55" />
            <stop offset="35%" stopColor="#f4c8a0" stopOpacity="0" />
            <stop offset="78%" stopColor="#b87a4a" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#8a5a34" stopOpacity="0.5" />
          </radialGradient>
          {/* nose bridge highlight */}
          <linearGradient id="ba-nose" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#d99a6c" stopOpacity="0" />
            <stop offset="48%" stopColor="#fff0dc" stopOpacity="0.6" />
            <stop offset="52%" stopColor="#fff0dc" stopOpacity="0.6" />
            <stop offset="100%" stopColor="#b87a4a" stopOpacity="0" />
          </linearGradient>
          {/* lip volume gradient */}
          <linearGradient id="ba-lip-3d" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e8607a" />
            <stop offset="45%" stopColor="#cf4258" />
            <stop offset="100%" stopColor="#9e2a3e" />
          </linearGradient>
          {/* hair with 3D sheen — top highlight to bottom depth */}
          <linearGradient id="ba-hair" x1="0.3" y1="0" x2="0.7" y2="1">
            <stop offset="0%" stopColor="#3a2620" />
            <stop offset="25%" stopColor="#241a1a" />
            <stop offset="100%" stopColor="#120c0c" />
          </linearGradient>
          {/* glossy hair shine streak */}
          <linearGradient id="ba-hair-shine" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#7a5a48" stopOpacity="0.7" />
            <stop offset="40%" stopColor="#4a342a" stopOpacity="0.15" />
            <stop offset="100%" stopColor="#241a1a" stopOpacity="0" />
          </linearGradient>
          {/* iris radial depth */}
          <radialGradient id="ba-iris" cx="50%" cy="40%" r="60%">
            <stop offset="0%" stopColor="#5a3a1a" />
            <stop offset="60%" stopColor="#3a2410" />
            <stop offset="100%" stopColor="#1a0e06" />
          </radialGradient>
          {/* garment 3D fold shading */}
          <linearGradient id="ba-top-body" x1="0" y1="0" x2="0.6" y2="1">
            <stop offset="0%" stopColor="#9b6cf0" />
            <stop offset="50%" stopColor="#7c3aed" />
            <stop offset="100%" stopColor="#4a1d8a" />
          </linearGradient>
          <linearGradient id="ba-top-shoulder" x1="0.3" y1="0" x2="0.7" y2="1">
            <stop offset="0%" stopColor="#818cf8" />
            <stop offset="55%" stopColor="#6366f1" />
            <stop offset="100%" stopColor="#3b3f9e" />
          </linearGradient>
          <radialGradient id="ba-cheek" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#f48fb1" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#f48fb1" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="ba-halo" cx="50%" cy="45%" r="62%">
            <stop offset="0%" stopColor="#a78bfa" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#a78bfa" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="ba-ring-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#7c5cff" stopOpacity="0" />
            <stop offset="80%" stopColor="#7c5cff" stopOpacity="0.25" />
            <stop offset="100%" stopColor="#a78bfa" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="ba-lip" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#d64a63" />
            <stop offset="100%" stopColor="#b8364c" />
          </linearGradient>
          <clipPath id="ba-face-clip">
            <circle cx="120" cy="120" r="92" />
          </clipPath>
          <linearGradient id="ba-scan-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(34,211,238,0)" />
            <stop offset="50%" stopColor="rgba(34,211,238,0.16)" />
            <stop offset="100%" stopColor="rgba(34,211,238,0)" />
          </linearGradient>
        </defs>

        {/* dark circular well + halo */}
        <circle cx="120" cy="120" r="116" fill="#0d0820" />
        <circle cx="120" cy="118" r="100" fill="url(#ba-ring-glow)" />
        <circle cx="120" cy="116" r="92" fill="url(#ba-halo)" />

        {/* holographic outer ring with tick marks */}
        <HoloRing state={state} />

        <g className={`ba-head ba-head--${state}`}>
          {/* shoulders / modern two-tone top (cropped at chest) */}
          <path d="M30 232 C 34 188, 72 168, 120 168 C 168 168, 206 188, 210 232 Z" fill="url(#ba-top-shoulder)" />
          <path d="M52 232 C 58 196, 84 180, 120 180 C 156 180, 182 196, 188 232 Z" fill="url(#ba-top-body)" />
          {/* collar notch */}
          <path d="M104 176 C 112 188, 128 188, 136 176" fill="none" stroke="#818cf8" strokeWidth="2.4" strokeLinecap="round" />
          {/* magenta accent at lower-right edge of garment */}
          <path d="M184 224 C 196 220, 204 226, 208 232 L 188 232 Z" fill="#e2589a" opacity="0.85" />

          {/* neck */}
          <path d="M106 156 C 112 168, 128 168, 134 156 L 134 172 L 106 172 Z" fill="url(#ba-skin)" />
          {/* neck shadow under jaw */}
          <ellipse cx="120" cy="166" rx="16" ry="6" fill="#b87a4a" opacity="0.35" />
          <path d="M106 168 C 112 175, 128 175, 134 168" fill="none" stroke="#d99a6c" strokeWidth="1" opacity="0.45" />

          {/* hair back (shoulder-length straight, falls behind shoulders) */}
          <path d="M64 116 C 58 78, 82 44, 120 44 C 158 44, 182 78, 176 116 C 184 150, 180 176, 166 188 L 74 188 C 60 176, 56 150, 64 116 Z" fill="url(#ba-hair)" />
          {/* hair 3D gloss shine streak */}
          <path d="M88 70 C 100 56, 116 50, 130 52 C 118 60, 108 70, 100 84 C 96 78, 92 74, 88 70 Z" fill="url(#ba-hair-shine)" opacity="0.8" />
          {/* front hair strands on both sides of face */}
          <path d="M72 120 C 70 150, 76 170, 84 182 L 96 182 C 90 160, 88 140, 92 118 Z" fill="url(#ba-hair)" />
          <path d="M168 120 C 170 150, 164 170, 156 182 L 144 182 C 150 160, 152 140, 148 118 Z" fill="url(#ba-hair)" />

          {/* face */}
          <ellipse cx="120" cy="114" rx="40" ry="46" fill="url(#ba-skin)" />
          {/* 3D volumetric face shading overlay (light from top-left, shadow right/bottom) */}
          <ellipse cx="120" cy="114" rx="40" ry="46" fill="url(#ba-face-shade)" />
          {/* jaw/temple shadow for depth */}
          <ellipse cx="146" cy="128" rx="20" ry="30" fill="#8a5a34" opacity="0.22" />
          {/* forehead highlight */}
          <ellipse cx="112" cy="92" rx="18" ry="12" fill="#fff2e2" opacity="0.25" />

          {/* front hair — full straight bangs + center part */}
          <path d="M82 104 C 80 76, 98 54, 120 54 C 142 54, 160 76, 158 104 C 150 92, 138 86, 120 86 C 102 86, 90 92, 82 104 Z" fill="url(#ba-hair)" />
          {/* bangs 3D shine */}
          <path d="M98 70 C 110 62, 124 60, 138 64 C 130 70, 122 76, 114 82 C 110 78, 104 74, 98 70 Z" fill="url(#ba-hair-shine)" opacity="0.6" />
          <path d="M120 54 L 120 84" stroke="#000" strokeWidth="1" opacity="0.4" />
          {/* bangs straight bottom edge */}
          <path d="M82 104 Q 120 96, 158 104" fill="none" stroke="#160f0f" strokeWidth="1.5" opacity="0.5" />

          <Expression state={state} mouthOpen={mouthOpen} />

          {/* cheeks */}
          <circle cx="96" cy="130" r="8" fill="url(#ba-cheek)" />
          <circle cx="144" cy="130" r="8" fill="url(#ba-cheek)" />
          {/* nose — 3D bridge highlight + nostril shadow */}
          <path d="M120 112 Q 117 124, 114 130 Q 118 132, 122 130 Q 123 124, 120 112" fill="none" stroke="url(#ba-nose)" strokeWidth="2.4" strokeLinecap="round" />
          <ellipse cx="116" cy="131" rx="2" ry="1.5" fill="#8a5a34" opacity="0.4" />
          <ellipse cx="123" cy="131" rx="2" ry="1.5" fill="#8a5a34" opacity="0.4" />

          {/* ===== Headset: thin dark headband + boom arm + magenta mic tip ===== */}
          <HeadsetState state={state} />

          {state === "listening" && <ListenCues />}
          {state === "thinking" && <ThinkCues />}
        </g>

        {/* holographic neon rim light around avatar (reference-style edge glow) */}
        <circle cx="120" cy="120" r="92" fill="none" stroke="rgba(34,211,238,0.25)" strokeWidth="1.5" className="ba-rim" />

        {/* holographic scan lines over the face (clipped to circle) */}
        <g className="ba-scanlines" clipPath="url(#ba-face-clip)" aria-hidden="true">
          {Array.from({ length: 18 }).map((_, i) => (
            <rect
              key={i}
              x="28"
              y={32 + i * 10}
              width="184"
              height="1.2"
              fill={i % 2 === 0 ? "rgba(34,211,238,0.08)" : "rgba(124,92,255,0.05)"}
            />
          ))}
          <rect className="ba-scan-sweep" x="28" y="40" width="184" height="16" fill="url(#ba-scan-grad)" />
        </g>
      </svg>
    </div>
  );
}

function HeadsetState({ state }: { state: AvatarState }) {
  // No earcups — just a thin dark headband arcing over the hair and a slender
  // boom arm coming down the viewer's right (character's left) toward the
  // mouth, ending in a small round magenta mic tip. The tip glows brighter
  // when listening/speaking.
  const tipFill =
    state === "listening"
      ? "#ff3d8a"
      : state === "speaking"
        ? "#ff5a94"
        : "#e2589a";
  const tipGlow =
    state === "listening"
      ? "drop-shadow(0 0 5px rgba(255,61,138,0.9))"
      : state === "speaking"
        ? "drop-shadow(0 0 6px rgba(255,90,148,0.9))"
        : "drop-shadow(0 0 3px rgba(226,88,154,0.5))";
  return (
    <g className="ba-headset">
      {/* thin dark headband arcing over the top of the hair */}
      <path d="M84 78 C 100 60, 140 60, 156 78" fill="none" stroke="#1a1018" strokeWidth="4" strokeLinecap="round" />
      <path d="M85 76 C 101 59, 139 59, 155 76" fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="1.2" strokeLinecap="round" />
      {/* band attachment nubs on each side of head */}
      <circle cx="84" cy="80" r="3" fill="#1a1018" />
      <circle cx="156" cy="80" r="3" fill="#1a1018" />
      {/* boom arm from right side (viewer's right) curving down toward mouth */}
      <path d="M156 82 C 166 100, 168 120, 160 134" fill="none" stroke="#1a1018" strokeWidth="2.6" strokeLinecap="round" />
      {/* mic tip — small round magenta */}
      <circle
        cx="160"
        cy="136"
        r="4.2"
        fill={tipFill}
        className="ba-mic-tip"
        style={{ filter: tipGlow }}
      />
      <circle cx="160" cy="136" r="1.8" fill="#fff" opacity="0.7" />
    </g>
  );
}

function Expression({ state, mouthOpen }: { state: AvatarState; mouthOpen: number }) {
  const browL =
    state === "listening"
      ? "M88 96 Q 100 90, 112 96"
      : state === "thinking"
        ? "M88 98 Q 100 94, 112 98"
        : state === "error"
          ? "M88 100 Q 100 96, 112 100"
          : "M88 98 Q 100 93, 112 98";
  const browR =
    state === "listening"
      ? "M128 96 Q 140 90, 152 96"
      : state === "thinking"
        ? "M128 98 Q 140 94, 152 98"
        : state === "error"
          ? "M128 100 Q 140 96, 152 100"
          : "M128 98 Q 140 93, 152 98";

  const pupilDy = state === "thinking" ? -1.6 : 0;
  const pupilDx = state === "thinking" ? 1.4 : 0;
  const eyeRy = state === "listening" ? 7.8 : state === "error" ? 5.5 : 7;

  const mouth = (() => {
    if (state === "speaking") {
      const o = mouthOpen;
      const top = 138 - o * 5;
      const bot = 138 + o * 9;
      return `M106 ${top} Q 120 ${bot + 3}, 134 ${top} Q 120 ${top + 2}, 106 ${top} Z`;
    }
    if (state === "done") return "M106 136 Q 120 150, 134 136 Q 120 142, 106 136 Z";
    if (state === "error") return "M108 142 Q 120 138, 132 142";
    if (state === "thinking") return "M110 140 Q 120 139, 130 140";
    if (state === "listening") return "M108 137 Q 120 146, 132 137";
    return "M108 138 Q 120 145, 132 138";
  })();

  return (
    <g className="ba-expression">
      <path d={browL} fill="none" stroke="#160f0f" strokeWidth="2.2" strokeLinecap="round" />
      <path d={browR} fill="none" stroke="#160f0f" strokeWidth="2.2" strokeLinecap="round" />

      <g className={state === "idle" ? "basanti-blink" : ""}>
        {/* almond eye whites with soft shadow tint */}
        <ellipse cx="100" cy="114" rx="5.5" ry={eyeRy} fill="#fefcf8" stroke="#160f0f" strokeWidth="1" />
        <ellipse cx="140" cy="114" rx="5.5" ry={eyeRy} fill="#fefcf8" stroke="#160f0f" strokeWidth="1" />
        {/* iris with radial depth */}
        <circle cx={101 + pupilDx} cy={114 + pupilDy} r="3.2" fill="url(#ba-iris)" />
        <circle cx={139 + pupilDx} cy={114 + pupilDy} r="3.2" fill="url(#ba-iris)" />
        {/* pupil */}
        <circle cx={101 + pupilDx} cy={114 + pupilDy} r="1.5" fill="#0a0604" />
        <circle cx={139 + pupilDx} cy={114 + pupilDy} r="1.5" fill="#0a0604" />
        {/* cornea shine highlight (3D wet-eye look) */}
        <circle cx={102 + pupilDx} cy={112.5 + pupilDy} r="1" fill="#fff" opacity="0.9" />
        <circle cx={140 + pupilDx} cy={112.5 + pupilDy} r="1" fill="#fff" opacity="0.9" />
      </g>

      {(state === "thinking" || state === "listening") && (
        <g opacity="0.3">
          <path d="M92 108 Q 100 105, 108 108" fill="none" stroke="#160f0f" strokeWidth="1.2" strokeLinecap="round" />
          <path d="M132 108 Q 140 105, 148 108" fill="none" stroke="#160f0f" strokeWidth="1.2" strokeLinecap="round" />
        </g>
      )}

      <path
        d={mouth}
        fill={state === "speaking" || state === "done" ? "url(#ba-lip-3d)" : "none"}
        stroke="url(#ba-lip-3d)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* lip highlight for 3D volume */}
      {(state === "idle" || state === "done" || state === "listening") && (
        <path d="M112 138 Q 120 139, 128 138" fill="none" stroke="#f48fa8" strokeWidth="0.8" opacity="0.6" strokeLinecap="round" />
      )}
    </g>
  );
}

function ListenCues() {
  return (
    <g className="basanti-waves" stroke="#22d3ee" strokeWidth="2" fill="none" strokeLinecap="round" opacity="0.85">
      <path d="M40 104 Q 32 112, 40 120" />
      <path d="M30 98 Q 18 112, 30 126" opacity="0.55" />
      <path d="M200 104 Q 208 112, 200 120" />
      <path d="M210 98 Q 222 112, 210 126" opacity="0.55" />
    </g>
  );
}

function ThinkCues() {
  return (
    <g className="basanti-think" aria-hidden="true">
      <circle cx="98" cy="34" r="3.5" fill="#22d3ee" />
      <circle cx="120" cy="28" r="4.2" fill="#7c5cff" />
      <circle cx="142" cy="34" r="3.5" fill="#e2589a" />
    </g>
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
        : state === "thinking"
          ? "#7c5cff"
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
          return (
            <line
              key={i}
              x1={120 + Math.cos(a) * r1}
              y1={120 + Math.sin(a) * r1}
              x2={120 + Math.cos(a) * r2}
              y2={120 + Math.sin(a) * r2}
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
