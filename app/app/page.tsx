"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import BasantiAvatar, { type AvatarState } from "@/components/BasantiAvatar";
import { LazyEffectsToggle, LazyTechOverlay } from "@/components/lazy";
import { SpeakQueue } from "@/lib/speak-queue";
import { takeSpeechChunk } from "@/lib/speech-chunks";
import { DeepgramStreamSession } from "@/lib/deepgram-stream";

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
  type Thread, type Msg,
} from "@/lib/threads";
import {
  karachiISO, runScheduledTask, overdueTasks, markMissedOnLoad,
  type SchedulerCallbacks, type TaskApiResult,
} from "@/lib/scheduler";

type SendOpts = { source?: "voice" | "text" | "greeting" | "silence" };

type Turn = {
  who: "you" | "basanti";
  text: string;
  streaming?: boolean;
  replyId?: string;
  interrupted?: boolean;
  provider?: string;
  model?: string;
  fallback?: boolean;
  confirm?: ConfirmInfo;
};

// A write-action waiting for the user's Approve/Cancel (Google send/edit/delete).
type ConfirmInfo = {
  actionId: string;
  op: string;
  title: string;
  detail: string;
};

type TimingLog = {
  sttMs?: number;
  geminiTtftMs?: number;
  geminiTotalMs?: number;
  ttsMs?: number[];
  firstAudioMs?: number;
  speakTotalMs?: number;
};

type ToolCall = { name: string; args: Record<string, unknown>; id?: string; thoughtSignature?: string; provider?: "groq" };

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

// Split a reply into its Urdu (spoken) part and Roman Urdu (display) part.
// The model emits "[roman] ..." on a separate line after the Urdu line.
function splitRoman(text: string): { urdu: string; roman: string } {
  const idx = text.indexOf("[roman]");
  if (idx === -1) return { urdu: text, roman: "" };
  const urdu = text.slice(0, idx).trim();
  const roman = text.slice(idx + "[roman]".length).replace(/^\s+/, "").trim();
  return { urdu, roman };
}

// Join two transcript fragments without doubling or dropping spaces.
function joinTranscript(a: string, b: string): string {
  const left = a.trim();
  const right = b.trim();
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
}

