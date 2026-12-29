import { NextResponse } from "next/server";
import { getGeminiApiKey, getGroqApiKey } from "@/lib/env";
import { buildGroqChatMessages } from "@/lib/groq";
import { GEMINI_TEXT_MODELS } from "@/lib/gemini-models";
import { streamTextWithFallback } from "@/lib/llm-stream";
import type { Lang } from "@/lib/lang";

/**
 * Streamed results for the left-sidebar AI Tools (Summarize, Translate,
 * Write, Analyze, Code, Explain) and Shortcuts (Meeting Summary, Email Draft,
 * Study Helper, Plan My Day). Same Gemini -> Groq fallback policy as the
 * chat, with the answering provider reported in the `done` event so the UI
 * can badge it.
 *
 * POST /api/tools  { tool: string, text?: string, language?: "en-US" | "ur-PK" }
 * -> SSE data: {t:"delta"|"done"|"error"}
 */

type ToolKey =
  | "summarize"
  | "translate"
  | "write"
  | "analyze"
  | "code"
  | "explain"
  | "meeting"
  | "email"
  | "study"
  | "plan";

const TOOL_PROMPTS: Record<ToolKey, string> = {
  summarize: "Summarize the user's text into the key points. Be concrete and brief — at most 6 bullet-style short lines or 3 sentences. Keep every important fact and number.",
  translate: "Translate the user's text. If it is in Urdu (any script) or Roman Urdu, translate into natural English. If it is in English, translate into natural Urdu (Nastaliq script) and also give a Roman Urdu transliteration on a second line prefixed with 'Roman:'. Give only the translation(s).",
  write: "Write the requested piece (email, caption, paragraph, draft) in a warm, human voice. Produce the finished text only — no preamble about the task.",
  analyze: "Analyze the user's text: what it says, what stands out, risks or opportunities, and one clear recommendation. Keep it under 8 lines.",
  code: "Answer with a working code block plus a short explanation (2-4 sentences) of how it works. Use the language the user asks for, or the most natural one.",
  explain: "Explain the user's topic simply, as if teaching a friend. Use one relatable example. Keep it under 8 lines.",
  meeting: "Turn the user's meeting notes into: 1) Key decisions, 2) Action items with owners if names are given, 3) Open questions. Be tight and factual.",
  email: "Draft a short, polite, professional email from the user's brief. Output Subject: line then a blank line then the body. Sign-off placeholder [Your name].",
  study: "Break the user's topic into simple study notes: definition, key ideas, example, and 2 quick self-test questions.",
  plan: "Plan the user's day into a simple time-blocked schedule (morning / midday / afternoon / evening) around their stated tasks. Practical and short.",
};

const LANG_RULE: Record<Lang, string> = {
  "en-US": "Reply in natural English.",
  "ur-PK":
    "Reply in natural Roman Urdu (Pakistani Latin script, e.g. \"Subah 9 baje\"). Never use Urdu/Arabic script or Devanagari — the text may be read aloud by an Urdu voice that needs Latin script.",
};

export async function POST(request: Request) {
  const geminiKey = getGeminiApiKey();
  const groqKey = getGroqApiKey();
  if (!geminiKey && !groqKey) {
    return NextResponse.json(
      { error: "Neither GEMINI_API_KEY nor GROQ_API_KEY is set on the server." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }

  let body: { tool?: string; text?: string; language?: Lang };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const tool = String(body?.tool ?? "") as ToolKey;
  const input = String(body?.text ?? "").trim().slice(0, 12000);
  const lang: Lang = body?.language === "ur-PK" ? "ur-PK" : "en-US";
  if (!TOOL_PROMPTS[tool]) {
    return NextResponse.json({ error: "Unknown tool." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const system = `You are Basanti's built-in productivity tool. ${TOOL_PROMPTS[tool]} ${LANG_RULE[lang]} Output plain text only: no markdown headings, no bold markers, no emojis.`;
  const userText = input || "(no input given — do your best with the request itself)";

  const geminiPayload = {
    system_instruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: userText }] }],
    generationConfig: { temperature: 0.6, maxOutputTokens: 900 },
  };
  const groqMessages = buildGroqChatMessages(system, userText, [], [], []);

  const requestSignal = request.signal;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enc = new TextEncoder();
      const send = (obj: unknown) => controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));
      try {
        const r = await streamTextWithFallback(
          geminiKey,
          groqKey,
          geminiPayload,
          GEMINI_TEXT_MODELS,
          groqMessages,
          { maxTokens: 900, temperature: 0.6 },
          controller,
          requestSignal
        );
        if (!r.ok) {
          if (r.status !== 499) send({ t: "error", status: r.status || 503, detail: r.detail.slice(0, 300) });
        } else {
          send({ t: "done", provider: r.provider, model: r.model, fallback: r.provider === "groq", ttftMs: r.ttftMs, totalMs: r.totalMs });
          console.log(`[tools] ${tool} ${r.provider} ${r.model} ttft=${r.ttftMs}ms total=${r.totalMs}ms`);
        }
      } catch {
        if (!requestSignal?.aborted) send({ t: "error", status: 502, detail: "Tool streaming failed." });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
    },
  });
}
