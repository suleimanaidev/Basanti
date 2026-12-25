"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import type { AvatarState } from "@/components/BasantiAvatar";
import { SpeakQueue } from "@/lib/speak-queue";
import { fetchWeather, weatherLabel, type Weather } from "@/lib/weather";
import { loadTodos, saveTodos, newTodo, newScheduledTodo, type Todo, type TaskStatus } from "@/lib/todos";

// Lazy-load the canvas avatar + overlay so the dashboard shell renders first.
const BasantiAvatar = dynamic(() => import("@/components/BasantiAvatar"), {
  loading: () => <div className="avatar-skeleton" style={{ width: 150, height: 150 }} />,
});
const TechOverlay = dynamic(() => import("@/components/TechOverlay"));
import {
  loadThreads, saveThreads, newThread, titleFromFirst,
  loadActiveThreadId, saveActiveThreadId,
  type Thread, type Msg,
} from "@/lib/threads";
import {
  karachiISO, runScheduledTask, overdueTasks,
  type SchedulerCallbacks,
} from "@/lib/scheduler";

type Lang = "ur-PK" | "en-US";

type Turn = { who: "you" | "basanti"; text: string; streaming?: boolean };

type TimingLog = {
  sttMs?: number;
  geminiTtftMs?: number;
  geminiTotalMs?: number;
  ttsMs?: number[];
  firstAudioMs?: number;
  speakTotalMs?: number;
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

const SENTENCE_SPLIT = /([^.!?؟۔。\n]+[.!?؟۔。\n]+)\s*/g;

// How long (ms) Basanti waits in complete silence after your last word before
// she treats your turn as finished and sends the message to Gemini. A breath
// or a thinking pause shorter than this will NOT end your turn. If you start
// speaking again during this window the countdown is cancelled immediately.
const END_OF_SPEECH_SILENCE_MS = 3000;

function splitSentences(text: string): string[] {
  const raw: string[] = [];
  SENTENCE_SPLIT.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SENTENCE_SPLIT.exec(text)) !== null) {
    const s = m[1].trim();
    if (s) raw.push(s);
  }
  const matched = raw.join(" ");
  const leftover = text.replace(matched, "").trim();
  if (leftover && leftover.length > 2) raw.push(leftover);
  return raw.filter((s) => s.length > 1);
}

// Split a reply into its Urdu (spoken) part and Roman Urdu (display) part.
// The model emits "[roman] ..." on a separate line after the Urdu line.
function splitRoman(text: string): { urdu: string; roman: string } {
  const idx = text.indexOf("[roman]");
  if (idx === -1) return { urdu: text, roman: "" };
  const urdu = text.slice(0, idx).trim();
  const roman = text.slice(idx + "[roman]".length).replace(/^\s+/, "").trim();
  return { urdu, roman };
}

// Text that should be SPOKEN by TTS — Urdu only, Roman line stripped out.
function speakableText(text: string): string {
  return splitRoman(text).urdu;
}

// Chrome Web Speech API does not support "ur-PK"; "ur-IN" works.
function micLang(lang: Lang): string {
  return lang === "ur-PK" ? "ur-IN" : "en-US";
}

// Detect whether text contains Devanagari (Hindi) characters — used only for a
// client-side guard log; the server prompt enforces Urdu script.
function hasDevanagari(s: string): boolean {
  return /[\u0900-\u097F]/.test(s);
}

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

