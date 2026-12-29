import { NextResponse } from "next/server";
import { getDeepgramApiKey, getGeminiApiKey } from "@/lib/env";

/** Warm provider HTTP connections only; this performs no model inference and
 * does not synthesize or bill any audio. */
export async function POST() {
  const geminiKey = getGeminiApiKey();
  const deepgramKey = getDeepgramApiKey();
  if (!geminiKey && !deepgramKey) return NextResponse.json({ ok: false }, { status: 503 });

  const started = performance.now();
  const warmers: Promise<void>[] = [];
  if (geminiKey) {
    warmers.push((async () => {
      try {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-lite-latest?key=${geminiKey}`,
          { signal: AbortSignal.timeout(4000), cache: "no-store" }
        );
        await response.body?.cancel();
      } catch { /* the actual chat request reports provider errors */ }
    })());
  }
  if (deepgramKey) {
    warmers.push((async () => {
      try {
        // HEAD opens/reuses the Deepgram host connection without generating audio.
        const response = await fetch(
          "https://api.deepgram.com/v1/speak?model=aura-2-thalia-en",
          { method: "HEAD", headers: { Authorization: `Token ${deepgramKey}` }, signal: AbortSignal.timeout(4000) }
        );
        await response.body?.cancel();
      } catch { /* warm-up is opportunistic */ }
    })());
  }
  await Promise.all(warmers);
  console.log(`[warm] Gemini/Deepgram HTTP connections ${Math.round(performance.now() - started)}ms`);
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
