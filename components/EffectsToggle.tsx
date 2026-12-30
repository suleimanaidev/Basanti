"use client";

/**
 * From Uiverse.io by reglobby - https://uiverse.io/reglobby/stupid-penguin-97
 * MIT License, Copyright (c) reglobby (murphyy)
 *
 * Holographic switch adapted for Basanti's Effects toggle (scoped class names,
 * cyan/purple/teal palette, faster slide + animations).
 */

import { useCallback, useEffect, useId, useState } from "react";

const FX_STORAGE_KEY = "basanti:fx";
const FX_EVENT = "basanti:fx-change";

function applyFx(on: boolean) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.fx = on ? "on" : "off";
}

export default function EffectsToggle({ compact = false }: { compact?: boolean }) {
  const [on, setOn] = useState(true);
  const inputId = useId();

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

  const apply = useCallback((next: boolean) => {
    setOn(next);
    applyFx(next);
    try {
      localStorage.setItem(FX_STORAGE_KEY, next ? "on" : "off");
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new CustomEvent<boolean>(FX_EVENT, { detail: next }));
  }, []);

  return (
    <div
      className={`holo-toggle${compact ? " holo-toggle--compact" : ""}`}
      title={on ? "Turn visual effects off" : "Turn visual effects on"}
    >
      <div className="holo-toggle__wrap">
        <input
          className="holo-toggle__input"
          id={inputId}
          type="checkbox"
          checked={on}
          onChange={(e) => apply(e.target.checked)}
          aria-label={on ? "Effects on — turn off" : "Effects off — turn on"}
          aria-pressed={on}
        />
        <label className="holo-toggle__track" htmlFor={inputId}>
          <div className="holo-toggle__track-lines">
            <div className="holo-toggle__track-line" />
          </div>

          <div className="holo-toggle__thumb">
            <div className="holo-toggle__thumb-core" />
            <div className="holo-toggle__thumb-inner" />
            <div className="holo-toggle__thumb-scan" />
            <div className="holo-toggle__thumb-particles">
              <div className="holo-toggle__thumb-particle" />
              <div className="holo-toggle__thumb-particle" />
              <div className="holo-toggle__thumb-particle" />
              <div className="holo-toggle__thumb-particle" />
              <div className="holo-toggle__thumb-particle" />
            </div>
          </div>

          <div className="holo-toggle__data">
            <div className="holo-toggle__data-text holo-toggle__data-text--off">OFF</div>
            <div className="holo-toggle__data-text holo-toggle__data-text--on">ON</div>
            <div className="holo-toggle__status-indicator holo-toggle__status-indicator--off" />
            <div className="holo-toggle__status-indicator holo-toggle__status-indicator--on" />
          </div>

          <div className="holo-toggle__energy-rings">
            <div className="holo-toggle__energy-ring" />
            <div className="holo-toggle__energy-ring" />
            <div className="holo-toggle__energy-ring" />
          </div>

          <div className="holo-toggle__interface-lines">
            <div className="holo-toggle__interface-line" />
            <div className="holo-toggle__interface-line" />
            <div className="holo-toggle__interface-line" />
            <div className="holo-toggle__interface-line" />
            <div className="holo-toggle__interface-line" />
            <div className="holo-toggle__interface-line" />
          </div>

          <div className="holo-toggle__reflection" />
          <div className="holo-toggle__glow" />
        </label>
      </div>
    </div>
  );
}