export default function Home() {
  // This route is protected by proxy.ts; reaching here means the user is
  // authenticated. unlocked stays true so existing effects that gate on it
  // continue to fire.
  const [unlocked] = useState(true);
  const [lang] = useState<Lang>("ur-PK");
  const [listening, setListening] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  // Transient avatar highlight: "done" after a task completes, "error" on failure.
  // Falls back to idle/speaking automatically after a short timeout.
  const [avatarPulse, setAvatarPulse] = useState<"done" | "error" | null>(null);
  // Live audio amplitude (0..1) driving Basanti's mouth while speaking.
  const [amplitude, setAmplitude] = useState(0);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafAmplitudeRef = useRef<number>(0);
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lastTiming, setLastTiming] = useState<TimingLog | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);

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
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState("");
  // Mobile panel toggles.
  const [showThreads, setShowThreads] = useState(false);
  const [showTodo, setShowTodo] = useState(false);

  const recognitionRef = useRef<any>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const speakQueueRef = useRef<SpeakQueue | null>(null);
  const sttStartRef = useRef<number>(0);

  // ---- Continuous speech recognition refs ----
  // The final transcript accumulated so far (committed by the browser as
  // final results). Interim (not-yet-final) text is kept separate so we can
  // show it live without duplicating it into the committed buffer.
  const finalTranscriptRef = useRef<string>("");
  const interimTranscriptRef = useRef<string>("");
  // True while we are intentionally listening to a user turn. Guards against
  // onend auto-restart firing after an explicit stop.
  const listeningActiveRef = useRef<boolean>(false);
  // Silence countdown handle. Started when speech stops; cleared if speech
  // resumes. When it fires, the accumulated transcript is sent as one message.
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turnStartRef = useRef<number>(0);
  const pendingSentencesRef = useRef<string[]>([]);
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
  const greetedRef = useRef(false);
  const sendRef = useRef<(raw: string) => void>(() => {});

  const avatarState: AvatarState = avatarPulse
    ? avatarPulse
    : listening || waiting
      ? "listening"
      : thinking
        ? "thinking"
        : speaking
          ? "speaking"
          : "idle";

  // Show a brief "done"/"error" face, then clear it so Basanti returns to idle.
  const pulseAvatar = useCallback((kind: "done" | "error") => {
    setAvatarPulse(kind);
    window.clearTimeout(rafAmplitudeRef.current);
    rafAmplitudeRef.current = window.setTimeout(() => setAvatarPulse(null), kind === "done" ? 2600 : 3200);
  }, []);

  // Barge-in: stop Basanti's audio immediately and clear the voice queue.
  // Called when the user clicks the mic or starts typing while she's speaking.
  const bargeIn = useCallback(() => {
    const q = speakQueueRef.current;
    if (q) q.cancel();
    setSpeaking(false);
  }, []);

  // Next unique reply ID (used to dedupe fetchSentence calls within one reply).
  const nextReplyId = useCallback(() => {
    replyIdRef.current += 1;
    return `r${replyIdRef.current}`;
  }, []);

  // ---- To-dos ----
  useEffect(() => {
    setTodos(loadTodos());
  }, []);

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

  // Sync turns with the active thread's messages.
  useEffect(() => {
    if (!activeThreadId) return;
    const t = threadsRef.current.find((x) => x.id === activeThreadId);
    if (!t) return;
    setTurns(t.messages.map((m) => ({ who: m.who, text: m.text })));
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
    setRenamingId(null);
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

  useEffect(() => {
    void loadWeather();
  }, [loadWeather]);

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
      default:
        return { ok: false, error: `Unknown tool: ${call.name}` };
    }
  }, [commitTodos]);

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
    void q.fetchSentence(msg, rid).then(() => q.finishStream());
  }, []);

  const callTaskApi = useCallback(async (task: Todo): Promise<{ text: string; status: TaskStatus }> => {
    const res = await fetch("/api/task", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: task.title || task.text,
        details: task.details || "",
        context: {
          datetime: karachiISO(),
          city: cityRef.current || null,
          weather,
          todos: todosRef.current.map((t) => ({
            title: t.title || t.text, text: t.text, status: t.status,
            time: t.time ?? null, scheduledAt: t.scheduledAt ?? null,
          })),
        },
      }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok) {
      return { text: j.error || j.detail || "Task fail ho gaya.", status: "failed" as TaskStatus };
    }
    return { text: j.text, status: j.status as TaskStatus };
  }, [weather]);

  const schedulerTick = useCallback(async () => {
    if (schedulerRunningRef.current) return;
    const due = overdueTasks(todosRef.current);
    if (due.length === 0) return;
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
      };
      // Run the first (oldest) due task. Subsequent ticks pick up the rest.
      await runScheduledTask(due[0], cb, callTaskApi);
    } finally {
      schedulerRunningRef.current = false;
    }
  }, [commitTodos, speakText, appendThreadMessage, callTaskApi, pulseAvatar]);

  // Tick every 10s; also run once immediately on unlock to catch overdue tasks.
  useEffect(() => {
    if (!unlocked) return;
    const id = setInterval(() => { void schedulerTick(); }, 10000);
    // Small delay so the greeting queue is set up first.
    const t = setTimeout(() => { void schedulerTick(); }, 1500);
    return () => { clearInterval(id); clearTimeout(t); };
  }, [unlocked, schedulerTick]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [turns, thinking]);

  // Single persistent SpeakQueue bound to the <audio> element, plus the
  // one-time Urdu greeting. Both live in one effect so the greeting always
  // runs against the live queue instance. React StrictMode dev double-invokes
  // effects: the first mount's queue is destroyed before its audio plays, and
  // the second mount recreates the queue and re-greets — so it plays once.
  useEffect(() => {
    if (!audioRef.current) return;
    const audio = audioRef.current;

    // Web Audio analyser to drive Basanti's mouth from real playback amplitude.
    let audioCtx: AudioContext | null = null;
    let srcNode: MediaElementAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let rafId = 0;
    const data = new Uint8Array(64);
    const tickAmplitude = () => {
      if (analyser) {
        analyser.getByteFrequencyData(data);
        // Average of the low/mid bins where speech energy lives.
        let sum = 0;
        for (let i = 2; i < 28; i++) sum += data[i];
        const avg = sum / 26 / 255;
        setAmplitude(Math.min(1, avg * 1.6));
      }
      rafId = requestAnimationFrame(tickAmplitude);
    };
    const ensureAnalyser = () => {
      if (analyser || !audio) return;
      try {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        audioCtx = new Ctx();
        srcNode = audioCtx.createMediaElementSource(audio);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.75;
        srcNode.connect(analyser);
        analyser.connect(audioCtx.destination);
        analyserRef.current = analyser;
        rafId = requestAnimationFrame(tickAmplitude);
      } catch {
        // Some browsers block creating a source twice; non-fatal — mouth falls
        // back to the baseline CSS animation.
      }
    };

    const q = new SpeakQueue(audio, {
      onPlayStart: () => {
        ensureAnalyser();
        if (audioCtx?.state === "suspended") void audioCtx.resume();
        setSpeaking(true);
      },
      onPlayEnd: () => {
        setSpeaking(false);
        setAmplitude(0);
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
        console.log(
          `[timing] STT ${t.sttMs ?? "–"}ms | Gemini TTFT ${t.geminiTtftMs ?? "–"}ms total ${t.geminiTotalMs ?? "–"}ms | TTS [${m.ttsMs.join(", ")}]ms | first-audio ${m.firstAudioMs}ms | speak-total ${m.totalMs}ms`
        );
      },
    });
    speakQueueRef.current = q;

    // Greeting: no hardcoded text — ask the API to greet the user. This keeps
    // every Basanti message (including the greeting) flowing from the model,
    // so wording, tone, and script are always the model's, never hand-written.
    if (unlocked && !greetedRef.current) {
      greetedRef.current = true;
      const h = new Date().getHours();
      const tod = h < 12 ? "subah" : h < 18 ? "dopehar" : "shaam";
      // Fire-and-forget; send() handles streaming, TTS, and thread storage.
      setTimeout(() => sendRef.current(`Assalam o alaikum, ${tod} ki greeting do`), 300);
    }

    return () => {
      q.destroy();
      cancelAnimationFrame(rafId);
      try {
        srcNode?.disconnect();
        analyser?.disconnect();
        void audioCtx?.close();
      } catch {
        /* ignore */
      }
      analyserRef.current = null;
    };
  }, [unlocked, appendThreadMessage, pulseAvatar]);

  const pushHistory = useCallback((): { role: "user" | "model"; text: string }[] => {
    return turns
      .filter((t) => !t.streaming)
      .slice(-6)
      .map((t) => ({ role: t.who === "you" ? "user" : "model", text: t.text }));
  }, [turns]);

  const flushPendingSentences = useCallback((replyId: string) => {
    const q = speakQueueRef.current;
    if (!q) return;
    const pending = pendingSentencesRef.current;
    if (pending.length === 0) return;
    for (const s of pending) void q.fetchSentence(s, replyId);
    pendingSentencesRef.current = [];
  }, []);

  const onStreamedText = useCallback(
    (fullReply: string, replyId: string) => {
      // Split into complete sentences; the last (still-growing) chunk is held
      // back until it too ends in punctuation. This lets Basanti start speaking
      // the first sentence as soon as it's complete — while the rest streams.
      // Roman Urdu ([roman] ...) lines are display-only: strip before speaking.
      const sentences = splitSentences(speakableText(fullReply));
      for (const s of sentences.slice(0, -1)) {
        if (s.length > 1 && !pendingSentencesRef.current.includes(s)) {
          pendingSentencesRef.current.push(s);
        }
      }
      void flushPendingSentences(replyId);
    },
    [flushPendingSentences]
  );

  // Core chat: streams deltas, handles tool_calls, and if the model issued
  // function calls, executes them locally and sends a follow-up request with
  // the function responses so Gemini can produce the final spoken reply.
  const send = useCallback(
    async (raw: string) => {
      const userText = raw.trim();
      if (!userText) return;
      setError(null);
      setLastTiming(null);
      const history = pushHistory();
      const ctx = buildContext();
      // Persist the user message to the active thread (auto-titles it).
      const aid = activeThreadIdRef.current;
      if (aid) {
        const now = Date.now();
        const next = threadsRef.current.map((t) =>
          t.id === aid
            ? { ...t, messages: [...t.messages, { who: "you" as const, text: userText, at: now }], updatedAt: now,
                title: t.messages.length === 0 ? titleFromFirst(userText) : t.title }
            : t
        );
        commitThreads(next);
      }
      setTurns((t) => [...t, { who: "you", text: userText }]);
      setText("");
      setThinking(true);
      turnStartRef.current = performance.now();

      setTurns((t) => [...t, { who: "basanti", text: "", streaming: true }]);
      pendingSentencesRef.current = [];
      inflightTimingRef.current = {};

      const replyId = nextReplyId();
      const q = speakQueueRef.current;
      if (q) q.start(replyId);

      let fullReply = "";
      let geminiTtftMs: number | undefined;
      let geminiTotalMs: number | undefined;
      let pendingToolCalls: ToolCall[] = [];

      try {
        // Phase 1: initial request (with tools). May return text, tool calls, or both.
        let res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: userText, history, context: ctx }),
        });
        if (!res.ok || !res.body) {
          const j = await res.json().catch(() => ({}));
          setError(j.error || j.detail || "Chat fail ho gaya. Baad me try karein.");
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
                fullReply += obj.text;
                setTurns((t) => {
                  const idx = t.findIndex((x) => x.streaming);
                  if (idx === -1) return t;
                  const copy = t.slice();
                  copy[idx] = { ...copy[idx], text: fullReply };
                  return copy;
                });
                onStreamedText(fullReply, replyId);
              } else if (obj.t === "tool_calls") {
                pendingToolCalls = obj.calls as ToolCall[];
              } else if (obj.t === "done") {
                geminiTtftMs = obj.geminiTtftMs;
                geminiTotalMs = obj.geminiTotalMs;
                inflightTimingRef.current.geminiTtftMs = geminiTtftMs;
                inflightTimingRef.current.geminiTotalMs = geminiTotalMs;
              } else if (obj.t === "error") {
                setError(`Gemini error: ${obj.status}${obj.detail ? " — " + obj.detail : ""}`);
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
          // Reset the streaming bubble for the model's follow-up reply.
          fullReply = "";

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
          });
          if (!res.ok || !res.body) {
            const j = await res.json().catch(() => ({}));
            setError(j.error || j.detail || "Chat fail ho gaya. Baad me try karein.");
            setThinking(false);
            setTurns((t) => t.filter((x) => !x.streaming));
            return;
          }
          await readSSE(res);
        }

        if (lang === "ur-PK" && fullReply && hasDevanagari(fullReply)) {
          console.warn("[lang] reply contained Devanagari characters — model may have used Hindi script");
        }

        setTurns((t) => {
          const idx = t.findIndex((x) => x.streaming);
          if (idx === -1) return t;
          const copy = t.slice();
          copy[idx] = { who: "basanti", text: fullReply.trim() || "…", streaming: false };
          return copy;
        });
        setThinking(false);

        // Persist the final Basanti reply to the active thread.
        const finalText = fullReply.trim() || "…";
        pulseAvatar("done");
        const aid2 = activeThreadIdRef.current;
        if (aid2) {
          const now = Date.now();
          const next = threadsRef.current.map((t) =>
            t.id === aid2
              ? { ...t, messages: [...t.messages, { who: "basanti" as const, text: finalText, at: now }], updatedAt: now }
              : t
          );
          commitThreads(next);
        }

        // Every reply must be spoken: flush any remaining sentence.
        // Roman line is display-only — strip it before speaking.
        const finalSentences = splitSentences(speakableText(fullReply));
        const last = finalSentences[finalSentences.length - 1];
        if (last && last.length > 1) {
          const q2 = speakQueueRef.current;
          if (q2 && !pendingSentencesRef.current.includes(last)) {
            void q2.fetchSentence(last, replyId);
          }
        }
        pendingSentencesRef.current = [];

        const sttMs = sttStartRef.current
          ? Math.round(turnStartRef.current - sttStartRef.current)
          : undefined;
        inflightTimingRef.current.sttMs = sttMs;

        const sq = speakQueueRef.current;
        if (sq) {
          setLastTiming({ sttMs, geminiTtftMs, geminiTotalMs });
          console.log(
            `[timing] STT ${sttMs ?? "–"}ms | Gemini TTFT ${geminiTtftMs ?? "–"}ms total ${geminiTotalMs ?? "–"}ms (audio pending)`
          );
          sq.finishStream();
        } else {
          setLastTiming({ sttMs, geminiTtftMs, geminiTotalMs });
        }
      } catch {
        setError("Network masla. Dobara koshish karein.");
        setThinking(false);
        setTurns((t) => t.filter((x) => !x.streaming));
      }
    },
    [onStreamedText, pushHistory, buildContext, executeTool, lang, nextReplyId, commitThreads, pulseAvatar]
  );
  sendRef.current = send;

  // Handle a tool/shortcut prompt: prefill the input with the prompt prefix.
  useEffect(() => {
    if (pendingPrompt !== null) {
      setText(pendingPrompt);
      setPendingPrompt(null);
    }
  }, [pendingPrompt]);

  // ---- Mic: continuous speech recognition with smart end-of-speech ----
  // Basanti keeps listening across breaths and thinking pauses. She only ends
  // your turn after END_OF_SPEECH_SILENCE_MS of complete silence, or when you
  // end it yourself (mic click / Enter / Send). Interim results are shown live
  // so you can see she is still listening. If the browser stops recognition on
  // its own (no-speech / timeout), it restarts automatically without losing the
  // words already collected.
  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const finishListening = useCallback(
    (reason: "silence" | "manual" | "external") => {
      clearSilenceTimer();
      if (!listeningActiveRef.current) return;
      listeningActiveRef.current = false;
      setWaiting(false);
      setListening(false);
      // Stop the recognizer (idempotent). We set the active flag false first so
      // our own onend handler treats this as an intentional stop and does NOT
      // auto-restart.
      try {
        recognitionRef.current?.stop();
      } catch {
        /* ignore */
      }
      const transcript = (finalTranscriptRef.current + " " + interimTranscriptRef.current).trim();
      finalTranscriptRef.current = "";
      interimTranscriptRef.current = "";
      setLiveTranscript("");
      if (reason === "external") return;
      if (!transcript) return;
      // Put the complete message into the input and send it once.
      setText(transcript);
      void send(transcript);
    },
    [clearSilenceTimer, send]
  );

  const buildRec = useCallback(() => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return null;
    const rec = new SR();
    rec.lang = micLang(lang);
    // Continuous + interim so we collect everything the user says into one
    // message and can show the live transcript.
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (e: any) => {
      // Rebuild final + interim from the full results list each time. This
      // avoids duplication and keeps correct ordering. After an auto-restart
      // the browser may reset its results list, so we keep any final text we
      // already collected before this restart and prepend it.
      let finalText = "";
      let interimText = "";
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        const t = r[0]?.transcript || "";
        if (r.isFinal) {
          finalText += t;
        } else {
          interimText += t;
        }
      }
      // If the restarted results list lost our earlier final text (empty
      // list but we had speech before), keep what we already captured.
      if (!finalText && finalTranscriptRef.current) {
        finalText = finalTranscriptRef.current;
      }
      finalTranscriptRef.current = finalText;
      interimTranscriptRef.current = interimText;
      const combined = (finalText + interimText).trim();
      setLiveTranscript(combined);

      // Time-based end-of-speech: every time we receive ANY result (interim
      // or final — i.e. the user is still actively speaking), reset the 3s
      // silence countdown. Chrome often keeps Urdu results as interim and
      // never marks them final, so relying on isFinal would mean the timer
      // never starts and Basanti would never send on her own.
      if (combined) {
        clearSilenceTimer();
        setWaiting(false);
        silenceTimerRef.current = setTimeout(() => {
          void finishListening("silence");
        }, END_OF_SPEECH_SILENCE_MS);
      }
    };

    rec.onerror = (e: any) => {
      // "no-speech" and "aborted" are expected during continuous listening.
      // "not-allowed" / "service-not-allowed" are real permission failures.
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        listeningActiveRef.current = false;
        setListening(false);
        setWaiting(false);
        setError("Microphone permission denied. Allow mic access and try again.");
        return;
      }
      // Other transient errors (no-speech, network, audio) — let onend restart.
    };

    rec.onend = () => {
      // If the user (or finishListening) ended the turn, do not restart.
      if (!listeningActiveRef.current) {
        setListening(false);
        setWaiting(false);
        return;
      }
      // Browser stopped recognition on its own (timeout / no-speech). Restart
      // it automatically, keeping the words already collected. A small delay
      // avoids hammering the API on repeated no-speech errors.
      setTimeout(() => {
        if (!listeningActiveRef.current) return;
        try {
          rec.start();
        } catch {
          listeningActiveRef.current = false;
          setListening(false);
          setWaiting(false);
        }
      }, 200);
    };

    return rec;
  }, [lang, clearSilenceTimer, finishListening]);

  const startListening = useCallback(() => {
    // Barge-in: stop Basanti mid-sentence and listen to the user.
    bargeIn();
    setError(null);
    // If already listening, the mic click ends the turn immediately and sends.
    if (listeningActiveRef.current) {
      finishListening("manual");
      return;
    }
    const rec = buildRec();
    if (!rec) {
      setError("Speech recognition not supported in this browser. Use the text box.");
      return;
    }
    recognitionRef.current = rec;
    finalTranscriptRef.current = "";
    interimTranscriptRef.current = "";
    setLiveTranscript("");
    sttStartRef.current = performance.now();
    listeningActiveRef.current = true;
    setListening(true);
    setWaiting(false);
    try {
      rec.start();
    } catch {
      listeningActiveRef.current = false;
      setListening(false);
      setError("Could not start the microphone. Try again.");
    }
  }, [bargeIn, buildRec, finishListening]);

  const stopListening = useCallback(() => {
    finishListening("manual");
  }, [finishListening]);

  const router = useRouter();
  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth", { method: "DELETE" });
    } catch {
      /* ignore */
    }
    router.replace("/login");
  }, [router]);

  return (
    <main className="app-shell">
      <audio ref={audioRef} preload="auto" />

      {/* Top bar */}
      <header className="app-header">
        <div className="flex items-center gap-2">
          <span className="login-brand-dot" aria-hidden="true" />
          <span className="text-xl font-bold neon-text">Basanti</span>
          <span className="app-badge">
            <span className="app-badge-dot" />
            AI Assistant
          </span>
        </div>
        <div className="flex items-center gap-2">
          {/* Mobile toggle buttons */}
          <button
            className="mobile-only px-3 py-1.5 rounded-full bg-[var(--neon-purple)]/40 text-xs"
            onClick={() => { setShowThreads((v) => !v); setShowTodo(false); }}
          >
            ✦ Chats
          </button>
          <button
            className="mobile-only px-3 py-1.5 rounded-full bg-[var(--neon-cyan)]/30 text-xs"
            onClick={() => { setShowTodo((v) => !v); setShowThreads(false); }}
          >
            ☰ Tasks
          </button>
          <span className="px-3 py-1 rounded-full bg-[var(--neon-purple)] text-white text-sm">Urdu</span>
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

      <div className="app-grid">
        {/* ===== LEFT COLUMN: Chat threads + tools ===== */}
        <aside className={`col-left flex flex-col gap-3 ${showThreads ? "" : "mobile-hidden"}`}>
          {/* New Chat + thread list */}
          <div className="glass glass-glow p-3 flex flex-col gap-2 shrink-0">
            <div className="flex items-center justify-between">
              <span className="text-xs uppercase tracking-widest text-[var(--neon-cyan)]">Chats</span>
              <button
                onClick={createThread}
                className="px-3 py-1 rounded-full bg-gradient-to-r from-[var(--neon-purple)] to-[var(--neon-blue)] text-white text-xs font-medium"
              >
                + New Chat
              </button>
            </div>
            <div className="flex flex-col gap-1.5 max-h-[35vh] overflow-y-auto chat-scroll">
              {threads.map((t) => (
                <div
                  key={t.id}
                  className={`thread-item p-2.5 ${t.id === activeThreadId ? "thread-item--active" : ""}`}
                  onClick={() => switchThread(t.id)}
                >
                  {renamingId === t.id ? (
                    <form
                      onClick={(e) => e.stopPropagation()}
                      onSubmit={(e) => { e.preventDefault(); renameThread(t.id, renameVal); }}
                      className="flex gap-1"
                    >
                      <input
                        autoFocus
                        value={renameVal}
                        onChange={(e) => setRenameVal(e.target.value)}
                        className="flex-1 rounded px-2 py-1 bg-black/40 outline-none border border-[var(--neon-cyan)]/50 text-xs"
                      />
                      <button type="submit" className="text-xs text-[var(--neon-cyan)]">✓</button>
                    </form>
                  ) : (
                    <div className="flex items-center justify-between gap-1">
                      <span className="flex-1 text-sm truncate" dir="auto">{t.title}</span>
                      <div className="flex gap-1 opacity-60 hover:opacity-100">
                        <button
                          onClick={(e) => { e.stopPropagation(); setRenamingId(t.id); setRenameVal(t.title); }}
                          className="text-xs px-1" aria-label="Rename"
                        >✎</button>
                        <button
                          onClick={(e) => { e.stopPropagation(); deleteThread(t.id); }}
                          className="text-xs px-1 text-red-400" aria-label="Delete"
                        >✕</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* AI Tools + Shortcuts */}
          <div className="glass glass-glow p-3 flex-1 overflow-y-auto chat-scroll">
            <h3 className="text-xs uppercase tracking-widest text-[var(--neon-cyan)] mb-2">AI Tools</h3>
            <div className="grid grid-cols-2 gap-2">
              {AI_TOOLS.map((t) => (
                <button
                  key={t.label}
                  onClick={() => setPendingPrompt(t.prompt)}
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
                  onClick={() => setPendingPrompt(s.prompt)}
                  className="tool-btn px-2.5 py-2 text-left text-xs flex items-center gap-1.5"
                >
                  <span>{s.icon}</span>
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* ===== CENTER COLUMN: avatar + chat + mic ===== */}
        <section className="col-center flex flex-col gap-3 min-h-0">
          {/* Avatar + status */}
          <div className="avatar-stage-wrap shrink-0">
            <TechOverlay className="tech-overlay tech-overlay--avatar tech-overlay--dash" />
            <BasantiAvatar state={avatarState} size={150} amplitude={amplitude} />
            <div className={`avatar-status avatar-status--${avatarState}`}>
              {listening
                ? waiting
                  ? "Waiting…"
                  : "Listening…"
                : thinking
                  ? "Thinking…"
                  : speaking
                    ? "Speaking…"
                    : "Ready"}
            </div>
            {listening && liveTranscript && (
              <div className="mt-1 max-w-[90%] text-sm text-[var(--neon-purple)] bg-black/30 rounded-xl px-3 py-1.5" dir="auto">
                {liveTranscript}
              </div>
            )}
          </div>

          {/* Chat — scrolls internally */}
          <div
            ref={scrollRef}
            className="chat-scroll glass p-4 overflow-y-auto flex-1 min-h-0 flex flex-col gap-3"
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
                className={`max-w-[82%] px-4 py-2.5 rounded-2xl text-[15px] leading-relaxed ${
                  t.who === "you"
                    ? "self-end bg-[var(--neon-purple)]/25 border border-[var(--neon-purple)]/40 rounded-br-sm"
                    : "self-start bg-white/5 border border-[var(--neon-cyan)]/25 rounded-bl-sm"
                }`}
                dir="ltr"
              >
                {display}
                {t.streaming && <span className="stream-caret inline-block w-1.5 h-4 ml-1 align-middle bg-[var(--neon-cyan)]" />}
              </div>
              );
            })}
            {thinking && turns.every((t) => !t.streaming) && (
              <div className="self-start bg-white/5 border border-[var(--neon-cyan)]/25 px-4 py-2.5 rounded-2xl rounded-bl-sm">
                <span className="inline-flex gap-1">
                  <Dot /> <Dot /> <Dot />
                </span>
              </div>
            )}
          </div>

          {error && (
            <div className="shrink-0 mx-auto max-w-[90%] flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-400/40 text-amber-200 text-xs" role="alert">
              <span aria-hidden="true">⚠</span>
              <span className="flex-1">{error}</span>
              <button onClick={() => setError(null)} className="opacity-60 hover:opacity-100" aria-label="Dismiss">✕</button>
            </div>
          )}

          {/* Mic + waveform + input */}
          <div className="glass glass-glow p-3 flex flex-col items-center gap-3 shrink-0">
            <div className="flex items-center gap-4 w-full">
              {/* Mic */}
              <button
                onClick={listening ? stopListening : startListening}
                className={`mic-btn shrink-0 w-14 h-14 rounded-full flex items-center justify-center text-xl transition-transform active:scale-95 ${
                  listening ? "mic-btn--live" : ""
                }`}
                aria-label={listening ? "Stop" : "Speak"}
              >
                {listening ? (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
                ) : (
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><line x1="12" y1="18" x2="12" y2="22" /><line x1="8" y1="22" x2="16" y2="22" /></svg>
                )}
              </button>

              {/* Waveform */}
              <div className={`flex items-end gap-1 h-10 ${listening || waiting || speaking ? "wf-active" : ""}`}>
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

              {/* Input */}
              <form
                className="flex-1 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  // If listening, end the turn manually and send the complete
                  // spoken transcript (finishListening handles the send).
                  // Otherwise send whatever is typed in the box.
                  if (listeningActiveRef.current) {
                    finishListening("manual");
                  } else {
                    void send(text);
                  }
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
                  dir="rtl"
                  className="flex-1 rounded-full px-4 py-3 bg-black/30 outline-none border border-[var(--neon-purple)]/30 focus:border-[var(--neon-cyan)]/60 transition-colors text-sm"
                />
                <button
                  type="submit"
                  disabled={!text.trim()}
                  className="px-5 py-3 rounded-full bg-gradient-to-r from-[var(--neon-purple)] to-[var(--neon-cyan)] text-white font-semibold text-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed enabled:hover:brightness-110 enabled:shadow-[0_0_16px_rgba(124,92,255,0.45)]"
                >
                  Send →
                </button>
              </form>
            </div>
          </div>
        </section>

        {/* ===== RIGHT COLUMN: clock + weather + to-do ===== */}
        <aside className={`col-right flex flex-col gap-3 ${showTodo ? "" : "mobile-hidden"}`}>
          <ClockCard />
          <WeatherCard
            weather={weather}
            loading={weatherLoading}
            err={weatherErr}
            cityInput={cityInput}
            setCityInput={setCityInput}
            onCity={(c) => void loadWeather(c)}
          />
          <TodoCard
            todos={todos}
            onAdd={(t) => addTodo(t)}
            onToggle={toggleTodo}
            onRemove={removeTodo}
          />
        </aside>
      </div>
    </main>
  );
}

function Dot() {
  return <span className="w-2 h-2 rounded-full bg-[var(--neon-cyan)] animate-bounce [animation-delay:-0.3s]" />;
}

function ClockCard() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!now) return <div className="glass glass-glow p-4 h-20 shrink-0" />;
  // Asia/Karachi time.
  const time = now.toLocaleTimeString("en-GB", {
    timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  const date = now.toLocaleDateString("en-GB", {
    timeZone: "Asia/Karachi", weekday: "long", month: "short", day: "numeric",
  });
  return (
    <div className="glass glass-glow p-3 text-center shrink-0">
      <div className="text-2xl font-bold neon-text font-mono tabular-nums">{time}</div>
      <div className="text-xs opacity-70 mt-0.5">{date} · Karachi</div>
    </div>
  );
}

function WeatherCard({
  weather: w,
  loading,
  err,
  cityInput,
  setCityInput,
  onCity,
}: {
  weather: Weather | null;
  loading: boolean;
  err: string | null;
  cityInput: string;
  setCityInput: (v: string) => void;
  onCity: (c: string) => void;
}) {
  const wl = w ? weatherLabel(w.code) : null;
  return (
    <div className="glass glass-glow p-3 shrink-0">
      <div className="text-xs uppercase tracking-widest text-[var(--neon-cyan)] mb-2">Weather</div>
      {loading ? (
        <div className="text-sm opacity-60">Loading…</div>
      ) : err ? (
        <div className="text-sm text-red-400">{err}</div>
      ) : w && wl ? (
        <div className="flex items-center justify-between">
          <div>
            <div className="text-2xl font-bold">{w.tempC}°C</div>
            <div className="text-xs opacity-70" dir="auto">{w.city}</div>
            <div className="text-[10px] opacity-60">{wl.label} · {w.windKmh} km/h</div>
          </div>
          <div className="text-3xl">{wl.icon}</div>
        </div>
      ) : null}
      <form
        className="flex gap-2 mt-2"
        onSubmit={(e) => {
          e.preventDefault();
          onCity(cityInput);
        }}
      >
        <input
          value={cityInput}
          onChange={(e) => setCityInput(e.target.value)}
          placeholder="Change city…"
          dir="auto"
          className="flex-1 rounded-full px-3 py-1.5 bg-black/30 outline-none border border-[var(--neon-purple)]/30 text-xs"
        />
        <button type="submit" className="px-3 rounded-full bg-[var(--neon-purple)]/40 text-xs">Set</button>
      </form>
    </div>
  );
}

function statusLabel(status?: string): string | null {
  switch (status) {
    case "running": return "running";
    case "done": return "done";
    case "failed": return "failed";
    case "needs_review": return "needs_review";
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

function TodoCard({
  todos,
  onAdd,
  onToggle,
  onRemove,
}: {
  todos: Todo[];
  onAdd: (text: string) => void;
  onToggle: (id: string) => void;
  onRemove: (id: string) => void;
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
    <div className="glass glass-glow p-3 flex-1 flex flex-col min-h-0">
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
          className="flex-1 rounded-full px-3 py-1.5 bg-black/30 outline-none border border-[var(--neon-purple)]/30 text-sm"
        />
        <button type="submit" className="px-3 rounded-full bg-[var(--neon-purple)]/40 text-sm">+</button>
      </form>
      <div className="flex flex-col gap-1.5 overflow-y-auto chat-scroll flex-1 min-h-0">
        {todos.length === 0 && (
          <div className="text-xs opacity-55 text-center py-6" dir="ltr">
            <p>Koi task nahi. Naya task shamil karein.</p>
          </div>
        )}
        {todos.map((t) => {
          const badge = statusLabel(t.status);
          const sched = formatScheduled(t.scheduledAt);
          const expanded = expandedId === t.id;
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
                  className={`flex-1 text-sm ${t.done || t.status === "done" ? "line-through opacity-40" : ""} ${t.result ? "cursor-pointer" : ""}`}
                  dir="auto"
                  onClick={() => t.result ? setExpandedId(expanded ? null : t.id) : undefined}
                >
                  {t.title || t.text}
                  {(sched || t.time) && (
                    <span className="ml-2 text-[10px] opacity-60">⏰ {sched || t.time}</span>
                  )}
                </span>
                {badge && (
                  <span className={`task-badge task-badge--${badge}`}>{badge === "needs_review" ? "review" : badge}</span>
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
                <div className="text-[11px] opacity-70 bg-black/20 rounded-md p-2 ml-7 mr-1 whitespace-pre-wrap" dir="auto">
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

