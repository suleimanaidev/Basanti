import { NextResponse } from "next/server";
import { getGeminiApiKey, getGroqApiKey } from "@/lib/env";
import {
  GROQ_MODELS,
  generateGroqOnce,
  toOpenAITools,
  type GroqMessage,
} from "@/lib/groq";
import {
  geminiCooldownRemainingMs,
  isGeminiCoolingDown,
  isGeminiQuotaStatus,
  isGeminiTransientStatus,
  markGeminiQuotaCooldown,
  simulatedGeminiStatus,
} from "@/lib/llm-router";

// Non-streaming LLM call that actually PERFORMS a scheduled task and returns
// the full result. Tries Gemini primary models first, then falls back to Groq.
// Both providers run the exact same server-side function-calling loop (to-do,
// weather, YouTube).

const GEMINI_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
  "gemini-flash-latest",
] as const;

export type TaskTodo = {
  id: string;
  text: string;
  done: boolean;
  title?: string;
  details?: string;
  status?: string;
  time?: string | null;
  scheduledAt?: string | null;
  result?: string | null;
  threadId?: string | null;
  startedAt?: number | null;
};

export type TaskWeather = {
  city: string;
  tempC: number;
  windKmh: number;
  code: number;
  isDay: boolean;
};

export type TaskRequest = {
  title: string;
  details?: string;
  context?: {
    lang?: "ur-PK" | "en-US";
    datetime: string; // ISO Asia/Karachi
    city: string | null;
    weather: TaskWeather | null;
    todos: TaskTodo[];
  };
};

// ---- Tool declarations (mirrors the chat tools + a YouTube search tool) ----
const FUNCTION_DECLARATIONS = [
  {
    name: "add_task",
    description: "Add a task to the to-do list (with optional schedule).",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short task title." },
        details: { type: "string", description: "Longer description / inputs." },
        scheduledAt: {
          type: "string",
          description: "ISO 8601 with +05:00 offset (Asia/Karachi), e.g. 2026-12-25T09:00:00+05:00.",
        },
        time: { type: "string", description: "Optional HH:MM 24h Asia/Karachi." },
      },
      required: ["title"],
    },
  },
  {
    name: "edit_task",
    description: "Edit an existing task identified by a substring match.",
    parameters: {
      type: "object",
      properties: {
        find: { type: "string", description: "Substring to find the task." },
        title: { type: "string", description: "New task title." },
        details: { type: "string", description: "New details." },
        time: { type: "string", description: "New time HH:MM 24h." },
      },
      required: ["find"],
    },
  },
  {
    name: "complete_task",
    description: "Mark a task as done.",
    parameters: {
      type: "object",
      properties: { find: { type: "string", description: "Substring to find the task." } },
      required: ["find"],
    },
  },
  {
    name: "count_tasks",
    description: "Count the tasks in the to-do list. No arguments.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "change_city",
    description: "Change the weather city and get its current weather.",
    parameters: {
      type: "object",
      properties: { city: { type: "string", description: "City name." } },
      required: ["city"],
    },
  },
  {
    name: "refresh_weather",
    description: "Refresh the current weather for the selected city. No arguments.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "search_youtube",
    description: "Search YouTube for videos matching a query and return titles + links.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "What to search for on YouTube." } },
      required: ["query"],
    },
  },
];

// ---- Server-side tool implementations ----
type ToolState = {
  todos: TaskTodo[];
  todosChanged: boolean;
  city: string | null;
  weather: TaskWeather | null;
  weatherChanged: boolean;
  cityChanged: boolean;
};

// Server-side weather cache (15 minutes per city) shared by task tool calls.
const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;
const weatherServerCache = new Map<string, { at: number; value: TaskWeather }>();

