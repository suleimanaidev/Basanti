"use client";

import { useState } from "react";
import type { Todo } from "@/lib/todos";

// Badge key + visible label for each task status.
function statusInfo(status?: string): { key: string; label: string } | null {
  switch (status) {
    case "pending": return { key: "pending", label: "Pending" };
    case "running": return { key: "running", label: "Working" };
    case "done": return { key: "done", label: "Done" };
    case "failed": return { key: "failed", label: "Failed" };
    case "needs_review": return { key: "needs_review", label: "Needs you" };
    case "missed": return { key: "missed", label: "Missed" };
    default: return null;
  }
}

function formatScheduled(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("en-GB", {
    timeZone: "Asia/Karachi", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

export default function TodoCard({
  todos,
  onAdd,
  onToggle,
  onRemove,
  onRetry,
  onRunNow,
}: {
  todos: Todo[];
  onAdd: (text: string) => void;
  onToggle: (id: string) => void;
  onRemove: (id: string) => void;
  onRetry?: (id: string) => void;
  onRunNow?: (id: string) => void;
}) {
  const [input, setInput] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const t = input.trim();
    if (!t) return;
    onAdd(t);
    setInput("");
  };

  const pending = todos.filter((t) => !t.done && t.status !== "done" && t.status !== "failed").length;

  return (
    <div className="todo-card glass glass-glow p-3 flex flex-col shrink-0">
      <div className="flex items-center justify-between mb-2 shrink-0">
        <span className="text-xs uppercase tracking-widest text-[var(--neon-cyan)]">Task List</span>
        <span className="text-xs opacity-60">{pending} left</span>
      </div>
      <form onSubmit={add} className="flex gap-2 mb-2 shrink-0">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="New task…"
          dir="auto"
          className="flex-1 min-w-0 rounded-full px-3 py-1.5 bg-black/30 outline-none border border-[var(--neon-purple)]/30 text-sm"
        />
        <button type="submit" className="px-3 rounded-full bg-[var(--neon-purple)]/40 text-sm">+</button>
      </form>
      <div className="flex flex-col gap-1.5">
        {todos.length === 0 && (
          <div className="text-xs opacity-55 text-center py-6" dir="ltr">
            <p>Koi task nahi. Naya task shamil karein.</p>
          </div>
        )}
        {todos.map((t) => {
          const info = statusInfo(t.status);
          const sched = formatScheduled(t.scheduledAt);
          const expanded = expandedId === t.id;
          const canRetry = t.status === "failed" && !!onRetry;
          const canRunNow = t.status === "missed" && !!onRunNow;
          return (
            <div key={t.id} className="flex flex-col gap-0.5 group">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => onToggle(t.id)}
                  className={`w-5 h-5 rounded-md border flex items-center justify-center text-xs shrink-0 ${
                    t.done || t.status === "done"
                      ? "bg-[var(--neon-cyan)]/30 border-[var(--neon-cyan)] text-[var(--neon-cyan)]"
                      : "border-[var(--neon-purple)]/40"
                  }`}
                >
                  {t.done || t.status === "done" ? "✓" : ""}
                </button>
                <span
                  className={`flex-1 min-w-0 break-words text-sm ${t.done || t.status === "done" ? "line-through opacity-40" : ""} ${t.result ? "cursor-pointer" : ""}`}
                  dir="auto"
                  onClick={() => t.result ? setExpandedId(expanded ? null : t.id) : undefined}
                >
                  {t.title || t.text}
                  {(sched || t.time) && (
                    <span className="ml-2 text-[10px] opacity-60">⏰ {sched || t.time}</span>
                  )}
                </span>
                {info && (
                  <span className={`task-badge task-badge--${info.key}`}>{info.label}</span>
                )}
                {canRetry && (
                  <button type="button" className="task-action" onClick={() => onRetry!(t.id)}>
                    Retry
                  </button>
                )}
                {canRunNow && (
                  <button type="button" className="task-action" onClick={() => onRunNow!(t.id)}>
                    Run now
                  </button>
                )}
                <button
                  onClick={() => onRemove(t.id)}
                  className="opacity-0 group-hover:opacity-60 text-xs text-red-400 shrink-0"
                  aria-label="Delete"
                >
                  ✕
                </button>
              </div>
              {expanded && t.result && (
                <div
                  className="task-result text-[11px] opacity-80 bg-black/20 rounded-md p-2 ml-7 mr-1 whitespace-pre-wrap"
                  dir="auto"
                >
                  {t.result}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
