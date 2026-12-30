"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import BasantiAvatar, { type AvatarState } from "@/components/BasantiAvatar";
import { LazyEffectsToggle, LazyTechOverlay } from "@/components/lazy";
import { SpeakQueue } from "@/lib/speak-queue";
import { AgentClient, type AgentContextItem, type AgentFunctionCall } from "@/lib/agent-client";
import { buildCapabilitiesMarkdown } from "@/lib/agent-config";
import ResultCard from "@/components/ResultCard";
import ActivityCard from "@/components/ActivityCard";
import {
  applyActivityEvent,
  finishActivityRun,
  type ActivityEvent,
  type ActivityKind,
  type ActivityRun,
} from "@/lib/activity";
import { isEventStreamResponse, readActivityStream } from "@/lib/activity-client";

import type { Lang } from "@/lib/lang";
import { fetchWeather, type Weather } from "@/lib/weather";
import { loadTodos, saveTodos, newTodo, newScheduledTodo, type Todo, type TaskStatus } from "@/lib/todos";
// Side widgets are code-split and loaded after the main screen paints.
const ToolsPanel = dynamic(() => import("@/components/widgets/ToolsPanel"), {
  ssr: false,
  loading: () => <div className="skeleton flex-1 min-h-[180px]" aria-hidden="true" />,
});
const ClockCard = dynamic(() => import("@/components/widgets/ClockCard"), {
  ssr: false,
  loading: () => <div className="skeleton h-20 shrink-0" aria-hidden="true" />,
});
const WeatherCard = dynamic(() => import("@/components/widgets/WeatherCard"), {
  ssr: false,
  loading: () => <div className="skeleton h-[132px] shrink-0" aria-hidden="true" />,
});
const TodoCard = dynamic(() => import("@/components/widgets/TodoCard"), {
  ssr: false,
  loading: () => <div className="skeleton flex-1 min-h-[180px]" aria-hidden="true" />,
});
const ChatHistory = dynamic(() => import("@/components/widgets/ChatHistory"), {
  ssr: false,
  loading: () => (
    <div className="flex flex-col gap-1.5" aria-hidden="true">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="skeleton h-9 rounded-lg" />
      ))}
    </div>
  ),
});

