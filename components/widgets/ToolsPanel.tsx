"use client";

const AI_TOOLS: { label: string; icon: string; prompt: string }[] = [
  { label: "Summarize", icon: "✦", prompt: "Summarize the following in 2 short sentences: " },
  { label: "Translate", icon: "⇄", prompt: "Translate this to Urdu and English: " },
  { label: "Write", icon: "✎", prompt: "Write a short, friendly draft for: " },
  { label: "Analyze", icon: "◈", prompt: "Analyze this briefly: " },
  { label: "Code", icon: "</>", prompt: "Give a short code snippet with explanation for: " },
  { label: "Explain", icon: "?", prompt: "Explain this simply in plain language: " },
];

const SHORTCUTS: { label: string; icon: string; prompt: string }[] = [
  { label: "Meeting Summary", icon: "▤", prompt: "Summarize my meeting notes into key points and action items: " },
  { label: "Email Draft", icon: "✉", prompt: "Draft a short, polite email about: " },
  { label: "Study Helper", icon: "※", prompt: "Explain this topic simply for studying: " },
  { label: "Plan My Day", icon: "▦", prompt: "Help me plan my day around my current tasks." },
];

export default function ToolsPanel({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="glass glass-glow p-3 shrink-0">
      <h3 className="text-xs uppercase tracking-widest text-[var(--neon-cyan)] mb-2">AI Tools</h3>
      <div className="grid grid-cols-2 gap-2">
        {AI_TOOLS.map((t) => (
          <button
            key={t.label}
            onClick={() => onPick(t.prompt)}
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
            key={s.label}
            onClick={() => onPick(s.prompt)}
            className="tool-btn px-2.5 py-2 text-left text-xs flex items-center gap-1.5"
          >
            <span>{s.icon}</span>
            {s.label}
          </button>
        ))}
      </div>
    </div>
  );
}