export default function Home() {
  // This route is protected by proxy.ts; reaching here means the user is
  // authenticated. unlocked stays true so existing effects that gate on it
  // continue to fire.
  const [unlocked] = useState(true);
  // Basanti speaks English only.
  const lang: Lang = "en-US";
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  // Live streaming transcript of the user's current speech.
  const [liveTranscript, setLiveTranscript] = useState("");
  // Transient avatar highlight: "done" after a task completes, "error" on failure.
  // Falls back to idle/speaking automatically after a short timeout.
  const [avatarPulse, setAvatarPulse] = useState<"done" | "error" | null>(null);
  // Live audio amplitude (0..1) driving Basanti's mouth while speaking.
  const [amplitude, setAmplitude] = useState(0);
  const rafAmplitudeRef = useRef<number>(0);
  // Throttle amplitude state updates so lip-sync does not re-render the whole
  // dashboard on every animation frame while audio is playing.
  const lastAmpRef = useRef(0);
  const lastAmpAtRef = useRef(0);
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lastTiming, setLastTiming] = useState<TimingLog | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  // Google connection state for the sidebar widget + tool gating.
  const [googleStatus, setGoogleStatus] = useState<{ connected: boolean; email: string | null } | null>(null);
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

  const streamRef = useRef<DeepgramStreamSession | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const speakQueueRef = useRef<SpeakQueue | null>(null);
  const sttStartRef = useRef<number>(0);
  const speakingRef = useRef(false);
  const thinkingRef = useRef(false);

  // Pending confirmation resolvers, keyed by actionId.
  const confirmResolversRef = useRef<Map<string, (approved: boolean) => void>>(new Map());

  // ---- Streaming voice input refs ----
  // True while continuous listening mode is on (stays on across turns).
  const listeningActiveRef = useRef<boolean>(false);
  // Transcript accumulators: finalized segments + current interim segment.
  const committedRef = useRef<string>("");
  const interimRef = useRef<string>("");
  // Ignore late Deepgram finals after a turn ended until new speech starts.
  const awaitingSpeechRef = useRef<boolean>(true);
  const silenceStartAtRef = useRef<number>(0);
  const restartTimerRef = useRef<number | null>(null);
  const tokenRef = useRef<{ token: string; expiresAt: number } | null>(null);
  const turnStartRef = useRef<number>(0);
  const inflightTimingRef = useRef<{ sttMs?: number; geminiTtftMs?: number; geminiTotalMs?: number }>({});
  const announcedTimesRef = useRef<Set<string>>(new Set());
  // Unique ID per reply turn, so duplicate fetchSentence calls are ignored.
  const replyIdRef = useRef<number>(0);
  // Refs mirror state so executeTool reads fresh values without stale closures.
  const todosRef = useRef<Todo[]>([]);
  const cityRef = useRef<string>("");
  const threadsRef = useRef<Thread[]>([]);
  const activeThreadIdRef = useRef<string | null>(null);
  const schedulerRunningRef = useRef(false);
  const schedulerReadyRef = useRef(false);
  const sendRef = useRef<(raw: string, opts?: SendOpts) => void>(() => {});
  const chatAbortRef = useRef<AbortController | null>(null);
  const greetingTimeoutRef = useRef<number | null>(null);
  const pendingSpeechEndRef = useRef(0);
  const turnTimingRef = useRef({ speechEndAt: 0, llmLogged: false, ttsLogged: false, audioLogged: false });
  const assistantReplyRef = useRef<{ id: string; threadId: string | null; text: string; provider?: string; model?: string } | null>(null);
  const captionTextRef = useRef("");
  const captionChunkRef = useRef<{ id: string; text: string; base: string; visibleWords: number } | null>(null);

  // ---- Silence check-in timer ----
  // After Basanti's audio ends (and no task is running), wait 12s of silence.
  // If the user hasn't spoken, inject a [SILENCE_CHECK] follow-up that she
  // speaks aloud. Max 2 consecutive follow-ups, then stay quiet until the user
  // speaks. The injected message is hidden from chat + saved history.
  const silenceTimerRef = useRef<number | null>(null);
  const silenceFollowupsRef = useRef(0);

  // Active speech/listening/thinking always win over the transient done/error
  // pulse — otherwise the "done" flash after a reply hides the speaking state
  // for the first 2.6s of playback and the mouth never opens.
  const avatarState: AvatarState = speaking
    ? "speaking"
    : thinking
      ? "thinking"
      : listening
        ? "listening"
        : avatarPulse
          ? avatarPulse
          : "idle";

  // Show a brief "done"/"error" face, then clear it so Basanti returns to idle.
  const pulseAvatar = useCallback((kind: "done" | "error") => {
    setAvatarPulse(kind);
    window.clearTimeout(rafAmplitudeRef.current);
    rafAmplitudeRef.current = window.setTimeout(() => setAvatarPulse(null), kind === "done" ? 2600 : 3200);
  }, []);

  // Barge-in: stop Basanti's audio immediately and clear the voice queue.
  // ---- Silence check-in timer ----
  // 12s after Basanti's audio ends (with no task running and no user activity),
  // inject a hidden [SILENCE_CHECK] message so she follows up on the current
  // topic. Max 2 consecutive follow-ups, then quiet until the user speaks.
  const SILENCE_DELAY_MS = 12_000;
  const MAX_SILENCE_FOLLOWUPS = 2;
  const cancelSilenceTimerRef = useRef<() => void>(() => {});
  const resetSilenceFollowupsRef = useRef<() => void>(() => {});
  const startSilenceTimerRef = useRef<() => void>(() => {});

  // Called when the user starts speaking, clicks the mic, or types while she speaks.
  const bargeIn = useCallback(() => {
    const q = speakQueueRef.current;
    q?.cancel();
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    if (greetingTimeoutRef.current !== null) {
      window.clearTimeout(greetingTimeoutRef.current);
      greetingTimeoutRef.current = null;
    }
    cancelSilenceTimerRef.current();
    resetSilenceFollowupsRef.current();
    setSpeaking(false);
    setThinking(false);
  }, []);

  // Next unique reply ID (used to dedupe fetchSentence calls within one reply).
  const nextReplyId = useCallback(() => {
    replyIdRef.current += 1;
    return `r${replyIdRef.current}`;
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

  // Sync turns with the active thread's messages.
  useEffect(() => {
    if (!activeThreadId) return;
    const t = threadsRef.current.find((x) => x.id === activeThreadId);
    if (!t) return;
    setTurns(t.messages.map((m) => ({ who: m.who, text: m.text, provider: m.provider, model: m.model })));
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

  // Append a message to the active thread (used by send + scheduler).
  const appendThreadMessage = useCallback((who: "you" | "basanti", text: string) => {
    const id = activeThreadIdRef.current;
    if (!id) return;
    const now = Date.now();
    const next = threadsRef.current.map((t) =>
      t.id === id
        ? { ...t, messages: [...t.messages, { who, text, at: now }], updatedAt: now,
            title: t.messages.length === 0 && who === "you" ? titleFromFirst(text) : t.title }
        : t
    );
    commitThreads(next);
    // Mirror into the live turns view if this is the active thread.
    setTurns((cur) => [...cur, { who, text }]);
  }, [commitThreads]);

  // ---- Silence check-in timer functions ----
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
      // Don't fire if the user is actively speaking, listening, or thinking,
      // or if a scheduled task is running.
      if (listeningActiveRef.current || speakingRef.current || thinkingRef.current) return;
      if (schedulerRunningRef.current) return;
      if (chatAbortRef.current) return;
      if (silenceFollowupsRef.current >= MAX_SILENCE_FOLLOWUPS) return;
      silenceFollowupsRef.current += 1;
      console.log("[silence] check-in fired");
      void sendRef.current(
        "[SILENCE_CHECK] The user is quiet. In one short sentence, follow up on our latest topic or pending task with a specific next step or question. Don't repeat an earlier check-in and don't perform any action.",
        { source: "silence" }
      );
    }, SILENCE_DELAY_MS);
  }, [cancelSilenceTimer]);

  cancelSilenceTimerRef.current = cancelSilenceTimer;
  resetSilenceFollowupsRef.current = resetSilenceFollowups;
  startSilenceTimerRef.current = startSilenceTimer;

  const finalizeAssistantReply = useCallback((replyId: string, interrupted: boolean) => {
    const pending = assistantReplyRef.current;
    if (!pending || pending.id !== replyId) return;
    const spoken = captionTextRef.current.trim();
    const finalText = spoken || (!interrupted ? pending.text.trim() : "");
    if (finalText && pending.threadId) {
      const now = Date.now();
      commitThreads(threadsRef.current.map((thread) =>
        thread.id === pending.threadId
          ? { ...thread, messages: [...thread.messages, { who: "basanti" as const, text: finalText, at: now, provider: pending.provider, model: pending.model }], updatedAt: now }
          : thread
      ));
    }
    setTurns((current) => {
      const index = current.findIndex((turn) => turn.streaming && turn.replyId === replyId);
      if (index < 0) return current;
      if (!finalText) return current.filter((turn) => turn.replyId !== replyId);
      const next = current.slice();
      next[index] = { who: "basanti", text: finalText, replyId, interrupted };
      return next;
    });
    assistantReplyRef.current = null;
    captionTextRef.current = "";
    captionChunkRef.current = null;
    if (!interrupted && finalText) pulseAvatar("done");
  }, [commitThreads, pulseAvatar]);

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

  // Ask the user to approve a prepared write action before it runs.
  const askConfirm = useCallback((info: ConfirmInfo): Promise<boolean> => {
    setConfirmCards((cards) => [...cards, info]);
    return new Promise<boolean>((resolve) => {
      confirmResolversRef.current.set(info.actionId, (approved) => {
        confirmResolversRef.current.delete(info.actionId);
        setConfirmCards((cards) => cards.filter((c) => c.actionId !== info.actionId));
        resolve(approved);
      });
    });
  }, []);

  const resolveConfirm = useCallback((actionId: string, approved: boolean) => {
    confirmResolversRef.current.get(actionId)?.(approved);
  }, []);

  // Executes a Google tool call; write ops pass through the Approve/Cancel
  // gate and only hit the server for real after the user approves.
  const runGoogleTool = useCallback(async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const prepare = await fetch("/api/google/tools", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op, args }),
    });
    const prepared = await prepare.json().catch(() => ({ error: "Google request failed." }));
    if (prepared.needsConfirmation && prepared.actionId) {
      const approved = await askConfirm({
        actionId: prepared.actionId,
        op,
        title: prepared.summary || op,
        detail:
          op === "send_email"
            ? "This email will be sent from your Gmail account."
            : op === "delete_event"
              ? "This calendar event will be deleted."
              : "This will change your Google Calendar.",
      });
      if (!approved) {
        await fetch("/api/google/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ actionId: prepared.actionId, cancel: true }),
        }).catch(() => {});
        return { ok: false, cancelled: true, message: "The user cancelled this action." };
      }
      const done = await fetch("/api/google/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actionId: prepared.actionId }),
      });
      const result = await done.json().catch(() => ({ ok: false, error: "Confirmation request failed." }));
      return result;
    }
    return prepared;
  }, [askConfirm]);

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
        const newTitle = a.title !== undefined ? String(a.title).trim() : undefined;
        const newDetails = a.details !== undefined ? String(a.details).trim() : undefined;
        const time = a.time !== undefined ? (a.time ? String(a.time).trim() : null) : undefined;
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
      case "google_list_events":
        return runGoogleTool("list_events", a);
      case "google_create_event":
        return runGoogleTool("create_event", a);
      case "google_edit_event":
        return runGoogleTool("edit_event", a);
      case "google_delete_event":
        return runGoogleTool("delete_event", a);
      case "google_list_emails":
        return runGoogleTool("list_emails", a);
      case "google_read_email":
        return runGoogleTool("read_email", a);
      case "google_send_email":
        return runGoogleTool("send_email", a);
      case "google_list_files":
        return runGoogleTool("list_files", a);
      case "google_drive_folder":
        return runGoogleTool("drive_folder", a);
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
          if (shouldOpen && data.ok) {
            const results = Array.isArray(data.results) ? (data.results as { url?: string }[]) : [];
            const firstUrl = typeof results[0]?.url === "string" ? results[0].url : "";
            const target = !query ? "https://www.youtube.com/" : firstUrl || `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
            let opened = false;
            try {
              const win = window.open(target, "_blank", "noopener,noreferrer");
              opened = Boolean(win);
            } catch {
              opened = false;
            }
            return { ...data, opened, openedUrl: opened ? target : undefined };
          }
          return data;
        } catch (e) {
          return { ok: false, error: `YouTube search failed: ${String(e).slice(0, 80)}` };
        }
      }
      default:
        return { ok: false, error: `Unknown tool: ${call.name}` };
    }
  }, [commitTodos, runGoogleTool]);

  // ---- Scheduled task runner (Asia/Karachi) ----
  // Checks every 10s for tasks whose scheduledAt has passed. Each due task is
  // claimed via status="running" (a cross-tab lock) and executed exactly once.
  // On open, overdue tasks run in time order. Barge-in safe: announcements use
  // the same SpeakQueue, so they stop if the user clicks the mic.
  const speakText = useCallback((msg: string) => {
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
    // Small delay so the greeting queue is set up first.
    const t = setTimeout(() => { void schedulerTick(); }, 1500);
    return () => { clearInterval(id); clearTimeout(t); };
  }, [unlocked, schedulerTick]);

  // Auto-scroll the chat to the newest message after each render.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [turns, thinking, activeThreadId, chatCollapsed, confirmCards]);

  // One persistent Web Audio graph plays streamed Deepgram PCM directly.
  useEffect(() => {
    let rafId = 0;
    let q: SpeakQueue;
    const publishCaption = (replyId: string, text: string) => {
      setTurns((current) => current.map((turn) =>
        turn.streaming && turn.replyId === replyId ? { ...turn, text } : turn
      ));
    };
    try {
      q = new SpeakQueue({
        onChunkStart: (text, replyId) => {
          if (assistantReplyRef.current?.id !== replyId) return;
          const base = captionTextRef.current;
          captionChunkRef.current = { id: replyId, text, base, visibleWords: 1 };
          const firstWord = text.trim().split(/\s+/u)[0] || "";
          publishCaption(replyId, [base, firstWord].filter(Boolean).join(" "));
        },
        onChunkProgress: (text, playedMs, totalMs, replyId) => {
          if (assistantReplyRef.current?.id !== replyId) return;
          let chunk = captionChunkRef.current;
          if (!chunk || chunk.id !== replyId || chunk.text !== text) {
            chunk = { id: replyId, text, base: captionTextRef.current, visibleWords: 0 };
            captionChunkRef.current = chunk;
          }
          const words = text.trim().split(/\s+/u).filter(Boolean);
          if (!words.length) return;
          const ratio = totalMs > 0 ? playedMs / totalMs : playedMs / (words.length * 310);
          const visible = Math.min(words.length, Math.max(1, Math.ceil(ratio * words.length)));
          if (visible <= chunk.visibleWords) return;
          chunk.visibleWords = visible;
          publishCaption(replyId, [chunk.base, words.slice(0, visible).join(" ")].filter(Boolean).join(" "));
        },
        onChunkEnd: (text, replyId) => {
          if (assistantReplyRef.current?.id !== replyId) return;
          const chunk = captionChunkRef.current;
          const base = chunk?.id === replyId ? chunk.base : captionTextRef.current;
          captionTextRef.current = [base, text.trim()].filter(Boolean).join(" ");
          captionChunkRef.current = null;
          publishCaption(replyId, captionTextRef.current);
        },
        onTurnFinished: (replyId) => finalizeAssistantReply(replyId, false),
        onTurnCancelled: (replyId) => finalizeAssistantReply(replyId, true),
        onPlayStart: () => {
          setSpeaking(true);
          if (!rafId) rafId = requestAnimationFrame(tickAmplitude);
        },
        onPlayEnd: () => {
          setSpeaking(false);
          if (rafId) cancelAnimationFrame(rafId);
          rafId = 0;
          setAmplitude(0);
          // After Basanti finishes speaking, start the silence check-in countdown.
          startSilenceTimerRef.current();
        },
        onFirstTtsChunk: (ms) => {
          const t = turnTimingRef.current;
          if (t.ttsLogged) return;
          t.ttsLogged = true;
          console.log(`[timing] first TTS chunk +${ms}ms from turn end`);
        },
        onFirstAudioPlayed: (ms) => {
          const t = turnTimingRef.current;
          if (t.audioLogged) return;
          t.audioLogged = true;
          console.log(`[timing] first audio played +${ms}ms from turn end`);
        },
        onError: (msg) => {
          setError(msg);
          pulseAvatar("error");
        },
        onMetrics: (m) => {
          const t = inflightTimingRef.current;
          setLastTiming({
            sttMs: t.sttMs,
            geminiTtftMs: t.geminiTtftMs,
            geminiTotalMs: t.geminiTotalMs,
            ttsMs: m.ttsMs,
            firstAudioMs: m.firstAudioMs,
            speakTotalMs: m.totalMs,
          });
          console.log(`[timing] TTS streams [${m.ttsMs.join(", ")}]ms | first-audio ${m.firstAudioMs}ms | speak-total ${m.totalMs}ms`);
        },
      });
    } catch {
      setError("Audio playback is not supported in this browser.");
      return;
    }
    speakQueueRef.current = q;
    void fetch("/api/warm", { method: "POST", cache: "no-store" }).catch(() => {});

    function tickAmplitude() {
      const analyser = q.audioAnalyser;
      if (!q.isPlaying) {
        rafId = 0;
        setAmplitude(0);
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
      rafId = requestAnimationFrame(tickAmplitude);
    }

    // No fixed greeting on load — Basanti waits for the user to speak first,
    // then the silence check-in engages her proactively if they go quiet.

    return () => {
      if (greetingTimeoutRef.current !== null) window.clearTimeout(greetingTimeoutRef.current);
      greetingTimeoutRef.current = null;
      q.destroy();
      if (rafId) cancelAnimationFrame(rafId);
      if (speakQueueRef.current === q) speakQueueRef.current = null;
    };
  }, [unlocked, pulseAvatar, finalizeAssistantReply]);

  const pushHistory = useCallback((): { role: "user" | "model"; text: string }[] => {
    return turns
      .filter((t) => !t.streaming)
      .slice(-6)
      .map((t) => ({ role: t.who === "you" ? "user" : "model", text: t.text }));
  }, [turns]);

  // Core chat: streams deltas, handles tool_calls, and if the model issued
  // function calls, executes them locally and sends a follow-up request with
  // the function responses so the LLM can produce the final spoken reply.
  // Text-mode sends (typed) stream text only — no audio is fetched or played.
  const send = useCallback(
    async (raw: string, opts?: SendOpts) => {
      const source = opts?.source ?? "greeting";
      const speakThisReply = source !== "text";
      const isSilenceCheck = source === "silence";
      const userText = raw.trim();
      if (!userText) return;
      setError(null);
      setLastTiming(null);
      // A new turn (real user input) cancels any pending silence check-in
      // and resets the consecutive follow-up counter.
      cancelSilenceTimerRef.current();
      if (!isSilenceCheck) resetSilenceFollowupsRef.current();
      chatAbortRef.current?.abort();
      const requestController = new AbortController();
      chatAbortRef.current = requestController;
      const speechEndAt = pendingSpeechEndRef.current || performance.now();
      pendingSpeechEndRef.current = 0;
      turnTimingRef.current = { speechEndAt, llmLogged: false, ttsLogged: false, audioLogged: false };
      console.log(`[timing] turn end → request start +${Math.round(performance.now() - speechEndAt)}ms`);
      const history = pushHistory();
      const ctx = buildContext();
      // Persist the user message to the active thread (auto-titles it).
      // Silence check-in messages are hidden from saved history.
      const aid = activeThreadIdRef.current;
      if (aid && !isSilenceCheck) {
        const now = Date.now();
        const next = threadsRef.current.map((t) =>
          t.id === aid
            ? { ...t, messages: [...t.messages, { who: "you" as const, text: userText, at: now }], updatedAt: now,
                title: t.messages.length === 0 ? titleFromFirst(userText) : t.title }
            : t
        );
        commitThreads(next);
      }
      // Silence check-in messages are hidden from the chat panel too.
      if (!isSilenceCheck) setTurns((t) => [...t, { who: "you", text: userText }]);
      setText("");
      setThinking(true);
      turnStartRef.current = performance.now();

      inflightTimingRef.current = {};

      const replyId = nextReplyId();
      const q = speakQueueRef.current;
      if (q && speakThisReply) q.start(replyId, speechEndAt);
      assistantReplyRef.current = { id: replyId, threadId: isSilenceCheck ? null : aid, text: "" };
      captionTextRef.current = "";
      captionChunkRef.current = null;
      setTurns((t) => [...t, { who: "basanti", text: "", streaming: true, replyId }]);

      let fullReply = "";
      let queuedChars = 0;
      let firstSpeechQueued = false;
      const queueSpeech = (finished = false) => {
        const marker = fullReply.indexOf("[roman]");
        const spoken = marker === -1 ? fullReply : fullReply.slice(0, marker);
        let chunk;
        while ((chunk = takeSpeechChunk(spoken.slice(queuedChars), finished || marker !== -1))) {
          if (!firstSpeechQueued) {
            firstSpeechQueued = true;
            console.log(
              `[timing] first sentence queued for TTS +${Math.round(performance.now() - speechEndAt)}ms from turn end`
            );
          }
          void q?.fetchSentence(chunk.text, replyId, lang);
          queuedChars += chunk.consumed;
        }
      };
      let geminiTtftMs: number | undefined;
      let geminiTotalMs: number | undefined;
      let pendingToolCalls: ToolCall[] = [];
      let servedProvider: "gemini" | "groq" | undefined;
      let servedModel: string | undefined;

      try {
        // Phase 1: initial request (with tools). May return text, tool calls, or both.
        let res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: userText, history, context: ctx }),
          signal: requestController.signal,
        });
        if (!res?.ok || !res.body) {
          const j = await res?.json().catch(() => ({}));
          if (!requestController.signal.aborted) setError(j?.error || j?.detail || "Basanti could not reply. Try again.");
          setThinking(false);
          setTurns((t) => t.filter((x) => !x.streaming));
          return;
        }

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
              let obj: any;
              try {
                obj = JSON.parse(payload);
              } catch {
                continue;
              }
              if (obj.t === "delta" && obj.text) {
                if (!turnTimingRef.current.llmLogged) {
                  turnTimingRef.current.llmLogged = true;
                  console.log(`[timing] first LLM token +${Math.round(performance.now() - turnTimingRef.current.speechEndAt)}ms from turn end`);
                }
                fullReply += obj.text;
                if (assistantReplyRef.current?.id === replyId) assistantReplyRef.current.text = fullReply;
                queueSpeech();
              } else if (obj.t === "tool_calls") {
                pendingToolCalls = obj.calls as ToolCall[];
              } else if (obj.t === "done") {
                geminiTtftMs = obj.geminiTtftMs;
                geminiTotalMs = obj.geminiTotalMs;
                servedProvider = obj.provider === "groq" ? "groq" : obj.provider === "gemini" ? "gemini" : undefined;
                servedModel = typeof obj.model === "string" ? obj.model : undefined;
                inflightTimingRef.current.geminiTtftMs = geminiTtftMs;
                inflightTimingRef.current.geminiTotalMs = geminiTotalMs;
                // Badge the streaming bubble with the provider that answered.
                setTurns((current) => current.map((turn) =>
                  turn.streaming && turn.replyId === replyId
                    ? { ...turn, provider: servedProvider, model: servedModel, fallback: obj.fallback === true }
                    : turn
                ));
              } else if (obj.t === "error") {
                setError(obj.detail || "Basanti could not reply. Please try again.");
              }
            }
          }
        };

        await readSSE(res);

        // Phase 2: if the model issued function calls, execute them on the
        // client and send the results back so Gemini can produce the reply.
        if (pendingToolCalls.length > 0) {
          const calls = pendingToolCalls;
          const toolResults = await Promise.all(
            calls.map(async (c) => ({
              name: c.name,
              id: c.id,
              response: await executeTool(c),
            }))
          );

          // Rebuild context AFTER tools ran (todos/weather may have changed).
          const ctx2 = buildContext();
          // The tool follow-up starts a fresh text stream within this turn.
          fullReply = "";
          queuedChars = 0;

          // Phase 2 must replay the original user text so Gemini sees
          // user -> model(functionCall) -> user(functionResponse).
          res = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text: userText,
              history,
              context: ctx2,
              toolCalls: calls,
              toolResults,
            }),
            signal: requestController.signal,
          });
          if (!res.ok || !res.body) {
            const j = await res.json().catch(() => ({}));
            setError(j.error || j.detail || "Chat failed. Please try again.");
            setThinking(false);
            setTurns((t) => t.filter((x) => !x.streaming));
            return;
          }
          await readSSE(res);
        }

        if (assistantReplyRef.current?.id === replyId) {
          assistantReplyRef.current.text = fullReply.trim();
          assistantReplyRef.current.provider = servedProvider;
          assistantReplyRef.current.model = servedModel;
        }
        setThinking(false);

        if (speakThisReply) {
          // Text stays hidden until corresponding Deepgram audio is playing.
          // Speak the rest, even if the model omitted final punctuation.
          queueSpeech(true);

          const sttMs = sttStartRef.current
            ? Math.round(turnStartRef.current - sttStartRef.current)
            : undefined;
          inflightTimingRef.current.sttMs = sttMs;

          const sq = speakQueueRef.current;
          if (sq) {
            setLastTiming({ sttMs, geminiTtftMs, geminiTotalMs });
            console.log(
              `[timing] STT ${sttMs ?? "–"}ms | LLM TTFT ${geminiTtftMs ?? "–"}ms total ${geminiTotalMs ?? "–"}ms (audio pending)`
            );
            sq.finishStream(replyId);
          } else {
            setLastTiming({ sttMs, geminiTtftMs, geminiTotalMs });
          }
        } else {
          // Text mode: no audio was queued — finalize the reply immediately.
          const sttMs = sttStartRef.current
            ? Math.round(turnStartRef.current - sttStartRef.current)
            : undefined;
          inflightTimingRef.current.sttMs = sttMs;
          setLastTiming({ sttMs, geminiTtftMs, geminiTotalMs });
          console.log(`[timing] STT ${sttMs ?? "–"}ms | LLM TTFT ${geminiTtftMs ?? "–"}ms total ${geminiTotalMs ?? "–"}ms | text-only (no TTS)`);
          finalizeAssistantReply(replyId, false);
        }
      } catch {
        if (!requestController.signal.aborted) setError("Network error. Please try again.");
        setThinking(false);
        setTurns((t) => t.filter((x) => !x.streaming));
      } finally {
        if (chatAbortRef.current === requestController) chatAbortRef.current = null;
      }
    },
    [pushHistory, buildContext, executeTool, lang, nextReplyId, commitThreads, pulseAvatar, finalizeAssistantReply]
  );
  sendRef.current = send;

  // Handle a tool/shortcut prompt: prefill the input with the prompt prefix.
  useEffect(() => {
    if (pendingPrompt !== null) {
      setText(pendingPrompt);
      setPendingPrompt(null);
    }
  }, [pendingPrompt]);

  // ---- Mic: continuous Deepgram Nova-3 streaming STT ----
  // The mic stays open in continuous listening: partial words show up live in
  // the transcript line, a turn ends after 500ms of local VAD silence (resuming
  // speech cancels the countdown and continues the same utterance), and
  // speaking over Basanti or pressing the mic barges in instantly.
  const currentTranscript = useCallback(() => joinTranscript(committedRef.current, interimRef.current), []);

  const resetTranscript = useCallback(() => {
    committedRef.current = "";
    interimRef.current = "";
    setLiveTranscript("");
  }, []);

  const finishVoiceTurn = useCallback(
    (reason: "silence" | "manual") => {
      const transcript = currentTranscript().trim();
      awaitingSpeechRef.current = true;
      resetTranscript();
      if (!transcript) {
        silenceStartAtRef.current = 0;
        return;
      }
      const now = performance.now();
      pendingSpeechEndRef.current = now;
      const silenceAt = silenceStartAtRef.current;
      silenceStartAtRef.current = 0;
      console.log(
        `[timing] turn end (${reason})${silenceAt ? ` +${Math.round(now - silenceAt)}ms from silence start` : ""}`
      );
      void sendRef.current(transcript, { source: "voice" });
    },
    [currentTranscript, resetTranscript]
  );

  const prefetchDeepgramToken = useCallback(async () => {
    try {
      const res = await fetch("/api/deepgram/token", { method: "POST", cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (j?.ok && typeof j.token === "string") {
        tokenRef.current = {
          token: j.token,
          expiresAt: Date.now() + (Number(j.expiresIn) || 60) * 1000,
        };
      }
    } catch {
      /* server-bridge streaming will be used */
    }
  }, []);

  const startStreamRef = useRef<() => void>(() => {});

  const startStream = useCallback(() => {
    if (streamRef.current) return;
    const cached = tokenRef.current;
    const token = cached && cached.expiresAt > Date.now() + 2000 ? cached.token : undefined;
    const session = new DeepgramStreamSession({ token, language: "multi" });
    streamRef.current = session;

    const handleSpeechStart = () => {
      awaitingSpeechRef.current = false;
      silenceStartAtRef.current = 0;
      sttStartRef.current = performance.now();
      const active =
        speakingRef.current ||
        thinkingRef.current ||
        Boolean(chatAbortRef.current) ||
        greetingTimeoutRef.current !== null;
      if (active) {
        console.log("[timing] barge-in (user speech)");
        bargeIn();
      }
    };

    void session
      .start({
        onSpeechStarted: handleSpeechStart,
        onSilenceStarted: () => {
          silenceStartAtRef.current = performance.now();
          console.log("[timing] silence start");
        },
        onTurnEnded: () => {
          finishVoiceTurn("silence");
        },
        onTranscript: (transcript, isFinal) => {
          if (!listeningActiveRef.current) return;
          if (awaitingSpeechRef.current) {
            // Drop late finals from the previous utterance; an interim result
            // means new speech even if local VAD was late.
            if (isFinal) return;
            handleSpeechStart();
          }
          if (isFinal) {
            if (transcript.trim()) {
              committedRef.current = joinTranscript(committedRef.current, transcript);
            }
            interimRef.current = "";
          } else {
            interimRef.current = transcript;
          }
          setLiveTranscript(currentTranscript());
        },
        onError: (msg) => {
          if (streamRef.current === session) streamRef.current = null;
          session.stop();
          listeningActiveRef.current = false;
          setListening(false);
          resetTranscript();
          setError(msg);
        },
        onClose: () => {
          if (streamRef.current === session) streamRef.current = null;
          if (listeningActiveRef.current && restartTimerRef.current === null) {
            restartTimerRef.current = window.setTimeout(() => {
              restartTimerRef.current = null;
              if (listeningActiveRef.current && !streamRef.current) startStreamRef.current();
            }, 300);
          }
        },
      })
      .then((ok) => {
        if (ok) return;
        if (streamRef.current === session) streamRef.current = null;
        if (listeningActiveRef.current) {
          listeningActiveRef.current = false;
          setListening(false);
          resetTranscript();
        }
      });
  }, [bargeIn, currentTranscript, finishVoiceTurn, resetTranscript]);
  startStreamRef.current = startStream;

  const stopListening = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    listeningActiveRef.current = false;
    setListening(false);
    const session = streamRef.current;
    streamRef.current = null;
    session?.stop();
    // Manual stop still sends whatever was captured so far.
    if (currentTranscript().trim()) {
      finishVoiceTurn("manual");
    } else {
      resetTranscript();
    }
  }, [currentTranscript, finishVoiceTurn, resetTranscript]);

  const startListening = useCallback(() => {
    if (listeningActiveRef.current) return;
    if (
      speakingRef.current ||
      thinkingRef.current ||
      Boolean(chatAbortRef.current) ||
      greetingTimeoutRef.current !== null
    ) {
      bargeIn();
    }
    setError(null);
    listeningActiveRef.current = true;
    awaitingSpeechRef.current = true;
    silenceStartAtRef.current = 0;
    resetTranscript();
    setListening(true);
    startStream();
  }, [bargeIn, resetTranscript, startStream]);

  const handleMicClick = useCallback(() => {
    // Pressing the mic while Basanti is speaking/thinking stops her instantly
    // and keeps listening on; otherwise it toggles continuous listening.
    if (
      speakingRef.current ||
      thinkingRef.current ||
      Boolean(chatAbortRef.current) ||
      greetingTimeoutRef.current !== null
    ) {
      bargeIn();
      if (!listeningActiveRef.current) startListening();
      return;
    }
    if (listeningActiveRef.current) {
      stopListening();
      return;
    }
    startListening();
  }, [bargeIn, startListening, stopListening]);

  useEffect(() => {
    void prefetchDeepgramToken();
  }, [prefetchDeepgramToken]);

  useEffect(() => {
    return () => {
      if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
      if (silenceTimerRef.current !== null) window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
      streamRef.current?.stop();
      streamRef.current = null;
    };
  }, []);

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
    else if (q.startsWith("error:")) setError(`Google sign-in failed: ${decodeURIComponent(q.slice(6))}`);
  }, []);

  const router = useRouter();
  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth", { method: "DELETE" });
    } catch {
      /* ignore */
    }
    router.replace("/login");
  }, [router]);

  // Text direction follows the typed script: Urdu/Arabic -> RTL, English -> LTR.
  const inputDir = /[\u0590-\u08FF]/.test(text) ? "rtl" : "ltr";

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
            className="px-3 py-1.5 rounded-full border border-[var(--neon-cyan)]/50 text-[var(--neon-cyan)] text-xs font-medium hover:bg-[var(--neon-cyan)]/15 transition-colors"
            aria-label="Log out"
            title="Log out"
          >
            Logout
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

        {/* ===== CENTER COLUMN: hero Basanti + status / mic / waveform dock ===== */}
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
            <div className={`avatar-status avatar-status--${avatarState}`}>
              {speaking
                ? "Speaking…"
                : thinking
                  ? "Thinking…"
                  : listening
                    ? "Listening…"
                    : "Ready"}
            </div>
            {liveTranscript && (
              <div className="hero-transcript" dir="auto" aria-live="polite">
                {liveTranscript}
              </div>
            )}
            <div className="hero-dock-controls">
              {/* Mic */}
              <button
                onClick={handleMicClick}
                className={`mic-btn shrink-0 w-12 h-12 rounded-full flex items-center justify-center text-lg transition-transform active:scale-95 ${
                  listening ? "mic-btn--live" : ""
                }`}
                aria-label={listening ? "Stop listening" : "Speak"}
              >
                {listening ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
                ) : (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><line x1="12" y1="18" x2="12" y2="22" /><line x1="8" y1="22" x2="16" y2="22" /></svg>
                )}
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

        {/* ===== RIGHT COLUMN: clock + chat (messages scroll, input + Send at bottom) ===== */}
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
                    Try: "Aaj mosam kaisa hai?" · "kal 6 baje reminder" · "plan my day"
                  </p>
                </div>
              )}
              {turns.map((t, i) => {
                const { urdu, roman } = t.who === "basanti" ? splitRoman(t.text) : { urdu: t.text, roman: "" };
                // Display Roman only (Urdu script is kept for TTS, hidden on screen).
                const display = roman || urdu;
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
                  {display}
                  {t.streaming && <span className="stream-caret inline-block w-1.5 h-3.5 ml-1 align-middle bg-[var(--neon-cyan)]" />}
                </div>
                );
              })}
              {confirmCards.map((c) => (
                <div key={c.actionId} className="confirm-card" role="alertdialog" aria-label={`Confirm: ${c.title}`}>
                  <div className="confirm-card-title">
                    <span aria-hidden="true">⚠</span> Confirm {c.op.startsWith("send") ? "sending" : c.op.startsWith("delete") ? "deleting" : "changing"}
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
              {thinking && turns.every((t) => !t.streaming) && (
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

            {/* Input + Send pinned to the bottom of the chat */}
            <form
              className="chat-composer shrink-0 flex items-center gap-2 px-2.5 py-2 min-w-0"
              onSubmit={(e) => {
                e.preventDefault();
                // Stop recording and send its transcript, or send typed text
                // when no mic turn is recording. Typed messages are text-mode:
                // streamed text only, never spoken.
                if (text.trim()) void send(text, { source: "text" });
                else if (listeningActiveRef.current) stopListening();
              }}
            >
              <input
                value={text}
                onChange={(e) => {
                  if (speaking) bargeIn();
                  setText(e.target.value);
                }}
                onFocus={() => {
                  if (speaking) bargeIn();
                }}
                placeholder="Type here..."
                dir={inputDir}
                className="flex-1 min-w-0 rounded-full px-3.5 py-2 bg-black/30 outline-none border border-[var(--neon-purple)]/30 focus:border-[var(--neon-cyan)]/60 transition-colors text-[13px]"
              />
              <button
                type="submit"
                disabled={!text.trim()}
                className="composer-send shrink-0 px-4 py-2 rounded-full bg-gradient-to-r from-[var(--neon-purple)] to-[var(--neon-cyan)] text-white font-semibold text-[13px] transition-all disabled:opacity-50 disabled:cursor-not-allowed enabled:hover:brightness-110 enabled:shadow-[0_0_16px_rgba(124,92,255,0.45)]"
              >
                Send →
              </button>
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

