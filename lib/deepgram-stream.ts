"use client";

/**
 * Streaming microphone -> Deepgram Nova-3 speech-to-text.
 *
 * Captures 16 kHz linear16 PCM from the mic and streams it continuously:
 *  - Direct browser WebSocket to Deepgram when a temporary token was issued
 *    by POST /api/deepgram/token.
 *  - Otherwise through the server-side streaming bridge POST /api/listen/stream
 *    (Deepgram key never reaches the browser).
 *
 * Emits interim/final transcripts and speech-start / utterance-end events so
 * the dashboard can do hands-free turn detection and barge-in.
 */

export type StreamSttCallbacks = {
  onOpen?: (mode: "direct" | "bridge") => void;
  /** Local VAD detected speech start (fires immediately, also for barge-in). */
  onSpeechStarted?: () => void;
  /** Local VAD detected the first silent frame after speech (countdown starts). */
  onSilenceStarted?: () => void;
  /** Local VAD saw silenceMs of continuous silence after speech. */
  onTurnEnded?: () => void;
  onSpeechStopped?: () => void;
  onTranscript?: (transcript: string, isFinal: boolean, speechFinal: boolean) => void;
  onUtteranceEnd?: () => void;
  onError?: (message: string) => void;
  onClose?: () => void;
};

export type StreamSttOptions = {
  token?: string;
  language?: string;
  /** Silence (ms) after last speech before the turn ends. */
  silenceMs?: number;
  /** RMS threshold (0..1) above which mic audio counts as speech. */
  speechThreshold?: number;
};

const SAMPLE_RATE = 16000;
// Small analysis frames keep VAD granularity ~20ms so the 500ms silence
// countdown is accurate and live transcripts flow continuously.
const CHUNK_SAMPLES = 1024;
// Accumulate ~100ms of 16 kHz PCM before posting a chunk to the server bridge
// (10 small POSTs/sec keeps the ordered queue well within real-time).
const BRIDGE_CHUNK_BYTES = 3200;

export class DeepgramStreamSession {
  private token?: string;
  private language: string;
  private silenceMs: number;
  private speechThreshold: number;
  private cb: StreamSttCallbacks = {};
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;
  private ws: WebSocket | null = null;
  private fetchAbort: AbortController | null = null;
  private pending: Uint8Array[] = [];
  private bridgeSessionId: string | null = null;
  private bridgeBuf: Uint8Array | null = null;
  private bridgePending: Uint8Array[] = [];
  private bridgeChain: Promise<void> = Promise.resolve();
  private active = false;
  private transport: "none" | "direct" | "bridge" = "none";
  private closedNotified = false;
  // Local VAD state (always-on speech/silence tracking for turn taking).
  private speaking = false;
  private silenceStarted = false;
  private lastVoiceAt = 0;
  private aboveFrames = 0;

  constructor(opts: StreamSttOptions = {}) {
    this.token = opts.token;
    this.language = opts.language || "multi";
    this.silenceMs = opts.silenceMs ?? 500;
    this.speechThreshold = opts.speechThreshold ?? 0.02;
  }

