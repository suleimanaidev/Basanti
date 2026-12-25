import type { Metadata } from "next";
import Link from "next/link";
import dynamic from "next/dynamic";

// Lazy-load heavy client components so the landing HTML/CSS paints first;
// Three.js (HeroBackground) and the canvas avatar load in separate chunks.
// Each component is itself a "use client" module, so they render on the
// client even though this page is a Server Component.
const HeroBackground = dynamic(() => import("../components/HeroBackground"), {
  loading: () => <div className="landing-hero-bg landing-hero-bg--placeholder" />,
});
const BasantiAvatar = dynamic(() => import("../components/BasantiAvatar"), {
  loading: () => <div className="avatar-skeleton" style={{ width: 300, height: 300 }} />,
});
const TiltCard = dynamic(() => import("../components/TiltCard"));
const TechOverlay = dynamic(() => import("../components/TechOverlay"));

export const metadata: Metadata = {
  title: "Basanti — Bilingual Voice Assistant (Urdu & English)",
  description:
    "Basanti is an Urdu + English voice assistant who manages your to-do list and performs scheduled tasks herself at the exact time you set. Talk naturally — she listens, understands, and replies by voice.",
};

const FLOAT_CARDS = [
  {
    icon: "◉",
    title: "Urdu Voice (Aoede)",
    body: "Basanti speaks back in natural Urdu with the Aoede voice, and switches to English when you do.",
  },
  {
    icon: "◷",
    title: "Scheduled Tasks She Performs",
    body: "Tell her a date and time. She runs the task herself at that moment and reports the result.",
  },
  {
    icon: "✉",
    title: "Chat Threads",
    body: "Keep several conversations, rename or delete them, and switch context without losing history.",
  },
  {
    icon: "☑",
    title: "To-Do Agent",
    body: "Add, schedule, and tick off tasks by voice. Overdue items are surfaced automatically.",
  },
  {
    icon: "☀",
    title: "Weather + Day Planning",
    body: "Ask about the weather and plan your day around it — all by voice.",
  },
];

const FEATURES = [
  {
    ic: "◉",
    title: "Natural Voice Conversation",
    body: "Speak in Urdu or English. Basanti listens continuously, waits for a pause, and replies by voice — no clunky push-to-talk.",
  },
  {
    ic: "✦",
    title: "Truly Bilingual",
    body: "Switch between Urdu and English mid-sentence. Basanti understands both and responds in the language you used.",
  },
  {
    ic: "☑",
    title: "To-Do & Tasks Agent",
    body: "Ask Basanti to add, schedule, or tick off tasks. Overdue items are surfaced automatically.",
  },
  {
    ic: "✉",
    title: "Chat Threads",
    body: "Keep multiple conversations, rename or delete them, and switch context without losing history.",
  },
  {
    ic: "◷",
    title: "Scheduled Tasks She Performs",
    body: "Tell Basanti a date and time. She performs the task herself when the time comes and reports back.",
  },
  {
    ic: "◎",
    title: "Runs In Your Browser",
    body: "No install. Open the link, allow the mic, and start talking. Speech recognition works in modern browsers.",
  },
];

const STEPS = [
  { title: "Talk to Basanti", body: "Click the mic and speak a sentence in Urdu or English. Basanti hears your full sentence before she replies." },
  { title: "Schedule a task", body: "Say something like \"kal shaam 6 baje weather batao.\" Basanti stores it with the exact Asia/Karachi time." },
  { title: "She performs & reports", body: "At the scheduled time Basanti runs the task herself, speaks the result aloud, and marks it done." },
];

const FAQ = [
  {
    q: "Which languages does Basanti understand?",
    a: "Urdu and English. You can mix both in the same conversation and Basanti will reply in the language you spoke.",
  },
  {
    q: "Do I need an account?",
    a: "No. Basanti uses a single shared app password. Enter it on the sign-in page to start.",
  },
  {
    q: "What if Basanti stops responding by voice?",
    a: "Voice replies can be rate-limited by the speech provider. Basanti still shows the answer as text so the conversation keeps going.",
  },
  {
    q: "Does the mic keep listening after I speak?",
    a: "Yes. Listening continues until you tap the mic to stop, so you can hold a back-and-forth conversation.",
  },
];

