"use client";

/**
 * Browser microphone recorder + Web Audio Voice Activity Detection (VAD)
 * for Basanti's Deepgram Audio Agent (`POST /api/listen` -> Deepgram Nova-3 Urdu).
 *
 * Captures clean echo-cancelled mic audio, auto-finishes after a short silence
 * pause once speech is heard, or immediately on manual stop, and always
 * releases the microphone tracks + AudioContext cleanly.
 */

export type DeepgramMicReason = "manual" | "silence" | "nospeech" | "cancel";

export type DeepgramMicCallbacks = {
  onAudio: (blob: Blob, reason: "manual" | "silence") => void;
  onCancel?: (reason: "nospeech" | "cancel") => void;
  onSpeechStart?: () => void;
  onError?: (msg: string) => void;
};

export type DeepgramMicOptions = {
  /** Silence duration (ms) after last detected speech before auto-sending. */
  silenceMs?: number;
  /** Stop automatically if no speech is detected within this window (ms). */
  noSpeechTimeoutMs?: number;
  /** Hard cap on a single recording turn (ms). */
  maxDurationMs?: number;
  /** RMS threshold above which audio counts as speech (0..1). */
  speechThreshold?: number;
};

const PREFERRED_MIMES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
];

function pickMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const m of PREFERRED_MIMES) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* ignore */
    }
  }
  return "";
}

export class DeepgramMic {
  private cb: DeepgramMicCallbacks;
  private opts: Required<DeepgramMicOptions>;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private chunks: Blob[] = [];
  private rafId = 0;
  private active = false;
  private cancelled = false;
  private limitTimer: ReturnType<typeof setTimeout> | undefined;
  private stopReason: DeepgramMicReason = "manual";
  private mimeType = "";

  constructor(cb: DeepgramMicCallbacks, opts: DeepgramMicOptions = {}) {
    this.cb = cb;
    this.opts = {
      silenceMs: opts.silenceMs ?? 2200,
      noSpeechTimeoutMs: opts.noSpeechTimeoutMs ?? 10000,
      maxDurationMs: opts.maxDurationMs ?? 45000,
      speechThreshold: opts.speechThreshold ?? 0.02,
    };
  }

  static isSupported(): boolean {
    return (
      typeof window !== "undefined" &&
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== "undefined"
    );
  }

  get isActive(): boolean {
    return this.active;
  }

  async start(): Promise<boolean> {
    if (this.active) return true;
    if (!DeepgramMic.isSupported()) {
      this.cb.onError?.("Microphone recording is not supported in this browser.");
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (this.cancelled) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      this.stream = stream;
    } catch (e: any) {
      if (this.cancelled) return false;
      const denied = e?.name === "NotAllowedError" || e?.name === "PermissionDeniedError";
      this.cb.onError?.(
        denied
          ? "Microphone permission denied. Allow mic access and try again."
          : "Could not access microphone. Try again."
      );
      return false;
    }

    this.chunks = [];
    this.stopReason = "manual";
    this.mimeType = pickMimeType();

    let recorder: MediaRecorder;
    try {
      recorder = this.mimeType
        ? new MediaRecorder(this.stream, { mimeType: this.mimeType })
        : new MediaRecorder(this.stream);
    } catch {
      this.cleanup();
      this.cb.onError?.("Could not start audio recorder.");
      return false;
    }

    this.recorder = recorder;
    this.active = true;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };

    recorder.onstop = () => {
      const reason = this.stopReason;
      const mime = this.mimeType || recorder.mimeType || "audio/webm";
      const blob = new Blob(this.chunks, { type: mime });
      this.cleanup();
      if (reason === "cancel" || reason === "nospeech") {
        this.cb.onCancel?.(reason);
        return;
      }
      if (blob.size < 400) {
        this.cb.onCancel?.("nospeech");
        return;
      }
      this.cb.onAudio(blob, reason);
    };

    recorder.onerror = () => {
      this.cleanup();
      this.cb.onError?.("Microphone recording error. Try again.");
    };

    try {
      recorder.start();
    } catch {
      this.cleanup();
      this.cb.onError?.("Could not start audio recorder.");
      return false;
    }
    this.limitTimer = setTimeout(() => this.stop("silence"), this.opts.maxDurationMs);
    this.startVad();
    return true;
  }

  stop(reason: DeepgramMicReason = "manual") {
    if (reason === "cancel") {
      this.cancelled = true;
      this.stopReason = reason;
      this.cleanup();
      return;
    }
    if (!this.active) return;
    this.active = false;
    this.stopReason = reason;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    try {
      if (this.recorder && this.recorder.state !== "inactive") {
        this.recorder.stop();
        return;
      }
    } catch {
      /* ignore */
    }
    this.cleanup();
    if (reason === "nospeech") this.cb.onCancel?.(reason);
    else this.cb.onError?.("Could not finish recording. Try again.");
  }

  private startVad() {
    if (!this.stream) return;
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      const src = ctx.createMediaStreamSource(this.stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.6;
      src.connect(analyser);
      this.audioCtx = ctx;
      this.analyser = analyser;

      const data = new Uint8Array(analyser.fftSize);
      const startedAt = performance.now();
      let speechDetected = false;
      let lastVoiceAt = startedAt;

      const tick = () => {
        if (!this.active || !this.analyser) return;
        const now = performance.now();

        if (now - startedAt >= this.opts.maxDurationMs) {
          this.stop("silence");
          return;
        }

        this.analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / data.length);

        if (rms >= this.opts.speechThreshold) {
          if (!speechDetected) {
            speechDetected = true;
            this.cb.onSpeechStart?.();
          }
          lastVoiceAt = now;
        } else if (speechDetected) {
          if (now - lastVoiceAt >= this.opts.silenceMs) {
            this.stop("silence");
            return;
          }
        } else if (now - startedAt >= this.opts.noSpeechTimeoutMs) {
          this.stop("nospeech");
          return;
        }

        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    } catch {
      // VAD unavailable — manual mic click stop still works cleanly.
    }
  }

  private cleanup() {
    this.active = false;
    clearTimeout(this.limitTimer);
    if (this.recorder) {
      this.recorder.onstop = null;
      this.recorder.ondataavailable = null;
      this.recorder.onerror = null;
      if (this.recorder.state !== "inactive") this.recorder.stop();
    }
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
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
    this.analyser = null;
    this.recorder = null;
    this.chunks = [];
  }
}