async function fetchWeatherServer(city?: string | null): Promise<TaskWeather | null> {
  const c = (city || "").trim() || "Lahore";
  const key = c.toLocaleLowerCase();
  const cached = weatherServerCache.get(key);
  if (cached && Date.now() - cached.at < WEATHER_CACHE_TTL_MS) return cached.value;
  try {
    const gRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(c)}&count=1&language=en&format=json`,
      { signal: AbortSignal.timeout(12000) }
    );
    if (!gRes.ok) return null;
    const gData = await gRes.json();
    const g = gData?.results?.[0];
    if (!g) return null;
    const wRes = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${g.latitude}&longitude=${g.longitude}&current=temperature_2m,wind_speed_10m,weather_code,is_day`,
      { signal: AbortSignal.timeout(12000) }
    );
    if (!wRes.ok) return null;
    const d = await wRes.json();
    const cur = d?.current;
    if (!cur) return null;
    const value: TaskWeather = {
      city: g.name,
      tempC: Math.round(cur.temperature_2m),
      windKmh: Math.round(cur.wind_speed_10m),
      code: cur.weather_code,
      isDay: cur.is_day === 1,
    };
    weatherServerCache.set(key, { at: Date.now(), value });
    return value;
  } catch {
    return null;
  }
}

function newServerTodo(title: string, details: string, scheduledAt: string | null, time: string | null): TaskTodo {
  return {
    id: Math.random().toString(36).slice(2) + Date.now().toString(36),
    text: title,
    title,
    details,
    scheduledAt,
    time,
    done: false,
    status: "pending",
    result: null,
    threadId: null,
    startedAt: null,
  };
}

