import type { Metadata } from "next";
import Link from "next/link";

// Lazy-loaded client visuals: the wrappers use next/dynamic inside a Client
// Component, which keeps Turbopack code-splitting working (dynamic() directly
// in this Server Component breaks prefetch validation in Next 16).
import {
  LazyHeroBackground,
  LazyEffectsToggle,
  LazyTiltCard,
  LazyTechOverlay,
} from "../components/lazy";
// Avatar is above the fold and the LCP element — keep it immediate.
import BasantiAvatar from "../components/BasantiAvatar";
import AvatarRings from "../components/AvatarRings";
import {
  IconVoice,
  IconMic,
  IconDuplex,
  IconSchedule,
  IconChat,
  IconTodo,
  IconWeather,
  IconBrowser,
} from "../components/icons";

export const metadata: Metadata = {
  title: "Basanti — Voice Assistant",
  description:
    "Basanti is a real-time voice assistant who manages your to-do list, weather, Calendar, Gmail, Drive and YouTube, and performs scheduled tasks at the exact time you set. Press Play and talk naturally — she listens, understands, and replies by voice.",
};

const FLOAT_CARDS = [
  {
    icon: <IconVoice size={22} />,
    title: "Live Voice Call",
    body: "Press Play once and talk like a phone call. She listens continuously, replies instantly, and you can interrupt her any time.",
  },
  {
    icon: <IconSchedule size={22} />,
    title: "Scheduled Tasks She Performs",
    body: "Tell her a date and time. She runs the task herself at that moment and reports the result.",
  },
  {
    icon: <IconChat size={22} />,
    title: "Chat Threads",
    body: "Keep several conversations, rename or delete them, and switch context without losing history.",
  },
  {
    icon: <IconTodo size={22} />,
    title: "To-Do Agent",
    body: "Add, schedule, and tick off tasks by voice. Overdue items are surfaced automatically.",
  },
  {
    icon: <IconWeather size={22} />,
    title: "Weather + Day Planning",
    body: "Ask about the weather and plan your day around it — all by voice.",
  },
];

const FEATURES = [
  {
    ic: <IconMic size={22} />,
    title: "Natural Voice Conversation",
    body: "Speak in English or switch listening to Urdu. Press Play once and talk — no clunky push-to-talk, and you can interrupt her mid-sentence.",
  },
  {
    ic: <IconDuplex size={22} />,
    title: "Hands-Free & Full Duplex",
    body: "Basanti keeps listening after every reply. If you go quiet, she follows up on the current topic once or twice.",
  },
  {
    ic: <IconTodo size={22} />,
    title: "To-Do & Tasks Agent",
    body: "Ask Basanti to add, schedule, or tick off tasks. Overdue items are surfaced automatically.",
  },
  {
    ic: <IconChat size={22} />,
    title: "Chat Threads",
    body: "Keep multiple conversations, rename or delete them, and switch context without losing history.",
  },
  {
    ic: <IconSchedule size={22} />,
    title: "Scheduled Tasks She Performs",
    body: "Tell Basanti a date and time. She performs the task herself when the time comes and reports back.",
  },
  {
    ic: <IconBrowser size={22} />,
    title: "Runs In Your Browser",
    body: "No install. Open the link, allow the mic, and start talking. Speech recognition works in modern browsers.",
  },
];

const STEPS = [
  { title: "Press Play and talk", body: "Press Play once to start the call, allow the mic, and just speak. She hears you finish and replies by voice." },
  { title: "Schedule a task", body: "Say something like \"remind me tomorrow at 6 pm to check the weather.\" Basanti stores it with the exact Asia/Karachi time." },
  { title: "She performs & reports", body: "At the scheduled time Basanti runs the task herself, speaks the result aloud, and marks it done." },
];

const FAQ = [
  {
    q: "Which languages does Basanti understand?",
    a: "She speaks English and can listen in English or Urdu (use the EN / اردو toggle next to the Play button).",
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
    a: "Yes. Once you press Play the call stays live until you press Stop, so you can have a back-and-forth conversation and interrupt her at any time.",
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
          <LazyEffectsToggle compact />
          <Link href="/login" prefetch={true} className="login-signin-pill">Sign In</Link>
        </div>
      </nav>

      {/* ===== Hero ===== */}
      <section className="landing-hero">
        {/* Real 3D animated background (Three.js). CSS gradient fallback behind it. */}
        <LazyHeroBackground className="landing-hero-bg" />

        <div className="landing-hero-text">
          <span className="landing-eyebrow">◉ Real-time voice assistant</span>
          <h1 className="landing-title">Meet Basanti —<br />Your Personal<br />Voice Assistant</h1>
          <p className="landing-title-ur" dir="rtl">بولو۔ بسنتی سنے گی۔ کام کرے گی۔</p>
          <p className="landing-lead">
            Basanti is an Urdu + English voice assistant who manages your to-do list and
            performs scheduled tasks herself at the exact time you set. Just speak —
            she listens, understands, and replies by voice.
          </p>
          <div className="landing-cta">
            <Link href="/login" prefetch={true} className="landing-btn landing-btn--primary">Start Talking</Link>
            <a href="#features" className="landing-btn landing-btn--ghost">See Features</a>
          </div>
        </div>

        {/* Right visual: Basanti avatar in glowing ring + glass feature cards below */}
        <div className="landing-hero-visual">
          <LazyTechOverlay className="tech-overlay tech-overlay--avatar" noRings />
          <div className="avatar-rings-wrap">
            <AvatarRings />
            <BasantiAvatar state="idle" size={300} />
          </div>
          <div className="landing-hero-cards">
            {FLOAT_CARDS.slice(0, 4).map((c) => (
              <LazyTiltCard key={c.title} icon={c.icon} title={c.title}>
                <p>{c.body}</p>
              </LazyTiltCard>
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
