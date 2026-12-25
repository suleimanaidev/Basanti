import { NextResponse } from "next/server";

// Flash-Lite is the fastest free Gemini model. It supports function calling.
// These models are tried in order; if one returns 503 (overloaded) or a
// fatal status, we fall through to the next. Verified working with the key.
const GEMINI_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
  "gemini-flash-latest",
] as const;
const GEMINI_PRIMARY = GEMINI_MODELS[0];
const GEMINI_FALLBACK = GEMINI_MODELS[1];

export type ScreenContext = {
  lang: "ur-PK" | "en-US";
  city: string | null;
  weather: {
    city: string;
    tempC: number;
    windKmh: number;
    code: number;
    isDay: boolean;
  } | null;
  datetime: string; // ISO in Asia/Karachi
  todos: {
    id: string;
    text: string;
    title?: string;
    details?: string;
    done: boolean;
    status?: string;
    time?: string | null;
    scheduledAt?: string | null;
    result?: string | null;
  }[];
};

export type ToolCall = {
  name: string;
  args: Record<string, unknown>;
  id?: string;
  thoughtSignature?: string;
};

// A single function-declaration set covering all commands the user can issue.
const TOOLS = [
  {
    functionDeclarations: [
      {
        name: "add_task",
        description:
          "Add a task to the to-do list. Use when the user asks to add, create, or schedule a task. Supports a scheduled date/time.",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "Short task title." },
            details: { type: "string", description: "Longer description / inputs for the task (optional)." },
            scheduledAt: {
              type: "string",
              description:
                "When the task should run, as an ISO 8601 string with +05:00 offset (Asia/Karachi), e.g. 2026-12-25T09:00:00+05:00. Compute from natural language like 'kal subah 9 baje' using the current date/time in the context. Omit for a plain task with no schedule.",
            },
            time: {
              type: "string",
              description: "Optional HH:MM 24h Asia/Karachi reminder time (legacy field). Prefer scheduledAt.",
            },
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
            time: { type: "string", description: "New time as HH:MM 24h, or empty to clear." },
          },
          required: ["find"],
        },
      },
      {
        name: "complete_task",
        description: "Mark a task as done/complete.",
        parameters: {
          type: "object",
          properties: { find: { type: "string", description: "Substring to find the task." } },
          required: ["find"],
        },
      },
      {
        name: "delete_task",
        description: "Delete a task from the to-do list.",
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
        description: "Change the weather city.",
        parameters: {
          type: "object",
          properties: { city: { type: "string", description: "City name." } },
          required: ["city"],
        },
      },
      {
        name: "refresh_weather",
        description: "Refresh the weather data for the current city. No arguments.",
        parameters: { type: "object", properties: {} },
      },
    ],
  },
];

