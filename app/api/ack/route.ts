import { NextResponse } from "next/server";
import { getGeminiApiKey, getGroqApiKey } from "@/lib/env";
import { GEMINI_TEXT_MODELS } from "@/lib/gemini-models";
import { generateGroqOnce, GROQ_MODELS } from "@/lib/groq";
import {
  isGeminiCoolingDown,
  isGeminiQuotaStatus,
  isGeminiTransientStatus,
  markGeminiQuotaCooldown,
  simulatedGeminiStatus,
} from "@/lib/llm-router";

const NO_STORE = { "Cache-Control": "no-store" };

function openingKey(line: string): string {
  return line
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .join(" ");
}

function cleanLine(raw: string): string {
  let s = raw.replace(/[\r\n]+/g, " ").replace(/^["'“”]+|["'“”]+$/g, "").trim();
  // Keep it to one short sentence.
  const m = s.match(/^[^.!?]+[.!?]/);
  if (m) s = m[0].trim();
  return s.slice(0, 140);
}

function buildPrompt(opts: {
  request: string;
  action: string;
  progress: boolean;
  avoid: string[];
}): string {
  const mood =
    "Match the mood: calm and clear for serious or urgent matters (health, legal, money, bad news); light and casual for normal chat; never joke about bad news. Never claim to call emergency services, a doctor, or anyone, and never claim to take any real-world action you cannot take; for urgent health or safety matters, stay calm and say you are looking into it.";
  const timing = opts.progress
    ? "This task is taking over 10 seconds. Say briefly and honestly what is really happening right now."
    : "Acknowledge the request in a natural way while you start working on it.";
  const avoid = opts.avoid.length
    ? `Never start with any of these recently used opening phrases: ${opts.avoid.map((p) => `"${p}"`).join(", ")}.`
    : "";
  return [
    "You are Basanti, a friendly female voice assistant on a live phone call.",
    `The user said: "${opts.request}".`,
    `You are currently ${opts.action}.`,
    "Write ONE short, natural spoken line (3-10 words) that fits this exact request and sounds like a real human assistant. Vary your wording; never use fixed templates, and avoid generic fillers like 'One moment', 'Please wait', or 'One second'.",
    timing,
    mood,
    avoid,
    "Reply with only the spoken line: no quotes, no emoji, no extra text.",
  ].join(" ");
}

type GenResult = { ok: true; text: string; provider: string; model: string } | { ok: false };

async function genOnce(prompt: string, avoidOpening: string): Promise<GenResult> {
  const geminiKey = getGeminiApiKey();
  const groqKey = getGroqApiKey();
  const t0 = Date.now();
  let lastDetail = "";

  if (geminiKey && !isGeminiCoolingDown()) {
    outer: for (const model of GEMINI_TEXT_MODELS) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const simulated = simulatedGeminiStatus();
        if (simulated) {
          lastDetail = `simulated ${simulated}`;
          break;
        }
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;
          const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: prompt }] }],
              generationConfig: { temperature: 0.95, maxOutputTokens: 60 },
            }),
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) {
            lastDetail = `${res.status} ${(await res.text().catch(() => "")).slice(0, 160)}`;
            if (isGeminiQuotaStatus(res.status)) {
              markGeminiQuotaCooldown();
              break outer;
            }
            if (res.status === 401 || res.status === 403) break outer;
            if (isGeminiTransientStatus(res.status) && attempt === 0) continue;
            break;
          }
          const data = await res.json().catch(() => null);
          const parts = data?.candidates?.[0]?.content?.parts;
          const text = Array.isArray(parts)
            ? parts.map((p: { text?: string }) => (typeof p?.text === "string" ? p.text : "")).join("").trim()
            : "";
          const line = cleanLine(text);
          if (line && openingKey(line) !== avoidOpening) {
            console.log(`[ack] gemini ${model} in ${Date.now() - t0}ms line=${JSON.stringify(line)}`);
            return { ok: true, text: line, provider: "gemini", model };
          }
        } catch (e) {
          lastDetail = e instanceof Error ? e.message : String(e);
          if (attempt === 0) continue;
        }
        break;
      }
    }
  }

  if (groqKey) {
    for (const model of GROQ_MODELS) {
      const g = await generateGroqOnce(
        model,
        groqKey,
        [
          { role: "system", content: "Reply with only one short natural spoken line. No quotes, no emoji." },
          { role: "user", content: prompt },
        ],
        undefined,
        { maxTokens: 60, temperature: 0.95 }
      );
      if (g.ok) {
        const line = cleanLine(String(g.data?.choices?.[0]?.message?.content ?? ""));
        if (line && openingKey(line) !== avoidOpening) {
          console.log(`[ack] groq ${model} in ${Date.now() - t0}ms line=${JSON.stringify(line)}`);
          return { ok: true, text: line, provider: "groq", model };
        }
      } else {
        lastDetail = `${g.status} ${g.detail}`.trim();
        if (g.status === 401 || g.status === 403) break;
      }
    }
  }
  if (lastDetail) console.warn(`[ack] failed: ${lastDetail.slice(0, 160)}`);
  return { ok: false };
}

/**
 * POST /api/ack { request, action, progress?, recentOpenings? }
 * Generates one natural, situation-aware waiting line for the voice agent
 * (LLM-written, never a fixed script). Returns { ok, line }.
 */
export async function POST(request: Request) {
  let body: {
    request?: string;
    action?: string;
    progress?: boolean;
    recentOpenings?: string[];
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400, headers: NO_STORE });
  }
  const reqText = String(body?.request ?? "").trim().slice(0, 300) || "this request";
  const action = String(body?.action ?? "").trim().slice(0, 160) || "working on it";
  const progress = Boolean(body?.progress);
  const avoid = Array.isArray(body?.recentOpenings)
    ? body!.recentOpenings.map((s) => String(s).trim().toLowerCase()).filter(Boolean).slice(-10)
    : [];

  const prompt = buildPrompt({ request: reqText, action, progress, avoid });
  const first = await genOnce(prompt, "");
  if (!first.ok) {
    return NextResponse.json({ ok: false, error: "Could not write a line." }, { status: 200, headers: NO_STORE });
  }
  const key = openingKey(first.text);
  if (avoid.includes(key)) {
    const retryPrompt = `${prompt} Do NOT start with "${key}".`;
    const second = await genOnce(retryPrompt, key);
    if (second.ok) return NextResponse.json({ ok: true, line: second.text }, { headers: NO_STORE });
    return NextResponse.json({ ok: false, error: "Could not write a unique line." }, { status: 200, headers: NO_STORE });
  }
  return NextResponse.json({ ok: true, line: first.text }, { headers: NO_STORE });
}
