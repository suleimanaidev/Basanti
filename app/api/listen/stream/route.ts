import { getDeepgramApiKey } from "@/lib/env";
import { createSttSession, pushAudioChunk, closeSttSession } from "@/lib/stt-session";

/**
 * Server-bridged streaming speech-to-text.
 *
 * GET  /api/listen/stream?language=multi|en|ur
 *   Opens a Server-Sent Events stream and creates a Deepgram Nova-3 session.
 *   The first event is {t:"session", id}; subsequent events are transcript /
 *   utterance_end / speech_started / speech_stopped / error / closed.
 *
 * POST /api/listen/stream?session=<id>   (audio/octet-stream raw 16 kHz PCM)
 *   Forwards one small PCM chunk to the session's Deepgram WebSocket.
 *   Returns 204. Small ordered chunks avoid Next buffering a streaming body.
 */

const LANGUAGES = new Set(["multi", "en", "ur"]);
const MAX_CHUNK_BYTES = 64 * 1024;
const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-store, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

export async function GET(request: Request) {
  const key = getDeepgramApiKey();
  if (!key) {
    return new Response(JSON.stringify({ error: "Voice transcription is not configured." }), {
      status: 500,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const requested = new URL(request.url).searchParams.get("language") || "multi";
  const language = LANGUAGES.has(requested) ? requested : "multi";
  const encoder = new TextEncoder();

  let sessionId = "";
  let closed = false;
  let keepAlive: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (obj: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        } catch {
          closed = true;
        }
      };
      const close = () => {
        if (closed) return;
        closed = true;
        if (keepAlive) clearInterval(keepAlive);
        keepAlive = null;
        request.signal.removeEventListener("abort", onAbort);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      const onAbort = () => {
        if (sessionId) closeSttSession(sessionId);
        close();
      };
      request.signal.addEventListener("abort", onAbort);

      sessionId = createSttSession(language, key, send, close);
      send({ t: "session", id: sessionId });

      // Keep proxies from closing the SSE connection during long silence.
      keepAlive = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        } catch {
          closed = true;
        }
      }, 15000);
    },
    cancel() {
      if (sessionId) closeSttSession(sessionId);
      closed = true;
      if (keepAlive) clearInterval(keepAlive);
      keepAlive = null;
    },
  });

  return new Response(stream, { status: 200, headers: SSE_HEADERS });
}

export async function POST(request: Request) {
  const id = new URL(request.url).searchParams.get("session");
  if (!id) {
    return new Response(JSON.stringify({ error: "Missing session." }), {
      status: 400,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  const length = Number(request.headers.get("content-length") || 0);
  if (length > MAX_CHUNK_BYTES) {
    return new Response(null, { status: 413 });
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await request.arrayBuffer());
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!bytes.byteLength) return new Response(null, { status: 204 });
  const ok = pushAudioChunk(id, bytes);
  return new Response(null, { status: ok ? 204 : 404 });
}