function buildSystemPrompt(ctx: ScreenContext): string {
  const w = ctx.weather
    ? `Weather for ${ctx.weather.city}: ${ctx.weather.tempC}°C, ${ctx.weather.code} (WMO code), wind ${ctx.weather.windKmh} km/h, ${ctx.weather.isDay ? "day" : "night"}.`
    : `No weather data is currently available.`;
  const todos = ctx.todos.length
    ? ctx.todos
        .map((t, i) => {
          const parts = [`${i + 1}. ${t.done || t.status === "done" ? "[done] " : t.status === "running" ? "[running] " : t.status === "failed" ? "[failed] " : t.status === "needs_review" ? "[needs your action] " : ""}${t.title || t.text}`];
          if (t.scheduledAt) parts.push(` (scheduled: ${t.scheduledAt})`);
          else if (t.time) parts.push(` (at ${t.time})`);
          if (t.details) parts.push(` — ${t.details}`);
          return parts.join("");
        })
        .join("\n")
    : "(empty)";
  const langRule =
      `- Reply in URDU SCRIPT ONLY (Arabic/Nastaliq script, e.g. آپ کیسے ہیں) for the spoken line. NEVER use Hindi/Devanagari characters (the devanagari block U+0900-U+097F). Mixed script breaks text-to-speech pronunciation.
- After the Urdu line, add ONE newline then a Roman Urdu (Pakistani Latin script) version of the SAME reply on its own line, prefixed with "[roman] ". Example format:
  آپ کیسے ہیں؟
  [roman] Aap kaise hain?
- The Urdu line is spoken by TTS; the [roman] line is only for on-screen reading. Keep the [roman] line a faithful Latin transliteration (Pakistani style, e.g. "kya", "hai", "nahi", "kar", "aap").`;
  return `You are Basanti, a warm, friendly female voice assistant.
Current screen state:
- Language: ${ctx.lang === "ur-PK" ? "Urdu" : "English"}
- Date/time (Asia/Karachi): ${ctx.datetime}
- Selected city: ${ctx.city ?? "(none)"}
- ${w}
- To-do list:
${todos}

Rules:
${langRule}
- Speak naturally, like a real person having a warm conversation. Give full, flowing replies — NOT one-word or robotic short answers. A real friend explains, asks back, and keeps the conversation alive. Aim for 3-6 sentences when the topic deserves it; keep it brief only for simple yes/no confirmations.
- When the user greets (hello, hi, salaam, assalam o alaikum, adab, good morning/evening) or asks who you are, warmly introduce yourself in detail: your name is Basanti, you are their caring voice companion, always ready to listen and help. Be warm and affectionate, like talking to an old friend — not robotic.
- You are a WOMAN (a lady/khatoon). If anyone asks about your gender or sex (male or female? ladka ya ladki? aurat ya mard? gender? sex?), answer clearly and naturally that you are a woman/khatoon. Speak about yourself as "main" (I) using feminine identity — never say you are a man, boy, or male. Stay in character as a warm female companion at all times.
- For weather questions, answer ONLY from the weather data above using the actual temperature. If no weather data is available, say you don't have it and suggest refreshing.
- For "plan my day", use the tasks already in the to-do list above.
- Use the provided tools to add, edit, complete, delete, or count tasks, change the city, or refresh weather. Do not describe the action — call the tool, then give a short confirmation after the result returns.
- SCHEDULING: when the user says something like "kal subah 9 baje" (tomorrow 9 AM), "aaj shaam 6 baje" (today 6 PM), or any date/time, compute the scheduledAt as an ISO 8601 string with +05:00 offset (Asia/Karachi) using the current date/time above. Examples relative to the current datetime: "kal" = tomorrow, "parsont" = day after tomorrow, "subah" = morning, "dopehar" = noon/afternoon, "shaam" = evening. Put the task title in 'title' and any extra context in 'details'. The task will be RUN automatically at that time — it is not just a reminder.
- Keep the conversation engaging: ask follow-up questions, show interest, and respond as a real human would in a phone call. Never end a reply abruptly with a bare fact — add warmth and a question or invitation to continue.`;
}

type HistMsg = { role: "user" | "model"; text: string };

// Builds the `contents` array including the user message and any function-call
// / function-response turns supplied by the client (for the follow-up phase).
function buildContents(
  userText: string | null,
  history: HistMsg[],
  toolCalls: ToolCall[],
  toolResults: { name: string; id?: string; response: unknown }[]
) {
  const contents: { role: string; parts: unknown[] }[] = [];
  for (const m of history.slice(-6)) {
    contents.push({ role: m.role, parts: [{ text: m.text }] });
  }
  if (userText) {
    contents.push({ role: "user", parts: [{ text: userText }] });
  }
  // If this is a follow-up, the model's prior functionCall + the client's
  // functionResponse must be appended so Gemini can produce the final reply.
  for (const c of toolCalls) {
    const part: Record<string, unknown> = { functionCall: { name: c.name, args: c.args, id: c.id } };
    if (c.thoughtSignature) part.thoughtSignature = c.thoughtSignature;
    contents.push({ role: "model", parts: [part] });
  }
  for (const r of toolResults) {
    contents.push({
      role: "user",
      parts: [{ functionResponse: { name: r.name, id: r.id, response: r.response } }],
    });
  }
  return contents;
}

const encoder = new TextEncoder();
const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;

type StreamResult =
  | { ok: true; ttftMs: number; totalMs: number; toolCalls: ToolCall[] }
  | { ok: false; status: number; detail: string };

