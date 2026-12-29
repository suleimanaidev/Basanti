"use client";

import { useEffect } from "react";

/**
 * Registers the Basanti service worker after the page has loaded.
 * - updateViaCache: "none" + periodic update() checks pick up new deploys.
 * - A newly installed worker is told to activate immediately, then claims
 *   clients so the next navigation uses the fresh static cache.
 */
export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

    // Development: never register the SW, and clean up any earlier registration
    // + caches so stale chunks from previous builds can't break the app.
    if (process.env.NODE_ENV !== "production") {
      void navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => {});
      if (typeof caches !== "undefined") {
        void caches
          .keys()
          .then((keys) => Promise.all(keys.filter((k) => k.startsWith("basanti-static-")).map((k) => caches.delete(k))))
          .catch(() => {});
      }
      return;
    }

    let cleanup: (() => void) | undefined;

    const register = async () => {
      try {
        const registration = await navigator.serviceWorker.register("/sw.js", {
          scope: "/",
          updateViaCache: "none",
        });

        const checkUpdate = () => {
          if (document.visibilityState === "visible") {
            void registration.update().catch(() => {});
          }
        };
        document.addEventListener("visibilitychange", checkUpdate);

        const onUpdateFound = () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              installing.postMessage({ type: "SKIP_WAITING" });
            }
          });
        };
        registration.addEventListener("updatefound", onUpdateFound);

        // Also check for a new deploy when the browser comes back online.
        window.addEventListener("online", checkUpdate);

        cleanup = () => {
          document.removeEventListener("visibilitychange", checkUpdate);
          window.removeEventListener("online", checkUpdate);
          registration.removeEventListener("updatefound", onUpdateFound);
        };
      } catch {
        /* service worker is an enhancement — ignore registration failures */
      }
    };

    if (document.readyState === "complete") {
      void register();
    } else {
      window.addEventListener("load", register, { once: true });
    }

    return () => cleanup?.();
  }, []);

  return null;
}
