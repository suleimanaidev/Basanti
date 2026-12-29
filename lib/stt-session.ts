import crypto from "node:crypto";
import { DgWebSocket } from "@/lib/dg-ws";

/**
 * Server-side streaming STT sessions.
 *
 * Next buffers request bodies before invoking a route handler, so a single
 * long-lived streaming POST cannot deliver audio in real time. Instead the
 * browser holds a GET SSE stream (which streams immediately) and posts small
 * PCM chunks to it by session id. Each session owns one Deepgram WebSocket.
 */

const SAMPLE_RATE = 16000;

type SttSession = {
  id: string;
  language: string;
  ws: DgWebSocket | null;
  emit: (obj: unknown) => void;
  onClose: () => void;
  queue: Uint8Array[];
  closed: boolean;
  startedAt: number;
};

type GlobalWithSessions = typeof globalThis & {
  __basantiSttSessions?: Map<string, SttSession>;
};

const g = globalThis as GlobalWithSessions;
const sessions: Map<string, SttSession> = (g.__basantiSttSessions ??= new Map());

function deepgramUrl(language: string): string {
  return (
    `wss://api.deepgram.com/v1/listen?model=nova-3&language=${language}` +
    `&smart_format=true&interim_results=true&endpointing=300&utterance_end_ms=1000` +
    `&vad_events=true&encoding=linear16&sample_rate=${SAMPLE_RATE}&channels=1`
  );
}

export function createSttSession(
  language: string,
  apiKey: string,
  emit: (obj: unknown) => void,
  onClose: () => void
): string {
  const id = crypto.randomBytes(12).toString("hex");
  const session: SttSession = {
    id,
    language,
    ws: null,
    emit,
    onClose,
    queue: [],
    closed: false,
    startedAt: performance.now(),
  };
  sessions.set(id, session);

  const sock = new DgWebSocket();
  session.ws = sock;
  sock.onopen = () => {
    if (session.closed) return;
    emit({ t: "open", language });
    for (const chunk of session.queue.splice(0)) sock.send(chunk);
  };
  sock.onmessage = (raw: string) => {
    if (session.closed || typeof raw !== "string") return;
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === "Results") {
      const alt = msg.channel?.alternatives?.[0];
      const transcript = typeof alt?.transcript === "string" ? alt.transcript : "";
      const isFinal = Boolean(msg.is_final);
      const speechFinal = Boolean(msg.speech_final);
      if (transcript || isFinal || speechFinal) {
        emit({ t: "transcript", transcript, isFinal, speechFinal });
      }
    } else if (msg.type === "UtteranceEnd") {
      emit({ t: "utterance_end" });
    } else if (msg.type === "SpeechStarted") {
      emit({ t: "speech_started" });
    } else if (msg.type === "SpeechStopped") {
      emit({ t: "speech_stopped" });
    } else if (msg.type === "Error") {
      emit({ t: "error", detail: String(msg.description || msg.message || "Deepgram stream error.") });
    }
  };
  sock.onerror = (err) => {
    if (session.closed) return;
    console.warn("[listen-stream] ws error:", err?.message || "connection error");
    emit({ t: "error", detail: "Deepgram stream connection error." });
  };
  sock.onclose = () => {
    if (session.closed) return;
    console.log(
      `[listen-stream] closed (${session.language}) after ${Math.round(performance.now() - session.startedAt)}ms`
    );
    closeSttSession(id);
    emit({ t: "closed" });
    onClose();
  };

  try {
    sock.connect(deepgramUrl(language), apiKey);
  } catch (e: any) {
    console.warn("[listen-stream] connect failed:", e?.message || "error");
    emit({ t: "error", detail: "Could not open Deepgram stream." });
    closeSttSession(id);
    onClose();
  }
  return id;
}

export function pushAudioChunk(id: string, chunk: Uint8Array): boolean {
  const session = sessions.get(id);
  if (!session || session.closed || !session.ws) return false;
  if (session.ws.readyState === DgWebSocket.OPEN) {
    return session.ws.send(chunk);
  }
  if (session.ws.readyState === DgWebSocket.CONNECTING) {
    if (session.queue.length < 100) session.queue.push(chunk);
    return true;
  }
  return false;
}

export function closeSttSession(id: string): void {
  const session = sessions.get(id);
  if (!session) return;
  sessions.delete(id);
  if (session.closed) return;
  session.closed = true;
  session.queue = [];
  try {
    if (session.ws && session.ws.readyState === DgWebSocket.OPEN) {
      session.ws.send(JSON.stringify({ type: "CloseStream" }));
    }
    session.ws?.close();
  } catch {
    /* ignore */
  }
}
