"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import BasantiAvatar, { type AvatarState } from "../components/BasantiAvatar";
import { SpeakQueue } from "../lib/speak-queue";
import { fetchWeather, weatherLabel, type Weather } from "../lib/weather";
import { loadTodos, saveTodos, newTodo, type Todo } from "../lib/todos";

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
  todos: { id: string; text: string; done: boolean; time?: string | null }[];
};

const SENTENCE_SPLIT = /([^.!?؟。\n]+[.!?؟。\n]+)\s*/g;

function splitSentences(text: string): string[] {
  const out: string[] = [];
  SENTENCE_SPLIT.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SENTENCE_SPLIT.exec(text)) !== null) {
    const s = m[1].trim();
    if (s) out.push(s);
  }
  const matched = out.join(" ");
  const leftover = text.replace(matched, "").trim();
  if (leftover && leftover.length > 2) out.push(leftover);
  return out;
}

// Chrome Web Speech API does not support "ur-PK"; "ur-IN" works.
function micLang(lang: Lang): string {
  return lang === "ur-PK" ? "ur-IN" : "en-US";
}

// Current wall-clock time in Asia/Karachi.
function karachiParts(d = new Date()): { year: string; month: string; day: string; hour: string; minute: string; second: string } {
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

function karachiHHMM(): string {
  const p = karachiParts();
  return `${p.hour}:${p.minute}`;
}

function karachiISO(): string {
  const p = karachiParts();
  return new Date(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+05:00`).toISOString();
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
  { label: "Code", icon: "⌘", prompt: "Give a short code snippet with explanation for: " },
];

const SHORTCUTS: { label: string; icon: string; prompt: string }[] = [
  { label: "Meeting Summary", icon: "🗒", prompt: "Summarize my meeting notes into key points and action items: " },
  { label: "Email Draft", icon: "✉", prompt: "Draft a short, polite email about: " },
  { label: "Study Helper", icon: "📚", prompt: "Explain this topic simply for studying: " },
  { label: "Plan My Day", icon: "🗓", prompt: "Help me plan my day around my current tasks." },
];

export default function Home() {
  const [unlocked, setUnlocked] = useState(false);
  const [lang, setLang] = useState<Lang>("en-US");
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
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

  const recognitionRef = useRef<any>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const speakQueueRef = useRef<SpeakQueue | null>(null);
  const sttStartRef = useRef<number>(0);
  const turnStartRef = useRef<number>(0);
  const pendingSentencesRef = useRef<string[]>([]);
  const inflightTimingRef = useRef<{ sttMs?: number; geminiTtftMs?: number; geminiTotalMs?: number }>({});
  const announcedTimesRef = useRef<Set<string>>(new Set());
  // Refs mirror state so executeTool reads fresh values without stale closures.
  const todosRef = useRef<Todo[]>([]);
  const cityRef = useRef<string>("");

  const avatarState: AvatarState = listening
    ? "listening"
    : thinking
      ? "thinking"
      : speaking
        ? "speaking"
        : "idle";

  // ---- To-dos ----
  useEffect(() => {
    setTodos(loadTodos());
  }, []);

  // Keep refs in sync with state for tool execution.
  useEffect(() => { todosRef.current = todos; }, [todos]);
  useEffect(() => { cityRef.current = city; }, [city]);

  const commitTodos = useCallback((next: Todo[]) => {
    todosRef.current = next;
    setTodos(next);
    saveTodos(next);
  }, []);

  const addTodo = useCallback((t: string, time?: string | null) => {
    commitTodos([newTodo(t, time), ...todosRef.current]);
  }, [commitTodos]);

  const toggleTodo = useCallback((id: string) => {
    commitTodos(todosRef.current.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
  }, [commitTodos]);

  const removeTodo = useCallback((id: string) => {
    commitTodos(todosRef.current.filter((t) => t.id !== id));
  }, [commitTodos]);

  // ---- Weather ----
  const loadWeather = useCallback(async (c?: string) => {
    setWeatherLoading(true);
    setWeatherErr(null);
    const res = await fetchWeather(c);
    if (res) {
      setWeather(res);
      setCity(res.city);
      setCityInput("");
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
    todos: todos.map((t) => ({ id: t.id, text: t.text, done: t.done, time: t.time ?? null })),
  }), [lang, city, weather, todos]);

  // ---- Tool execution (client-side; todos/weather live here) ----
  const executeTool = useCallback(async (call: ToolCall): Promise<Record<string, unknown>> => {
    const a = call.args || {};
    switch (call.name) {
      case "add_task": {
        const t = String(a.text ?? "").trim();
        const time = a.time ? String(a.time).trim() : null;
        if (!t) return { ok: false, error: "No task text." };
        commitTodos([newTodo(t, time), ...todosRef.current]);
        return { ok: true, text: t, time };
      }
      case "edit_task": {
        const find = String(a.find ?? "").toLowerCase().trim();
        const newText = String(a.text ?? "").trim();
        const time = a.time !== undefined ? (a.time ? String(a.time).trim() : null) : undefined;
        let edited = false;
        const next = todosRef.current.map((t) => {
          if (!edited && t.text.toLowerCase().includes(find)) {
            edited = true;
            return { ...t, text: newText || t.text, time: time !== undefined ? time : t.time };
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
          if (!completed && !t.done && t.text.toLowerCase().includes(find)) {
            completed = true;
            return { ...t, done: true };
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
          if (!deleted && t.text.toLowerCase().includes(find)) {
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
        const done = todosRef.current.filter((t) => t.done).length;
        const remaining = total - done;
        return { ok: true, total, done, remaining };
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

  // ---- Timed-task announcing (Asia/Karachi) ----
  // Checks every 15s; announces tasks whose HH:MM matches the current time and
  // haven't been announced yet this minute.
  useEffect(() => {
    if (!unlocked) return;
    const check = () => {
      const now = karachiHHMM();
      for (const t of todos) {
        if (t.done || !t.time) continue;
        if (t.time === now && !announcedTimesRef.current.has(t.id + now)) {
          announcedTimesRef.current.add(t.id + now);
          const msg = lang === "ur-PK"
            ? `یاد دہانی: ${t.text}`
            : `Reminder: ${t.text}`;
          // Speak the announcement through a one-off queued sentence.
          const q = speakQueueRef.current;
          if (q) void q.fetchSentence(msg);
        }
      }
    };
    check();
    const id = setInterval(check, 15000);
    return () => clearInterval(id);
  }, [unlocked, todos, lang]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [turns, thinking]);

  useEffect(() => {
    if (!audioRef.current) return;
    const q = new SpeakQueue(audioRef.current, {
      onPlayStart: () => setSpeaking(true),
      onPlayEnd: () => setSpeaking(false),
      onError: (msg) => setError(msg),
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
    return () => q.cancel();
  }, [unlocked]);

  const pushHistory = useCallback((): { role: "user" | "model"; text: string }[] => {
    return turns
      .filter((t) => !t.streaming)
      .slice(-6)
      .map((t) => ({ role: t.who === "you" ? "user" : "model", text: t.text }));
  }, [turns]);

  const flushPendingSentences = useCallback(() => {
    const q = speakQueueRef.current;
    if (!q) return;
    const pending = pendingSentencesRef.current;
    if (pending.length === 0) return;
    for (const s of pending) void q.fetchSentence(s);
    pendingSentencesRef.current = [];
  }, []);

  const onStreamedText = useCallback(
    (fullReply: string) => {
      const sentences = splitSentences(fullReply);
      for (const s of sentences.slice(0, -1)) {
        if (s.length > 1 && !pendingSentencesRef.current.includes(s)) {
          pendingSentencesRef.current.push(s);
        }
      }
      void flushPendingSentences();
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
      setTurns((t) => [...t, { who: "you", text: userText }]);
      setText("");
      setThinking(true);
      turnStartRef.current = performance.now();

      setTurns((t) => [...t, { who: "basanti", text: "", streaming: true }]);
      pendingSentencesRef.current = [];
      inflightTimingRef.current = {};

      const q = speakQueueRef.current;
      if (q) q.start();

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
          setError(j.error || j.detail || "Chat failed.");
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
                onStreamedText(fullReply);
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
            setError(j.error || j.detail || "Chat failed.");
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

        // Every reply must be spoken: flush any remaining sentence.
        const finalSentences = splitSentences(fullReply);
        const last = finalSentences[finalSentences.length - 1];
        if (last && last.length > 1) {
          const q2 = speakQueueRef.current;
          if (q2 && !pendingSentencesRef.current.includes(last)) {
            void q2.fetchSentence(last);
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
        setError("Network error.");
        setThinking(false);
        setTurns((t) => t.filter((x) => !x.streaming));
      }
    },
    [onStreamedText, pushHistory, buildContext, executeTool, lang]
  );

  // Handle a tool/shortcut prompt: prefill the input with the prompt prefix.
  useEffect(() => {
    if (pendingPrompt !== null) {
      setText(pendingPrompt);
      setPendingPrompt(null);
    }
  }, [pendingPrompt]);

  // ---- Mic: show recognized text for correction before sending ----
  // On result, fill the input with the transcript so the user can review/edit,
  // then press Send. If the transcript is empty/unclear, ask to speak again.
  const startListening = useCallback(() => {
    setError(null);
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      setError("Speech recognition not supported in this browser. Use the text box.");
      return;
    }
    const rec = new SR();
    rec.lang = micLang(lang);
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.continuous = false;

    sttStartRef.current = performance.now();
    rec.onresult = (e: any) => {
      const transcript = (e.results[0][0].transcript || "").trim();
      if (!transcript) {
        setError(lang === "ur-PK" ? "سنائی نہیں دیا، دوبارہ بولیں۔" : "Didn't catch that — please speak again.");
        return;
      }
      // Show the recognized text so the user can correct it before sending.
      setText(transcript);
      setError(lang === "ur-PK" ? "تصدیق کے لیے بھیجیں یا درست کریں۔" : "Review the text, then press Send.");
    };
    rec.onerror = (e: any) => {
      setError(`Mic error: ${e.error}`);
      setListening(false);
    };
    rec.onend = () => setListening(false);

    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }, [lang]);

  const stopListening = useCallback(() => {
    recognitionRef.current?.stop();
    setListening(false);
  }, []);

  if (!unlocked) {
    return <PasswordGate onUnlock={() => setUnlocked(true)} />;
  }

  return (
    <main className="min-h-screen px-4 py-5">
      <audio ref={audioRef} preload="auto" />

      {/* Top bar */}
      <header className="max-w-[1400px] mx-auto flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <span className="text-xl font-bold neon-text">Basanti</span>
          <span className="text-xs px-2 py-0.5 rounded-full border border-[var(--neon-cyan)]/40 text-[var(--neon-cyan)]">
            AI Assistant
          </span>
        </div>
        <LangToggle lang={lang} setLang={setLang} />
      </header>

      <div className="app-grid">
        {/* ===== LEFT COLUMN ===== */}
        <aside className="col-left flex flex-col gap-4">
          <GreetingCard />
          <div className="glass glass-glow p-4">
            <h3 className="text-xs uppercase tracking-widest text-[var(--neon-cyan)] mb-3">AI Tools</h3>
            <div className="grid grid-cols-2 gap-2">
              {AI_TOOLS.map((t) => (
                <button
                  key={t.label}
                  onClick={() => setPendingPrompt(t.prompt)}
                  className="tool-btn px-3 py-2.5 text-left text-sm flex items-center gap-2"
                >
                  <span className="text-[var(--neon-purple)]">{t.icon}</span>
                  {t.label}
                </button>
              ))}
            </div>
            <h3 className="text-xs uppercase tracking-widest text-[var(--neon-cyan)] mt-4 mb-3">Shortcuts</h3>
            <div className="flex flex-col gap-2">
              {SHORTCUTS.map((s) => (
                <button
                  key={s.label}
                  onClick={() => setPendingPrompt(s.prompt)}
                  className="tool-btn px-3 py-2 text-left text-sm flex items-center gap-2"
                >
                  <span>{s.icon}</span>
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* ===== CENTER COLUMN ===== */}
        <section className="col-center flex flex-col gap-3">
          {/* Avatar */}
          <div className="flex flex-col items-center">
            <BasantiAvatar state={avatarState} size={180} />
            <div className="mt-1 text-sm text-[var(--neon-cyan)] neon-text">
              {listening ? "Listening…" : thinking ? "Thinking…" : speaking ? "Speaking…" : "Ready"}
            </div>
            {lastTiming && (
              <div className="text-[10px] opacity-50 font-mono mt-1 text-center">
                STT {lastTiming.sttMs ?? "–"}ms · Gemini TTFT {lastTiming.geminiTtftMs ?? "–"}ms · TTS{" "}
                {lastTiming.ttsMs ? lastTiming.ttsMs.join("+") : "–"}ms · first-audio {lastTiming.firstAudioMs ?? "–"}ms
              </div>
            )}
          </div>

          {/* Chat */}
          <div
            ref={scrollRef}
            className="chat-scroll glass p-4 overflow-y-auto min-h-[34vh] max-h-[46vh] flex flex-col gap-3"
          >
            {turns.length === 0 && !thinking && (
              <p className="text-center opacity-50 mt-8 text-sm">
                {lang === "ur-PK"
                  ? "ہیلو! میں بشنتی ہوں۔ بولیں یا ٹائپ کریں۔"
                  : "Hi! I'm Basanti. Tap the mic or type to talk to me."}
              </p>
            )}
            {turns.map((t, i) => (
              <div
                key={i}
                className={`max-w-[82%] px-4 py-2.5 rounded-2xl text-[15px] leading-relaxed ${
                  t.who === "you"
                    ? "self-end bg-[var(--neon-purple)]/25 border border-[var(--neon-purple)]/40 rounded-br-sm"
                    : "self-start bg-white/5 border border-[var(--neon-cyan)]/25 rounded-bl-sm"
                }`}
                dir={t.who === "basanti" && lang === "ur-PK" ? "rtl" : "ltr"}
              >
                {t.text}
                {t.streaming && <span className="stream-caret inline-block w-1.5 h-4 ml-1 align-middle bg-[var(--neon-cyan)]" />}
              </div>
            ))}
            {thinking && turns.every((t) => !t.streaming) && (
              <div className="self-start bg-white/5 border border-[var(--neon-cyan)]/25 px-4 py-2.5 rounded-2xl rounded-bl-sm">
                <span className="inline-flex gap-1">
                  <Dot /> <Dot /> <Dot />
                </span>
              </div>
            )}
          </div>

          {error && <p className="text-sm text-red-400 text-center">{error}</p>}

          {/* Mic + waveform + input */}
          <div className="glass glass-glow p-4 flex flex-col items-center gap-3">
            <div className="flex items-center gap-4 w-full">
              {/* Mic */}
              <button
                onClick={listening ? stopListening : startListening}
                className={`mic-btn shrink-0 w-16 h-16 rounded-full flex items-center justify-center text-2xl transition-transform active:scale-95 ${
                  listening ? "mic-btn--live" : ""
                }`}
                aria-label={listening ? "Stop" : "Speak"}
              >
                {listening ? "⏹" : "🎤"}
              </button>

              {/* Waveform */}
              <div className={`flex items-end gap-1 h-10 ${listening || speaking ? "wf-active" : ""}`}>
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
                  void send(text);
                }}
              >
                <input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={lang === "ur-PK" ? "یہاں ٹائپ کریں..." : "Type here..."}
                  dir={lang === "ur-PK" ? "rtl" : "ltr"}
                  className="flex-1 rounded-full px-4 py-3 bg-black/30 outline-none border border-[var(--neon-purple)]/30 focus:border-[var(--neon-cyan)]/60 transition-colors text-sm"
                />
                <button
                  type="submit"
                  disabled={!text.trim()}
                  className="px-5 rounded-full bg-gradient-to-r from-[var(--neon-purple)] to-[var(--neon-blue)] text-white disabled:opacity-40 text-sm font-medium"
                >
                  Send
                </button>
              </form>
            </div>
          </div>
        </section>

        {/* ===== RIGHT COLUMN ===== */}
        <aside className="col-right flex flex-col gap-4">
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

function LangToggle({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  return (
    <div className="flex rounded-full bg-white/5 border border-[var(--neon-purple)]/30 p-1 text-sm">
      <button
        onClick={() => setLang("en-US")}
        className={`px-3 py-1 rounded-full transition ${lang === "en-US" ? "bg-[var(--neon-purple)] text-white" : "opacity-70"}`}
      >
        EN
      </button>
      <button
        onClick={() => setLang("ur-PK")}
        className={`px-3 py-1 rounded-full transition ${lang === "ur-PK" ? "bg-[var(--neon-purple)] text-white" : "opacity-70"}`}
      >
        اردو
      </button>
    </div>
  );
}

function GreetingCard() {
  const [greeting, setGreeting] = useState("");
  useEffect(() => {
    const h = new Date().getHours();
    setGreeting(h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening");
  }, []);
  return (
    <div className="glass glass-glow p-4">
      <div className="text-xs uppercase tracking-widest text-[var(--neon-cyan)] mb-1">Welcome</div>
      <div className="text-lg font-semibold neon-text">{greeting}</div>
      <div className="text-sm opacity-70 mt-1">I'm Basanti, your voice assistant. How can I help today?</div>
    </div>
  );
}

function ClockCard() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!now) return <div className="glass p-4 h-24" />;
  const time = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const date = now.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
  return (
    <div className="glass glass-glow p-4 text-center">
      <div className="text-3xl font-bold neon-text font-mono tabular-nums">{time}</div>
      <div className="text-sm opacity-70 mt-1">{date}</div>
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
    <div className="glass glass-glow p-4">
      <div className="text-xs uppercase tracking-widest text-[var(--neon-cyan)] mb-2">Weather</div>
      {loading ? (
        <div className="text-sm opacity-60">Loading…</div>
      ) : err ? (
        <div className="text-sm text-red-400">{err}</div>
      ) : w && wl ? (
        <div className="flex items-center justify-between">
          <div>
            <div className="text-3xl font-bold">{w.tempC}°C</div>
            <div className="text-sm opacity-70">{w.city}</div>
            <div className="text-xs opacity-60">{wl.label} · {w.windKmh} km/h</div>
          </div>
          <div className="text-4xl">{wl.icon}</div>
        </div>
      ) : null}
      <form
        className="flex gap-2 mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          onCity(cityInput);
        }}
      >
        <input
          value={cityInput}
          onChange={(e) => setCityInput(e.target.value)}
          placeholder="Change city…"
          className="flex-1 rounded-full px-3 py-1.5 bg-black/30 outline-none border border-[var(--neon-purple)]/30 text-xs"
        />
        <button type="submit" className="px-3 rounded-full bg-[var(--neon-purple)]/40 text-xs">Go</button>
      </form>
    </div>
  );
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

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const t = input.trim();
    if (!t) return;
    onAdd(t);
    setInput("");
  };

  const remaining = todos.filter((t) => !t.done).length;

  return (
    <div className="glass glass-glow p-4 flex-1">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs uppercase tracking-widest text-[var(--neon-cyan)]">Today's To-Do</span>
        <span className="text-xs opacity-60">{remaining} left</span>
      </div>
      <form onSubmit={add} className="flex gap-2 mb-3">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Add a task…"
          className="flex-1 rounded-full px-3 py-1.5 bg-black/30 outline-none border border-[var(--neon-purple)]/30 text-sm"
        />
        <button type="submit" className="px-3 rounded-full bg-[var(--neon-purple)]/40 text-sm">+</button>
      </form>
      <div className="flex flex-col gap-1.5 max-h-48 overflow-y-auto chat-scroll">
        {todos.length === 0 && <p className="text-xs opacity-50 text-center py-4">No tasks yet.</p>}
        {todos.map((t) => (
          <div key={t.id} className="flex items-center gap-2 group">
            <button
              onClick={() => onToggle(t.id)}
              className={`w-5 h-5 rounded-md border flex items-center justify-center text-xs ${
                t.done
                  ? "bg-[var(--neon-cyan)]/30 border-[var(--neon-cyan)] text-[var(--neon-cyan)]"
                  : "border-[var(--neon-purple)]/40"
              }`}
            >
              {t.done ? "✓" : ""}
            </button>
            <span className={`flex-1 text-sm ${t.done ? "line-through opacity-40" : ""}`}>
              {t.text}
              {t.time && <span className="ml-2 text-[10px] opacity-60">⏰ {t.time}</span>}
            </span>
            <button
              onClick={() => onRemove(t.id)}
              className="opacity-0 group-hover:opacity-60 text-xs text-red-400"
              aria-label="Delete"
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function PasswordGate({ onUnlock }: { onUnlock: () => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: pw }),
      });
      const data = await res.json();
      if (res.ok && data.ok) onUnlock();
      else setErr(data.error || "Wrong password.");
    } catch {
      setErr("Network error.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center px-4">
      <form onSubmit={submit} className="glass glass-glow w-full max-w-sm p-8 flex flex-col gap-4">
        <div className="flex flex-col items-center gap-3">
          <BasantiAvatar state="idle" size={140} />
          <h1 className="text-xl font-bold neon-text">Basanti</h1>
          <p className="text-sm opacity-70">Enter the password to start.</p>
        </div>
        <input
          type="password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          placeholder="Password"
          autoFocus
          className="rounded-full px-4 py-3 bg-black/30 outline-none border border-[var(--neon-purple)]/30 focus:border-[var(--neon-cyan)]/60 text-center"
        />
        {err && <p className="text-sm text-red-400 text-center">{err}</p>}
        <button
          type="submit"
          disabled={busy || !pw}
          className="rounded-full py-3 bg-gradient-to-r from-[var(--neon-purple)] to-[var(--neon-blue)] text-white disabled:opacity-40"
        >
          {busy ? "Checking..." : "Unlock"}
        </button>
      </form>
    </main>
  );
}
