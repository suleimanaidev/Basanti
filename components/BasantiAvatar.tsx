"use client";

export type AvatarState = "idle" | "listening" | "thinking" | "speaking";

/**
 * Basanti — original animated SVG avatar.
 * Young Punjabi woman: paranda (braided hair with tassel), jhumkay earrings,
 * colorful salwar kameez + dupatta, warm smile. Four states drive animation.
 *
 * Mouth animation during "speaking" is CSS-driven (no Web Audio) so audio
 * playback is never interrupted. A holographic glow + rotating light ring
 * surround the avatar.
 */
export default function BasantiAvatar({
  state,
  size = 220,
}: {
  state: AvatarState;
  size?: number;
}) {
  return (
    <div className="basanti-stage" style={{ width: size, height: size }}>
      {/* rotating light ring */}
      <div className="basanti-ring" />
      {/* holographic glow */}
      <div className={`basanti-glow basanti-glow--${state}`} />
      <svg
        viewBox="0 0 240 260"
        width={size}
        height={size}
        role="img"
        aria-label="Basanti avatar"
        style={{ display: "block", overflow: "visible", position: "relative", zIndex: 2 }}
      >
        <defs>
          <linearGradient id="basanti-bg-glow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1a1140" />
            <stop offset="100%" stopColor="#0d0820" />
          </linearGradient>
          <linearGradient id="basanti-skin" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f4c9a0" />
            <stop offset="100%" stopColor="#e7b486" />
          </linearGradient>
          <linearGradient id="basanti-kameez" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#7c5cff" />
            <stop offset="55%" stopColor="#5b3fd6" />
            <stop offset="100%" stopColor="#3a1f8f" />
          </linearGradient>
          <linearGradient id="basanti-dupatta" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#22d3ee" />
            <stop offset="50%" stopColor="#38bdf8" />
            <stop offset="100%" stopColor="#818cf8" />
          </linearGradient>
          <linearGradient id="basanti-hair" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2a1a3a" />
            <stop offset="100%" stopColor="#140a20" />
          </linearGradient>
          <radialGradient id="basanti-cheek" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#f48fb1" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#f48fb1" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="basanti-halo" cx="50%" cy="45%" r="60%">
            <stop offset="0%" stopColor="#a78bfa" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#a78bfa" stopOpacity="0" />
          </radialGradient>
        </defs>

        <circle cx="120" cy="120" r="112" fill="url(#basanti-bg-glow)" opacity="0.95" />
        <circle cx="120" cy="116" r="96" fill="url(#basanti-halo)" />

        {/* shoulders / kameez */}
        <path
          d="M40 250 C 40 200, 80 178, 120 178 C 160 178, 200 200, 200 250 Z"
          fill="url(#basanti-kameez)"
        />
        <path
          d="M92 182 C 105 196, 135 196, 148 182"
          fill="none"
          stroke="#22d3ee"
          strokeWidth="2.5"
          strokeLinecap="round"
          opacity="0.8"
        />
        <circle cx="120" cy="190" r="3" fill="#22d3ee" />

        {/* dupatta drape */}
        <path
          d="M120 180 C 95 182, 60 196, 42 232 C 60 224, 90 214, 116 212 Z"
          fill="url(#basanti-dupatta)"
          opacity="0.9"
        />
        <path
          d="M120 180 C 145 182, 180 196, 198 232 C 180 224, 150 214, 124 212 Z"
          fill="url(#basanti-dupatta)"
          opacity="0.75"
        />
        <path
          d="M44 230 C 64 222, 92 214, 118 212"
          fill="none"
          stroke="#bae6fd"
          strokeWidth="1.5"
          strokeLinecap="round"
          opacity="0.9"
        />

        {/* neck */}
        <path d="M104 168 C 110 182, 130 182, 136 168 L 136 184 L 104 184 Z" fill="url(#basanti-skin)" />
        <path d="M104 180 C 110 188, 130 188, 136 180" fill="none" stroke="#d99a6c" strokeWidth="1" opacity="0.5" />

        {/* hair back */}
        <path
          d="M70 120 C 64 80, 88 46, 120 46 C 152 46, 176 80, 170 120 C 176 150, 172 175, 160 188 L 80 188 C 68 175, 64 150, 70 120 Z"
          fill="url(#basanti-hair)"
        />

        {/* braid (paranda) */}
        <g>
          <path
            d="M168 150 C 196 168, 206 196, 196 232 C 192 244, 184 250, 176 246 C 186 236, 188 214, 176 196 C 168 184, 162 168, 166 152 Z"
            fill="url(#basanti-hair)"
          />
          <circle cx="186" cy="248" r="5" fill="#7c5cff" />
          <circle cx="180" cy="254" r="3" fill="#22d3ee" />
          <circle cx="192" cy="254" r="3" fill="#22d3ee" />
          <path d="M182 256 L 180 264 M 186 257 L 186 266 M 190 256 L 192 264" stroke="#7c5cff" strokeWidth="1.5" strokeLinecap="round" />
          <rect x="180" y="150" width="14" height="8" rx="3" fill="#7c5cff" />
        </g>

        {/* face */}
        <ellipse cx="120" cy="120" rx="44" ry="50" fill="url(#basanti-skin)" />

        {/* hair front */}
        <path
          d="M78 112 C 76 82, 100 56, 120 56 C 140 56, 164 82, 162 112 C 156 96, 140 88, 120 88 C 100 88, 84 96, 78 112 Z"
          fill="url(#basanti-hair)"
        />
        <path d="M120 58 L 120 84" stroke="#5a3445" strokeWidth="1.2" opacity="0.6" />
        <path d="M118 70 Q 120 76 122 70" fill="#d63a4f" opacity="0.8" />

        {/* maang tikka */}
        <line x1="120" y1="58" x2="120" y2="86" stroke="#22d3ee" strokeWidth="1" opacity="0.85" />
        <circle cx="120" cy="90" r="4.2" fill="#7c5cff" stroke="#22d3ee" strokeWidth="1" />

        {/* eyebrows */}
        <path d="M88 108 Q 98 102, 108 108" fill="none" stroke="#2a1a3a" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M132 108 Q 142 102, 152 108" fill="none" stroke="#2a1a3a" strokeWidth="2.4" strokeLinecap="round" />

        {/* eyes with blink in idle */}
        <g className={state === "idle" ? "basanti-blink" : ""}>
          <ellipse cx="98" cy="120" rx="6.5" ry="7.5" fill="#fff" stroke="#2a1a3a" strokeWidth="1.2" />
          <circle cx="99" cy="121" r="3.6" fill="#2a1a3a" />
          <circle cx="100.2" cy="119.8" r="1.1" fill="#fff" />
          <ellipse cx="142" cy="120" rx="6.5" ry="7.5" fill="#fff" stroke="#2a1a3a" strokeWidth="1.2" />
          <circle cx="141" cy="121" r="3.6" fill="#2a1a3a" />
          <circle cx="142.2" cy="119.8" r="1.1" fill="#fff" />
        </g>

        <circle cx="94" cy="138" r="9" fill="url(#basanti-cheek)" />
        <circle cx="146" cy="138" r="9" fill="url(#basanti-cheek)" />

        <path d="M120 122 Q 117 134, 114 140 Q 118 143, 122 140 Q 123 134, 120 122" fill="none" stroke="#d99a6c" strokeWidth="1.3" strokeLinecap="round" />

        {/* mouth — CSS talk animation when speaking */}
        <g className={state === "speaking" ? "basanti-talk" : ""}>
          <path
            className="basanti-mouth"
            d="M108 152 Q 120 163, 132 152"
            fill="none"
            stroke="#a83246"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </g>

        {/* jhumkay earrings */}
        <g>
          <circle cx="76" cy="138" r="2.4" fill="#22d3ee" />
          <path d="M76 140 L 74 150 L 78 150 Z" fill="#22d3ee" />
          <circle cx="75" cy="153" r="3.2" fill="#7c5cff" stroke="#22d3ee" strokeWidth="0.8" />
          <circle cx="164" cy="138" r="2.4" fill="#22d3ee" />
          <path d="M164 140 L 162 150 L 166 150 Z" fill="#22d3ee" />
          <circle cx="163" cy="153" r="3.2" fill="#7c5cff" stroke="#22d3ee" strokeWidth="0.8" />
        </g>

        <circle cx="113" cy="139" r="1.8" fill="#22d3ee" />

        {state === "listening" && <SoundWaves />}
        {state === "thinking" && <ThinkingDots />}
      </svg>
    </div>
  );
}

function SoundWaves() {
  return (
    <g className="basanti-waves" stroke="#22d3ee" strokeWidth="2.2" fill="none" strokeLinecap="round">
      <path d="M40 110 Q 30 120, 40 130" opacity="0.85" />
      <path d="M30 102 Q 16 120, 30 138" opacity="0.6" />
      <path d="M200 110 Q 210 120, 200 130" opacity="0.85" />
      <path d="M210 102 Q 224 120, 210 138" opacity="0.6" />
    </g>
  );
}

function ThinkingDots() {
  return (
    <g className="basanti-think">
      <circle cx="104" cy="34" r="4" fill="#22d3ee" />
      <circle cx="120" cy="30" r="4.6" fill="#7c5cff" />
      <circle cx="136" cy="34" r="4" fill="#22d3ee" />
    </g>
  );
}
