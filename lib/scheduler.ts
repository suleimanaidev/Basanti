"use client";

import type { Todo, TaskStatus } from "./todos";

// Asia/Karachi wall-clock parts (year..second), independent of the host clock.
export function karachiParts(d = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  const map: Record<string, string> = {};
  for (const x of fmt.formatToParts(d)) map[x.type] = x.value;
  const hour = map.hour === "24" ? "00" : map.hour;
  return { year: map.year, month: map.month, day: map.day, hour, minute: map.minute, second: map.second };
}

export function karachiHHMM(): string {
  const p = karachiParts();
  return `${p.hour}:${p.minute}`;
}

export function karachiISO(d = new Date()): string {
  const p = karachiParts(d);
  return new Date(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+05:00`).toISOString();
}

// Parse an ISO string and return its epoch ms. scheduledAt is stored as ISO
// (which is UTC epoch-equivalent), so direct Date parse works.
export function taskDueMs(t: Todo): number | null {
  if (!t.scheduledAt) return null;
  const ms = Date.parse(t.scheduledAt);
  return Number.isNaN(ms) ? null : ms;
}

export type SchedulerCallbacks = {
  // Persist the updated todo list.
  onUpdate: (todos: Todo[]) => void;
  // Read the current todos (fresh).
  getTodos: () => Todo[];
  // Speak an Urdu announcement (text) in the active thread context.
  speak: (text: string) => void;
  // Append a message (you|basanti) to the active chat thread.
  appendMessage: (who: "you" | "basanti", text: string) => void;
  // Set the avatar state transiently ("thinking" while working, then back).
  setThinking: (on: boolean) => void;
  // Attach the produced result to a specific task + thread.
  onTaskResult: (taskId: string, result: string, status: TaskStatus, threadId?: string) => void;
};

// The storage event + our own lock marker. We use the Todo.startedAt field as
// a per-task running lock: a task is "claimed" once status === "running" and
// startedAt is set. Other tabs see status==="running" and skip it.

const LOCK_STALE_MS = 5 * 60 * 1000; // a running lock older than 5min is stale

function isClaimed(t: Todo): boolean {
  if (t.status === "running") {
    if (t.startedAt && Date.now() - t.startedAt > LOCK_STALE_MS) return false;
    return true;
  }
  return false;
}

export function isDue(t: Todo, now = Date.now()): boolean {
  if (t.status === "done" || t.status === "failed") return false;
  const due = taskDueMs(t);
  if (due === null) return false;
  return due <= now;
}

// Run a single scheduled task: announce start, call the API, save result,
// announce completion, mark done. Guarded by the running lock.
export async function runScheduledTask(
  task: Todo,
  cb: SchedulerCallbacks,
  apiCall: (task: Todo) => Promise<{ text: string; status: TaskStatus }>
): Promise<void> {
  // Claim the task (running lock).
  const todos = cb.getTodos();
  const idx = todos.findIndex((t) => t.id === task.id);
  if (idx === -1) return;
  if (isClaimed(todos[idx])) return; // another tab got it

  const claimed: Todo = { ...todos[idx], status: "running", startedAt: Date.now() };
  const claimedList = todos.slice();
  claimedList[idx] = claimed;
  cb.onUpdate(claimedList);

  cb.setThinking(true);
  const startMsg = `میں آپ کا شیڈول ٹاسک شروع کر رہی ہوں: ${claimed.title || claimed.text}`;
  cb.speak(startMsg);
  cb.appendMessage("basanti", startMsg);

  try {
    const { text, status } = await apiCall(claimed);
    cb.onTaskResult(claimed.id, text, status);
    cb.appendMessage("basanti", text);

    const doneMsg =
      status === "needs_review"
        ? `ٹاسک مکمل ہو گیا، لیکن ایک آخری قدم آپ کے لیے باقی ہے۔ نتیجہ محفوظ کر لیا ہے۔`
        : `ٹاسک مکمل ہو گیا! نتیجہ بھی محفوظ کر دیا ہے۔`;
    cb.speak(doneMsg);

    // Mark done (or needs_review).
    const fresh = cb.getTodos();
    const j = fresh.findIndex((t) => t.id === claimed.id);
    if (j >= 0) {
      const finalStatus: TaskStatus = status === "needs_review" ? "needs_review" : "done";
      const updated: Todo = {
        ...fresh[j],
        status: finalStatus,
        done: finalStatus === "done",
        result: text,
        startedAt: null,
      };
      const list = fresh.slice();
      list[j] = updated;
      cb.onUpdate(list);
    }
  } catch (e) {
    const errMsg = `ٹاسک میں مسئلہ آ گیا: ${String(e).slice(0, 100)}`;
    cb.appendMessage("basanti", errMsg);
    cb.speak(errMsg);
    const fresh = cb.getTodos();
    const j = fresh.findIndex((t) => t.id === claimed.id);
    if (j >= 0) {
      const list = fresh.slice();
      list[j] = { ...fresh[j], status: "failed", done: false, startedAt: null, result: errMsg };
      cb.onUpdate(list);
    }
  } finally {
    cb.setThinking(false);
  }
}

// Returns the list of overdue due tasks (sorted by due time) that are not
// yet claimed, done, or failed.
export function overdueTasks(todos: Todo[], now = Date.now()): Todo[] {
  return todos
    .filter((t) => isDue(t, now) && !isClaimed(t))
    .sort((a, b) => (taskDueMs(a) ?? 0) - (taskDueMs(b) ?? 0));
}
