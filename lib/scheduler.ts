"use client";

import type { Todo, TaskStatus } from "./todos";
import type { Weather } from "./weather";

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

export type TaskApiResult = {
  text: string;
  status: "done" | "needs_review";
  summary?: string;
  todos?: Todo[];
  weather?: Weather | null;
  city?: string | null;
};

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
  // Apply weather/city changes made by task tools.
  onWeather?: (weather: Weather, city: string) => void;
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

function replaceAt(list: Todo[], idx: number, item: Todo): Todo[] {
  const next = list.slice();
  next[idx] = item;
  return next;
}

// Only pending tasks are eligible to run. Done / failed / needs_review / missed
// / already-running tasks are never auto-run again.
export function isDue(t: Todo, now = Date.now()): boolean {
  if ((t.status ?? "pending") !== "pending") return false;
  const due = taskDueMs(t);
  if (due === null) return false;
  return due <= now;
}

// Called once when the app loads: pending tasks whose time already passed while
// the app was closed become "missed" (shown with a "Run now" button instead of
// auto-running). Stale "running" locks left by a closed tab become "failed".
export function markMissedOnLoad(todos: Todo[], now = Date.now()): { todos: Todo[]; changed: boolean } {
  let changed = false;
  const next = todos.map((t) => {
    const st = t.status ?? "pending";
    if (st === "running") {
      const stale = !t.startedAt || now - t.startedAt > LOCK_STALE_MS;
      if (stale) {
        changed = true;
        return {
          ...t,
          status: "failed" as TaskStatus,
          done: false,
          startedAt: null,
          result: t.result || "ایپ بند ہونے کی وجہ سے ٹاسک ادھورا رہ گیا۔ دوبارہ کوشش کریں۔",
        };
      }
      return t;
    }
    if (st === "pending") {
      const due = taskDueMs(t);
      if (due !== null && due <= now) {
        changed = true;
        return { ...t, status: "missed" as TaskStatus, done: false };
      }
    }
    return t;
  });
  return { todos: next, changed };
}

function fallbackSummary(text: string, status: "done" | "needs_review"): string {
  // Deepgram's Urdu TTS speaks Roman Urdu, so never fall back to Urdu script.
  const firstLine = text.split(/\n+/).map((l) => l.replace(/[#*_`>-]/g, "").trim()).find(Boolean) || "";
  const sentence = (firstLine.split(/(?<=[۔.!?؟])\s/)[0] || firstLine).slice(0, 140).trim();
  if (/[\u0600-\u06FF]/.test(sentence)) {
    return status === "needs_review"
      ? "Task tayyar hai — is ke liye aap ko aakhri qadam karna hoga."
      : "Task mukammal ho gaya.";
  }
  if (status === "needs_review") {
    return `${sentence || "Task tayyar hai"} — is ke liye aap ko aakhri qadam karna hoga.`.slice(0, 180);
  }
  return sentence || "Task mukammal ho gaya.";
}

// Run a single scheduled task: claim it (once), call the API (which does the
// real work), save + show the full result, speak a one-line summary, and only
// then mark it done. Failures are marked failed (with Retry in the UI).
export async function runScheduledTask(
  task: Todo,
  cb: SchedulerCallbacks,
  apiCall: (task: Todo) => Promise<TaskApiResult>
): Promise<void> {
  // Claim the task (running lock). Re-read fresh state to avoid double runs.
  const todos = cb.getTodos();
  const idx = todos.findIndex((t) => t.id === task.id);
  if (idx === -1) return;
  if (isClaimed(todos[idx])) return; // another tab got it
  if ((todos[idx].status ?? "pending") !== "pending") return; // already handled

  const claimed: Todo = {
    ...todos[idx],
    status: "running",
    startedAt: Date.now(),
    result: null,
    done: false,
  };
  cb.onUpdate(replaceAt(todos, idx, claimed));

  cb.setThinking(true);
  const title = claimed.title || claimed.text;
  cb.appendMessage("basanti", `شیڈول ٹاسک شروع: ${title}`);

  try {
    const res = await apiCall(claimed);
    const text = (res?.text ?? "").trim();
    if (!text || (res.status !== "done" && res.status !== "needs_review")) {
      throw new Error("خالی نتیجہ موصول ہوا");
    }
    const finalStatus: TaskStatus = res.status === "needs_review" ? "needs_review" : "done";

    // Apply side effects of task tools (added/edited/completed todos, weather).
    if (Array.isArray(res.todos)) cb.onUpdate(res.todos);
    if (res.weather && res.city && cb.onWeather) cb.onWeather(res.weather, res.city);

    cb.onTaskResult(claimed.id, text, finalStatus);

    // Show the full result in the right chat panel.
    cb.appendMessage("basanti", text);

    // Mark done / needs you only after a successful result came back.
    const fresh = cb.getTodos();
    const j = fresh.findIndex((t) => t.id === claimed.id);
    if (j >= 0) {
      cb.onUpdate(
        replaceAt(fresh, j, {
          ...fresh[j],
          status: finalStatus,
          done: finalStatus === "done",
          result: text,
          startedAt: null,
        })
      );
    }

    // Speak a one-line summary.
    cb.speak(res.summary?.trim() || fallbackSummary(text, res.status));
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    const errMsg = `ٹاسک مکمل نہیں ہو سکا: ${detail.slice(0, 160)}`;
    cb.appendMessage("basanti", errMsg);
    cb.speak("Maaf kijiye, scheduled task mukammal nahi ho saka. Aap dobara koshish kar sakte hain.");
    const fresh = cb.getTodos();
    const j = fresh.findIndex((t) => t.id === claimed.id);
    if (j >= 0) {
      cb.onUpdate(
        replaceAt(fresh, j, {
          ...fresh[j],
          status: "failed",
          done: false,
          startedAt: null,
          result: errMsg,
        })
      );
    }
  } finally {
    cb.setThinking(false);
  }
}

// Returns pending tasks whose due time has passed, sorted by due time.
export function overdueTasks(todos: Todo[], now = Date.now()): Todo[] {
  return todos
    .filter((t) => isDue(t, now) && !isClaimed(t))
    .sort((a, b) => (taskDueMs(a) ?? 0) - (taskDueMs(b) ?? 0));
}
