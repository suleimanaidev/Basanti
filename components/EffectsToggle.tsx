"use client";

import { useCallback, useEffect, useState } from "react";

const FX_STORAGE_KEY = "basanti:fx";
const FX_EVENT = "basanti:fx-change";

function applyFx(on: boolean) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.fx = on ? "on" : "off";
}

export default function EffectsToggle({ compact = false }: { compact?: boolean }) {
  const [on, setOn] = useState(true);

  useEffect(() => {
    let initial = true;
    try {
      const saved = localStorage.getItem(FX_STORAGE_KEY);
      if (saved === "off") initial = false;
      else if (saved === "on") initial = true;
    } catch {
      /* ignore storage errors */
    }
    setOn(initial);
    applyFx(initial);

    const onSync = (e: Event) => {
      const detail = (e as CustomEvent<boolean>).detail;
      if (typeof detail === "boolean") setOn(detail);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === FX_STORAGE_KEY) {
        const next = e.newValue !== "off";
        setOn(next);
        applyFx(next);
      }
    };
    window.addEventListener(FX_EVENT, onSync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(FX_EVENT, onSync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const toggle = useCallback(() => {
    setOn((prev) => {
      const next = !prev;
      applyFx(next);
      try {
        localStorage.setItem(FX_STORAGE_KEY, next ? "on" : "off");
      } catch {
        /* ignore */
      }
      window.dispatchEvent(new CustomEvent<boolean>(FX_EVENT, { detail: next }));
      return next;
    });
  }, []);

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      className={`fx-toggle-btn ${on ? "fx-toggle-btn--on" : ""} ${compact ? "fx-toggle-btn--compact" : ""}`}
      title={on ? "Turn visual effects off" : "Turn visual effects on"}
    >
      <span className="fx-toggle-dot" aria-hidden="true" />
      <span>Effects: {on ? "On" : "Off"}</span>
    </button>
  );
}
