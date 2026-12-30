"use client";

import type { ActivityRun } from "@/lib/activity";

export type Msg = {
  who: "you" | "basanti";
  text: string;
  at?: number;
  provider?: string;
  model?: string;
  // Rich result card (full content shown in chat, never spoken).
  resultId?: string;
  resultKind?: string;
  resultTitle?: string;
  resultContent?: string;
  resultSummary?: string;
  resultSources?: { title: string; url: string }[];
  pdfUrl?: string;
  // Live activity steps for a tool run (shown in chat, never spoken).
  activity?: ActivityRun;
};

export type Thread = {
  id: string;
  title: string;
  messages: Msg[];
  createdAt: number;
  updatedAt: number;
};

const KEY = "basanti-threads";
const ACTIVE_KEY = "basanti-active-thread";

function uid(): string {
  return "t_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function loadThreads(): Thread[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((t) => t && typeof t.id === "string" && Array.isArray(t.messages))
      .map((t) => ({
        id: t.id,
        title: t.title || "New Chat",
        messages: t.messages.filter((m: Msg) => m && typeof m.text === "string"),
        createdAt: t.createdAt || Date.now(),
        updatedAt: t.updatedAt || Date.now(),
      }));
  } catch {
    return [];
  }
}

export function saveThreads(threads: Thread[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(KEY, JSON.stringify(threads));
  } catch {
    /* ignore */
  }
}

export function loadActiveThreadId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

export function saveActiveThreadId(id: string) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    /* ignore */
  }
}

export function newThread(): Thread {
  const now = Date.now();
  return {
    id: uid(),
    title: "New Chat",
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

// Auto-title from the first user message, truncated.
export function titleFromFirst(text: string): string {
  const t = text.trim().replace(/\s+/g, " ");
  if (!t) return "New Chat";
  return t.length > 38 ? t.slice(0, 38) + "…" : t;
}
