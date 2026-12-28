import { NextResponse } from "next/server";

// Non-streaming Gemini call that actually PERFORMS a scheduled task and
// returns the full result. The model can call tools (to-do, weather, YouTube)
// in a server-side function-calling loop; Google Search grounding is used for
// current information when the model/plan supports it, otherwise the model is
// told to say it cannot check.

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

async function fetchWeatherServer(city?: string | null): Promise<TaskWeather | null> {
  try {
    const c = (city || "").trim() || "Lahore";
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
    return {
      city: g.name,
      tempC: Math.round(cur.temperature_2m),
      windKmh: Math.round(cur.wind_speed_10m),
      code: cur.weather_code,
      isDay: cur.is_day === 1,
    };
  } catch {
    return null;
  }
}

function extractBalancedJson(html: string, marker: string): unknown | null {
  const idx = html.indexOf(marker);
  if (idx < 0) return null;
  const start = html.indexOf("{", idx + marker.length);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

async function searchYouTube(query: string): Promise<Record<string, unknown>> {
  try {
    const res = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en`,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(12000),
      }
    );
    if (!res.ok) return { ok: false, error: `YouTube returned ${res.status}.` };
    const html = await res.text();
    const data = extractBalancedJson(html, "ytInitialData");
    if (!data) return { ok: false, error: "Could not read YouTube results." };
    const results: { title: string; url: string; channel?: string; duration?: string }[] = [];
    const walk = (node: any) => {
      if (!node || typeof node !== "object" || results.length >= 5) return;
      if (node.videoRenderer) {
        const v = node.videoRenderer;
        const title =
          v.title?.runs?.map((r: any) => r.text).join("") || v.title?.simpleText || "";
        if (v.videoId && title) {
          results.push({
            title,
            url: `https://www.youtube.com/watch?v=${v.videoId}`,
            channel: v.ownerText?.runs?.[0]?.text,
            duration: v.lengthText?.simpleText,
          });
        }
        return;
      }
      for (const k of Object.keys(node)) walk(node[k]);
    };
    walk(data);
    if (!results.length) return { ok: false, error: "No YouTube results found." };
    return { ok: true, results };
  } catch (e) {
    return { ok: false, error: `YouTube search failed: ${String(e).slice(0, 100)}` };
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
- جواب خالص اردو رسم الخط میں ہو (عربی/نستعلیق رسم الخط)۔ کبھی رومن اردو یا دیوناگری استعمال نہ کریں۔ صرف کوڈ اصل زبان میں رہے۔
- ہرگز جھوٹ یا دکھاوا نہ کریں۔ آپ فون کال نہیں کر سکتیں، ای میل/SMS/واٹس ایپ نہیں بھیج سکتیں، آن لائن ادائیگی/ٹرانسفر نہیں کر سکتیں، کسی سائٹ پر پوسٹ یا لاگ اِن نہیں کر سکتیں۔
- اگر ٹاسک کے لیے ایسا کوئی غیر منسلک کام درکار ہو تو: مکمل ڈرافٹ/تیار پیغام/ہدایات تیار کریں، صاف بتائیں کہ یہ آپ خود نہیں کر سکتیں اور صارف کو کیا آخری قدم کرنا ہوگا، اور STATUS: NEEDS_YOUR_ACTION لکھیں۔
- کسی چیز کو حذف کرنے یا بھیجنے سے پہلے صارف سے پوچھیں: delete_task ٹول استعمال نہ کریں؛ بجائے اس کے بتائیں کہ کیا حذف ہوگا اور اجازت مانگیں (STATUS: NEEDS_YOUR_ACTION)۔
- اگر ٹاسک واقعی مکمل ہو گیا ہو (نتیجہ تیار ہے، کوئی آخری قدم صارف کے لیے باقی نہیں) تو STATUS: DONE لکھیں۔
- ٹاسک مکمل ہونے تک خود کو مکمل شدہ نہ کہیں۔

جواب کے بالکل آخر میں یہ دو لائنیں لازمی لکھیں (ان کے علاوہ کچھ نہیں):
STATUS: DONE یا STATUS: NEEDS_YOUR_ACTION
SUMMARY: ایک مختصر اردو جملہ (زیادہ سے زیادہ 18 الفاظ) جو بول کر سنایا جائے گا اور نتیجے کا خلاصہ بتائے۔`;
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
  if (status === "needs_review" && summary && !/آپ|ضرورت|قدم|اجازت|تصدیق|منتظر/.test(summary)) {
    summary = `${summary} — اس کے لیے آپ کو آخری قدم کرنا ہوگا۔`.slice(0, 180);
  }
  return { text, status, summary };
}

// ---- Gemini calls ----
type GenResult = { ok: true; data: any } | { ok: false; status: number; detail: string };

async function generateOnce(model: string, key: string, payload: unknown): Promise<GenResult> {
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
    return { ok: false, status: 0, detail: String(e) };
  }
}

// Retry 429 (rate/quota) and 503 (overloaded) with short backoff.
async function generateWithRetry(model: string, key: string, payload: unknown): Promise<GenResult> {
  const MAX_ATTEMPTS = 3;
  let last: GenResult = { ok: false, status: 0, detail: "" };
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    last = await generateOnce(model, key, payload);
    if (last.ok) return last;
    if (last.status !== 429 && last.status !== 503) return last;
    if (attempt < MAX_ATTEMPTS - 1) {
      await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
    }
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
  const state = initialState;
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

export async function POST(request: Request) {
  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  if (!GEMINI_API_KEY) {
    return NextResponse.json({ error: "GEMINI_API_KEY is not set on the server." }, { status: 500 });
  }

  let body: TaskRequest;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  if (!body.title || !body.title.trim()) {
    return NextResponse.json({ error: "No task title." }, { status: 400 });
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

  for (const model of GEMINI_MODELS) {
    const run = await runModel(model, GEMINI_API_KEY, body, initialState);
    if (run.ok) {
      const parsed = parseResult(run.text, body.title);
      const ms = Math.round(performance.now() - t0);
      console.log(
        `[task] ${model} status=${parsed.status} ms=${ms} len=${parsed.text.length} tools=${run.toolCalls.join(",") || "-"} grounding=${run.groundingUsed}`
      );
      return NextResponse.json({
        ok: true,
        text: parsed.text,
        status: parsed.status,
        summary: parsed.summary,
        ms,
        tools: run.toolCalls,
        grounding: run.groundingUsed,
        ...(run.state.todosChanged ? { todos: run.state.todos } : {}),
        ...(run.state.weatherChanged ? { weather: run.state.weather, city: run.state.city } : {}),
      });
    }
    lastStatus = run.status;
    lastDetail = run.detail;
    console.log(`[task] ${model} failed (${run.status}) ${String(run.detail).slice(0, 120)}`);
    if (run.status === 401 || run.status === 403) break;
    // 429/503 are account/model-wide; try the next model.
  }

  console.log(`[task] all models failed. last=${lastStatus}`);
  return NextResponse.json(
    { error: "Task execution failed.", detail: `(${lastStatus}) ${String(lastDetail).slice(0, 300)}` },
    { status: lastStatus === 429 || lastStatus === 503 ? 429 : 502 }
  );
}
