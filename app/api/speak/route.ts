import { NextResponse } from "next/server";

// eleven_turbo_v2_5 is the lowest-latency ElevenLabs model that officially
// supports Urdu AND is available on the free plan. Measured ~500ms vs ~1160ms
// for eleven_multilingual_v2, with Urdu output confirmed working.
const ELEVENLABS_MODEL = "eleven_turbo_v2_5";

export async function POST(request: Request) {
  const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
  const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID;

  if (!ELEVENLABS_API_KEY) {
    return NextResponse.json(
      { error: "ELEVENLABS_API_KEY is not set on the server." },
      { status: 500 }
    );
  }
  if (!ELEVENLABS_VOICE_ID) {
    return NextResponse.json(
      { error: "ELEVENLABS_VOICE_ID is not set on the server." },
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

  const url = `https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}`;

  const params = new URLSearchParams({
    model_id: ELEVENLABS_MODEL,
    stability: "0.5",
    similarity_boost: "0.75",
    style: "0.0",
    use_speaker_boost: "true",
  });

  const t0 = performance.now();
  try {
    const res = await fetch(`${url}?${params.toString()}`, {
      method: "POST",
      headers: {
        "xi-api-key": ELEVENLABS_API_KEY,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.75,
          style: 0.0,
          use_speaker_boost: true,
        },
      }),
      signal: AbortSignal.timeout(30000),
    });

    if (!res.ok) {
      const errText = await res.text();
      return NextResponse.json(
        { error: `ElevenLabs error: ${res.status}`, detail: errText },
        { status: 502 }
      );
    }

    const ttsMs = Math.round(performance.now() - t0);
    console.log(`[speak] elevenlabs tts=${ttsMs}ms len=${text.length}`);
    const audioBuffer = await res.arrayBuffer();
    return new NextResponse(audioBuffer, {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
        "X-TTS-MS": String(ttsMs),
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: "Failed to reach ElevenLabs.", detail: String(e) },
      { status: 502 }
    );
  }
}