export default function LandingPage() {
  return (
    <div className="login-shell landing-shell">
      {/* ===== Navbar ===== */}
      <nav className="login-nav">
        <Link href="/" className="login-brand" aria-label="Basanti home">
          <span className="login-brand-dot" aria-hidden="true" />
          <span className="login-brand-name neon-text">Basanti</span>
        </Link>
        <div className="login-nav-links">
          <a href="#features">Features</a>
          <a href="#how">How It Works</a>
          <a href="#faq">FAQ</a>
        </div>
        <div className="login-nav-actions">
          <Link href="/login" className="login-signin-pill">Sign In</Link>
          <Link href="/login" className="landing-btn landing-btn--primary" style={{ padding: "0.55rem 1.1rem", fontSize: "0.9rem" }}>Open Basanti</Link>
        </div>
      </nav>

      {/* ===== Hero ===== */}
      <section className="landing-hero">
        {/* Real 3D animated background (Three.js). CSS gradient fallback behind it. */}
        <HeroBackground className="landing-hero-bg" />

        <div className="landing-hero-text">
          <span className="landing-eyebrow">◉ Voice assistant · Urdu + English</span>
          <h1 className="landing-title">Bolo. Basanti Sunegi.<br />Kaam Karegi.</h1>
          <p className="landing-title-ur" dir="rtl">بولو۔ بسنتی سنے گی۔ کام کرے گی۔</p>
          <p className="landing-lead">
            Basanti is an Urdu + English voice assistant who manages your to-do list and
            performs scheduled tasks herself at the exact time you set. Just speak —
            she listens, understands, and replies by voice.
          </p>
          <div className="landing-cta">
            <Link href="/login" className="landing-btn landing-btn--primary">Start Talking</Link>
            <a href="#features" className="landing-btn landing-btn--ghost">See Features</a>
          </div>
        </div>

        {/* Right visual: Basanti avatar in glowing ring + glass feature cards below */}
        <div className="landing-hero-visual">
          <TechOverlay className="tech-overlay tech-overlay--avatar" />
          <BasantiAvatar state="idle" size={300} />
          <div className="landing-hero-cards">
            {FLOAT_CARDS.slice(0, 4).map((c) => (
              <TiltCard key={c.title} icon={c.icon} title={c.title}>
                <p>{c.body}</p>
              </TiltCard>
            ))}
          </div>
        </div>
      </section>

      {/* ===== Features ===== */}
      <section id="features" className="landing-section">
        <h2>Everything you need, by voice</h2>
        <p className="section-lead">
          Basanti pairs natural speech with a handful of focused tools so you can get things done hands-free.
        </p>
        <div className="landing-grid">
          {FEATURES.map((f) => (
            <div key={f.title} className="landing-card">
              <span className="ic" aria-hidden="true">{f.ic}</span>
              <h3>{f.title}</h3>
              <p>{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ===== How it works ===== */}
      <section id="how" className="landing-section">
        <h2>How it works</h2>
        <p className="section-lead">Talk, schedule, and she performs and reports.</p>
        <div className="landing-steps">
          {STEPS.map((s, i) => (
            <div key={s.title} className="landing-step">
              <div className="landing-step-num">{i + 1}</div>
              <div>
                <h3>{s.title}</h3>
                <p>{s.body}</p>
              </div>
            </div>
          ))}
        </div>

        {/* Visual demo of a scheduled task lifecycle. */}
        <div className="landing-demo">
          <div className="text-xs uppercase tracking-widest text-[var(--neon-cyan)]">
            Scheduled task lifecycle
          </div>
          <div className="text-sm opacity-75 mt-1" dir="auto">
            “kal shaam 6 baje weather batao”
          </div>
          <div className="landing-demo-track">
            <span className="demo-chip demo-chip--pending">◷ Pending</span>
            <span className="demo-arrow" aria-hidden="true">→</span>
            <span className="demo-chip demo-chip--running">⚡ Running</span>
            <span className="demo-arrow" aria-hidden="true">→</span>
            <span className="demo-chip demo-chip--done">✓ Done · spoken aloud</span>
          </div>
        </div>
      </section>

      {/* ===== FAQ ===== */}
      <section id="faq" className="landing-section">
        <h2>Frequently asked questions</h2>
        <p className="section-lead">Quick answers before you sign in.</p>
        <div className="landing-faq">
          {FAQ.map((item) => (
            <div key={item.q} className="faq-q">
              <h3>{item.q}</h3>
              <p>{item.a}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="landing-footer">
        Basanti · Bilingual Voice Assistant · Built with Next.js
      </footer>
    </div>
  );
}
