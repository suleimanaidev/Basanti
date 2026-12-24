import { NextResponse } from "next/server";

// Flash-Lite is the fastest free Gemini model. It supports function calling.
const GEMINI_PRIMARY = "gemini-flash-lite-latest";
const GEMINI_FALLBACK = "gemini-3.5-flash-lite";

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
  todos: { id: string; text: string; done: boolean; time?: string | null }[];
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
          "Add a task to the to-do list. Use when the user asks to add, create, or schedule a task.",
        parameters: {
          type: "object",
          properties: {
            text: { type: "string", description: "The task description." },
            time: {
              type: "string",
              description: "Time to announce the task, as HH:MM in 24h, Asia/Karachi. Omit if none.",
            },
          },
          required: ["text"],
        },
      },
      {
        name: "edit_task",
        description: "Edit the text of an existing task identified by a substring match.",
        parameters: {
          type: "object",
          properties: {
            find: { type: "string", description: "Substring to find the task." },
            text: { type: "string", description: "New task text." },
            time: { type: "string", description: "New time as HH:MM 24h, or empty to clear." },
          },
          required: ["find", "text"],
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
        .map((t, i) => `${i + 1}. ${t.done ? "[done] " : ""}${t.text}${t.time ? ` (at ${t.time})` : ""}`)
        .join("\n")
    : "(empty)";
  const langRule =
    ctx.lang === "ur-PK"
      ? `- Reply in URDU SCRIPT ONLY (Arabic/Nastaliq script, e.g. آپ کیسے ہیں). NEVER use Roman Urdu (latin letters) or Hindi/Devanagari characters (devanagari block U+0900-U+097F). This is critical for correct text-to-speech pronunciation.`
      : `- Reply in English.`;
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
- Keep replies short: 1-3 sentences maximum. Each sentence brief.
- For weather questions, answer ONLY from the weather data above using the actual temperature. If no weather data is available, say you don't have it and suggest refreshing.
- For "plan my day", use the tasks already in the to-do list above.
- Use the provided tools to add, edit, complete, delete, or count tasks, change the city, or refresh weather. Do not describe the action — call the tool, then give a short confirmation after the result returns.
- Be helpful, cheerful, and concise. No markdown or emojis unless natural.`;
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
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });

  if (!res.ok || !res.body) {
    return { ok: false, status: res.status, detail: await res.text().catch(() => "") };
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

      let result = await streamGemini(GEMINI_PRIMARY, GEMINI_API_KEY, payload, controller);

      if (!result.ok && (result.status === 404 || result.status === 400)) {
        console.log(`[chat] primary failed (${result.status}), falling back to ${GEMINI_FALLBACK}`);
        result = await streamGemini(GEMINI_FALLBACK, GEMINI_API_KEY, payload, controller);
      }

      if (!result.ok) {
        sendError(result.status, result.detail);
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