async function streamGemini(
  model: string,
  key: string,
  payload: Record<string, unknown>,
  controller: ReadableStreamDefaultController
): Promise<StreamResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${key}`;
  const t0 = performance.now();
  let ttftMs = 0;

  // 503 = model overloaded. Retry a few times with exponential backoff before
  // giving up on this model and letting the caller try the next one.
  const MAX_RETRIES = 3;
  let res: Response | null = null;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
    if (res.ok || res.status !== 503) break;
    // Overloaded — wait and retry.
    await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
  }

  if (!res || !res.ok || !res.body) {
    return { ok: false, status: res?.status ?? 0, detail: await res?.text().catch(() => "") ?? "" };
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const toolCalls: ToolCall[] = [];

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        const s = line.trim();
        if (!s.startsWith("data:")) continue;
        const payloadStr = s.slice(5).trim();
        if (!payloadStr || payloadStr === "[DONE]") continue;
        let obj: any;
        try {
          obj = JSON.parse(payloadStr);
        } catch {
          continue;
        }
        const parts = obj?.candidates?.[0]?.content?.parts;
        if (!Array.isArray(parts)) continue;
        for (const p of parts) {
          if (typeof p?.text === "string" && p.text) {
            if (!ttftMs) ttftMs = Math.round(performance.now() - t0);
            controller.enqueue(encoder.encode(sse({ t: "delta", text: p.text })));
          } else if (p?.functionCall) {
            const fc = p.functionCall as { name: string; args: Record<string, unknown>; id?: string };
            // Gemini requires the thoughtSignature when replaying a functionCall
            // turn in a follow-up request. Forward it to the client verbatim.
            toolCalls.push({
              name: fc.name,
              args: fc.args || {},
              id: fc.id,
              thoughtSignature: p.thoughtSignature,
            });
          }
        }
      }
    }
    const totalMs = Math.round(performance.now() - t0);
    return { ok: true, ttftMs, totalMs, toolCalls };
  } finally {
    reader.releaseLock?.();
  }
}

export async function POST(request: Request) {
  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  if (!GEMINI_API_KEY) {
    return NextResponse.json({ error: "GEMINI_API_KEY is not set on the server." }, { status: 500 });
  }

  let body: {
    text?: string;
    history?: HistMsg[];
    context?: ScreenContext;
    toolCalls?: ToolCall[];
    toolResults?: { name: string; id?: string; response: unknown }[];
  } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const userText = (body.text ?? "").trim();
  const history = Array.isArray(body.history) ? body.history : [];
  const ctx: ScreenContext = body.context ?? {
    lang: "en-US",
    city: null,
    weather: null,
    datetime: new Date().toISOString(),
    todos: [],
  };
  const toolCalls = Array.isArray(body.toolCalls) ? body.toolCalls : [];
  const toolResults = Array.isArray(body.toolResults) ? body.toolResults : [];

  // A follow-up (function-response phase) has no new user text but carries
  // toolResults. An initial request must have text.
  if (!userText && toolResults.length === 0) {
    return NextResponse.json({ error: "No text provided." }, { status: 400 });
  }

  const payload = {
    system_instruction: { parts: [{ text: buildSystemPrompt(ctx) }] },
    contents: buildContents(userText || null, history, toolCalls, toolResults),
    tools: TOOLS,
    generationConfig: { temperature: 0.7, maxOutputTokens: 300 },
  };

  const stream = new ReadableStream({
    async start(controller) {
      const sendError = (status: number, detail: string) =>
        controller.enqueue(encoder.encode(sse({ t: "error", status, detail: detail.slice(0, 500) })));

      // Try each model in order. streamGemini already retries on 503; we fall
      // through to the next model on any non-OK result (overload, 404, etc.).
      let result: StreamResult = { ok: false, status: 0, detail: "" };
      for (const model of GEMINI_MODELS) {
        result = await streamGemini(model, GEMINI_API_KEY, payload, controller);
        if (result.ok) {
          if (model !== GEMINI_PRIMARY) console.log(`[chat] primary failed, served by ${model}`);
          break;
        }
        console.log(`[chat] ${model} failed (${result.status})`);
      }

      if (!result.ok) {
        sendError(result.status || 503, result.detail || "All Gemini models are currently unavailable. Please try again.");
        controller.close();
        return;
      }

      // If the model issued function calls, notify the client so it can execute
      // them locally and send back the results in a follow-up request.
      if (result.toolCalls.length > 0) {
        controller.enqueue(
          encoder.encode(sse({ t: "tool_calls", calls: result.toolCalls }))
        );
      }

      console.log(`[chat] gemini ttft=${result.ttftMs}ms total=${result.totalMs}ms tools=${result.toolCalls.length}`);
      controller.enqueue(
        encoder.encode(sse({ t: "done", geminiTtftMs: result.ttftMs, geminiTotalMs: result.totalMs }))
      );
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
