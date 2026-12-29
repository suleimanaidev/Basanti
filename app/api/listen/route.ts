import { NextResponse } from "next/server";
import { getDeepgramApiKey } from "@/lib/env";

const LISTEN_LANGUAGES = new Set(["ur", "en"]);
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const AUDIO_TYPES = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/mpeg"]);
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  return NextResponse.json({ configured: Boolean(getDeepgramApiKey()) }, {
    headers: NO_STORE,
  });
}

export async function POST(request: Request) {
  const key = getDeepgramApiKey();
  if (!key) {
    return NextResponse.json(
      { error: "Voice transcription is not configured." },
      { status: 500, headers: NO_STORE }
    );
  }

  const requested = new URL(request.url).searchParams.get("language");
  const language = requested && LISTEN_LANGUAGES.has(requested) ? requested : "ur";
  const listenUrl = `https://api.deepgram.com/v1/listen?model=nova-3&language=${language}&smart_format=true`;

  const mime = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!mime || !AUDIO_TYPES.has(mime)) {
    return NextResponse.json(
      { error: "Unsupported audio format." },
      { status: 415, headers: NO_STORE }
    );
  }
  const tooLarge = () =>
    NextResponse.json({ error: "Audio recording is too large." }, { status: 413, headers: NO_STORE });
  if (Number(request.headers.get("content-length")) > MAX_AUDIO_BYTES) return tooLarge();

  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_AUDIO_BYTES) {
          void reader.cancel().catch(() => {});
          return tooLarge();
        }
        chunks.push(value);
      }
    } catch {
      return NextResponse.json(
        { error: "Invalid audio recording." },
        { status: 400, headers: NO_STORE }
      );
    } finally {
      reader.releaseLock();
    }
  }
  if (size < 400) return NextResponse.json({ ok: true, transcript: "" }, { headers: NO_STORE });

  try {
    const started = performance.now();
    const response = await fetch(listenUrl, {
      method: "POST",
      headers: { Authorization: `Token ${key}`, "Content-Type": mime },
      body: Buffer.concat(chunks, size),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      console.warn(`[listen] Deepgram returned ${response.status}`);
      return NextResponse.json({ error: "Could not transcribe audio. Try again." }, {
        status: response.status === 429 ? 429 : 502,
        headers: NO_STORE,
      });
    }
    const data = await response.json();
    const text = data?.results?.channels?.[0]?.alternatives?.[0]?.transcript;
    console.log(
      `[listen] Deepgram ${language} transcription: ${Math.round(performance.now() - started)}ms`
    );
    return NextResponse.json(
      { ok: true, transcript: typeof text === "string" ? text.trim() : "" },
      { headers: NO_STORE }
    );
  } catch {
    return NextResponse.json(
      { error: "Voice transcription is temporarily unavailable." },
      { status: 502, headers: NO_STORE }
    );
  }
}