async function executeServerTool(
  name: string,
  a: Record<string, any>,
  state: ToolState
): Promise<Record<string, unknown>> {
  switch (name) {
    case "add_task": {
      const title = String(a.title ?? a.text ?? "").trim();
      if (!title) return { ok: false, error: "No task title." };
      const details = a.details ? String(a.details).trim() : "";
      const scheduledAt = a.scheduledAt ? String(a.scheduledAt).trim() : null;
      const time = a.time ? String(a.time).trim() : null;
      state.todos = [newServerTodo(title, details, scheduledAt, time), ...state.todos];
      state.todosChanged = true;
      return { ok: true, title, details, scheduledAt, time };
    }
    case "edit_task": {
      const find = String(a.find ?? "").toLowerCase().trim();
      if (!find) return { ok: false, error: "Nothing to find." };
      const newTitle = a.title !== undefined ? String(a.title).trim() : undefined;
      const newDetails = a.details !== undefined ? String(a.details).trim() : undefined;
      const time = a.time !== undefined ? (a.time ? String(a.time).trim() : null) : undefined;
      let edited = false;
      state.todos = state.todos.map((t) => {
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
      if (edited) state.todosChanged = true;
      return edited ? { ok: true } : { ok: false, error: "Task not found." };
    }
    case "complete_task": {
      const find = String(a.find ?? "").toLowerCase().trim();
      if (!find) return { ok: false, error: "Nothing to find." };
      let completed = false;
      state.todos = state.todos.map((t) => {
        if (!completed && !t.done && (t.text.toLowerCase().includes(find) || (t.title ?? "").toLowerCase().includes(find))) {
          completed = true;
          return { ...t, done: true, status: "done" };
        }
        return t;
      });
      if (completed) state.todosChanged = true;
      return completed ? { ok: true } : { ok: false, error: "Task not found." };
    }
    case "count_tasks": {
      const total = state.todos.length;
      const done = state.todos.filter((t) => t.done || t.status === "done").length;
      const pending = state.todos.filter((t) => !t.done && t.status !== "done" && t.status !== "failed").length;
      return { ok: true, total, done, pending };
    }
    case "change_city": {
      const c = String(a.city ?? "").trim();
      if (!c) return { ok: false, error: "No city." };
      const w = await fetchWeatherServer(c);
      if (!w) return { ok: false, error: `Could not find weather for ${c}.` };
      state.weather = w;
      state.city = w.city;
      state.weatherChanged = true;
      state.cityChanged = true;
      return { ok: true, city: w.city, tempC: w.tempC, windKmh: w.windKmh, code: w.code, isDay: w.isDay };
    }
    case "refresh_weather": {
      const w = await fetchWeatherServer(state.city);
      if (!w) return { ok: false, error: "Could not refresh weather." };
      state.weather = w;
      state.city = w.city;
      state.weatherChanged = true;
      return { ok: true, city: w.city, tempC: w.tempC, windKmh: w.windKmh, code: w.code, isDay: w.isDay };
    }
    case "search_youtube": {
      const q = String(a.query ?? "").trim();
      if (!q) return { ok: false, error: "No search query." };
      // Load the YouTube search helper (and its cache) only when needed.
      const { searchYouTube } = await import("@/lib/youtube");
      return await searchYouTube(q);
    }
    default:
      return { ok: false, error: `Unknown tool: ${name}` };
  }
}

// ---- Prompt ----
function buildSystemPrompt(req: TaskRequest, state: ToolState, webSearch: boolean): string {
  const w = state.weather
    ? `موسم (${state.weather.city}): ${state.weather.tempC}°C، کوڈ ${state.weather.code}، ہوا ${state.weather.windKmh} کلومیٹر فی گھنٹہ، ${state.weather.isDay ? "دن" : "رات"}۔`
    : "موسم کا ڈیٹا دستیاب نہیں (ضرورت ہو تو refresh_weather یا change_city ٹول استعمال کریں)۔";
  const todos = state.todos.length
    ? state.todos
        .map((t, i) => `${i + 1}. ${t.title || t.text}${t.status ? ` [${t.status}]` : ""}${t.scheduledAt ? ` (${t.scheduledAt})` : ""}`)
        .join("\n")
    : "(کوئی ٹاسک نہیں)";
  const english = req.context?.lang !== "ur-PK";
  const languageRule = english
    ? "- Write all user-facing results and the spoken summary in natural English, even if the user spoke Urdu or Roman Urdu. Keep the tone warm, concise, and feminine."
    : "- جواب خالص اردو رسم الخط میں ہو (عربی/نستعلیق رسم الخط)۔ کبھی رومن اردو یا دیوناگری استعمال نہ کریں۔ صرف کوڈ اصل زبان میں رہے۔";
  const summaryRule = english
    ? "SUMMARY: one short English sentence (18 words maximum) that will be spoken."
    : "SUMMARY: ایک مختصر رومن اردو جملہ (زیادہ سے زیادہ 18 الفاظ) جو بول کر سنایا جائے گا اور نتیجے کا خلاصہ بتائے گا۔ SUMMARY لائن میں اردو رسم الخط استعمال نہ کریں۔";
  const webRule = webSearch
    ? "- تازہ/موجودہ معلومات (خبریں، آج کا حال، حالیہ واقعات، قیمتیں، نتائج وغیرہ) کے لیے Google Search استعمال کریں اور جو واقعی ملا وہی بتائیں۔"
    : "- اس وقت انٹرنیٹ سرچ دستیاب نہیں ہے۔ اگر ٹاسک کے لیے تازہ/موجودہ معلومات ضروری ہوں تو صاف لکھیں کہ آپ ابھی انٹرنیٹ سے چیک نہیں کر سکتیں؛ اندازہ یا من گھڑت معلومات ہرگز نہ دیں۔";
  return `آپ بسنتی ہیں، ایک ذہین اور مددگار وائس اسسٹنٹ۔ ایک شیڈول ٹاسک کا وقت آ گیا ہے۔ آپ کو یہ ٹاسک اب واقعی مکمل کرنا ہے اور حقیقی، مکمل نتیجہ دینا ہے — صرف یہ کہنا نہیں کہ "میں کروں گی"۔

موجودہ حالت:
- تاریخ/وقت (ایشیا/کراچی): ${req.context?.datetime ?? "نامعلوم"}
- منتخب شہر: ${state.city ?? "(کوئی نہیں)"}
- ${w}
- ٹاسک لسٹ:
${todos}

آپ کے پاس ٹولز ہیں: add_task، edit_task، complete_task، count_tasks (ٹاسک لسٹ)، change_city، refresh_weather (موسم)، search_youtube (یوٹیوب ویڈیوز تلاش کرنا)۔
${webRule}

سخت اصول:
- اصل اور مکمل نتیجہ تیار کریں: تحریر/مضمون/کیپشن مکمل لکھیں؛ خلاصہ اور ترجمہ پورا کریں؛ منصوبہ مکمل بنائیں؛ کوڈ/اسکرپٹ مکمل اور چلنے کے قابل لکھیں (کوڈ اصل پروگرامنگ زبان میں ہو)؛ سوالات کا مکمل جواب دیں۔
${languageRule}
- ہرگز جھوٹ یا دکھاوا نہ کریں۔ آپ فون کال نہیں کر سکتیں، ای میل/SMS/واٹس ایپ نہیں بھیج سکتیں، آن لائن ادائیگی/ٹرانسفر نہیں کر سکتیں، کسی سائٹ پر پوسٹ یا لاگ اِن نہیں کر سکتیں۔
- اگر ٹاسک کے لیے ایسا کوئی غیر منسلک کام درکار ہو تو: مکمل ڈرافٹ/تیار پیغام/ہدایات تیار کریں، صاف بتائیں کہ یہ آپ خود نہیں کر سکتیں اور صارف کو کیا آخری قدم کرنا ہوگا، اور STATUS: NEEDS_YOUR_ACTION لکھیں۔
- کسی چیز کو حذف کرنے یا بھیجنے سے پہلے صارف سے پوچھیں: delete_task ٹول استعمال نہ کریں؛ بجائے اس کے بتائیں کہ کیا حذف ہوگا اور اجازت مانگیں (STATUS: NEEDS_YOUR_ACTION)۔
- اگر ٹاسک واقعی مکمل ہو گیا ہو (نتیجہ تیار ہے، کوئی آخری قدم صارف کے لیے باقی نہیں) تو STATUS: DONE لکھیں۔
- ٹاسک مکمل ہونے تک خود کو مکمل شدہ نہ کہیں۔

جواب کے بالکل آخر میں یہ دو لائنیں لازمی لکھیں (ان کے علاوہ کچھ نہیں):
STATUS: DONE یا STATUS: NEEDS_YOUR_ACTION
${summaryRule}`;
}

function buildUserText(req: TaskRequest): string {
  return `شیڈول ٹاسک جو اب انجام دینا ہے:
عنوان: ${req.title}${req.details ? `\nتفصیل: ${req.details}` : ""}`;
}

function parseResult(raw: string, title: string): { text: string; status: "done" | "needs_review"; summary: string } {
  const statusMatch = raw.match(/STATUS\s*:\s*(DONE|NEEDS_YOUR_ACTION)/i);
  let status: "done" | "needs_review" = statusMatch && /NEEDS/i.test(statusMatch[1]) ? "needs_review" : "done";
  const summaryMatch = raw.match(/^\s*SUMMARY\s*:\s*(.+)$/im);
  let summary = summaryMatch ? summaryMatch[1].trim() : "";

  // Strip the trailing STATUS / SUMMARY lines from the displayed text.
  let text = raw
    .replace(/^\s*STATUS\s*:\s*(DONE|NEEDS_YOUR_ACTION)\s*$/gim, "")
    .replace(/^\s*SUMMARY\s*:\s*.+$/gim, "")
    .trim();
  if (!text) text = raw.trim();

  // If the model omitted the STATUS line entirely, be conservative for tasks
  // that ask to send/call/pay/delete something (those need the user).
  if (!statusMatch) {
    if (/\b(send|call|pay|transfer|post|delete|bhej|bhejo|ادائیگی|بھیج|کال|حذف)\b/i.test(title)) {
      status = "needs_review";
    }
  }

  if (!summary) {
    // Fallback: first sentence of the result, trimmed to a speakable length.
    const firstLine = text.split(/\n+/).map((l) => l.replace(/[#*_`>-]/g, "").trim()).find(Boolean) || "";
    const sentence = firstLine.split(/(?<=[۔.!?؟])\s/)[0] || firstLine;
    summary = sentence.slice(0, 140).trim();
  }
  // Deepgram's Urdu TTS speaks Roman Urdu, not Urdu script.
  if (/[\u0600-\u06FF]/.test(summary)) {
    summary = status === "needs_review"
      ? "Task tayyar hai — aap ko aakhri qadam karna hoga."
      : "Task mukammal ho gaya.";
  }
  if (status === "needs_review" && summary && !/aap|qadam|zaroorat|ijazat|tasdeeq|muntazir/i.test(summary)) {
    summary = `${summary} — aap ko aakhri qadam karna hoga.`.slice(0, 180);
  }
  return { text, status, summary };
}

// ---- Gemini calls ----
type GenResult = { ok: true; data: any } | { ok: false; status: number; detail: string };

async function generateOnce(model: string, key: string, payload: unknown): Promise<GenResult> {
  const simulated = simulatedGeminiStatus();
  if (simulated) {
    return { ok: false, status: simulated, detail: "Simulated Gemini failure (LLM_SIMULATE_GEMINI_STATUS)." };
  }
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(60000),
      }
    );
    if (!res.ok) {
      return { ok: false, status: res.status, detail: await res.text().catch(() => "") };
    }
    const data = await res.json();
    return { ok: true, data };
  } catch (e) {
    // Network error / timeout -> transient (retry once, then Groq).
    return { ok: false, status: 0, detail: String(e) };
  }
}

// Quota/429 switches to Groq immediately (no retry). 503/timeout is retried
// exactly once, then the caller falls back to Groq.
async function generateWithRetry(model: string, key: string, payload: unknown): Promise<GenResult> {
  let last = await generateOnce(model, key, payload);
  if (last.ok) return last;
  if (isGeminiQuotaStatus(last.status)) {
    markGeminiQuotaCooldown();
    return last;
  }
  if (isGeminiTransientStatus(last.status)) {
    last = await generateOnce(model, key, payload);
    if (!last.ok && isGeminiQuotaStatus(last.status)) markGeminiQuotaCooldown();
  }
  return last;
}

// Google Search grounding is not available on the free tier for this key
// (requests with the google_search tool return 429 RESOURCE_EXHAUSTED). Once
// detected, stop trying it and run tools-only (the prompt then tells the model
// to say it cannot check current information instead of guessing).
let groundingUnavailable = false;

type ModelRun =
  | {
      ok: true;
      text: string;
      groundingUsed: boolean;
      toolCalls: string[];
      webSearch: boolean;
      state: ToolState;
    }
  | { ok: false; status: number; detail: string; state: ToolState };

async function runModel(
  model: string,
  key: string,
  req: TaskRequest,
  initialState: ToolState
): Promise<ModelRun> {
  const state = { ...initialState };
  const contents: { role: string; parts: unknown[] }[] = [
    { role: "user", parts: [{ text: buildUserText(req) }] },
  ];
  // "both" = functions + Google Search grounding, "functions" = functions only,
  // "none" = no tools. Downgrade automatically if the model/plan rejects a mode.
  let toolsMode: "both" | "functions" | "none" = groundingUnavailable ? "functions" : "both";
  const toolCalls: string[] = [];
  let groundingUsed = false;
  const MAX_STEPS = 8;
  let step = 0;

  while (step < MAX_STEPS) {
    const payload: Record<string, unknown> = {
      system_instruction: { parts: [{ text: buildSystemPrompt(req, state, toolsMode === "both") }] },
      contents,
      generationConfig: { temperature: 0.7, maxOutputTokens: 4096 },
    };
    if (toolsMode === "both") {
      payload.tools = [{ google_search: {} }, { functionDeclarations: FUNCTION_DECLARATIONS }];
    } else if (toolsMode === "functions") {
      payload.tools = [{ functionDeclarations: FUNCTION_DECLARATIONS }];
    }

    // With grounding enabled, don't burn retries on 429/400 — drop Google
    // Search first (free plan doesn't include it) and continue tools-only.
    const r = toolsMode === "both" ? await generateOnce(model, key, payload) : await generateWithRetry(model, key, payload);
    if (!r.ok) {
      if (toolsMode === "both" && (r.status === 429 || r.status === 400 || r.status === 404)) {
        groundingUnavailable = true;
        console.log(`[task] google_search grounding unavailable (${r.status}); continuing without web search`);
        toolsMode = "functions";
        continue;
      }
      // Tool/function combination rejected -> drop tools as a last resort.
      if (
        r.status === 400 &&
        toolsMode === "functions" &&
        /tool|function|unsupported|not supported/i.test(r.detail)
      ) {
        toolsMode = "none";
        continue;
      }
      return { ok: false, status: r.status, detail: r.detail, state };
    }

    const cand = r.data?.candidates?.[0];
    const parts: any[] = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
    if (cand?.groundingMetadata) groundingUsed = true;

    const fcParts = parts.filter((p) => p && p.functionCall && p.functionCall.name);
    if (fcParts.length > 0 && toolsMode !== "none") {
      // Replay the model turn (with thoughtSignature etc.) then the tool results.
      contents.push({ role: "model", parts });
      const responses: unknown[] = [];
      for (const p of fcParts) {
        const fc = p.functionCall as { name: string; args?: Record<string, any>; id?: string };
        let result: Record<string, unknown>;
        try {
          result = await executeServerTool(fc.name, fc.args || {}, state);
        } catch (e) {
          result = { ok: false, error: String(e).slice(0, 120) };
        }
        toolCalls.push(fc.name);
        responses.push({
          functionResponse: {
            name: fc.name,
            ...(fc.id ? { id: fc.id } : {}),
            response: result,
          },
        });
      }
      contents.push({ role: "user", parts: responses });
      step++;
      continue;
    }

    const text = parts
      .filter((p) => typeof p?.text === "string")
      .map((p) => p.text as string)
      .join("")
      .trim();
    if (!text) {
      return { ok: false, status: 0, detail: "Empty response.", state };
    }
    return { ok: true, text, groundingUsed, toolCalls, webSearch: toolsMode === "both", state };
  }

  return { ok: false, status: 0, detail: "Too many tool steps.", state };
}

async function runGroqModel(
  model: string,
  apiKey: string,
  req: TaskRequest,
  initialState: ToolState
): Promise<ModelRun> {
  const state = { ...initialState };
  const openaiTools = toOpenAITools(FUNCTION_DECLARATIONS);
  const messages: GroqMessage[] = [
    { role: "system", content: buildSystemPrompt(req, state, false) },
    { role: "user", content: buildUserText(req) },
  ];
  const toolCalls: string[] = [];
  const MAX_STEPS = 8;

  for (let step = 0; step < MAX_STEPS; step++) {
    // Keep system prompt refreshed with latest tool state (todos/weather).
    messages[0] = { role: "system", content: buildSystemPrompt(req, state, false) };
    const r = await generateGroqOnce(model, apiKey, messages, openaiTools);
    if (!r.ok) {
      return { ok: false, status: r.status, detail: r.detail, state };
    }
    const msg = r.data?.choices?.[0]?.message;
    const tcs: any[] = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];

    if (tcs.length > 0) {
      messages.push({
        role: "assistant",
        content: typeof msg?.content === "string" ? msg.content : null,
        tool_calls: tcs,
      });
      for (const tc of tcs) {
        const fnName = tc?.function?.name;
        if (!fnName) continue;
        let args: Record<string, any> = {};
        if (typeof tc.function?.arguments === "string" && tc.function.arguments.trim()) {
          try {
            args = JSON.parse(tc.function.arguments);
          } catch {
            args = {};
          }
        }
        let result: Record<string, unknown>;
        try {
          result = await executeServerTool(fnName, args, state);
        } catch (e) {
          result = { ok: false, error: String(e).slice(0, 120) };
        }
        toolCalls.push(fnName);
        messages.push({
          role: "tool",
          tool_call_id: tc.id || `call_${step}_${fnName}`,
          content: JSON.stringify(result),
        });
      }
      continue;
    }

    const text = typeof msg?.content === "string" ? msg.content.trim() : "";
    if (!text) {
      return { ok: false, status: 0, detail: "Empty response from Groq.", state };
    }
    return { ok: true, text, groundingUsed: false, toolCalls, webSearch: false, state };
  }

  return { ok: false, status: 0, detail: "Too many tool steps.", state };
}

export async function POST(request: Request) {
  const GEMINI_API_KEY = getGeminiApiKey();
  const GROQ_API_KEY = getGroqApiKey();
  if (!GEMINI_API_KEY && !GROQ_API_KEY) {
    return NextResponse.json(
      { error: "Neither GEMINI_API_KEY nor GROQ_API_KEY is set on the server." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }

  let body: TaskRequest;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid request." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!body.title || !body.title.trim()) {
    return NextResponse.json(
      { error: "No task title." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const initialState: ToolState = {
    todos: Array.isArray(body.context?.todos) ? body.context!.todos : [],
    todosChanged: false,
    city: body.context?.city ?? null,
    weather: body.context?.weather ?? null,
    weatherChanged: false,
    cityChanged: false,
  };

  const t0 = performance.now();
  let lastStatus = 0;
  let lastDetail = "";

  // 1. Primary LLM: Gemini (skipped while cooling down after a quota/429)
  if (GEMINI_API_KEY && isGeminiCoolingDown()) {
    console.log(
      `[task] Gemini cooling down (${Math.ceil(geminiCooldownRemainingMs() / 1000)}s left) — using Groq`
    );
  } else if (GEMINI_API_KEY) {
    for (const model of GEMINI_MODELS) {
      const run = await runModel(model, GEMINI_API_KEY, body, initialState);
      if (run.ok) {
        const parsed = parseResult(run.text, body.title);
        const ms = Math.round(performance.now() - t0);
        console.log(
          `[task] gemini ${model} status=${parsed.status} ms=${ms} len=${parsed.text.length} tools=${run.toolCalls.join(",") || "-"} grounding=${run.groundingUsed}`
        );
        return NextResponse.json({
          ok: true,
          provider: "gemini",
          model,
          text: parsed.text,
          status: parsed.status,
          summary: parsed.summary,
          ms,
          tools: run.toolCalls,
          grounding: run.groundingUsed,
          ...(run.state.todosChanged ? { todos: run.state.todos } : {}),
          ...(run.state.weatherChanged ? { weather: run.state.weather, city: run.state.city } : {}),
        }, { headers: { "Cache-Control": "no-store" } });
      }
      lastStatus = run.status;
      lastDetail = run.detail;
      console.log(`[task] gemini ${model} failed (${run.status}) ${String(run.detail).slice(0, 120)}`);
      if (isGeminiQuotaStatus(run.status)) {
        markGeminiQuotaCooldown();
        break;
      }
      if (run.status === 401 || run.status === 403) break;
      if (isGeminiTransientStatus(run.status)) break; // retried once already -> Groq
    }
  }

  // 2. Fallback LLM: Groq (after Gemini)
  if (GROQ_API_KEY) {
    console.log(`[task] falling back to Groq LLM (after Gemini status=${lastStatus})`);
    for (const model of GROQ_MODELS) {
      const run = await runGroqModel(model, GROQ_API_KEY, body, initialState);
      if (run.ok) {
        const parsed = parseResult(run.text, body.title);
        const ms = Math.round(performance.now() - t0);
        console.log(
          `[task] groq ${model} status=${parsed.status} ms=${ms} len=${parsed.text.length} tools=${run.toolCalls.join(",") || "-"}`
        );
        return NextResponse.json({
          ok: true,
          provider: "groq",
          model,
          text: parsed.text,
          status: parsed.status,
          summary: parsed.summary,
          ms,
          tools: run.toolCalls,
          grounding: false,
          ...(run.state.todosChanged ? { todos: run.state.todos } : {}),
          ...(run.state.weatherChanged ? { weather: run.state.weather, city: run.state.city } : {}),
        }, { headers: { "Cache-Control": "no-store" } });
      }
      lastStatus = run.status;
      lastDetail = run.detail;
      console.log(`[task] groq ${model} failed (${run.status}) ${String(run.detail).slice(0, 120)}`);
      if (run.status === 401 || run.status === 403) break;
    }
  }

  console.log(`[task] all models failed. last=${lastStatus}`);
  return NextResponse.json(
    { error: "Task execution failed.", detail: `(${lastStatus}) ${String(lastDetail).slice(0, 300)}` },
    { status: lastStatus === 429 || lastStatus === 503 ? 429 : 502, headers: { "Cache-Control": "no-store" } }
  );
}
