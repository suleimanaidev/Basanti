"use client";

import { useRef } from "react";

/**
 * A floating glass card that tilts in 3D toward the cursor on hover.
 * Used in the landing hero feature-card stack.
 */
export default function TiltCard({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);

  const onMove = (e: React.PointerEvent) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    el.style.transform = `perspective(600px) rotateY(${px * 12}deg) rotateX(${-py * 12}deg) translateZ(0)`;
  };
  const onLeave = () => {
    const el = ref.current;
    if (!el) return;
    el.style.transform = "perspective(600px) rotateY(0) rotateX(0)";
  };

  return (
    <div
      ref={ref}
      className="landing-float-card"
      onPointerMove={onMove}
      onPointerLeave={onLeave}
    >
      <span className="fc-ic" aria-hidden="true">
        {icon}
      </span>
      <h3>{title}</h3>
      {children}
    </div>
  );
}
