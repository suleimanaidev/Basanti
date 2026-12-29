/**
 * Plain-text LLM streaming with the shared Gemini -> Groq fallback policy.
 *
 * Used by routes that stream free-form text (e.g. the AI Tools runner) which
 * do not need function calling. /api/chat and /api/task keep their own
 * tool-aware implementations but share the same policy via lib/llm-router.
 */

import { streamGroqChat, GROQ_MODELS, type GroqMessage } from "@/lib/groq";
import {
  isGeminiCoolingDown,
  isGeminiQuotaStatus,
  isGeminiTransientStatus,
  markGeminiQuotaCooldown,
  simulatedGeminiStatus,
} from "@/lib/llm-router";

export type TextStreamEvent =
  | { t: "delta"; text: string }
  | { t: "done"; provider: "gemini" | "groq"; model: string; fallback: boolean; ttftMs: number; totalMs: number }
  | { t: "error"; status: number; detail: string };

export type GeminiTextResult =
  | { ok: true; ttftMs: number; totalMs: number; model: string }
  | { ok: false; status: number; detail: string };

const encoder = new TextEncoder();
const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;

/** Streams a plain-text Gemini response as SSE `delta` events. */
export async function streamGeminiText(
  model: string,
  key: string,
  payload: Record<string, unknown>,
  controller: Pick<ReadableStreamDefaultController<Uint8Array>, "enqueue">,
  signal?: AbortSignal
): Promise<GeminiTextResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${key}`;
  const t0 = performance.now();
  let ttftMs = 0;

  const simulated = simulatedGeminiStatus();
  if (simulated) {
    return { ok: false, status: simulated, detail: "Simulated Gemini failure (LLM_SIMULATE_GEMINI_STATUS)." };
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
    });
  } catch {
    return { ok: false, status: signal?.aborted ? 499 : 0, detail: "Gemini connection failed or timed out." };
  }

  if (!res.ok || !res.body) {
    return { ok: false, status: res.status, detail: await res.text().catch(() => "") };
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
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
        const raw = s.slice(5).trim();
        if (!raw || raw === "[DONE]") continue;
        let obj: any;
        try {
          obj = JSON.parse(raw);
        } catch {
          continue;
        }
        const parts = obj?.candidates?.[0]?.content?.parts;
        if (!Array.isArray(parts)) continue;
        for (const p of parts) {
          if (typeof p?.text === "string" && p.text) {
            if (!ttftMs) ttftMs = Math.round(performance.now() - t0);
            controller.enqueue(encoder.encode(sse({ t: "delta", text: p.text })));
          }
        }
      }
    }
    if (!ttftMs) return { ok: false, status: 502, detail: "Empty response." };
    return { ok: true, ttftMs, totalMs: Math.round(performance.now() - t0), model };
  } finally {
    reader.releaseLock?.();
  }
}

export type TextFallbackResult =
  | { ok: true; provider: "gemini" | "groq"; model: string; ttftMs: number; totalMs: number }
  | { ok: false; status: number; detail: string };

/**
 * Runs the shared policy for a plain-text request against the given
 * ReadableStream controller. Gemini first (quota -> Groq immediately;
 * 503/timeout -> one retry, then Groq; cooldown -> Groq straight away).
 */
export async function streamTextWithFallback(
  geminiApiKey: string | undefined,
  groqApiKey: string | undefined,
  geminiPayload: Record<string, unknown>,
  geminiModels: readonly string[],
  groqMessages: GroqMessage[],
  groqOpts: { maxTokens?: number; temperature?: number },
  controller: Pick<ReadableStreamDefaultController<Uint8Array>, "enqueue">,
  signal?: AbortSignal
): Promise<TextFallbackResult> {
  let lastStatus = 0;
  let lastDetail = "";

  if (geminiApiKey && !isGeminiCoolingDown()) {
    for (const model of geminiModels) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await streamGeminiText(model, geminiApiKey, geminiPayload, controller, signal);
        if (r.ok) return { ok: true, provider: "gemini", model, ttftMs: r.ttftMs, totalMs: r.totalMs };
        if (r.status === 499) return { ok: false, status: 499, detail: r.detail };
        if (isGeminiQuotaStatus(r.status)) {
          markGeminiQuotaCooldown();
          lastStatus = r.status;
          lastDetail = r.detail;
          break;
        }
        if (r.status === 401 || r.status === 403) {
          lastStatus = r.status;
          lastDetail = r.detail;
          break;
        }
        if (isGeminiTransientStatus(r.status)) {
          if (attempt === 0) continue; // retry once
          lastStatus = r.status;
          lastDetail = r.detail;
          break;
        }
        lastStatus = r.status;
        lastDetail = r.detail;
        break; // try the next Gemini model
      }
      if (lastStatus === 429) break; // quota: straight to Groq
    }
  }

  if (groqApiKey) {
    for (const model of GROQ_MODELS) {
      const gr = await streamGroqChat(model, groqApiKey, groqMessages, [], controller, groqOpts, signal);
      if (gr.ok) return { ok: true, provider: "groq", model, ttftMs: gr.ttftMs, totalMs: gr.totalMs };
      lastStatus = gr.status;
      lastDetail = gr.detail;
      if (gr.status === 401 || gr.status === 403) break;
    }
  }

  return { ok: false, status: lastStatus, detail: lastDetail || "No LLM provider is configured." };
}
