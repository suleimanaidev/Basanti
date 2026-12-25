import { NextResponse } from "next/server";

// Gemini TTS voices. The "Aoede" prebuilt voice is a soft female voice that
// pronounces Urdu (Nastaliq) correctly. We send only the exact reply text to
// be spoken — no style/direction words are injected into the spoken string.
//
// Models are tried in order. We lead with the fastest available models so the
// first audio reaches the browser as early as possible (Basanti should speak
// while the text is still streaming, not after). If a model returns a hard
// quota/rate error (429/503) we do NOT burn time on backoff — we fall through
// to the next model immediately.
const TTS_MODELS = [
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
  "gemini-2.5-flash-preview-tts",
  "gemini-3.1-flash-tts-preview",
] as const;

const VOICE_NAME = "Aoede";
const MAX_RETRIES = 3;

// Gemini TTS returns raw 24kHz 16-bit PCM mono (audio/L16;codec=pcm;rate=24000).
// The browser <audio> element cannot play raw PCM, so we wrap it in a minimal
// WAV header so it plays as audio/wav.
function pcmToWav(pcm: Buffer): Buffer {
  const sampleRate = 24000;
  const bitsPerSample = 16;
  const numChannels = 1;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcm.byteLength;
  const buf = Buffer.alloc(44 + dataSize);
  // RIFF header
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  // fmt chunk
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  // data chunk
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  pcm.copy(buf, 44);
  return buf;
}

async function ttsOnce(model: string, key: string, text: string): Promise<Response> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
  const payload = {
    contents: [{ parts: [{ text }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: VOICE_NAME },
        },
      },
    },
  };
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });
}

export async function POST(request: Request) {
  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  if (!GEMINI_API_KEY) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY is not set on the server." },
      { status: 500 }
    );
  }

  let body: { text?: string } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const text = (body.text ?? "").trim();
  if (!text) {
    return NextResponse.json({ error: "No text provided." }, { status: 400 });
  }

  const t0 = performance.now();
  let lastErrStatus = 0;
  let lastErrDetail = "";

  for (const model of TTS_MODELS) {
    let res: Response | null = null;
    // Network errors are retried (transient). 429/503 are account-wide quota
    // errors — retrying the same model wastes ~5s of backoff with no benefit,
    // so we fall through to the next model immediately.
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        res = await ttsOnce(model, GEMINI_API_KEY, text);
      } catch (e) {
        lastErrStatus = 0;
        lastErrDetail = String(e);
        res = null;
        if (attempt < MAX_RETRIES - 1) {
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
          continue;
        }
        break;
      }
      if (res.status === 429 || res.status === 503) {
        lastErrStatus = res.status;
        lastErrDetail = await res.text().catch(() => "");
        // Per-model quotas differ: a rate limit on one TTS model does NOT mean
        // every other model is also limited (verified in practice). Fall
        // through to the next model instead of bailing out.
        console.log(`[speak] ${model} rate-limited (${res.status}) — trying next model`);
        continue;
      }
      break; // got a definitive (ok or non-temporary) response
    }

    if (!res || !res.ok) {
      console.log(
        `[speak] ${model} failed status=${res?.status ?? "network"} attempt-exhausted`
      );
      if (res) {
        lastErrStatus = res.status;
        lastErrDetail = await res.text().catch(() => "");
      }
      continue; // try next model
    }

    // Parse the JSON response containing inlineData audio.
    let json: any;
    try {
      json = await res.json();
    } catch (e) {
      lastErrStatus = 502;
      lastErrDetail = `Bad JSON from ${model}: ${String(e)}`;
      console.log(`[speak] ${model} returned non-JSON`);
      continue;
    }

    const inline = json?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    if (!inline?.data) {
      // Some error payloads come back as 200 with an error/prompt-feedback.
      const errMsg = json?.error?.message || json?.promptFeedback;
      lastErrStatus = 400;
      lastErrDetail = errMsg ? String(errMsg).slice(0, 300) : "No audio data returned.";
      console.log(`[speak] ${model} returned no audio: ${lastErrDetail}`);
      continue;
    }

    const mime: string = inline.mimeType || "";
    const b64 = inline.data as string;
    const pcm = Buffer.from(b64, "base64");

    let wav: Buffer;
    if (mime.includes("wav") || mime.includes("mpeg") || mime.includes("mp3")) {
      // Already a playable container — pass through.
      wav = pcm;
    } else {
      // Raw PCM (audio/L16;codec=pcm;rate=24000) — wrap in WAV.
      wav = pcmToWav(pcm);
    }

    const ttsMs = Math.round(performance.now() - t0);
    console.log(`[speak] gemini ${model} voice=${VOICE_NAME} tts=${ttsMs}ms len=${text.length}`);
    return new NextResponse(new Uint8Array(wav), {
      status: 200,
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "no-store",
        "X-TTS-MS": String(ttsMs),
      },
    });
  }

  // All models failed. If the last failure was a rate-limit (429/503), surface
  // that status so the client retries with backoff instead of giving up.
  const outStatus = lastErrStatus === 429 || lastErrStatus === 503 ? 429 : 502;
  console.log(`[speak] all tts models failed. last status=${lastErrStatus} detail=${lastErrDetail.slice(0, 200)}`);
  const friendly =
    lastErrStatus === 429
      ? "Voice service is busy. Please wait a moment and try again."
      : lastErrStatus === 503
        ? "Voice service is temporarily unavailable. Please try again shortly."
        : lastErrStatus === 400
          ? "I couldn't say that. Please try rephrasing."
          : "Voice is unavailable right now. Please try again.";
  return NextResponse.json(
    { error: friendly, detail: `TTS failed (${lastErrStatus}): ${lastErrDetail.slice(0, 300)}` },
    { status: outStatus }
  );
}