  static isSupported(): boolean {
    return (
      typeof window !== "undefined" &&
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      (typeof AudioContext !== "undefined" ||
        typeof (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext !== "undefined")
    );
  }

  get isActive(): boolean {
    return this.active;
  }

  async start(cb: StreamSttCallbacks): Promise<boolean> {
    this.cb = cb;
    if (this.active) return true;
    if (!DeepgramStreamSession.isSupported()) {
      this.cb.onError?.("Streaming voice is not supported in this browser.");
      return false;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (e: any) {
      const denied = e?.name === "NotAllowedError" || e?.name === "PermissionDeniedError";
      this.cb.onError?.(
        denied
          ? "Microphone permission denied. Allow mic access and try again."
          : "Could not access microphone. Try again."
      );
      return false;
    }

    this.active = true;
    this.closedNotified = false;
    this.pending = [];
    this.bridgeSessionId = null;
    this.bridgeBuf = null;
    this.bridgePending = [];
    this.bridgeChain = Promise.resolve();
    this.speaking = false;
    this.silenceStarted = false;
    this.lastVoiceAt = 0;
    this.aboveFrames = 0;

    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      this.audioCtx = ctx;
      const source = ctx.createMediaStreamSource(this.stream);
      const processor = ctx.createScriptProcessor(CHUNK_SAMPLES, 1, 1);
      const sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(processor);
      processor.connect(sink);
      sink.connect(ctx.destination);
      this.source = source;
      this.processor = processor;
      this.sink = sink;
      const inRate = ctx.sampleRate || 48000;
      processor.onaudioprocess = (ev) => {
        if (!this.active) return;
        const input = ev.inputBuffer.getChannelData(0);
        this.processVad(input, performance.now());
        const pcm = downsampleToInt16(input, inRate, SAMPLE_RATE);
        if (pcm.byteLength) this.pushAudio(pcm);
      };
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    } catch {
      this.cb.onError?.("Could not start the microphone.");
      this.stop();
      return false;
    }

    if (this.token) {
      this.openDirectWebSocket();
    } else {
      this.openServerBridge();
    }
    return true;
  }

  stop() {
    this.active = false;
    this.speaking = false;
    this.silenceStarted = false;
    this.aboveFrames = 0;
    try {
      if (this.processor) {
        this.processor.onaudioprocess = null;
        this.processor.disconnect();
      }
      this.source?.disconnect();
      this.sink?.disconnect();
    } catch {
      /* ignore */
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      try {
        void this.audioCtx.close();
      } catch {
        /* ignore */
      }
      this.audioCtx = null;
    }
    this.processor = null;
    this.source = null;
    this.sink = null;
    this.fetchAbort?.abort();
    this.fetchAbort = null;
    this.bridgeSessionId = null;
    this.bridgeBuf = null;
    this.bridgePending = [];
    this.bridgeChain = Promise.resolve();
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    this.transport = "none";
  }

  /**
   * Frame-based local VAD. Speech start fires after two consecutive loud
   * frames (~40ms); a turn ends after silenceMs of continuous silence.
   * Any loud frame during the countdown resets the timer, so resuming speech
   * cancels the countdown and continues the same utterance.
   */
  private processVad(input: Float32Array, now: number) {
    let sumSq = 0;
    for (let i = 0; i < input.length; i++) {
      const v = input[i];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / input.length);

    if (rms >= this.speechThreshold) {
      this.aboveFrames++;
      if (!this.speaking && this.aboveFrames >= 2) {
        this.speaking = true;
        this.silenceStarted = false;
        this.lastVoiceAt = now;
        this.cb.onSpeechStarted?.();
      } else if (this.speaking) {
        this.silenceStarted = false;
        this.lastVoiceAt = now;
      }
      return;
    }

    this.aboveFrames = 0;
    if (!this.speaking) return;
    if (!this.silenceStarted) {
      this.silenceStarted = true;
      this.cb.onSilenceStarted?.();
    }
    if (now - this.lastVoiceAt >= this.silenceMs) {
      this.speaking = false;
      this.silenceStarted = false;
      this.cb.onTurnEnded?.();
    }
  }

  private notifyClosed() {
    if (this.closedNotified) return;
    this.closedNotified = true;
    this.cb.onClose?.();
  }

  private pushAudio(bytes: Uint8Array) {
    if (this.transport === "direct") {
      const ws = this.ws;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(bytes.buffer as ArrayBuffer);
        } catch {
          /* ignore */
        }
      } else if (ws && ws.readyState === WebSocket.CONNECTING) {
        if (this.pending.length < 80) this.pending.push(bytes);
      }
      return;
    }
    if (this.transport === "bridge") {
      const prev = this.bridgeBuf;
      const merged = new Uint8Array((prev?.byteLength ?? 0) + bytes.byteLength);
      if (prev) merged.set(prev, 0);
      merged.set(bytes, prev?.byteLength ?? 0);
      this.bridgeBuf = merged;
      if (merged.byteLength >= BRIDGE_CHUNK_BYTES) this.flushBridgeBuf();
    }
  }

  private flushBridgeBuf() {
    const buf = this.bridgeBuf;
    if (!buf || !buf.byteLength) return;
    this.bridgeBuf = null;
    this.enqueueBridgeChunk(buf);
  }

  private enqueueBridgeChunk(chunk: Uint8Array) {
    if (!this.bridgeSessionId) {
      if (this.bridgePending.length < 100) this.bridgePending.push(chunk);
      return;
    }
    const sid = this.bridgeSessionId;
    const signal = this.fetchAbort?.signal;
    this.bridgeChain = this.bridgeChain.then(async () => {
      if (!this.active || !this.bridgeSessionId) return;
      try {
        await fetch(`/api/listen/stream?session=${encodeURIComponent(sid)}`, {
          method: "POST",
          headers: { "Content-Type": "audio/octet-stream" },
          body: chunk as unknown as BodyInit,
          signal,
        });
      } catch {
        /* stream closed */
      }
    });
  }

  private flushPending() {
    const items = this.pending.splice(0);
    for (const bytes of items) this.pushAudio(bytes);
  }

  private deepgramUrl(): string {
    return (
      `wss://api.deepgram.com/v1/listen?model=nova-3&language=${encodeURIComponent(this.language)}` +
      `&smart_format=true&interim_results=true&endpointing=300&utterance_end_ms=1000` +
      `&vad_events=true&encoding=linear16&sample_rate=${SAMPLE_RATE}&channels=1`
    );
  }

  private handleDeepgramMessage(raw: string) {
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
        this.cb.onTranscript?.(transcript, isFinal, speechFinal);
      }
    } else if (msg.type === "UtteranceEnd") {
      this.cb.onUtteranceEnd?.();
    } else if (msg.type === "SpeechStarted") {
      if (!this.speaking) {
        this.speaking = true;
        this.silenceStarted = false;
        this.lastVoiceAt = performance.now();
        this.cb.onSpeechStarted?.();
      }
    } else if (msg.type === "SpeechStopped") {
      this.cb.onSpeechStopped?.();
    } else if (msg.type === "Error") {
      this.cb.onError?.(String(msg.description || msg.message || "Deepgram stream error."));
    }
  }

  private openDirectWebSocket() {
    this.transport = "direct";
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.deepgramUrl(), ["bearer", this.token || ""]);
    } catch {
      this.cb.onError?.("Could not open Deepgram voice connection.");
      this.stop();
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      if (!this.active) return;
      this.cb.onOpen?.("direct");
      this.flushPending();
    };
    ws.onmessage = (ev) => {
      if (!this.active || typeof ev.data !== "string") return;
      this.handleDeepgramMessage(ev.data);
    };
    ws.onerror = () => {
      if (!this.active) return;
      this.cb.onError?.("Deepgram voice connection error.");
    };
    ws.onclose = () => {
      if (!this.active) return;
      this.stop();
      this.notifyClosed();
    };
  }

  private openServerBridge() {
    this.transport = "bridge";
    const abort = new AbortController();
    this.fetchAbort = abort;
    void fetch(`/api/listen/stream?language=${encodeURIComponent(this.language)}`, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
      cache: "no-store",
      signal: abort.signal,
    })
      .then(async (res) => {
        if (!res.ok || !res.body) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j?.error || "Voice stream unavailable.");
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        while (this.active) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() || "";
          for (const line of lines) {
            const s = line.trim();
            if (!s.startsWith("data:")) continue;
            const payload = s.slice(5).trim();
            if (!payload) continue;
            let ev: any;
            try {
              ev = JSON.parse(payload);
            } catch {
              continue;
            }
            if (ev.t === "session") {
              if (typeof ev.id === "string" && ev.id) {
                this.bridgeSessionId = ev.id;
                this.cb.onOpen?.("bridge");
                const pending = this.bridgePending.splice(0);
                for (const c of pending) this.enqueueBridgeChunk(c);
                this.flushBridgeBuf();
              }
            } else if (ev.t === "transcript") {
              this.cb.onTranscript?.(
                typeof ev.transcript === "string" ? ev.transcript : "",
                Boolean(ev.isFinal),
                Boolean(ev.speechFinal)
              );
            } else if (ev.t === "utterance_end") {
              this.cb.onUtteranceEnd?.();
            } else if (ev.t === "speech_started") {
              if (!this.speaking) {
                this.speaking = true;
                this.silenceStarted = false;
                this.lastVoiceAt = performance.now();
                this.cb.onSpeechStarted?.();
              }
            } else if (ev.t === "speech_stopped") {
              this.cb.onSpeechStopped?.();
            } else if (ev.t === "error") {
              this.cb.onError?.(String(ev.detail || "Voice stream error."));
            }
          }
        }
        if (this.active) {
          this.stop();
          this.notifyClosed();
        }
      })
      .catch((err) => {
        if (!this.active || abort.signal.aborted) return;
        this.cb.onError?.(err instanceof Error ? err.message : "Voice stream connection failed.");
        this.stop();
        this.notifyClosed();
      });
  }
}

/** Linear-interpolation downsample of Float32 mono audio to 16-bit little-endian PCM. */
function downsampleToInt16(input: Float32Array, inRate: number, outRate: number): Uint8Array {
  if (inRate === outRate) {
    const out = new Uint8Array(input.length * 2);
    const view = new DataView(out.buffer);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return out;
  }
  const ratio = inRate / outRate;
  const outLen = Math.floor(input.length / ratio);
  if (outLen <= 0) return new Uint8Array(0);
  const out = new Uint8Array(outLen * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[idx + 1] ?? a;
    const sample = Math.max(-1, Math.min(1, a + (b - a) * frac));
    view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return out;
}
