import { NextResponse } from "next/server";
import { getDeepgramApiKey } from "@/lib/env";

/**
 * Stream Deepgram Flux Urdu TTS directly to the browser as 24 kHz linear PCM.
 * The API key never leaves this server route. Raw PCM lets the persistent
 * Web Audio player begin as soon as Deepgram's first audio frame arrives.
 */
const SAMPLE_RATE = 24000;
// English uses Deepgram Aura-2 (natural, studio-quality female voice, v1
// endpoint). Flux English (flux-sienna-en) is a low-latency agent voice and
// audibly degrades/streams slower than real-time, so it is no longer used.
const EN_MODEL = "aura-2-thalia-en";
const UR_MODEL = "flux-ambreen-ur";
const DEEPGRAM_VOICES = {
  "en-US": {
    model: EN_MODEL,
    url:
      `https://api.deepgram.com/v1/speak?model=${EN_MODEL}` +
      `&encoding=linear16&sample_rate=${SAMPLE_RATE}&container=none`,
  },
  "ur-PK": {
    model: UR_MODEL,
    url:
      `https://api.deepgram.com/v2/speak?model=${UR_MODEL}` +
      `&speed=0.95&expressivity=-1&encoding=linear16&sample_rate=${SAMPLE_RATE}&container=none`,
  },
} as const;

export async function POST(request: Request) {
  const apiKey = getDeepgramApiKey();
  if (!apiKey) {
    return NextResponse.json({ error: "DEEPGRAM_API_KEY is not set on the server." }, { status: 500 });
  }

  let body: { text?: string; language?: "en-US" | "ur-PK" };
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "Invalid request." }, { status: 400 }); }
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) return NextResponse.json({ error: "No text provided." }, { status: 400 });
  if (text.length > 2000) return NextResponse.json({ error: "Speech chunk is too long." }, { status: 413 });

  const language = body.language === "ur-PK" ? "ur-PK" : "en-US";
  const voice = DEEPGRAM_VOICES[language];
  const speakUrl = voice.url;
  const started = performance.now();
  let upstream: Response;
  try {
    upstream = await fetch(speakUrl, {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(25000)]),
    });
  } catch {
    if (request.signal.aborted) return new Response(null, { status: 408 });
    console.warn("[speak] Deepgram connection failed");
    return NextResponse.json({ error: "Deepgram voice is temporarily unavailable." }, { status: 502 });
  }

  if (!upstream.ok || !upstream.body) {
    const status = upstream.status;
    void upstream.body?.cancel().catch(() => {});
    console.warn(`[speak] Deepgram ${voice.model} returned ${status}`);
    return NextResponse.json(
      { error: status === 429 ? "Deepgram voice quota is busy. Please try again shortly." : "Deepgram voice is temporarily unavailable." },
      { status: status === 429 ? 429 : status === 503 ? 503 : 502 }
    );
  }

  const reader = upstream.body.getReader();
  let firstChunkLogged = false;
  let cancelled = false;
  let readerReleased = false;
  const releaseReader = () => {
    if (readerReleased) return;
    readerReleased = true;
    try { reader.releaseLock(); } catch { /* a concurrent pull may already have released it */ }
  };
  const streamed = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          if (!cancelled) controller.close();
          releaseReader();
          return;
        }
        if (!firstChunkLogged) {
          firstChunkLogged = true;
          console.log(`[speak] Deepgram ${voice.model} first=${Math.round(performance.now() - started)}ms`);
        }
        controller.enqueue(value);
      } catch {
        if (!cancelled) controller.error(new Error("Deepgram audio stream interrupted."));
        releaseReader();
      }
    },
    async cancel(reason) {
      cancelled = true;
      await reader.cancel(reason).catch(() => {});
      releaseReader();
    },
  });

  return new Response(streamed, {
    status: 200,
    headers: {
      "Content-Type": upstream.headers.get("content-type") || `audio/l16;rate=${SAMPLE_RATE}`,
      "Cache-Control": "no-store, no-transform",
      "X-TTS-Provider": "deepgram",
      "X-TTS-Model": voice.model,
      "X-Audio-Rate": String(SAMPLE_RATE),
      "X-TTS-MS": String(Math.round(performance.now() - started)),
    },
  });
}
