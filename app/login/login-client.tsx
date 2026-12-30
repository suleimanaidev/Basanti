"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import BasantiAvatar from "../../components/BasantiAvatar";
import AvatarRings from "../../components/AvatarRings";
import { LazyEffectsToggle, LazyTechOverlay } from "../../components/lazy";

/**
 * Basanti sign-in page.
 *
 * Layout (reference-inspired, fitted to this app):
 *  - Full-screen dark navy with glassmorphism + neon accents.
 *  - Top navbar: logo, nav links (Home/Features/How It Works/FAQ) + Sign In.
 *  - Desktop: Basanti avatar visual on the left blending into the background;
 *    password form on the right.
 *  - Mobile: avatar on top, form below.
 *
 * Auth: single APP_PASSWORD checked server-side via /api/auth. On success a
 * signed HttpOnly session cookie is set and the user is routed to /app.
 * No email/registration/recover/social buttons are shown because real user
 * accounts are not implemented.
 */
export default function LoginClient() {
  const router = useRouter();
  const [pw, setPw] = useState("");
  const [show, setShow] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // If already logged in, the proxy redirects to /app before this renders,
  // but also check client-side for direct navigation.
  useEffect(() => {
    // Warm the dashboard route so signing in feels instant.
    router.prefetch("/app");
    fetch("/api/auth", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) router.replace("/app");
      })
      .catch(() => {});
  }, [router]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: pw }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        router.replace("/app");
      } else {
        setErr(data.error || "Wrong password.");
        setPw("");
        inputRef.current?.focus();
      }
    } catch {
      setErr("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-shell">
      {/* ===== Navbar ===== */}
      <nav className="login-nav">
        <div className="login-nav-left">
          <a href="/" className="login-back" aria-label="Back to landing page">
            <span className="login-back-arrow" aria-hidden="true">←</span>
            <span className="login-back-label">Back</span>
          </a>
          <a href="/" className="login-brand" aria-label="Basanti home">
            <span className="login-brand-dot" aria-hidden="true" />
            <span className="login-brand-name neon-text">Basanti</span>
          </a>
        </div>

        <div className="login-nav-links">
          <a href="/#features">Features</a>
          <a href="/#how">How It Works</a>
          <a href="/#faq">FAQ</a>
        </div>

        <div className="login-nav-actions">
          <LazyEffectsToggle compact />
          <a href="/app" className="login-signin-pill">Sign In</a>
        </div>

        <button
          className="login-menu-btn"
          aria-label="Open menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <span />
          <span />
          <span />
        </button>
      </nav>

      {menuOpen && (
        <div className="login-mobile-menu">
          <a href="/#features" onClick={() => setMenuOpen(false)}>Features</a>
          <a href="/#how" onClick={() => setMenuOpen(false)}>How It Works</a>
          <a href="/#faq" onClick={() => setMenuOpen(false)}>FAQ</a>
          <a href="/app" onClick={() => setMenuOpen(false)}>Sign In</a>
        </div>
      )}

      {/* ===== Main split ===== */}
      <main className="login-main">
        {/* Left: Basanti visual */}
        <section className="login-visual" aria-hidden="true">
          <div className="login-visual-glow" />
          <LazyTechOverlay className="tech-overlay tech-overlay--avatar" noRings />
          <div className="avatar-rings-wrap">
            <AvatarRings />
            <BasantiAvatar state="idle" size={420} />
          </div>
          <div className="login-visual-tagline">
            <span className="login-visual-wave" aria-hidden="true">〜</span>
            <span>Basanti — your voice, your language</span>
          </div>
        </section>

        {/* Right: form */}
        <section className="login-form-col">
          <form onSubmit={submit} className="login-form" noValidate>
            <h1 className="login-heading">Hello! Welcome Back</h1>
            <p className="login-sub" dir="rtl">Basanti tumhara intezar kar rahi hai</p>

            <label htmlFor="password" className="login-label">
              Password
            </label>
            <div className="login-input-wrap">
              <input
                id="password"
                ref={inputRef}
                type={show ? "text" : "password"}
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                placeholder="Enter your password"
                autoFocus
                autoComplete="current-password"
                className="login-input"
                aria-invalid={!!err}
                aria-describedby={err ? "login-error" : undefined}
              />
              <button
                type="button"
                className="login-eye"
                onClick={() => setShow((v) => !v)}
                aria-label={show ? "Hide password" : "Show password"}
                tabIndex={0}
              >
                {show ? eyeOff : eyeOn}
              </button>
            </div>

            {err && (
              <p id="login-error" className="login-error" role="alert">
                {err}
              </p>
            )}

            <button
              type="submit"
              disabled={busy || !pw}
              className="login-submit"
            >
              {busy ? (
                <>
                  <span className="login-spinner" aria-hidden="true" />
                  Checking…
                </>
              ) : (
                "Sign In"
              )}
            </button>

            <p className="login-hint">
              Use the app password to enter. No account yet? This is a single-password app.
            </p>
          </form>
        </section>
      </main>
    </div>
  );
}

const eyeOn = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);
const eyeOff = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9.9 4.2A10.9 10.9 0 0 1 12 4c6.5 0 10 7 10 7a13.6 13.6 0 0 1-2.2 3.2M6.6 6.6A13.6 13.6 0 0 0 2 11s3.5 7 10 7a10.9 10.9 0 0 0 4.2-.8" />
    <path d="m2 2 20 20" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
  </svg>
);
