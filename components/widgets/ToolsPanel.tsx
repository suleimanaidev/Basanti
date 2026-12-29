"use client";

import { useState } from "react";
import type { Lang } from "@/lib/lang";
import ToolRunner, { type ToolDef } from "./ToolRunner";

const AI_TOOLS: ToolDef[] = [
  { key: "summarize", label: "Summarize", icon: "✦", placeholder: "Paste the text to summarize…" },
  { key: "translate", label: "Translate", icon: "⇄", placeholder: "Paste text to translate (English ⇄ Urdu)…" },
  { key: "write", label: "Write", icon: "✎", placeholder: "What should I write? (email, caption, paragraph…)" },
  { key: "analyze", label: "Analyze", icon: "◈", placeholder: "Paste what to analyze…" },
  { key: "code", label: "Code", icon: "</>", placeholder: "Describe the code you need…" },
  { key: "explain", label: "Explain", icon: "?", placeholder: "What should I explain simply?" },
];

const SHORTCUTS: ToolDef[] = [
  { key: "meeting", label: "Meeting Summary", icon: "▤", placeholder: "Paste your meeting notes…" },
  { key: "email", label: "Email Draft", icon: "✉", placeholder: "Who is it to and what is it about?" },
  { key: "study", label: "Study Helper", icon: "※", placeholder: "Which topic are you studying?" },
  { key: "plan", label: "Plan My Day", icon: "▦", placeholder: "Optional: add tasks or notes for today…" },
];

export type GoogleStatus = { connected: boolean; email: string | null } | null | undefined;

export default function ToolsPanel({
  onPick,
  lang,
  googleStatus,
  onGoogleChanged,
}: {
  onPick: (prompt: string) => void;
  lang: Lang;
  googleStatus: GoogleStatus;
  onGoogleChanged: (connected: boolean) => void;
}) {
  const [active, setActive] = useState<ToolDef | null>(null);
  const status = googleStatus ?? null;

  const disconnectGoogle = async () => {
    try {
      await fetch("/api/google/disconnect", { method: "DELETE" });
    } catch {
      /* ignore */
    }
    onGoogleChanged(false);
  };

  if (active) {
    return (
      <div className="glass glass-glow p-3 shrink-0">
        <ToolRunner
          tool={active}
          lang={lang}
          onClose={() => setActive(null)}
          onAskInChat={(prompt) => {
            setActive(null);
            onPick(prompt + " ");
          }}
        />
      </div>
    );
  }

  return (
    <div className="glass glass-glow p-3 shrink-0">
      <h3 className="text-xs uppercase tracking-widest text-[var(--neon-cyan)] mb-2">AI Tools</h3>
      <div className="grid grid-cols-2 gap-2">
        {AI_TOOLS.map((t) => (
          <button
            key={t.key}
            onClick={() => setActive(t)}
            className="tool-btn px-2.5 py-2 text-left text-xs flex items-center gap-1.5"
          >
            <span className="text-[var(--neon-purple)]">{t.icon}</span>
            {t.label}
          </button>
        ))}
      </div>
      <h3 className="text-xs uppercase tracking-widest text-[var(--neon-cyan)] mt-3 mb-2">Shortcuts</h3>
      <div className="flex flex-col gap-1.5">
        {SHORTCUTS.map((s) => (
          <button
            key={s.key}
            onClick={() => setActive(s)}
            className="tool-btn px-2.5 py-2 text-left text-xs flex items-center gap-1.5"
          >
            <span>{s.icon}</span>
            {s.label}
          </button>
        ))}
      </div>

      {/* Google tools: Calendar, Gmail, Drive (YouTube search is always on) */}
      <h3 className="text-xs uppercase tracking-widest text-[var(--neon-cyan)] mt-3 mb-2">Google</h3>
      <div className="google-card">
        {!status ? (
          <span className="google-card-hint">Checking Google…</span>
        ) : status.connected ? (
          <>
            <span className="google-connected-dot" aria-hidden="true" />
            <span className="google-card-text" title={status.email ?? undefined}>
              Connected{status.email ? ` · ${status.email}` : ""}
            </span>
            <button type="button" className="google-card-btn" onClick={() => void disconnectGoogle()}>
              Disconnect
            </button>
          </>
        ) : (
          <>
            <span className="google-card-hint">Calendar · Gmail · Drive</span>
            <a className="google-card-btn google-card-btn--connect" href="/api/google/auth">
              Connect Google
            </a>
          </>
        )}
      </div>
    </div>
  );
}
