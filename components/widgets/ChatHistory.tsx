"use client";

import { useState } from "react";
import type { Thread } from "@/lib/threads";

/**
 * Chat history list (lazy-loaded side widget). Rendered inside the collapsed
 * chat panel so old conversations stay reachable without weighing down the
 * initial dashboard bundle.
 */
export default function ChatHistory({
  threads,
  activeThreadId,
  onSelect,
  onRename,
  onDelete,
}: {
  threads: Thread[];
  activeThreadId: string | null;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState("");

  return (
    <div className="flex flex-col gap-1.5">
      {threads.map((t) => (
        <div
          key={t.id}
          className={`thread-item p-2.5 ${t.id === activeThreadId ? "thread-item--active" : ""}`}
          onClick={() => onSelect(t.id)}
        >
          {renamingId === t.id ? (
            <form
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => {
                e.preventDefault();
                onRename(t.id, renameVal);
                setRenamingId(null);
              }}
              className="flex gap-1"
            >
              <input
                autoFocus
                value={renameVal}
                onChange={(e) => setRenameVal(e.target.value)}
                className="flex-1 min-w-0 rounded px-2 py-1 bg-black/40 outline-none border border-[var(--neon-cyan)]/50 text-xs"
              />
              <button type="submit" className="text-xs text-[var(--neon-cyan)]">✓</button>
            </form>
          ) : (
            <div className="flex items-center justify-between gap-1">
              <span className="thread-title flex-1 min-w-0 text-sm truncate" dir="auto">{t.title}</span>
              <div className="flex gap-1 opacity-60 hover:opacity-100">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenamingId(t.id);
                    setRenameVal(t.title);
                  }}
                  className="text-xs px-1"
                  aria-label="Rename"
                >✎</button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (window.confirm(`Delete chat "${t.title}"?`)) onDelete(t.id);
                  }}
                  className="text-xs px-1 text-red-400"
                  aria-label="Delete"
                >✕</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