// Run non-critical work after the main screen has painted (idle or fallback).
function afterMainScreen(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  let cancelled = false;
  const run = () => {
    if (!cancelled) cb();
  };
  const ric = (window as unknown as { requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
  if (ric) {
    const id = ric(run, { timeout: 1200 });
    return () => {
      cancelled = true;
      cic?.(id);
    };
  }
  const id = window.setTimeout(run, 250);
  return () => {
    cancelled = true;
    window.clearTimeout(id);
  };
}
// Direct imports (NOT next/dynamic) — Next 16 + Turbopack prefetch breaks with
// dynamic() wrappers ("module factory is not available").
import {
  loadThreads, saveThreads, newThread, titleFromFirst,
  loadActiveThreadId, saveActiveThreadId,
  type Thread,
} from "@/lib/threads";
import {
  karachiISO, runScheduledTask, overdueTasks, markMissedOnLoad,
  type SchedulerCallbacks, type TaskApiResult,
} from "@/lib/scheduler";

type ResultSource = { title: string; url: string };

type Turn = {
  who: "you" | "basanti";
  text: string;
  streaming?: boolean;
  replyId?: string;
  provider?: string;
  model?: string;
  fallback?: boolean;
  resultId?: string;
  resultKind?: string;
  resultTitle?: string;
  resultContent?: string;
  resultSummary?: string;
  resultSources?: ResultSource[];
  pdfUrl?: string;
  activity?: ActivityRun;
};

// A write-action waiting for the user's Approve/Cancel (Google send/edit/delete or task edit/delete).
type ConfirmInfo = {
  actionId: string;
  op: string;
  title: string;
  detail: string;
};

type ToolCall = { name: string; args: Record<string, unknown>; id?: string; thoughtSignature?: string };

type ScreenContext = {
  lang: Lang;
  city: string | null;
  weather: Weather | null;
  datetime: string;
  todos: {
    id: string; text: string; title?: string; details?: string;
    done: boolean; status?: string; time?: string | null;
    scheduledAt?: string | null; result?: string | null;
  }[];
};

type AgentStatus = "idle" | "connecting" | "ready" | "reconnecting" | "stopped" | "error";

const SILENCE_CHECK_MESSAGE = "[SILENCE_CHECK] follow up on the current topic, take no action";

// First two words of a line, lowercased — used to avoid repeating an opening
// phrase across the last 10 replies (matches /api/ack's openingKey).
function openingKey(line: string): string {
  return line
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .join(" ");
}

// Short human description of a running tool call, passed to /api/ack so the
// waiting line fits the actual task.
function describeCall(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case "google_list_emails":
    case "google_read_email":
      return "checking the inbox";
    case "google_send_email":
      return "preparing the email to send";
    case "google_list_events":
    case "google_create_event":
    case "google_edit_event":
    case "google_delete_event":
      return "checking the calendar";
    case "google_list_files":
    case "google_drive_folder":
      return "looking through Google Drive files";
    case "web_search":
      return "researching this online";
    case "browse_web":
      return "browsing the web for you";
    case "make_pdf":
      return "putting that into a PDF";
    case "list_tasks":
    case "count_tasks":
      return "checking the task list";
    case "add_task":
    case "edit_task":
    case "complete_task":
    case "delete_task":
      return "updating the task list";
    case "search_youtube":
      return "searching YouTube";
    case "change_city":
    case "refresh_weather":
      return "checking the weather";
    case "get_result_part":
      return "looking up that part of the saved answer";
    case "show_capabilities":
      return "putting the abilities list together";
    default: {
      const q = typeof args.query === "string" && args.query.trim() ? ` for "${args.query.trim().slice(0, 60)}"` : "";
      return `working on ${name.replace(/_/g, " ")}${q}`;
    }
  }
}

// Compact FunctionCallResponse for long-content tools: the full result stays
// in the chat panel and is never sent to the LLM / TTS.
function compactResult(summary: string, resultId: string, extra: Record<string, unknown> = {}) {
  return {
    status: "ok",
    summary,
    message: "Full details are shown in chat.",
    resultId,
    ...extra,
  };
}

export default function Home() {
  // This route is protected by proxy.ts; reaching here means the user is
  // authenticated. unlocked stays true so existing effects that gate on it
  // continue to fire.
  const [unlocked] = useState(true);
  const lang: Lang = "en-US";
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [callActive, setCallActive] = useState(false);
  const [agentStatus, setAgentStatus] = useState<AgentStatus>("idle");
  const [urdu, setUrdu] = useState(false);
  // Transient avatar highlight: "done" after a task completes, "error" on failure.
  const [avatarPulse, setAvatarPulse] = useState<"done" | "error" | null>(null);
  // Live audio amplitude (0..1) driving Basanti's mouth while speaking.
  const [amplitude, setAmplitude] = useState(0);
  const pulseTimerRef = useRef<number>(0);
  const lastAmpRef = useRef(0);
  const lastAmpAtRef = useRef(0);
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pdfBusyId, setPdfBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  // Google connection state for the sidebar widget + tool gating.
  const [googleStatus, setGoogleStatus] = useState<{ connected: boolean; email: string | null } | null>(null);
  const googleStatusRef = useRef<{ connected: boolean; email: string | null } | null>(null);
  // Pending write-action confirmation (Approve/Cancel card in the chat).
  const [confirmCards, setConfirmCards] = useState<ConfirmInfo[]>([]);

  // Lifted screen state (shared with /api/chat context + tool execution).
  const [todos, setTodos] = useState<Todo[]>([]);
  const [weather, setWeather] = useState<Weather | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(true);
  const [weatherErr, setWeatherErr] = useState<string | null>(null);
  const [city, setCity] = useState<string>("");
  const [cityInput, setCityInput] = useState<string>("");

  // Chat threads.
  const [threads, setThreads] = useState<Thread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  // Mobile panel toggles.
  const [showThreads, setShowThreads] = useState(false);
  const [showTodo, setShowTodo] = useState(true);
  // Collapse the right chat panel into a slim rail (desktop).
  const [chatCollapsed, setChatCollapsed] = useState(false);

  const agentRef = useRef<AgentClient | null>(null);
  const callActiveRef = useRef(false);
  const urduRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const speakQueueRef = useRef<SpeakQueue | null>(null);
  const speakingRef = useRef(false);
  const thinkingRef = useRef(false);
  const turnsRef = useRef<Turn[]>([]);
  const latestResultIdRef = useRef<string>("");
  const typedReplyIdRef = useRef(0);

  // Pending confirmation resolvers, keyed by actionId.
  const confirmResolversRef = useRef<Map<string, (approved: boolean) => void>>(new Map());
  const confirmCardsRef = useRef<ConfirmInfo[]>([]);

  // Refs mirror state so tools/scheduler read fresh values without stale closures.
  const todosRef = useRef<Todo[]>([]);
  const cityRef = useRef<string>("");
  const threadsRef = useRef<Thread[]>([]);
  const activeThreadIdRef = useRef<string | null>(null);
  const schedulerRunningRef = useRef(false);
  const schedulerReadyRef = useRef(false);

  // Running agent function calls: id -> cancellation state + timers (2s ack, 10s progress).
  const activeCallsRef = useRef<Map<string, { cancelled: boolean; timers: number[] }>>(new Map());
  const activeFunctionCountRef = useRef(0);

  // Live activity runs (one per tool invocation). Stored in a ref for synchronous
  // reads by tool code and mirrored into turns/threads for rendering + history.
  type ActivityEntry = { run: ActivityRun; threadId: string | null; cancelled: boolean; abort: AbortController };
  const activityRunsRef = useRef<Map<string, ActivityEntry>>(new Map());
  const activitySeqRef = useRef(0);
  const deltaTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // Last real user request (drives the natural waiting line) and the opening
  // phrases of the last 10 replies (never repeat one).
  const lastUserTextRef = useRef("");
  const recentOpeningsRef = useRef<string[]>([]);
  // Confirmation card ids created by each function call (so a timeout can cancel them).
  const callConfirmsRef = useRef<Map<string, string[]>>(new Map());

  // ---- Silence check-in timer ----
  // 12s after Basanti's audio ends with no task running, inject a hidden
  // [SILENCE_CHECK] message. Follow up at most once per quiet stretch.
  const silenceTimerRef = useRef<number | null>(null);
  const silenceFollowupsRef = useRef(0);
  // True after the user says "wait" — stay silent (no filler lines, no silence
  // follow-up) until the user speaks again.
  const waitingRef = useRef(false);

  useEffect(() => {
    googleStatusRef.current = googleStatus;
  }, [googleStatus]);

  const avatarState: AvatarState = speaking
    ? "speaking"
    : thinking
      ? "thinking"
      : listening
        ? "listening"
        : avatarPulse
          ? avatarPulse
          : "idle";

  const pushLog = useCallback((level: "error" | "warn" | "info", text: string) => {
    if (level === "error") console.error(`[agent] ${text}`);
    else if (level === "warn") console.warn(`[agent] ${text}`);
    else console.log(`[agent] ${text}`);
  }, []);

  // Show a brief "done"/"error" face, then clear it so Basanti returns to idle.
  const pulseAvatar = useCallback((kind: "done" | "error") => {
    setAvatarPulse(kind);
    window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => setAvatarPulse(null), kind === "done" ? 2600 : 3200);
  }, []);

  // ---- To-dos (read after the main screen paints) ----
  useEffect(() => afterMainScreen(() => {
    // Tasks whose time passed while the app was closed become "Missed"
    // (with a "Run now" button) instead of auto-running on open.
    const { todos: loaded, changed } = markMissedOnLoad(loadTodos());
    todosRef.current = loaded;
    setTodos(loaded);
    if (changed) saveTodos(loaded);
    schedulerReadyRef.current = true;
  }), []);

  // ---- Threads ----
  useEffect(() => {
    const loaded = loadThreads();
    let active = loadActiveThreadId();
    if (loaded.length === 0) {
      const t = newThread();
      setThreads([t]);
      saveThreads([t]);
      setActiveThreadId(t.id);
      saveActiveThreadId(t.id);
    } else {
      setThreads(loaded);
      if (!active || !loaded.find((t) => t.id === active)) active = loaded[0].id;
      setActiveThreadId(active);
    }
  }, []);

  // Keep refs in sync with state for tool execution.
  useEffect(() => { todosRef.current = todos; }, [todos]);
  useEffect(() => { cityRef.current = city; }, [city]);
  useEffect(() => { threadsRef.current = threads; }, [threads]);
  useEffect(() => { activeThreadIdRef.current = activeThreadId; }, [activeThreadId]);
  useEffect(() => { speakingRef.current = speaking; }, [speaking]);
  useEffect(() => { thinkingRef.current = thinking; }, [thinking]);
  useEffect(() => { turnsRef.current = turns; }, [turns]);

  // Sync turns with the active thread's messages.
  useEffect(() => {
    if (!activeThreadId) return;
    const t = threadsRef.current.find((x) => x.id === activeThreadId);
    if (!t) return;
    const next: Turn[] = t.messages.map((m) => ({
      who: m.who, text: m.text, provider: m.provider, model: m.model,
      resultId: m.resultId, resultKind: m.resultKind, resultTitle: m.resultTitle,
      resultContent: m.resultContent, resultSummary: m.resultSummary,
      resultSources: m.resultSources, pdfUrl: m.pdfUrl, activity: m.activity,
    }));
    turnsRef.current = next;
    setTurns(next);
  }, [activeThreadId]);

  const commitTodos = useCallback((next: Todo[]) => {
    todosRef.current = next;
    setTodos(next);
    saveTodos(next);
  }, []);

  const commitThreads = useCallback((next: Thread[]) => {
    threadsRef.current = next;
    setThreads(next);
    saveThreads(next);
  }, []);

  const addTodo = useCallback((t: string, time?: string | null) => {
    commitTodos([newTodo(t, time), ...todosRef.current]);
  }, [commitTodos]);

  const toggleTodo = useCallback((id: string) => {
    commitTodos(todosRef.current.map((t) => (t.id === id ? { ...t, done: !t.done, status: (!t.done ? "done" : "pending") as TaskStatus } : t)));
  }, [commitTodos]);

  const removeTodo = useCallback((id: string) => {
    commitTodos(todosRef.current.filter((t) => t.id !== id));
  }, [commitTodos]);

  // ---- Thread actions ----
  const createThread = useCallback(() => {
    const t = newThread();
    commitThreads([t, ...threadsRef.current]);
    setActiveThreadId(t.id);
    saveActiveThreadId(t.id);
    setShowThreads(false);
  }, [commitThreads]);

  const switchThread = useCallback((id: string) => {
    setActiveThreadId(id);
    saveActiveThreadId(id);
    setShowThreads(false);
  }, []);

  const renameThread = useCallback((id: string, title: string) => {
    const next = threadsRef.current.map((t) => (t.id === id ? { ...t, title: title.trim() || t.title, updatedAt: Date.now() } : t));
    commitThreads(next);
  }, [commitThreads]);

  const deleteThread = useCallback((id: string) => {
    const remaining = threadsRef.current.filter((t) => t.id !== id);
    if (remaining.length === 0) {
      const t = newThread();
      commitThreads([t]);
      setActiveThreadId(t.id);
      saveActiveThreadId(t.id);
    } else {
      commitThreads(remaining);
      if (activeThreadIdRef.current === id) {
        setActiveThreadId(remaining[0].id);
        saveActiveThreadId(remaining[0].id);
      }
    }
  }, [commitThreads]);

  // Append a message to the active thread (used by voice transcript, typed chat, scheduler).
  // `extra` carries rich result-card fields (full content stays in the chat panel).
  const appendThreadMessage = useCallback((who: "you" | "basanti", text: string, extra?: Partial<Turn>) => {
    const id = activeThreadIdRef.current;
    if (!id) return;
    const now = Date.now();
    const msg = { who, text, at: now, ...(extra || {}) };
    const next = threadsRef.current.map((t) =>
      t.id === id
        ? { ...t, messages: [...t.messages, msg], updatedAt: now,
            title: t.messages.length === 0 && who === "you" ? titleFromFirst(text) : t.title }
        : t
    );
    commitThreads(next);
    // Mirror into the live turns view if this is the active thread.
    setTurns((cur) => {
      const nextTurns = [...cur, { ...msg }];
      turnsRef.current = nextTurns;
      return nextTurns;
    });
  }, [commitThreads]);

  // ---- Live activity runs (real tool steps streamed from the server) ----
  const writeActivity = useCallback((runId: string, next: ActivityRun) => {
    const entry = activityRunsRef.current.get(runId);
    if (!entry) return;
    entry.run = next;
    setTurns((cur) => {
      const nextTurns = cur.map((t) => (t.activity && t.activity.id === runId ? { ...t, activity: next } : t));
      turnsRef.current = nextTurns;
      return nextTurns;
    });
    const tid = entry.threadId;
    if (tid) {
      commitThreads(threadsRef.current.map((th) =>
        th.id === tid
          ? {
              ...th,
              messages: th.messages.map((m) => (m.activity && m.activity.id === runId ? { ...m, activity: next } : m)),
              updatedAt: Date.now(),
            }
          : th
      ));
    }
  }, [commitThreads]);

  const beginActivity = useCallback((
    kind: ActivityKind,
    titles: { running: string; done: string; error: string; cancel: string }
  ): { id: string; signal: AbortSignal } => {
    const id = `act-${Date.now().toString(36)}-${++activitySeqRef.current}`;
    const run: ActivityRun = {
      id,
      kind,
      runningTitle: titles.running,
      doneTitle: titles.done,
      errorTitle: titles.error,
      cancelTitle: titles.cancel,
      steps: [],
      status: "running",
      startedAt: Date.now(),
    };
    const abort = new AbortController();
    activityRunsRef.current.set(id, { run, threadId: activeThreadIdRef.current, cancelled: false, abort });
    appendThreadMessage("basanti", "", { activity: run });
    return { id, signal: abort.signal };
  }, [appendThreadMessage]);

  const pushActivityEvent = useCallback((runId: string, ev: ActivityEvent) => {
    const entry = activityRunsRef.current.get(runId);
    if (!entry || entry.cancelled) return;
    if (ev.type === "delta") {
      if (typeof ev.text !== "string" || !ev.text) return;
      entry.run = applyActivityEvent(entry.run, ev);
      // Throttle streaming text repaints (~12 fps) so token deltas stay smooth.
      if (!deltaTimersRef.current.has(runId)) {
        const timer = setTimeout(() => {
          deltaTimersRef.current.delete(runId);
          const e = activityRunsRef.current.get(runId);
          if (!e || e.cancelled) return;
          setTurns((cur) => {
            const nextTurns = cur.map((t) => (t.activity && t.activity.id === runId ? { ...t, activity: e.run } : t));
            turnsRef.current = nextTurns;
            return nextTurns;
          });
        }, 80);
        deltaTimersRef.current.set(runId, timer);
      }
      return;
    }
    writeActivity(runId, applyActivityEvent(entry.run, ev));
  }, [writeActivity]);

  const endActivity = useCallback((
    runId: string,
    status: "done" | "error" | "cancelled",
    opts: { meta?: string; error?: string } = {}
  ) => {
    const entry = activityRunsRef.current.get(runId);
    if (!entry) return;
    if (entry.cancelled && status !== "cancelled") return;
    if (status === "cancelled") entry.cancelled = true;
    const timer = deltaTimersRef.current.get(runId);
    if (timer) {
      clearTimeout(timer);
      deltaTimersRef.current.delete(runId);
    }
    writeActivity(runId, { ...finishActivityRun(entry.run, status, opts), streamText: undefined });
  }, [writeActivity]);

  const cancelActivities = useCallback((onlyIds?: Set<string>) => {
    for (const [id, entry] of activityRunsRef.current) {
      if (entry.run.status !== "running") continue;
      if (onlyIds && !onlyIds.has(id)) continue;
      entry.cancelled = true;
      try {
        entry.abort.abort();
      } catch {
        /* ignore */
      }
      const timer = deltaTimersRef.current.get(id);
      if (timer) {
        clearTimeout(timer);
        deltaTimersRef.current.delete(id);
      }
      writeActivity(id, { ...finishActivityRun(entry.run, "cancelled"), streamText: undefined });
    }
  }, [writeActivity]);

  /** POST a streaming tool endpoint and apply its real SSE step events. */
  const streamRequest = useCallback(async (
    url: string,
    body: Record<string, unknown>,
    runId: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; result?: Record<string, unknown>; error?: string; blocked?: boolean; category?: string }> => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    });
    if (!res.ok || !isEventStreamResponse(res)) {
      const j = await res.json().catch(() => ({}));
      const err = typeof j?.error === "string" ? j.error : `Request failed (${res.status}).`;
      const entry = activityRunsRef.current.get(runId);
      if (entry && entry.run.steps.length === 0) {
        pushActivityEvent(runId, { type: "step", id: "request", status: "error", label: entry.run.runningTitle, error: err });
      }
      return { ok: false, error: err };
    }
    let result: Record<string, unknown> | undefined;
    let error: string | undefined;
    let blocked: boolean | undefined;
    let category: string | undefined;
    await readActivityStream(res, (ev) => {
      if (ev.type === "result") {
        result = (ev.data && typeof ev.data === "object" ? ev.data : {}) as Record<string, unknown>;
        pushActivityEvent(runId, ev);
      } else if (ev.type === "error") {
        error = ev.error;
        blocked = ev.blocked;
        category = ev.category;
        pushActivityEvent(runId, ev);
      } else {
        pushActivityEvent(runId, ev);
      }
    });
    if (activityRunsRef.current.get(runId)?.cancelled) {
      return { ok: false, error: "Cancelled." };
    }
    if (result && result.ok !== false) return { ok: true, result };
    const err = error || (result && typeof result.error === "string" ? result.error : "Request failed.");
    return { ok: false, error: err, blocked, category };
  }, [pushActivityEvent]);

  // Save a long result server-side and show it straight in the chat panel.
  // The voice agent only ever receives the compact {status, summary, message, resultId}.
  const presentResult = useCallback(async (input: {
    kind: string;
    title: string;
    summary: string;
    content: string;
    sources?: ResultSource[];
    resultId?: string;
  }): Promise<{ resultId: string; title: string; summary: string } | null> => {
    try {
      let resultId = input.resultId || "";
      if (!resultId) {
        const res = await fetch("/api/results", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: input.kind,
            title: input.title,
            summary: input.summary,
            content: input.content,
            sources: input.sources || [],
          }),
        });
        const j = await res.json().catch(() => ({}));
        if (!j?.ok || typeof j.resultId !== "string") return null;
        resultId = j.resultId;
      }
      latestResultIdRef.current = resultId;
      appendThreadMessage("basanti", "", {
        resultId,
        resultKind: input.kind,
        resultTitle: input.title,
        resultContent: input.content,
        resultSummary: input.summary,
        resultSources: input.sources || [],
      });
      return { resultId, title: input.title, summary: input.summary };
    } catch {
      return null;
    }
  }, [appendThreadMessage]);

  // Natural, situation-aware one-line speech from the LLM (never a fixed
  // script). Returns null if the LLM is unavailable or the request is empty.
  const requestAckLine = useCallback(async (action: string, progress: boolean): Promise<string | null> => {
    const request = lastUserTextRef.current.trim();
    if (!request) return null;
    try {
      const res = await fetch("/api/ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          request,
          action,
          progress,
          recentOpenings: recentOpeningsRef.current.slice(-10),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || typeof data.line !== "string" || !data.line.trim()) return null;
      return data.line.trim();
    } catch {
      return null;
    }
  }, []);

  // Create a PDF from the saved answer. The server streams the real PDF job
  // steps (Creating PDF → done/error); the Download PDF button appears on the
  // card when ready. No new search or LLM call.
  const makePdfForResult = useCallback(async (
    resultId: string,
    opts: { activityId?: string } = {}
  ): Promise<{ ok: boolean; resultId?: string; downloadUrl?: string; error?: string }> => {
    const rid = resultId || latestResultIdRef.current;
    if (!rid) return { ok: false, error: "No saved answer to convert." };
    let actId = opts.activityId;
    if (!actId) {
      actId = beginActivity("pdf", {
        running: "Creating PDF",
        done: "Created PDF",
        error: "PDF failed",
        cancel: "PDF cancelled",
      }).id;
    }
    const runId = actId;
    const signal = activityRunsRef.current.get(runId)?.abort.signal;
    setPdfBusyId(rid);
    const applyReady = (downloadUrl: string) => {
      setTurns((cur) => {
        const next = cur.map((t) => (t.resultId === rid ? { ...t, pdfUrl: downloadUrl } : t));
        turnsRef.current = next;
        return next;
      });
      const tid = activeThreadIdRef.current;
      if (tid) {
        commitThreads(threadsRef.current.map((th) =>
          th.id === tid
            ? { ...th, messages: th.messages.map((m) => (m.resultId === rid ? { ...m, pdfUrl: downloadUrl } : m)) }
            : th
        ));
      }
    };
    try {
      const res = await fetch(`/api/results/${encodeURIComponent(rid)}/pdf`, {
        method: "POST",
        headers: { Accept: "text/event-stream" },
        signal,
      });
      if (res.ok && isEventStreamResponse(res)) {
        let finalData: Record<string, unknown> | undefined;
        await readActivityStream(res, (ev) => {
          if (ev.type === "result") {
            finalData = (ev.data && typeof ev.data === "object" ? ev.data : {}) as Record<string, unknown>;
            pushActivityEvent(runId, ev);
          } else {
            pushActivityEvent(runId, ev);
          }
        });
        if (activityRunsRef.current.get(runId)?.cancelled) {
          return { ok: false, error: "Cancelled." };
        }
        if (finalData && typeof finalData.downloadUrl === "string") {
          applyReady(finalData.downloadUrl);
          endActivity(runId, "done");
          return { ok: true, resultId: rid, downloadUrl: finalData.downloadUrl };
        }
        const err = typeof finalData?.error === "string" ? finalData.error : "PDF generation failed.";
        endActivity(runId, "error", { error: err });
        return { ok: false, error: err };
      }
      // Non-stream fallback (JSON + status polling).
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j?.ok) {
        const err = typeof j?.error === "string" ? j.error : "PDF generation failed.";
        endActivity(runId, "error", { error: err });
        return { ok: false, error: err };
      }
      if (j.status === "ready" && typeof j.downloadUrl === "string") {
        applyReady(String(j.downloadUrl));
        endActivity(runId, "done");
        return { ok: true, resultId: rid, downloadUrl: String(j.downloadUrl) };
      }
      const deadline = Date.now() + 35000;
      while (Date.now() < deadline) {
        if (activityRunsRef.current.get(runId)?.cancelled) {
          return { ok: false, error: "Cancelled." };
        }
        await new Promise((r) => setTimeout(r, 600));
        const sr = await fetch(`/api/results/${encodeURIComponent(rid)}/pdf?status=1`, { cache: "no-store" });
        const sj = await sr.json().catch(() => ({}));
        if (sj?.status === "ready" && typeof sj.downloadUrl === "string") {
          applyReady(String(sj.downloadUrl));
          endActivity(runId, "done");
          return { ok: true, resultId: rid, downloadUrl: String(sj.downloadUrl) };
        }
        if (sj?.status === "error") {
          const err = typeof sj.error === "string" ? sj.error : "PDF generation failed.";
          endActivity(runId, "error", { error: err });
          return { ok: false, error: err };
        }
      }
      endActivity(runId, "error", { error: "PDF generation timed out." });
      return { ok: false, error: "PDF generation timed out." };
    } catch (e) {
      const cancelled = (e as { name?: string })?.name === "AbortError" || activityRunsRef.current.get(runId)?.cancelled;
      if (cancelled) {
        endActivity(runId, "cancelled");
        return { ok: false, error: "Cancelled." };
      }
      const err = String(e).slice(0, 160);
      endActivity(runId, "error", { error: err });
      return { ok: false, error: err };
    } finally {
      setPdfBusyId(null);
    }
  }, [beginActivity, endActivity, pushActivityEvent, commitThreads]);

  // ---- Weather ----
  const CITY_KEY = "basanti:city";

  const loadWeather = useCallback(async (c?: string) => {
    setWeatherLoading(true);
    setWeatherErr(null);
    // Persist the chosen city so it survives refreshes; cleared only when the
    // user explicitly picks a different one.
    const cityArg = c ?? (() => {
      try {
        const saved = localStorage.getItem(CITY_KEY);
        return saved && saved.trim() ? saved.trim() : undefined;
      } catch {
        return undefined;
      }
    })();
    const res = await fetchWeather(cityArg);
    if (res) {
      setWeather(res);
      setCity(res.city);
      setCityInput("");
      try {
        if (res.city) localStorage.setItem(CITY_KEY, res.city);
      } catch {
        /* ignore */
      }
    } else {
      setWeatherErr("Couldn't load weather.");
    }
    setWeatherLoading(false);
  }, []);

  useEffect(() => afterMainScreen(() => void loadWeather()), [loadWeather]);

  // ---- Build screen context for the API ----
  const buildContext = useCallback((): ScreenContext => ({
    lang,
    city: city || null,
    weather,
    datetime: karachiISO(),
    todos: todos.map((t) => ({
      id: t.id, text: t.text, title: t.title, details: t.details,
      done: t.done, status: t.status, time: t.time ?? null,
      scheduledAt: t.scheduledAt ?? null, result: t.result ?? null,
    })),
  }), [lang, city, weather, todos]);

  // Conversation context sent to the relay for reconnect after a drop.
  const buildAgentContext = useCallback((): AgentContextItem[] => {
    return turnsRef.current
      .filter((t) => !t.streaming && t.text.trim() && !t.text.trim().startsWith("[SILENCE_CHECK]"))
      .slice(-20)
      .map((t) => ({ role: t.who === "you" ? "user" : "assistant", content: t.text }));
  }, []);

  // Ask the user to approve a prepared write action before it runs.
  const askConfirm = useCallback((info: ConfirmInfo, callId?: string): Promise<boolean> => {
    confirmCardsRef.current = [...confirmCardsRef.current, info];
    setConfirmCards(confirmCardsRef.current);
    if (callId) {
      const arr = callConfirmsRef.current.get(callId) ?? [];
      arr.push(info.actionId);
      callConfirmsRef.current.set(callId, arr);
    }
    return new Promise<boolean>((resolve) => {
      confirmResolversRef.current.set(info.actionId, (approved) => {
        confirmResolversRef.current.delete(info.actionId);
        confirmCardsRef.current = confirmCardsRef.current.filter((c) => c.actionId !== info.actionId);
        setConfirmCards(confirmCardsRef.current);
        resolve(approved);
      });
    });
  }, []);

  const resolveConfirm = useCallback((actionId: string, approved: boolean) => {
    confirmResolversRef.current.get(actionId)?.(approved);
  }, []);

  // Executes a Google tool call; write ops pass through the Approve/Cancel
  // gate (card click or spoken yes/no) and only hit the server for real after
  // the user approves. Real server steps are streamed into the chat activity.
  const runGoogleTool = useCallback(async (op: string, args: Record<string, unknown>, callId?: string): Promise<Record<string, unknown>> => {
    const kind: ActivityKind = op.includes("email") ? "gmail" : op.includes("event") ? "calendar" : "drive";
    const titles =
      op === "list_emails"
        ? { running: "Checking Gmail", done: "Checked Gmail", error: "Gmail check failed", cancel: "Gmail check cancelled" }
        : op === "read_email"
          ? { running: "Reading email", done: "Read email", error: "Could not read email", cancel: "Email read cancelled" }
          : op === "send_email"
            ? { running: "Preparing email", done: "Prepared email", error: "Email failed", cancel: "Email cancelled" }
            : op === "list_events"
              ? { running: "Checking Google Calendar", done: "Checked Google Calendar", error: "Calendar check failed", cancel: "Calendar check cancelled" }
              : op.includes("event")
                ? { running: "Preparing calendar change", done: "Prepared calendar change", error: "Calendar change failed", cancel: "Calendar change cancelled" }
                : { running: "Looking in Google Drive", done: "Checked Google Drive", error: "Drive check failed", cancel: "Drive check cancelled" };
    const act = beginActivity(kind, titles);
    const r = await streamRequest("/api/google/tools", { op, args }, act.id, act.signal);
    if (!r.ok || !r.result) {
      return { ok: false, error: r.error || "Google request failed." };
    }
    const prepared = r.result;
    const meta =
      op === "list_events" && Array.isArray(prepared.events)
        ? `${prepared.events.length} event${prepared.events.length === 1 ? "" : "s"}`
        : op === "list_emails" && Array.isArray(prepared.messages)
          ? `${prepared.messages.length} email${prepared.messages.length === 1 ? "" : "s"}`
          : op === "list_files" && Array.isArray(prepared.files)
            ? `${prepared.files.length} file${prepared.files.length === 1 ? "" : "s"}`
            : op === "drive_folder"
              ? `${prepared.totalFiles ?? 0} files, ${prepared.videoCount ?? 0} videos`
              : op === "read_email"
                ? "1 email"
                : undefined;

    if (prepared.needsConfirmation && prepared.actionId) {
      endActivity(act.id, "done", { meta: "waiting for approval" });
      const approved = await askConfirm({
        actionId: String(prepared.actionId),
        op,
        title: typeof prepared.summary === "string" ? prepared.summary : op,
        detail:
          op === "send_email"
            ? "This email will be sent from your Gmail account."
            : op === "delete_event"
              ? "This calendar event will be deleted."
              : "This will change your Google Calendar.",
      }, callId);
      if (!approved) {
        await fetch("/api/google/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ actionId: prepared.actionId, cancel: true }),
        }).catch(() => {});
        return { ok: false, cancelled: true, message: "The user cancelled this action." };
      }
      const applyTitles =
        op === "send_email"
          ? { running: "Sending email", done: "Sent email", error: "Sending failed", cancel: "Sending cancelled" }
          : { running: "Updating calendar", done: "Updated calendar", error: "Update failed", cancel: "Update cancelled" };
      const act2 = beginActivity(kind, applyTitles);
      try {
        const done = await fetch("/api/google/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify({ actionId: prepared.actionId, stream: true }),
          signal: act2.signal,
        });
        let result: Record<string, unknown> = { ok: false, error: "Confirmation request failed." };
        if (done.ok && isEventStreamResponse(done)) {
          await readActivityStream(done, (ev) => {
            if (ev.type === "result") {
              result = (ev.data && typeof ev.data === "object" ? ev.data : result) as Record<string, unknown>;
              pushActivityEvent(act2.id, ev);
            } else {
              pushActivityEvent(act2.id, ev);
            }
          });
        } else {
          result = await done.json().catch(() => result);
        }
        if (activityRunsRef.current.get(act2.id)?.cancelled) {
          return { ok: false, cancelled: true, message: "Cancelled." };
        }
        if (result && result.ok !== false) {
          endActivity(act2.id, "done");
        } else {
          endActivity(act2.id, "error", { error: typeof result?.error === "string" ? result.error : "The change failed." });
        }
        return result;
      } catch (e) {
        const cancelled = (e as { name?: string })?.name === "AbortError" || activityRunsRef.current.get(act2.id)?.cancelled;
        if (cancelled) {
          endActivity(act2.id, "cancelled");
          return { ok: false, cancelled: true, message: "Cancelled." };
        }
        const err = String(e).slice(0, 160);
        endActivity(act2.id, "error", { error: err });
        return { ok: false, error: err };
      }
    }
    endActivity(act.id, "done", { meta });
    return prepared;
  }, [askConfirm, beginActivity, endActivity, pushActivityEvent, streamRequest]);

  // ---- Tool execution (client-side; todos/weather live here) ----
  const executeTool = useCallback(async (call: ToolCall): Promise<Record<string, unknown>> => {
    const a = call.args || {};
    switch (call.name) {
      case "add_task": {
        // Support both new (title/details/scheduledAt) and legacy (text/time) args.
        const title = String(a.title ?? a.text ?? "").trim();
        const details = a.details ? String(a.details).trim() : "";
        const scheduledAt = a.scheduledAt ? String(a.scheduledAt).trim() : null;
        const time = a.time ? String(a.time).trim() : null;
        if (!title) return { ok: false, error: "No task title." };
        commitTodos([newScheduledTodo({ title, details, scheduledAt, time }), ...todosRef.current]);
        return { ok: true, title, details, scheduledAt, time };
      }
      case "edit_task": {
        const find = String(a.find ?? "").toLowerCase().trim();
        if (!find) return { ok: false, error: "No task specified." };
        const newTitle = a.title !== undefined ? String(a.title).trim() : undefined;
        const newDetails = a.details !== undefined ? String(a.details).trim() : undefined;
        const time = a.time !== undefined ? (a.time ? String(a.time).trim() : null) : undefined;
        const match = todosRef.current.find((t) => t.text.toLowerCase().includes(find) || (t.title ?? "").toLowerCase().includes(find));
        if (!match) return { ok: false, error: "Task not found." };
        const approved = await askConfirm({
          actionId: `task-${call.id ?? Math.random().toString(36).slice(2)}`,
          op: "edit_task",
          title: `Edit task: ${match.title || match.text}`,
          detail: newTitle ? `New title: ${newTitle}` : "This will change your to-do list.",
        }, call.id);
        if (!approved) return { ok: false, cancelled: true, message: "The user cancelled this action." };
        let edited = false;
        const next = todosRef.current.map((t) => {
          if (!edited && (t.text.toLowerCase().includes(find) || (t.title ?? "").toLowerCase().includes(find))) {
            edited = true;
            return {
              ...t,
              text: newTitle || t.text,
              title: newTitle || t.title,
              details: newDetails !== undefined ? newDetails : t.details,
              time: time !== undefined ? time : t.time,
            };
          }
          return t;
        });
        if (edited) commitTodos(next);
        return edited ? { ok: true } : { ok: false, error: "Task not found." };
      }
      case "complete_task": {
        const find = String(a.find ?? "").toLowerCase().trim();
        let completed = false;
        const next = todosRef.current.map((t) => {
          if (!completed && !t.done && (t.text.toLowerCase().includes(find) || (t.title ?? "").toLowerCase().includes(find))) {
            completed = true;
            return { ...t, done: true, status: "done" as TaskStatus };
          }
          return t;
        });
        if (completed) commitTodos(next);
        return completed ? { ok: true } : { ok: false, error: "Task not found." };
      }
      case "delete_task": {
        const find = String(a.find ?? "").toLowerCase().trim();
        if (!find) return { ok: false, error: "No task specified." };
        const match = todosRef.current.find((t) => t.text.toLowerCase().includes(find) || (t.title ?? "").toLowerCase().includes(find));
        if (!match) return { ok: false, error: "Task not found." };
        const approved = await askConfirm({
          actionId: `task-${call.id ?? Math.random().toString(36).slice(2)}`,
          op: "delete_task",
          title: `Delete task: ${match.title || match.text}`,
          detail: "This task will be removed from your to-do list.",
        }, call.id);
        if (!approved) return { ok: false, cancelled: true, message: "The user cancelled this action." };
        let deleted = false;
        const next = todosRef.current.filter((t) => {
          if (!deleted && (t.text.toLowerCase().includes(find) || (t.title ?? "").toLowerCase().includes(find))) {
            deleted = true;
            return false;
          }
          return true;
        });
        if (deleted) commitTodos(next);
        return deleted ? { ok: true } : { ok: false, error: "Task not found." };
      }
      case "count_tasks": {
        const total = todosRef.current.length;
        const done = todosRef.current.filter((t) => t.done || t.status === "done").length;
        const pending = todosRef.current.filter((t) => !t.done && t.status !== "done" && t.status !== "failed").length;
        return { ok: true, total, done, pending };
      }
      case "list_tasks": {
        const list = todosRef.current.slice(0, 30);
        if (list.length === 0) return { ok: true, count: 0, tasks: [] };
        const lines = ["# Your Tasks", ""];
        list.forEach((t, i) => {
          const status = t.done || t.status === "done" ? "Done" : t.status ?? "pending";
          const when = t.scheduledAt ? ` · Scheduled: ${t.scheduledAt}` : t.time ? ` · Time: ${t.time}` : "";
          lines.push(`## ${i + 1}. ${t.title || t.text}`);
          lines.push(`**Status:** ${status}${when}`);
          if (t.details) lines.push(t.details);
          if (t.result) lines.push(`**Result:** ${String(t.result).slice(0, 300)}`);
          lines.push("");
        });
        const summary = `You have ${list.length} task${list.length === 1 ? "" : "s"}.`;
        const p = await presentResult({ kind: "tasks", title: "Your Tasks", summary, content: lines.join("\n").trim() });
        if (!p) return { ok: true, count: list.length, tasks: list.map((t) => ({ title: t.title || t.text, done: t.done || t.status === "done", status: t.status ?? "pending", scheduledAt: t.scheduledAt ?? null, time: t.time ?? null })) };
        return compactResult(summary, p.resultId, { count: list.length });
      }
      case "change_city": {
        const c = String(a.city ?? "").trim();
        if (!c) return { ok: false, error: "No city." };
        // Fetch weather synchronously so the function response includes the
        // actual data, letting the model answer weather questions immediately.
        const w = await fetchWeather(c);
        if (!w) return { ok: false, error: `Could not find weather for ${c}.` };
        cityRef.current = w.city;
        setWeather(w);
        setCity(w.city);
        setCityInput("");
        setWeatherLoading(false);
        setWeatherErr(null);
        try { localStorage.setItem("basanti:city", w.city); } catch { /* ignore */ }
        return {
          ok: true,
          city: w.city,
          tempC: w.tempC,
          windKmh: w.windKmh,
          code: w.code,
          isDay: w.isDay,
        };
      }
      case "refresh_weather": {
        const c = cityRef.current || undefined;
        const w = await fetchWeather(c);
        if (!w) return { ok: false, error: "Could not refresh weather." };
        cityRef.current = w.city;
        setWeather(w);
        setCity(w.city);
        setWeatherLoading(false);
        setWeatherErr(null);
        return {
          ok: true,
          city: w.city,
          tempC: w.tempC,
          windKmh: w.windKmh,
          code: w.code,
          isDay: w.isDay,
        };
      }
      case "google_list_events": {
        const data = await runGoogleTool("list_events", a, call.id);
        if (!data.ok) return data;
        const events = Array.isArray(data.events) ? (data.events as Record<string, unknown>[]) : [];
        if (events.length === 0) return { ok: true, events: [], summary: "No upcoming events." };
        const lines = ["# Upcoming Calendar Events", ""];
        for (const e of events) {
          lines.push(`## ${String(e.title ?? "(untitled)")}`);
          lines.push(`**When:** ${String(e.start ?? "—")}${e.end ? ` – ${String(e.end)}` : ""}`);
          if (e.location) lines.push(`**Location:** ${String(e.location)}`);
          if (e.link) lines.push(`[Open in Calendar](${String(e.link)})`);
          lines.push("");
        }
        const summary = `You have ${events.length} upcoming event${events.length === 1 ? "" : "s"}.`;
        const p = await presentResult({ kind: "calendar", title: "Upcoming Calendar Events", summary, content: lines.join("\n").trim() });
        if (!p) return data;
        return compactResult(summary, p.resultId, { count: events.length });
      }
      case "google_create_event":
        return runGoogleTool("create_event", a, call.id);
      case "google_edit_event":
        return runGoogleTool("edit_event", a, call.id);
      case "google_delete_event":
        return runGoogleTool("delete_event", a, call.id);
      case "google_list_emails": {
        const data = await runGoogleTool("list_emails", a, call.id);
        if (!data.ok) return data;
        const messages = Array.isArray(data.messages) ? (data.messages as Record<string, unknown>[]) : [];
        if (messages.length === 0) return { ok: true, messages: [], summary: "No recent emails." };
        const lines = ["# Recent Emails", ""];
        messages.forEach((m, i) => {
          lines.push(`## ${i + 1}. ${String(m.subject ?? "(no subject)")}`);
          lines.push(`**From:** ${String(m.from ?? "")}`);
          if (m.date) lines.push(`**Date:** ${String(m.date)}`);
          if (m.snippet) lines.push(String(m.snippet));
          lines.push("");
        });
        const summary = `You have ${messages.length} recent email${messages.length === 1 ? "" : "s"}.`;
        const p = await presentResult({ kind: "email", title: "Recent Emails", summary, content: lines.join("\n").trim() });
        if (!p) return data;
        return compactResult(summary, p.resultId, { count: messages.length });
      }
      case "google_read_email": {
        const data = await runGoogleTool("read_email", a, call.id);
        if (!data.ok) return data;
        const h = (data.headers || {}) as Record<string, unknown>;
        const subject = String(h.subject ?? "Email");
        const lines = [`# ${subject}`];
        if (h.from) lines.push(`**From:** ${String(h.from)}`);
        if (h.date) lines.push(`**Date:** ${String(h.date)}`);
        lines.push("", String(data.body ?? ""));
        const summary = `Read the email "${subject.slice(0, 80)}"${h.from ? ` from ${String(h.from).slice(0, 60)}` : ""}.`;
        const p = await presentResult({ kind: "email", title: `Email: ${subject}`, summary, content: lines.join("\n").trim() });
        if (!p) return data;
        return compactResult(summary, p.resultId);
      }
      case "google_send_email":
        return runGoogleTool("send_email", a, call.id);
      case "google_list_files": {
        const data = await runGoogleTool("list_files", a, call.id);
        if (!data.ok) return data;
        const files = Array.isArray(data.files) ? (data.files as Record<string, unknown>[]) : [];
        if (files.length === 0) return { ok: true, files: [], summary: "No Drive files found." };
        const lines = ["# Drive Files", ""];
        for (const f of files) {
          lines.push(`## ${String(f.name ?? "(unnamed)")}`);
          lines.push(`**Type:** ${f.isFolder ? "Folder" : String(f.mimeType ?? "File")}`);
          if (f.modifiedTime) lines.push(`**Modified:** ${String(f.modifiedTime)}`);
          if (f.link) lines.push(`[Open in Drive](${String(f.link)})`);
          lines.push("");
        }
        const summary = `Found ${files.length} Drive file${files.length === 1 ? "" : "s"}.`;
        const p = await presentResult({ kind: "drive", title: "Drive Files", summary, content: lines.join("\n").trim() });
        if (!p) return data;
        return compactResult(summary, p.resultId, { count: files.length });
      }
      case "google_drive_folder": {
        const data = await runGoogleTool("drive_folder", a, call.id);
        if (!data.ok) return data;
        const folder = (data.folder || {}) as Record<string, unknown>;
        const folderName = String(folder.name ?? a.folder ?? "Folder");
        const videos = Array.isArray(data.videos) ? (data.videos as Record<string, unknown>[]) : [];
        const folders = Array.isArray(data.folders) ? (data.folders as Record<string, unknown>[]) : [];
        const lines = [
          `# Drive Folder: ${folderName}`,
          "",
          `**Total items:** ${data.totalFiles ?? 0}`,
          `**Files:** ${data.fileCount ?? 0}`,
          `**Videos:** ${data.videoCount ?? 0}`,
          `**Subfolders:** ${data.subfolderCount ?? 0}`,
          "",
        ];
        if (folder.link) lines.push(`[Open folder in Drive](${String(folder.link)})`, "");
        if (videos.length) {
          lines.push("## Videos", "");
          for (const v of videos) lines.push(`- ${String(v.name ?? "video")}${v.folder ? ` (${String(v.folder)})` : ""}${v.link ? ` [link](${String(v.link)})` : ""}`);
          lines.push("");
        }
        if (folders.length) {
          lines.push("## Subfolders", "");
          for (const f of folders) lines.push(`- ${String(f.name ?? "folder")}`);
          lines.push("");
        }
        const summary = `Found ${data.videoCount ?? 0} videos and ${data.totalFiles ?? 0} files in ${folderName}.`;
        const p = await presentResult({ kind: "drive", title: `Drive Folder: ${folderName}`, summary, content: lines.join("\n").trim() });
        if (!p) return data;
        return compactResult(summary, p.resultId, { videoCount: data.videoCount ?? 0, totalFiles: data.totalFiles ?? 0 });
      }
      case "search_youtube": {
        const query = String(a.query ?? "").trim();
        const shouldOpen = a.open === true;
        try {
          let data: Record<string, unknown>;
          if (!query) {
            if (!shouldOpen) return { ok: false, error: "No search query." };
            data = { ok: true, results: [] };
          } else {
            const res = await fetch("/api/youtube", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ query }),
            });
            data = await res.json();
          }
          let opened: boolean | undefined;
          let openedUrl: string | undefined;
          const results = Array.isArray(data.results) ? (data.results as { title?: string; url?: string; channel?: string }[]) : [];
          if (shouldOpen && data.ok) {
            const firstUrl = typeof results[0]?.url === "string" ? results[0].url : "";
            const target = !query ? "https://www.youtube.com/" : firstUrl || `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
            opened = false;
            try {
              const win = window.open(target, "_blank", "noopener,noreferrer");
              opened = Boolean(win);
            } catch {
              opened = false;
            }
            if (opened) openedUrl = target;
          }
          if (!data.ok) return data;
          if (query && results.length > 0) {
            const lines = [`# YouTube: ${query}`, ""];
            results.forEach((r, i) => {
              lines.push(`## ${i + 1}. ${r.title || "Video"}`);
              if (r.channel) lines.push(`**Channel:** ${r.channel}`);
              if (r.url) lines.push(`[Watch on YouTube](${r.url})`);
              lines.push("");
            });
            const summary = `Found ${results.length} YouTube videos for ${query}.`;
            const p = await presentResult({ kind: "youtube", title: `YouTube: ${query}`, summary, content: lines.join("\n").trim(), sources: results.filter((r) => r.url).map((r) => ({ title: r.title || "Video", url: r.url as string })) });
            if (p) {
              return compactResult(summary, p.resultId, { count: results.length, ...(opened !== undefined ? { opened, openedUrl } : {}) });
            }
          }
          if (opened !== undefined) return { ok: true, results: [], opened, openedUrl };
          return data;
        } catch (e) {
          return { ok: false, error: `YouTube search failed: ${String(e).slice(0, 80)}` };
        }
      }
      case "web_search": {
        const query = String(a.query ?? "").trim();
        if (!query) return { status: "error", summary: "No search query.", message: "No search query." };
        const act = beginActivity("web_search", {
          running: "Searching the web",
          done: "Searched the web",
          error: "Web search failed",
          cancel: "Web search cancelled",
        });
        try {
          const r = await streamRequest(
            "/api/web-search",
            { query, detailed: a.detailed !== false, userRequest: lastUserTextRef.current || undefined },
            act.id,
            act.signal
          );
          if (r.blocked) {
            return {
              status: "blocked",
              blocked: true,
              category: r.category,
              summary: r.error || "Search blocked.",
              message:
                r.category === "unclear"
                  ? "The request is unclear. Tell the user it isn't a clear request and ask them to clarify. Do not search."
                  : "This is simple/general knowledge. Answer directly from your own knowledge in 1-2 short sentences without searching.",
            };
          }
          if (!r.ok || !r.result || typeof r.result.resultId !== "string") {
            const msg = r.error || "Web search failed.";
            return { status: "error", summary: msg, message: msg };
          }
          const data = r.result;
          const sources = Array.isArray(data.sources) ? (data.sources as ResultSource[]) : [];
          endActivity(act.id, "done", { meta: `${sources.length} source${sources.length === 1 ? "" : "s"}` });
          const p = await presentResult({
            kind: "web_search",
            title: String(data.title ?? query),
            summary: String(data.summary ?? ""),
            content: String(data.content ?? ""),
            sources,
            resultId: String(data.resultId),
          });
          if (!p) return { status: "error", summary: "I could not save the answer.", message: "I could not save the answer." };
          return compactResult(String(data.summary ?? ""), p.resultId, { count: data.count ?? sources.length });
        } catch (e) {
          const cancelled = (e as { name?: string })?.name === "AbortError" || activityRunsRef.current.get(act.id)?.cancelled;
          if (cancelled) {
            endActivity(act.id, "cancelled");
            return { status: "cancelled", summary: "Cancelled.", message: "Cancelled." };
          }
          const msg = `Web search failed: ${String(e).slice(0, 80)}`;
          endActivity(act.id, "error", { error: msg });
          return { status: "error", summary: msg, message: msg };
        }
      }
      case "browse_web": {
        const query = String(a.query ?? "").trim();
        const url = String(a.url ?? "").trim();
        const rawFields = Array.isArray(a.fields) ? a.fields : [];
        const fields = rawFields
          .map((f) => {
            const o = (f && typeof f === "object" ? f : {}) as Record<string, unknown>;
            const name = typeof o.name === "string" ? o.name.trim() : typeof o.label === "string" ? o.label.trim() : "";
            const value = o.value !== undefined && o.value !== null ? String(o.value) : "";
            return { name, value };
          })
          .filter((f) => f.name && f.value.length > 0);
        const submit = a.submit === true && fields.length > 0;
        if (!query && !url) return { status: "error", summary: "No URL or search query.", message: "No URL or search query." };

        const presentBrowse = async (data: Record<string, unknown>, actId: string, metaSuffix?: string) => {
          const title = String(data.title ?? "Web page").trim() || "Web page";
          const pageUrl = String(data.url ?? url ?? "").trim();
          const rawText = String(data.text ?? "").trim();
          let host = "";
          try {
            host = new URL(pageUrl).hostname.replace(/^www\./, "");
          } catch {
            host = "";
          }
          const paragraphs = rawText
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean)
            .join("\n\n")
            .slice(0, 5000);
          const lines = [`# ${title}`];
          if (pageUrl) lines.push(`[${pageUrl}](${pageUrl})`);
          lines.push("", paragraphs || "The page had no readable text.");
          const filled = Array.isArray(data.filled) ? (data.filled as Array<Record<string, unknown>>) : [];
          if (filled.length) {
            lines.push("", "## Filled fields");
            for (const f of filled) lines.push(`- ${String(f.field ?? "field")}: ${String(f.value ?? "")}`);
          }
          const summary = `Read "${title.slice(0, 80)}"${host ? ` on ${host}` : ""}.`;
          endActivity(actId, "done", { meta: metaSuffix || host || "1 page" });
          const p = await presentResult({
            kind: "browser",
            title: `Browsed: ${title}`,
            summary,
            content: lines.join("\n").trim(),
            sources: pageUrl ? [{ title, url: pageUrl }] : [],
          });
          if (!p) return { status: "error", summary: "I could not save the page.", message: "I could not save the page." };
          return compactResult(summary, p.resultId, { title, url: pageUrl });
        };

        const act = beginActivity("browser", {
          running: "Browsing the web",
          done: "Browsed the web",
          error: "Browsing failed",
          cancel: "Browsing cancelled",
        });
        try {
          const r = await streamRequest("/api/browser", { query, url, fields, submit }, act.id, act.signal);
          if (!r.ok || !r.result) {
            const msg = r.error || "Browsing failed.";
            return { status: "error", summary: msg, message: msg };
          }
          const data = r.result as Record<string, unknown>;
          if (data.needsConfirmation && data.actionId) {
            const actionId = String(data.actionId);
            const summaryText = String(data.summary ?? "Submit form");
            endActivity(act.id, "done", { meta: "waiting for approval" });
            const approved = await askConfirm(
              {
                actionId,
                op: "submit_form",
                title: summaryText,
                detail: "The form is filled in the browser. Approve to click Submit.",
              },
              call.id
            );
            if (!approved) {
              await fetch("/api/browser/confirm", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ actionId, cancel: true }),
              }).catch(() => {});
              return { status: "cancelled", summary: "Cancelled.", message: "The user cancelled the form submission." };
            }
            const act2 = beginActivity("browser", {
              running: "Submitting form",
              done: "Submitted form",
              error: "Submit failed",
              cancel: "Submit cancelled",
            });
            try {
              const done = await fetch("/api/browser/confirm", {
                method: "POST",
                headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
                body: JSON.stringify({ actionId, stream: true }),
                signal: act2.signal,
              });
              let result: Record<string, unknown> = { ok: false, error: "Confirmation request failed." };
              if (done.ok && isEventStreamResponse(done)) {
                await readActivityStream(done, (ev) => {
                  if (ev.type === "result") {
                    result = (ev.data && typeof ev.data === "object" ? ev.data : result) as Record<string, unknown>;
                  }
                  pushActivityEvent(act2.id, ev);
                });
              } else {
                result = await done.json().catch(() => result);
              }
              if (activityRunsRef.current.get(act2.id)?.cancelled) {
                return { status: "cancelled", summary: "Cancelled.", message: "Cancelled." };
              }
              if (result && result.ok !== false) {
                return await presentBrowse(result, act2.id, "form submitted");
              }
              const msg = typeof result?.error === "string" ? result.error : "Submitting the form failed.";
              endActivity(act2.id, "error", { error: msg });
              return { status: "error", summary: msg, message: msg };
            } catch (e) {
              const cancelled = (e as { name?: string })?.name === "AbortError" || activityRunsRef.current.get(act2.id)?.cancelled;
              if (cancelled) {
                endActivity(act2.id, "cancelled");
                return { status: "cancelled", summary: "Cancelled.", message: "Cancelled." };
              }
              const msg = `Submitting the form failed: ${String(e).slice(0, 80)}`;
              endActivity(act2.id, "error", { error: msg });
              return { status: "error", summary: msg, message: msg };
            }
          }
          return await presentBrowse(data, act.id, fields.length ? (submit ? "filled" : "form filled") : undefined);
        } catch (e) {
          const cancelled = (e as { name?: string })?.name === "AbortError" || activityRunsRef.current.get(act.id)?.cancelled;
          if (cancelled) {
            endActivity(act.id, "cancelled");
            return { status: "cancelled", summary: "Cancelled.", message: "Cancelled." };
          }
          const msg = `Browsing failed: ${String(e).slice(0, 80)}`;
          endActivity(act.id, "error", { error: msg });
          return { status: "error", summary: msg, message: msg };
        }
      }
      case "make_pdf": {
        const rid = String(a.resultId ?? "").trim() || latestResultIdRef.current;
        if (!rid) {
          return { status: "error", summary: "No saved answer to make a PDF from.", message: "No saved answer to make a PDF from." };
        }
        const act = beginActivity("pdf", {
          running: "Creating PDF",
          done: "Created PDF",
          error: "PDF failed",
          cancel: "PDF cancelled",
        });
        // Return immediately: PDF generation runs in the background and the
        // real steps + Download PDF button appear in the chat when ready.
        void makePdfForResult(rid, { activityId: act.id }).then(async (r) => {
          if (!callActiveRef.current || waitingRef.current) return;
          // Natural, LLM-written completion line (never a fixed script).
          const action = r.ok
            ? "just finished making the PDF; it is ready to download in the chat"
            : "tried to make the PDF but it failed; say clearly that it failed";
          const line = await requestAckLine(action, false);
          if (!callActiveRef.current || waitingRef.current) return;
          const fallback = r.ok ? "Your PDF is ready in the chat." : "Sorry, the PDF failed.";
          const text = line || fallback;
          if (agentRef.current?.isReady) {
            agentRef.current.sendInjectAgentMessage(text, "queue");
          } else {
            appendThreadMessage("basanti", text);
          }
          if (line) {
            const key = openingKey(line);
            if (key) recentOpeningsRef.current = [...recentOpeningsRef.current, key].slice(-10);
          }
        });
        return {
          status: "ok",
          summary: "PDF is being created.",
          message: "A Download PDF button will appear in chat when it is ready.",
          resultId: rid,
          pdfPending: true,
        };
      }
      case "get_result_part": {
        const rid = String(a.resultId ?? "").trim() || latestResultIdRef.current;
        const query = String(a.query ?? "").trim();
        if (!rid) return { status: "error", summary: "No saved result found.", message: "No saved result found." };
        if (!query) return { status: "error", summary: "No question provided.", message: "No question provided." };
        try {
          const res = await fetch("/api/results/part", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ resultId: rid, query }),
          });
          const data = await res.json().catch(() => ({}));
          if (!data?.ok) {
            const msg = typeof data?.error === "string" ? data.error : "Result not found.";
            return { status: "error", summary: msg, message: msg };
          }
          return {
            status: "ok",
            resultId: data.resultId ?? rid,
            summary: String(data.relevantPart ?? "").slice(0, 200),
            relevantPart: data.relevantPart,
            message: data.message || "Use only this relevant part to answer briefly.",
          };
        } catch (e) {
          const msg = `Could not read result: ${String(e).slice(0, 80)}`;
          return { status: "error", summary: msg, message: msg };
        }
      }
      case "show_capabilities": {
        const google = Boolean(googleStatusRef.current?.connected);
        const content = buildCapabilitiesMarkdown(google);
        const summary = google
          ? "Full list of Basanti's abilities, including Google Calendar, Gmail and Drive."
          : "Full list of Basanti's abilities. Google isn't connected yet.";
        const p = await presentResult({ kind: "capabilities", title: "What Basanti Can Do", summary, content });
        if (!p) return { status: "error", summary: "Could not show the list.", message: "Could not show the list." };
        return compactResult("Your full abilities list is in the chat.", p.resultId);
      }
      default:
        return { ok: false, error: `Unknown tool: ${call.name}` };
    }
  }, [commitTodos, runGoogleTool, askConfirm, presentResult, makePdfForResult, appendThreadMessage, requestAckLine, beginActivity, endActivity, streamRequest]);

  // ---- Scheduled task runner (Asia/Karachi) ----
  // Checks every 10s for tasks whose scheduledAt has passed. Each due task is
  // claimed via status="running" (a cross-tab lock) and executed exactly once.
  // Speech goes through the live Voice Agent when a call is on, otherwise the
  // local SpeakQueue fallback.
  const speakText = useCallback((msg: string) => {
    const agent = agentRef.current;
    if (callActiveRef.current && agent?.isReady) {
      agent.sendInjectAgentMessage(msg, "queue");
      return;
    }
    const q = speakQueueRef.current;
    if (!q) return;
    const rid = `sched-${Date.now()}`;
    q.start(rid);
    void q.fetchSentence(msg, rid, lang).then(() => q.finishStream(rid));
  }, [lang]);

  // Calls /api/task which performs the task for real (function calling + tools).
  // Retries on 429 / 503 / network errors with short backoff; throws on failure
  // so the scheduler marks the task "failed" (Retry in the UI).
  const callTaskApi = useCallback(async (task: Todo): Promise<TaskApiResult> => {
    const body = JSON.stringify({
      title: task.title || task.text,
      details: task.details || "",
      context: {
        lang,
        datetime: karachiISO(),
        city: cityRef.current || null,
        weather,
        todos: todosRef.current.map((t) => ({
          id: t.id, text: t.text, title: t.title || t.text, details: t.details || "",
          done: t.done, status: t.status, time: t.time ?? null,
          scheduledAt: t.scheduledAt ?? null, result: t.result ?? null,
          threadId: t.threadId ?? null, startedAt: t.startedAt ?? null,
        })),
      },
    });
    const MAX_ATTEMPTS = 3;
    let lastErr = "سروس سے رابطہ نہ ہو سکا۔";
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      let res: Response | null = null;
      try {
        res = await fetch("/api/task", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
      } catch (e) {
        lastErr = `نیٹ ورک کا مسئلہ: ${String(e).slice(0, 80)}`;
        res = null;
      }
      if (res) {
        if (res.ok) {
          const j = await res.json().catch(() => ({}));
          if (j && j.ok && typeof j.text === "string") {
            return {
              text: j.text,
              status: j.status === "needs_review" ? "needs_review" : "done",
              summary: typeof j.summary === "string" ? j.summary : undefined,
              todos: Array.isArray(j.todos) ? j.todos : undefined,
              weather: j.weather ?? undefined,
              city: j.city ?? undefined,
            };
          }
          throw new Error(j?.detail || j?.error || "ٹاسک ناکام رہا۔");
        }
        // Retry on 429 (quota) / 503 (overloaded) / other 5xx; bail on 4xx.
        if (res.status === 429 || res.status === 503 || res.status >= 500) {
          lastErr = res.status === 429 ? "سروس ابھی مصروف ہے (429)۔" : `سرور مصروف ہے (${res.status})۔`;
        } else {
          const j = await res.json().catch(() => ({}));
          throw new Error(j?.error || j?.detail || `خرابی (${res.status})۔`);
        }
      }
      if (attempt < MAX_ATTEMPTS - 1) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      }
    }
    throw new Error(lastErr);
  }, [weather, lang]);

  const schedulerTick = useCallback(async () => {
    if (!schedulerReadyRef.current) return;
    if (schedulerRunningRef.current) return;
    if (overdueTasks(todosRef.current).length === 0) return;
    schedulerRunningRef.current = true;
    try {
      const cb: SchedulerCallbacks = {
        onUpdate: (next) => commitTodos(next),
        getTodos: () => todosRef.current,
        speak: speakText,
        appendMessage: (who, text) => appendThreadMessage(who, text),
        setThinking: (on) => setThinking(on),
        onTaskResult: (taskId, result, status) => {
          const fresh = todosRef.current;
          const j = fresh.findIndex((t) => t.id === taskId);
          if (j >= 0) {
            const list = fresh.slice();
            list[j] = { ...fresh[j], result, status, threadId: activeThreadIdRef.current };
            commitTodos(list);
          }
          pulseAvatar(status === "failed" ? "error" : "done");
        },
        onWeather: (w, c) => {
          cityRef.current = c;
          setWeather(w);
          setCity(c);
          setWeatherLoading(false);
          setWeatherErr(null);
          try { localStorage.setItem("basanti:city", c); } catch { /* ignore */ }
        },
      };
      // Queue: run due tasks one at a time in due-time order. Tasks that fall
      // due simultaneously wait for the previous one to finish.
      for (let guard = 0; guard < 25; guard++) {
        const due = overdueTasks(todosRef.current);
        if (due.length === 0) break;
        await runScheduledTask(due[0], cb, callTaskApi);
      }
    } finally {
      schedulerRunningRef.current = false;
    }
  }, [commitTodos, speakText, appendThreadMessage, callTaskApi, pulseAvatar]);

  // Reset a failed / missed task to pending and run it immediately (Retry / Run now).
  const retryTask = useCallback((id: string) => {
    const next = todosRef.current.map((t) =>
      t.id === id
        ? { ...t, status: "pending" as TaskStatus, done: false, result: null, startedAt: null }
        : t
    );
    commitTodos(next);
    window.setTimeout(() => { void schedulerTick(); }, 60);
  }, [commitTodos, schedulerTick]);

  // Tick every 10s; also run once immediately on unlock to catch overdue tasks.
  useEffect(() => {
    if (!unlocked) return;
    const id = setInterval(() => { void schedulerTick(); }, 10000);
    const t = setTimeout(() => { void schedulerTick(); }, 1500);
    return () => { clearInterval(id); clearTimeout(t); };
  }, [unlocked, schedulerTick]);

  // ---- Silence check-in timer functions ----
  const SILENCE_DELAY_MS = 12_000;
  const MAX_SILENCE_FOLLOWUPS = 1;

  const cancelSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const resetSilenceFollowups = useCallback(() => {
    silenceFollowupsRef.current = 0;
  }, []);

  const startSilenceTimer = useCallback(() => {
    cancelSilenceTimer();
    silenceTimerRef.current = window.setTimeout(() => {
      silenceTimerRef.current = null;
      if (!callActiveRef.current) return;
      if (waitingRef.current) return;
      const agent = agentRef.current;
      if (!agent?.isReady) return;
      if (activeFunctionCountRef.current > 0) return;
      if (speakingRef.current || thinkingRef.current) return;
      if (schedulerRunningRef.current) return;
      if (silenceFollowupsRef.current >= MAX_SILENCE_FOLLOWUPS) return;
      silenceFollowupsRef.current += 1;
      const ok = agent.sendInjectUserMessage(SILENCE_CHECK_MESSAGE);
      pushLog("info", `silence check-in ${silenceFollowupsRef.current}/${MAX_SILENCE_FOLLOWUPS} (injected=${ok})`);
    }, SILENCE_DELAY_MS);
  }, [cancelSilenceTimer, pushLog]);

  // Spoken "yes"/"no" resolves the latest pending confirmation card.
  const handleSpokenConfirm = useCallback((utterance: string): boolean => {
    if (utterance.trim().startsWith("[SILENCE_CHECK]")) return false;
    const cards = confirmCardsRef.current;
    if (cards.length === 0) return false;
    const clean = utterance.trim().toLowerCase().replace(/[.!?,]+$/g, "").trim();
    const yes = /^(yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|go ahead|do it|please do|haan|han|ji|ji haan|bilkul|theek hai)\b/.test(clean);
    const no = /^(no|nope|nahi|nahin|na|cancel|stop|don't|do not|abort|mat karo)\b/.test(clean);
    if (yes) {
      resolveConfirm(cards[cards.length - 1].actionId, true);
      pushLog("info", "confirmation approved by voice");
      return true;
    }
    if (no) {
      resolveConfirm(cards[cards.length - 1].actionId, false);
      pushLog("info", "confirmation declined by voice");
      return true;
    }
    return false;
  }, [resolveConfirm, pushLog]);

  // ---- Voice Agent function calls ----
  // Quick tasks finish under 2s: say nothing first, just answer. A task still
  // running after 2s gets ONE natural LLM-written line based on the actual
  // request; if it is still running after 10s, one honest progress line.
  const speakWaitingLine = useCallback(async (callId: string, action: string, progress: boolean) => {
    const line = await requestAckLine(action, progress);
    if (!line) return;
    const st = activeCallsRef.current.get(callId);
    if (!st || st.cancelled) return;
    if (!callActiveRef.current || waitingRef.current) return;
    const agent = agentRef.current;
    if (!agent?.isReady) return;
    const key = openingKey(line);
    if (key && recentOpeningsRef.current.slice(-10).includes(key)) return;
    agent.sendInjectAgentMessage(line, "queue");
    if (key) recentOpeningsRef.current = [...recentOpeningsRef.current, key].slice(-10);
    pushLog("info", `waiting line (${progress ? "progress" : "ack"}): ${line}`);
  }, [requestAckLine, pushLog]);

  const handleFunctionCall = useCallback(async (call: AgentFunctionCall) => {
    let args: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(call.arguments || "{}");
      if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
    } catch {
      /* ignore malformed args */
    }
    const state: { cancelled: boolean; timers: number[] } = { cancelled: false, timers: [] };
    activeCallsRef.current.set(call.id, state);
    activeFunctionCountRef.current += 1;
    cancelSilenceTimer();
    setThinking(true);
    pushLog("info", `function ${call.name} started`);

    if (call.name !== "make_pdf") {
      const action = describeCall(call.name, args);
      // Under 2 seconds: no waiting line at all — the answer itself is enough.
      state.timers.push(window.setTimeout(() => {
        if (state.cancelled || waitingRef.current) return;
        if (!activeCallsRef.current.has(call.id)) return;
        void speakWaitingLine(call.id, action, false);
      }, 2000));
      // Over 10 seconds: one honest progress line, once.
      state.timers.push(window.setTimeout(() => {
        if (state.cancelled || waitingRef.current) return;
        if (!activeCallsRef.current.has(call.id)) return;
        void speakWaitingLine(call.id, action, true);
      }, 10000));
    }

    const startedAt = performance.now();
    const activityBefore = new Set(activityRunsRef.current.keys());
    let result: Record<string, unknown>;
    try {
      result = await Promise.race([
        executeTool({ name: call.name, args, id: call.id }),
        new Promise<Record<string, unknown>>((resolve) => {
          window.setTimeout(() => resolve({ ok: false, error: "Request timed out after 20 seconds.", timedOut: true }), 20000);
        }),
      ]);
    } catch (e) {
      result = { ok: false, error: String(e).slice(0, 200) };
    }
    if (result.timedOut) {
      // Stop any activity spinner that this timed-out call left running.
      const created = new Set(
        [...activityRunsRef.current.keys()].filter((id) => !activityBefore.has(id))
      );
      if (created.size) cancelActivities(created);
    }

    for (const t of state.timers) window.clearTimeout(t);
    state.timers = [];
    activeCallsRef.current.delete(call.id);
    activeFunctionCountRef.current = Math.max(0, activeFunctionCountRef.current - 1);
    setThinking(false);

    // Cancel any confirmation card this call left unanswered (e.g. timeout).
    const confirmIds = callConfirmsRef.current.get(call.id) ?? [];
    callConfirmsRef.current.delete(call.id);
    for (const id of confirmIds) {
      if (confirmResolversRef.current.has(id)) resolveConfirm(id, false);
    }

    if (state.cancelled) {
      pushLog("warn", `function ${call.name} cancelled — response not sent`);
      return;
    }
    if (result.timedOut) pushLog("error", `function ${call.name} timed out after 20s`);
    else pushLog("info", `function ${call.name} finished in ${Math.round(performance.now() - startedAt)}ms`);
    const ok = agentRef.current?.sendFunctionCallResponse(call.id, call.name, JSON.stringify(result), call.thought_signature);
    if (!ok) pushLog("error", `function ${call.name}: could not send response (agent not ready)`);
  }, [executeTool, pushLog, cancelSilenceTimer, resolveConfirm, speakWaitingLine, cancelActivities]);

  // ---- Typed text chat: text-only (/api/chat, Gemini -> Groq fallback), no TTS ----
  const sendTyped = useCallback(async (raw: string) => {
    const userText = raw.trim();
    if (!userText) return;
    setError(null);
    setText("");

    const history = turnsRef.current
      .filter((t) => !t.streaming && t.text.trim())
      .slice(-6)
      .map((t) => ({ role: t.who === "you" ? "user" : "model", text: t.text }));
    const ctx = buildContext();
    lastUserTextRef.current = userText;
    appendThreadMessage("you", userText);
    setThinking(true);

    const replyId = `typed-${++typedReplyIdRef.current}`;
    const threadId = activeThreadIdRef.current;
    // The reply bubble is added lazily when text actually arrives, so live
    // activity lines and result cards stay ABOVE the answer.
    let replyTurnAdded = false;
    const ensureReplyTurn = () => {
      if (replyTurnAdded) return;
      replyTurnAdded = true;
      setTurns((cur) => {
        const next = [...cur, { who: "basanti" as const, text: "", streaming: true, replyId }];
        turnsRef.current = next;
        return next;
      });
    };

    let fullReply = "";
    let pendingToolCalls: ToolCall[] = [];
    let servedProvider: string | undefined;
    let servedModel: string | undefined;
    const startedAt = performance.now();

    const readSSE = async (response: Response) => {
      const reader = response.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          const s = line.trim();
          if (!s.startsWith("data:")) continue;
          const payload = s.slice(5).trim();
          if (!payload) continue;
          let obj: Record<string, unknown>;
          try {
            obj = JSON.parse(payload) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (obj.t === "delta" && typeof obj.text === "string") {
            fullReply += obj.text;
            ensureReplyTurn();
            setTurns((cur) => cur.map((turn) => (turn.replyId === replyId ? { ...turn, text: fullReply } : turn)));
          } else if (obj.t === "tool_calls" && Array.isArray(obj.calls)) {
            pendingToolCalls = obj.calls as ToolCall[];
          } else if (obj.t === "done") {
            servedProvider = obj.provider === "groq" ? "groq" : obj.provider === "gemini" ? "gemini" : undefined;
            servedModel = typeof obj.model === "string" ? obj.model : undefined;
          } else if (obj.t === "error") {
            const msg = typeof obj.detail === "string" ? obj.detail : "Basanti could not reply. Please try again.";
            setError(msg);
            pushLog("error", `chat: ${msg}`);
          }
        }
      }
    };

    try {
      let res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: userText, history, context: ctx }),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        const msg = (j as { error?: string; detail?: string })?.error || (j as { detail?: string })?.detail || "Basanti could not reply. Try again.";
        setError(msg);
        pushLog("error", `chat: ${msg}`);
        setThinking(false);
        setTurns((cur) => cur.filter((x) => x.replyId !== replyId));
        return;
      }
      await readSSE(res);

      if (pendingToolCalls.length > 0) {
        const calls = pendingToolCalls;
        const toolResults = await Promise.all(
          calls.map(async (c) => ({
            name: c.name,
            id: c.id,
            response: await executeTool(c),
          }))
        );
        const ctx2 = buildContext();
        fullReply = "";
        if (replyTurnAdded) {
          setTurns((cur) => cur.map((turn) => (turn.replyId === replyId ? { ...turn, text: "" } : turn)));
        }
        res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: userText, history, context: ctx2, toolCalls: calls, toolResults }),
        });
        if (!res.ok || !res.body) {
          const j = await res.json().catch(() => ({}));
          const msg = (j as { error?: string })?.error || "Chat failed. Please try again.";
          setError(msg);
          pushLog("error", `chat: ${msg}`);
          setThinking(false);
          setTurns((cur) => cur.filter((x) => x.replyId !== replyId));
          return;
        }
        await readSSE(res);
      }

      const finalText = fullReply.trim();
      if (finalText && !replyTurnAdded) {
        replyTurnAdded = true;
        setTurns((cur) => {
          const next = [...cur, { who: "basanti" as const, text: finalText, streaming: false, replyId, provider: servedProvider, model: servedModel }];
          turnsRef.current = next;
          return next;
        });
      } else {
        setTurns((cur) => {
          const next = cur
            .map((turn) => (turn.replyId === replyId ? { ...turn, who: "basanti" as const, text: finalText, streaming: false, provider: servedProvider, model: servedModel } : turn))
            .filter((turn) => !(turn.replyId === replyId && !finalText));
          turnsRef.current = next;
          return next;
        });
      }
      if (finalText && threadId) {
        const now = Date.now();
        commitThreads(threadsRef.current.map((th) =>
          th.id === threadId
            ? { ...th, messages: [...th.messages, { who: "basanti" as const, text: finalText, at: now, provider: servedProvider, model: servedModel }], updatedAt: now }
            : th
        ));
      }
      pushLog("info", `typed reply ${Math.round(performance.now() - startedAt)}ms`);
    } catch {
      setError("Network error. Please try again.");
      pushLog("error", "chat: network error");
      setTurns((cur) => cur.filter((x) => x.replyId !== replyId));
    } finally {
      setThinking(false);
    }
  }, [buildContext, appendThreadMessage, commitThreads, executeTool, pushLog]);

  // ---- Voice call: Play / Stop ----
  const stopCall = useCallback(() => {
    callActiveRef.current = false;
    setCallActive(false);
    cancelSilenceTimer();
    resetSilenceFollowups();
    waitingRef.current = false;
    for (const st of activeCallsRef.current.values()) {
      st.cancelled = true;
      for (const t of st.timers) window.clearTimeout(t);
      st.timers = [];
    }
    activeCallsRef.current.clear();
    activeFunctionCountRef.current = 0;
    callConfirmsRef.current.clear();
    // Stop every live activity spinner (in-flight tool requests are aborted).
    cancelActivities();
    for (const card of [...confirmCardsRef.current]) resolveConfirm(card.actionId, false);
    const client = agentRef.current;
    agentRef.current = null;
    client?.stop();
    setListening(false);
    setThinking(false);
    setSpeaking(false);
    setAmplitude(0);
    setAgentStatus("stopped");
    pushLog("info", "call stopped");
  }, [cancelSilenceTimer, resetSilenceFollowups, resolveConfirm, pushLog, cancelActivities]);

  const startCall = useCallback(async () => {
    if (callActiveRef.current) return;
    setError(null);
    callActiveRef.current = true;
    setCallActive(true);
    resetSilenceFollowups();
    setAgentStatus("connecting");
    pushLog("info", "call starting");

    const client = new AgentClient({
      onStatus: (status) => {
        if (agentRef.current !== client) return;
        setAgentStatus(status);
        setListening(status === "ready");
        pushLog(status === "error" ? "error" : "info", `call status: ${status}`);
        if (status === "stopped") {
          setThinking(false);
          setSpeaking(false);
          // A failed start (mic denied / no audio support) calls stop() from
          // inside the client; reset the call button so the user can retry.
          if (callActiveRef.current) {
            callActiveRef.current = false;
            setCallActive(false);
            setListening(false);
            cancelSilenceTimer();
            if (agentRef.current === client) agentRef.current = null;
          }
        }
      },
      onConversation: (role, content) => {
        if (agentRef.current !== client) return;
        const clean = content.trim();
        if (!clean || clean.startsWith("[SILENCE_CHECK]")) return;
        if (role === "user") {
          cancelSilenceTimer();
          resetSilenceFollowups();
          // "yes"/"no" on a pending confirmation card wins over stop/wait.
          const handledConfirm = handleSpokenConfirm(clean);
          const isStop = !handledConfirm && /^(stop|stop it|stop now|stop please|please stop|cancel|cancel that|abort|ruko|ruk|bas|band karo|chhodo)\b/i.test(clean);
          // "wait" / "hold on": stop waiting lines and stay silent until the
          // user speaks again (a normal utterance clears the flag).
          const isWait = !handledConfirm && !isStop && /^(wait|wait a (sec|second|moment|minute)|hold on|one moment|one sec|one second|just a (sec|second|moment)|please wait|ruko|ruk|ek minute|ek second|thoda ruko)\b/i.test(clean);
          waitingRef.current = isWait;
          if (isWait) {
            for (const st of activeCallsRef.current.values()) {
              for (const t of st.timers) window.clearTimeout(t);
              st.timers = [];
            }
          }
          if (!isWait && !isStop) lastUserTextRef.current = clean;
          if (isStop) {
            appendThreadMessage("you", clean);
            stopCall();
            return;
          }
        } else {
          setThinking(false);
          const key = openingKey(clean);
          if (key) {
            const prev = recentOpeningsRef.current;
            recentOpeningsRef.current = [...prev, key].slice(-10);
          }
        }
        appendThreadMessage(role === "user" ? "you" : "basanti", clean);
        client.updateContext(buildAgentContext());
      },
      onUserStartedSpeaking: () => {
        if (agentRef.current !== client) return;
        cancelSilenceTimer();
        resetSilenceFollowups();
        setSpeaking(false);
        setThinking(false);
      },
      onAgentThinking: () => {
        if (agentRef.current !== client) return;
        cancelSilenceTimer();
        setThinking(true);
      },
      onPlaybackStart: () => {
        if (agentRef.current !== client) return;
        cancelSilenceTimer();
        setThinking(false);
        setSpeaking(true);
      },
      onPlaybackIdle: () => {
        if (agentRef.current !== client) return;
        setSpeaking(false);
        if (callActiveRef.current) startSilenceTimer();
      },
      onAgentAudioDone: () => {
        if (agentRef.current === client) setThinking(false);
      },
      onFunctionCall: (calls) => {
        if (agentRef.current !== client) return;
        for (const c of calls) void handleFunctionCall(c);
      },
      onFunctionCallCancelled: (ids) => {
        for (const id of ids) {
          const st = activeCallsRef.current.get(id);
          if (st) {
            st.cancelled = true;
            for (const t of st.timers) window.clearTimeout(t);
            st.timers = [];
          }
        }
        pushLog("warn", `function call cancelled: ${ids.join(", ")}`);
      },
      onError: (message) => {
        pushLog("error", message);
        // Provider/agent error text stays in the console, not on screen.
        if (!message.startsWith("Deepgram:")) setError(message);
        pulseAvatar("error");
      },
      onWarning: (message) => {
        pushLog("warn", message);
      },
      onLog: (message) => {
        pushLog("info", message);
      },
    });
    agentRef.current = client;
    await client.start({
      urdu: urduRef.current,
      context: buildAgentContext(),
      googleConnected: Boolean(googleStatusRef.current?.connected),
    });
    if (!callActiveRef.current && agentRef.current === client) {
      client.stop();
      agentRef.current = null;
    }
  }, [
    appendThreadMessage, buildAgentContext, cancelSilenceTimer, resetSilenceFollowups,
    handleFunctionCall, handleSpokenConfirm, pushLog, pulseAvatar, startSilenceTimer, stopCall,
  ]);

  const toggleUrdu = useCallback(() => {
    const next = !urduRef.current;
    urduRef.current = next;
    setUrdu(next);
    agentRef.current?.setUrdu(next);
    pushLog("info", `listen language: ${next ? "Urdu (nova-3)" : "English (flux-general-en)"}`);
  }, [pushLog]);

  // Handle a tool/shortcut prompt: prefill the input with the prompt prefix.
  useEffect(() => {
    if (pendingPrompt !== null) {
      setText(pendingPrompt);
      setPendingPrompt(null);
    }
  }, [pendingPrompt]);

  // ---- Google connection state (sidebar widget + tool gating) ----
  useEffect(() => afterMainScreen(() => {
    void fetch("/api/google/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => setGoogleStatus({ connected: Boolean(j?.connected), email: j?.email ?? null }))
      .catch(() => setGoogleStatus({ connected: false, email: null }));
    // Re-read on OAuth return (?google=connected).
  }), []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const q = new URLSearchParams(window.location.search).get("google");
    if (!q) return;
    window.history.replaceState({}, "", "/app");
    if (q === "connected") setGoogleStatus((s) => ({ connected: true, email: s?.email ?? null }));
    else if (q.startsWith("error:")) {
      const msg = `Google sign-in failed: ${decodeURIComponent(q.slice(6))}`;
      setError(msg);
      pushLog("error", msg);
    }
  }, [pushLog]);

  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const logout = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth", { method: "DELETE", cache: "no-store" });
    } catch {
      /* ignore */
    }
    router.replace("/login");
  }, [router, loggingOut]);

  // Prefetch the login page so logging out is instant.
  useEffect(() => {
    router.prefetch("/login");
  }, [router]);

  // Auto-scroll the chat to the newest message after each render.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [turns, thinking, activeThreadId, chatCollapsed, confirmCards]);

  // Local SpeakQueue is kept only for scheduled-task announcements when no
  // live Voice Agent call is active.
  useEffect(() => {
    let q: SpeakQueue;
    try {
      q = new SpeakQueue({
        onPlayStart: () => setSpeaking(true),
        onPlayEnd: () => {
          setSpeaking(false);
          setAmplitude(0);
        },
        onError: (msg) => {
          pushLog("error", `tts: ${msg}`);
          setError(msg);
          pulseAvatar("error");
        },
      });
    } catch {
      setError("Audio playback is not supported in this browser.");
      return;
    }
    speakQueueRef.current = q;
    return () => {
      q.destroy();
      if (speakQueueRef.current === q) speakQueueRef.current = null;
    };
  }, [pushLog, pulseAvatar]);

  // Lip sync: read the live audio analyser (agent player or scheduler SpeakQueue).
  useEffect(() => {
    if (!speaking) {
      setAmplitude(0);
      return;
    }
    let rafId = 0;
    const tick = () => {
      const analyser = agentRef.current?.audioAnalyser ?? speakQueueRef.current?.audioAnalyser ?? null;
      if (!analyser) {
        rafId = requestAnimationFrame(tick);
        return;
      }
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let sumSq = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sumSq += v * v;
      }
      const next = Math.min(1, Math.sqrt(sumSq / data.length) * 2.8);
      const now = performance.now();
      if (now - lastAmpAtRef.current >= 50) {
        lastAmpAtRef.current = now;
        if (Math.abs(next - lastAmpRef.current) >= 0.02 || next === 0) {
          lastAmpRef.current = next;
          setAmplitude(next);
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      setAmplitude(0);
    };
  }, [speaking]);

  // Stop the call and clear timers when leaving the dashboard.
  useEffect(() => {
    return () => {
      callActiveRef.current = false;
      if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
      if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
      for (const st of activeCallsRef.current.values()) {
        for (const t of st.timers) window.clearTimeout(t);
      }
      activeCallsRef.current.clear();
      const client = agentRef.current;
      agentRef.current = null;
      client?.stop();
    };
  }, []);

  // Text direction follows the typed script: Urdu/Arabic -> RTL, English -> LTR.
  const inputDir = /[\u0590-\u08FF]/.test(text) ? "rtl" : "ltr";

  const statusLabel =
    agentStatus === "connecting"
      ? "Connecting…"
      : agentStatus === "reconnecting"
        ? "Reconnecting…"
        : speaking
          ? "Speaking…"
          : thinking
            ? "Thinking…"
            : listening
              ? "Listening…"
              : agentStatus === "error"
                ? "Connection error"
                : "Tap Play to start";

  return (
    <main className="app-shell">
      {/* Top bar */}
      <header className="app-header">
        <div className="flex items-center gap-2 shrink-0">
          <span className="login-brand-dot" aria-hidden="true" />
          <span className="text-xl font-bold neon-text">Basanti</span>
          <span className="app-badge">
            <span className="app-badge-dot" />
            AI Assistant
          </span>
        </div>
        {/* Weather centered in the header */}
        <div className="header-weather">
          <WeatherCard
            weather={weather}
            loading={weatherLoading}
            err={weatherErr}
            cityInput={cityInput}
            setCityInput={setCityInput}
            onCity={(c) => void loadWeather(c)}
          />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {/* Mobile toggle buttons */}
          <button
            className="mobile-only px-3 py-1.5 rounded-full bg-[var(--neon-purple)]/40 text-xs"
            onClick={() => { setShowTodo(true); setShowThreads(false); }}
          >
            ✦ Chats
          </button>
          <button
            className="mobile-only px-3 py-1.5 rounded-full bg-[var(--neon-cyan)]/30 text-xs"
            onClick={() => { setShowThreads(true); setShowTodo(false); }}
          >
            ☰ Tasks
          </button>
          <LazyEffectsToggle />
          <button
            onClick={logout}
            disabled={loggingOut}
            className="cursor-pointer px-3 py-1.5 rounded-full border border-[var(--neon-cyan)]/50 text-[var(--neon-cyan)] text-xs font-medium hover:bg-[var(--neon-cyan)]/15 transition-colors disabled:opacity-60"
            aria-label="Log out"
            title="Log out"
          >
            {loggingOut ? "Logging out…" : "Logout"}
          </button>
        </div>
      </header>

      <div className={`app-grid ${chatCollapsed ? "app-grid--chat-collapsed" : ""}`}>
        {/* ===== LEFT COLUMN: to-do + tools — one vertical scroll ===== */}
        <aside className={`col-left flex flex-col gap-3 min-h-0 ${showThreads ? "" : "mobile-hidden"}`}>
          <TodoCard
            todos={todos}
            onAdd={(t) => addTodo(t)}
            onToggle={toggleTodo}
            onRemove={removeTodo}
            onRetry={retryTask}
            onRunNow={retryTask}
          />

          {/* AI Tools + Shortcuts (lazy-loaded side widget) */}
          <ToolsPanel
            onPick={setPendingPrompt}
            lang={lang}
            googleStatus={googleStatus}
            onGoogleChanged={(connected) => setGoogleStatus((s) => ({ connected, email: connected ? s?.email ?? null : null }))}
          />
        </aside>

        {/* ===== CENTER COLUMN: hero Basanti + status / Play-Stop / waveform dock ===== */}
        <section
          className="col-center flex flex-col gap-3 min-h-0"
          data-speaking={speaking ? "1" : "0"}
          data-listening={listening ? "1" : "0"}
          style={{ ["--amp" as string]: speaking ? Math.max(0, Math.min(1, amplitude)) : 0 } as CSSProperties}
        >
          <div className="avatar-stage-wrap flex-1 min-h-0">
            <LazyTechOverlay className="tech-overlay tech-overlay--avatar tech-overlay--dash" />
            <BasantiAvatar state={avatarState} size={260} amplitude={amplitude} priority />
          </div>

          <div className="hero-dock glass glass-glow shrink-0">
            <div className={`avatar-status avatar-status--${avatarState}`}>{statusLabel}</div>
            <div className="hero-dock-controls">
              {/* Play / Stop — one button for the whole call */}
              <button
                type="button"
                onClick={() => { if (callActive) stopCall(); else void startCall(); }}
                className={`mic-btn shrink-0 w-12 h-12 rounded-full flex items-center justify-center text-lg transition-transform active:scale-95 ${
                  callActive ? "mic-btn--live" : ""
                }`}
                aria-label={callActive ? "Stop call" : "Start call"}
                title={callActive ? "Stop" : "Play"}
              >
                {callActive ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
                ) : (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.52.85l10.5-6.5a1 1 0 0 0 0-1.7L9.52 4.65A1 1 0 0 0 8 5.5z" /></svg>
                )}
              </button>

              {/* Listen language toggle */}
              <button
                type="button"
                onClick={toggleUrdu}
                className="px-2.5 py-1 rounded-full border border-[var(--neon-cyan)]/50 text-[var(--neon-cyan)] text-[11px] font-medium hover:bg-[var(--neon-cyan)]/15 transition-colors"
                aria-pressed={urdu}
                title="Listen language (English flux-general-en / Urdu nova-3)"
              >
                {urdu ? "اردو" : "EN"}
              </button>

              {/* Waveform */}
              <div className={`composer-wave flex items-end gap-1 h-8 ${listening || speaking ? "wf-active" : ""}`}>
                {Array.from({ length: 16 }).map((_, i) => (
                  <span
                    key={i}
                    className="wf-bar"
                    style={{
                      height: "100%",
                      transform: "scaleY(0.3)",
                      animationDelay: `${(i % 8) * 0.06}s`,
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ===== RIGHT COLUMN: clock + chat (messages scroll, input at bottom) ===== */}
        <aside className={`col-right flex flex-col gap-3 min-h-0 ${chatCollapsed ? "col-right--collapsed" : ""} ${showTodo ? "" : "mobile-hidden"}`}>
          {chatCollapsed ? (
            /* Collapsed: show the full past-chat list so old chats stay reachable */
            <div className="chats-card chats-card--collapsed glass glass-glow flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="chat-card-head">
                <span className="text-xs uppercase tracking-widest text-[var(--neon-cyan)]">Chats</span>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => { createThread(); setChatCollapsed(false); }}
                    className="px-2.5 py-1 rounded-full bg-gradient-to-r from-[var(--neon-purple)] to-[var(--neon-blue)] text-white text-[11px] font-medium"
                  >
                    + New Chat
                  </button>
                  <button
                    type="button"
                    className="chat-collapse-btn"
                    onClick={() => setChatCollapsed(false)}
                    aria-label="Expand chat"
                    title="Expand chat"
                  >
                    <span aria-hidden="true">«</span>
                  </button>
                </div>
              </div>
              <div className="chat-scroll flex-1 min-h-0 overflow-y-auto p-2.5">
                <ChatHistory
                  threads={threads}
                  activeThreadId={activeThreadId}
                  onSelect={(id) => { switchThread(id); setChatCollapsed(false); }}
                  onRename={renameThread}
                  onDelete={deleteThread}
                />
              </div>
            </div>
          ) : (
            <>
          <ClockCard />

          <div className="chat-card glass glass-glow flex-1 min-h-0 flex flex-col">
            <div className="chat-card-head">
              <span className="text-xs uppercase tracking-widest text-[var(--neon-cyan)]">Chat</span>
              <button
                type="button"
                className="chat-collapse-btn"
                onClick={() => setChatCollapsed(true)}
                aria-label="Collapse chat"
                title="Collapse chat"
              >
                <span aria-hidden="true">»</span>
              </button>
            </div>
            <div
              ref={scrollRef}
              className="chat-scroll chat-messages p-3 flex-1 min-h-0 overflow-y-auto flex flex-col gap-2"
            >
              {turns.length === 0 && !thinking && (
                <div className="m-auto flex flex-col items-center gap-2 text-center" dir="ltr">
                  <p className="text-xs opacity-45">
                    Try: "What&apos;s the weather?" · "Add a task for 6pm" · "Plan my day"
                  </p>
                </div>
              )}
              {turns.map((t, i) => {
                if (t.activity) {
                  return <ActivityCard key={`${t.activity.id}-${i}`} run={t.activity} />;
                }
                if (t.resultId) {
                  return (
                    <ResultCard
                      key={`${t.resultId}-${i}`}
                      resultId={t.resultId}
                      title={t.resultTitle || "Result"}
                      content={t.resultContent || ""}
                      summary={t.resultSummary}
                      pdfUrl={t.pdfUrl}
                      pdfBusy={pdfBusyId === t.resultId}
                      onMakePdf={(id) => { void makePdfForResult(id); }}
                    />
                  );
                }
                return (
                <div
                  key={i}
                  className={`msg-bubble max-w-[85%] px-3 py-2 rounded-xl text-[14px] leading-snug break-words ${
                    t.who === "you"
                      ? "self-end bg-[var(--neon-purple)]/25 border border-[var(--neon-purple)]/40 rounded-br-sm"
                      : "self-start bg-white/5 border border-[var(--neon-cyan)]/25 rounded-bl-sm"
                  }`}
                  dir="auto"
                >
                  {t.text}
                  {t.streaming && <span className="stream-caret inline-block w-1.5 h-3.5 ml-1 align-middle bg-[var(--neon-cyan)]" />}
                </div>
                );
              })}
              {confirmCards.map((c) => (
                <div key={c.actionId} className="confirm-card" role="alertdialog" aria-label={`Confirm: ${c.title}`}>
                  <div className="confirm-card-title">
                    <span aria-hidden="true">⚠</span> Confirm {c.op === "submit_form" ? "submitting" : c.op.startsWith("send") ? "sending" : c.op.startsWith("delete") ? "deleting" : "changing"}
                  </div>
                  <div className="confirm-card-body">{c.title}</div>
                  <div className="confirm-card-detail">{c.detail}</div>
                  <div className="confirm-card-actions">
                    <button type="button" className="confirm-btn confirm-btn--approve" onClick={() => resolveConfirm(c.actionId, true)}>
                      Approve
                    </button>
                    <button type="button" className="confirm-btn confirm-btn--cancel" onClick={() => resolveConfirm(c.actionId, false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ))}
              {thinking && turns.every((t) => !t.streaming) && !turns.some((t) => t.activity?.status === "running") && (
                <div className="msg-bubble self-start bg-white/5 border border-[var(--neon-cyan)]/25 px-3 py-2 rounded-xl rounded-bl-sm">
                  <span className="inline-flex gap-1">
                    <Dot /> <Dot /> <Dot />
                  </span>
                </div>
              )}
            </div>

            {error && (
              <div className="shrink-0 mx-3 mb-2 flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-400/40 text-amber-200 text-xs" role="alert">
                <span aria-hidden="true">⚠</span>
                <span className="flex-1 min-w-0">{error}</span>
                <button onClick={() => setError(null)} className="opacity-60 hover:opacity-100" aria-label="Dismiss">✕</button>
              </div>
            )}

            {/* Typed input pinned to the bottom (Enter submits, text-only, no Send button) */}
            <form
              className="chat-composer shrink-0 flex items-center gap-2 px-2.5 py-2 min-w-0"
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim()) void sendTyped(text);
              }}
            >
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Type a message and press Enter..."
                dir={inputDir}
                className="flex-1 min-w-0 rounded-full px-3.5 py-2 bg-black/30 outline-none border border-[var(--neon-purple)]/30 focus:border-[var(--neon-cyan)]/60 transition-colors text-[13px]"
              />
            </form>
          </div>
            </>
          )}
        </aside>
      </div>
    </main>
  );
}

function Dot() {
  return <span className="w-2 h-2 rounded-full bg-[var(--neon-cyan)] animate-bounce [animation-delay:-0.3s]" />;
}
