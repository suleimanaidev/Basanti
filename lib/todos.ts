"use client";

export type TaskStatus = "pending" | "running" | "done" | "failed" | "needs_review" | "missed";

export type Todo = {
  id: string;
  text: string;
  done: boolean; // legacy boolean; kept in sync with status === "done"
  time?: string | null; // legacy "HH:MM" 24h Asia/Karachi (still used by reminders)
  // --- Enhanced task fields ---
  title?: string; // short title (defaults to text)
  details?: string; // longer description / inputs
  scheduledAt?: string | null; // ISO 8601 with +05:00 offset (Asia/Karachi) when the task should run
  status?: TaskStatus;
  result?: string | null; // full output Basanti produced when she ran the task
  threadId?: string | null; // chat thread the result was saved to
  startedAt?: number | null; // ms timestamp when execution began (running lock)
};

const KEY = "basanti-todos";

function norm(t: any): Todo {
  if (!t || typeof t.text !== "string") return null as any;
  const status: TaskStatus = t.status ?? (t.done ? "done" : "pending");
  return {
    id: t.id ?? Math.random().toString(36).slice(2) + Date.now().toString(36),
    text: t.text,
    done: status === "done" ? true : t.done ?? false,
    time: t.time ?? null,
    title: t.title ?? t.text,
    details: t.details ?? "",
    scheduledAt: t.scheduledAt ?? null,
    status,
    result: t.result ?? null,
    threadId: t.threadId ?? null,
    startedAt: t.startedAt ?? null,
  };
}

export function loadTodos(): Todo[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map(norm).filter(Boolean);
  } catch {
    return [];
  }
}

export function saveTodos(todos: Todo[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(KEY, JSON.stringify(todos));
  } catch {
    /* ignore quota errors */
  }
}

export function newTodo(text: string, time?: string | null): Todo {
  return {
    id: Math.random().toString(36).slice(2) + Date.now().toString(36),
    text: text.trim(),
    done: false,
    time: time || null,
    title: text.trim(),
    details: "",
    scheduledAt: time ? null : null,
    status: "pending",
    result: null,
    threadId: null,
    startedAt: null,
  };
}

// Create a fully-specified task (used by the add_task tool).
export function newScheduledTodo(opts: {
  title: string;
  details?: string;
  scheduledAt?: string | null;
  time?: string | null;
}): Todo {
  const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
  return {
    id,
    text: opts.title.trim(),
    title: opts.title.trim(),
    details: (opts.details ?? "").trim(),
    scheduledAt: opts.scheduledAt ?? null,
    time: opts.time ?? null,
    done: false,
    status: "pending",
    result: null,
    threadId: null,
    startedAt: null,
  };
}
