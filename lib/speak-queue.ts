"use client";

/** Ordered, interruptible streaming PCM playback for Deepgram Urdu TTS. */

export type SpeakMetrics = {
  ttsMs: number[];
  firstAudioMs: number;
  totalMs: number;
};

export type SpeakEvents = {
  onPlayStart?: () => void;
  onPlayEnd?: () => void;
  onChunkStart?: (text: string, messageId: string) => void;
  onChunkProgress?: (text: string, playedMs: number, totalMs: number, messageId: string) => void;
  onChunkEnd?: (text: string, messageId: string) => void;
  onTurnFinished?: (messageId: string) => void;
  onTurnCancelled?: (messageId: string) => void;
  onFirstTtsChunk?: (msFromStart: number) => void;
  onFirstAudioPlayed?: (msFromStart: number) => void;
  onMetrics?: (metrics: SpeakMetrics) => void;
  onError?: (message: string) => void;
};

type Queued = {
  seq: number;
  messageId: string;
  language: "en-US" | "ur-PK";
  text: string;
  fetched: boolean;
  done: boolean;
  controller: AbortController | null;
  chunks: Uint8Array[];
  readIndex: number;
  waiters: Array<() => void>;
  sourceEnds: Promise<void>[];
  carryByte: number | null;
  error: string | null;
  ttsMs: number;
  totalAudioMs: number;
  playedAudioMs: number;
  playStartCtxTime: number | null;
  captionStarted: boolean;
};

const SAMPLE_RATE = 24000;
// One TTS request in flight at a time: sentences are queued and sent strictly
// in order, while already-fetched audio keeps playing with no gap.
const MAX_PREFETCH = 1;

export class SpeakQueue {
  private context: AudioContext;
  private analyser: AnalyserNode;
  private q: Queued[] = [];
  private seq = 0;
  private turnId = 0;
  private messageId: string | null = null;
  private startedAt = 0;
  private originAt = 0;
  private firstAudioAt = 0;
  private finished = false;
  private draining = false;
  private activeFetches = 0;
  private firstTtsReported = false;
  private firstAudioReported = false;
  private playedStateReported = false;
  private nextAudioAt = 0;
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private spokenTexts = new Set<string>();
  private ttsMs: number[] = [];
  private ev: SpeakEvents;

  constructor(ev: SpeakEvents = {}) {
    const Ctx = window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) throw new Error("Web Audio is not supported in this browser.");
    this.context = new Ctx();
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.75;
    this.analyser.connect(this.context.destination);
    this.ev = ev;

    // Opening these on the first user gesture lets streamed PCM play without
    // constructing the audio graph during the response turn.
    const resume = () => void this.resume();
    window.addEventListener("pointerdown", resume);
    window.addEventListener("keydown", resume);
    window.addEventListener("touchstart", resume);
    this.removeGestureListeners = () => {
      window.removeEventListener("pointerdown", resume);
      window.removeEventListener("keydown", resume);
      window.removeEventListener("touchstart", resume);
    };
  }

  private removeGestureListeners: () => void;

  get audioAnalyser(): AnalyserNode {
    return this.analyser;
  }

  get isPlaying(): boolean {
    return this.playedStateReported;
  }

  async resume() {
    if (this.context.state !== "running") {
      await this.context.resume().catch(() => {});
    }
  }

  start(messageId: string, originAt?: number) {
    this.cancel();
    this.messageId = messageId;
    this.startedAt = performance.now();
    this.originAt = originAt ?? this.startedAt;
    this.nextAudioAt = this.context.currentTime + 0.02;
    this.finished = false;
    void this.resume();
  }

  async fetchSentence(text: string, messageId: string, language: "en-US" | "ur-PK" = "en-US") {
    if (messageId !== this.messageId) return;
    const clean = text.trim();
    if (!clean || this.spokenTexts.has(clean)) return;
    this.spokenTexts.add(clean);
    this.q.push({
      seq: this.seq++,
      messageId,
      language,
      text: clean,
      fetched: false,
      done: false,
      controller: null,
      chunks: [],
      readIndex: 0,
      waiters: [],
      sourceEnds: [],
      carryByte: null,
      error: null,
      ttsMs: 0,
      totalAudioMs: 0,
      playedAudioMs: 0,
      playStartCtxTime: null,
      captionStarted: false,
    });
    this.fillPrefetch(this.turnId);
    void this.drain(this.turnId);
  }

  finishStream(messageId: string) {
    if (messageId !== this.messageId) return;
    this.finished = true;
    void this.drain(this.turnId);
  }

  private fillPrefetch(turn: number) {
    if (turn !== this.turnId) return;
    for (const entry of this.q) {
      if (this.activeFetches >= MAX_PREFETCH) break;
      if (!entry.fetched) void this.fetchAudio(entry, turn);
    }
  }

  private async fetchAudio(entry: Queued, turn: number) {
    entry.fetched = true;
    entry.controller = new AbortController();
    this.activeFetches++;
    const started = performance.now();
    try {
      const response = await fetch("/api/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: entry.text, language: entry.language }),
        signal: entry.controller.signal,
      });
      if (turn !== this.turnId) return;
      if (!response.ok || !response.body) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data?.error || "Deepgram voice is temporarily unavailable.");
      }
      const ttsMs = Number(response.headers.get("X-TTS-MS") || Math.round(performance.now() - started));
      entry.ttsMs = ttsMs;
      const reader = response.body.getReader();
      try {
        while (turn === this.turnId) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value?.byteLength) continue;
          if (!this.firstTtsReported) {
            this.firstTtsReported = true;
            this.ev.onFirstTtsChunk?.(Math.round(performance.now() - this.originAt));
          }
          entry.chunks.push(value);
          this.wake(entry);
        }
      } finally {
        reader.releaseLock();
      }
      if (turn === this.turnId) this.ttsMs.push(ttsMs);
    } catch (error) {
      if (turn === this.turnId && !entry.controller?.signal.aborted) {
        entry.error = error instanceof Error ? error.message : "Deepgram TTS failed.";
      }
    } finally {
      if (turn === this.turnId) {
        entry.done = true;
        this.activeFetches = Math.max(0, this.activeFetches - 1);
        this.wake(entry);
        this.fillPrefetch(turn);
        void this.drain(turn);
      }
    }
  }

  private async drain(turn: number) {
    if (this.draining || turn !== this.turnId) return;
    this.draining = true;
    try {
      while (turn === this.turnId && this.q.length > 0) {
        const entry = this.q[0];
        while (turn === this.turnId && (!entry.done || entry.readIndex < entry.chunks.length)) {
          if (entry.readIndex < entry.chunks.length) {
            const bytes = entry.chunks[entry.readIndex++];
            this.schedulePcm(entry, bytes, turn);
          } else if (!entry.done) {
            await new Promise<void>((resolve) => entry.waiters.push(resolve));
          }
        }
        if (turn !== this.turnId) return;
        await Promise.all(entry.sourceEnds);
        if (turn !== this.turnId) return;
        if (entry.captionStarted) this.ev.onChunkEnd?.(entry.text, entry.messageId);
        if (entry.error) this.ev.onError?.(entry.error);
        this.q.shift();
        this.fillPrefetch(turn);
      }
    } finally {
      if (turn === this.turnId) {
        this.draining = false;
        if (this.finished && this.q.length === 0 && this.activeFetches === 0) this.finish();
        else if (this.q.length > 0) void this.drain(turn);
      }
    }
  }

  private schedulePcm(entry: Queued, bytes: Uint8Array, turn: number) {
    let offset = 0;
    let carry = entry.carryByte;
    const sampleCount = Math.floor((bytes.byteLength + (carry === null ? 0 : 1)) / 2);
    if (sampleCount <= 0) {
      if (bytes.byteLength) entry.carryByte = bytes[0];
      return;
    }
    const samples = new Float32Array(sampleCount);
    let sampleIndex = 0;
    if (carry !== null) {
      samples[sampleIndex++] = ((carry | (bytes[0] << 8)) << 16 >> 16) / 32768;
      offset = 1;
      carry = null;
    }
    while (offset + 1 < bytes.byteLength) {
      const raw = bytes[offset] | (bytes[offset + 1] << 8);
      samples[sampleIndex++] = (raw > 32767 ? raw - 65536 : raw) / 32768;
      offset += 2;
    }
    if (offset < bytes.byteLength) carry = bytes[offset];
    entry.carryByte = carry;
    if (!sampleIndex) return;

    const buffer = this.context.createBuffer(1, sampleIndex, SAMPLE_RATE);
    buffer.copyToChannel(samples.subarray(0, sampleIndex), 0);
    entry.totalAudioMs += buffer.duration * 1000;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    // Small jitter buffer: let ~60ms of audio queue ahead so a slightly late
    // network chunk never causes a buzz/click from an underrun gap.
    const when = Math.max(this.context.currentTime + 0.06, this.nextAudioAt);
    this.nextAudioAt = when + buffer.duration;
    if (entry.playStartCtxTime === null) entry.playStartCtxTime = when;
    const sourceEnded = new Promise<void>((resolve) => {
      source.onended = () => {
        this.sources.delete(source);
        entry.playedAudioMs += buffer.duration * 1000;
        const totalMs = entry.done && entry.readIndex >= entry.chunks.length ? entry.totalAudioMs : 0;
        this.ev.onChunkProgress?.(entry.text, entry.playedAudioMs, totalMs, entry.messageId);
        resolve();
      };
    });
    entry.sourceEnds.push(sourceEnded);
    this.sources.add(source);

    if (!entry.captionStarted) {
      entry.captionStarted = true;
      this.ev.onChunkStart?.(entry.text, entry.messageId);
    }
    this.startProgressTimer();
    if (!this.playedStateReported) {
      this.playedStateReported = true;
      this.ev.onPlayStart?.();
    }
    if (!this.firstAudioReported) {
      this.firstAudioReported = true;
      const outputTime = this.context.getOutputTimestamp?.();
      const estimatedPresentation =
        outputTime && typeof outputTime.performanceTime === "number" && typeof outputTime.contextTime === "number"
          ? outputTime.performanceTime + Math.max(0, when - outputTime.contextTime) * 1000
          : performance.now() + Math.max(0, when - this.context.currentTime) * 1000;
      this.firstAudioAt = estimatedPresentation;
      this.ev.onFirstAudioPlayed?.(Math.round(estimatedPresentation - this.originAt));
    }
    if (turn === this.turnId) source.start(when);
  }

  private startProgressTimer() {
    if (this.progressTimer !== null) return;
    // Drive word-by-word captions from the audio clock so text stays in sync
    // with the voice even when a TTS chunk is large.
    this.progressTimer = setInterval(() => {
      const entry = this.q[0];
      if (!entry || entry.playStartCtxTime === null) return;
      const elapsed = Math.max(0, (this.context.currentTime - entry.playStartCtxTime) * 1000);
      const playedMs = Math.min(entry.totalAudioMs || elapsed, elapsed);
      const totalMs = entry.done && entry.readIndex >= entry.chunks.length ? entry.totalAudioMs : 0;
      this.ev.onChunkProgress?.(entry.text, playedMs, totalMs, entry.messageId);
    }, 50);
  }

  private stopProgressTimer() {
    if (this.progressTimer !== null) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }

  private wake(entry: Queued) {
    for (const resolve of entry.waiters.splice(0)) resolve();
  }

  private finish() {
    if (!this.startedAt) return;
    this.stopProgressTimer();
    const messageId = this.messageId;
    const totalMs = Math.round(performance.now() - this.startedAt);
    const firstAudioMs = this.firstAudioAt ? Math.round(this.firstAudioAt - this.originAt) : 0;
    this.ev.onMetrics?.({ ttsMs: this.ttsMs.slice(), firstAudioMs, totalMs });
    this.startedAt = 0;
    this.playedStateReported = false;
    if (messageId) this.ev.onTurnFinished?.(messageId);
    this.messageId = null;
    this.ev.onPlayEnd?.();
  }

  cancel() {
    this.stopProgressTimer();
    const cancelledMessageId = this.messageId;
    this.turnId++;
    for (const entry of this.q) {
      entry.controller?.abort();
      this.wake(entry);
    }
    this.q = [];
    for (const source of this.sources) {
      try { source.stop(); } catch { /* already stopped */ }
      try { source.disconnect(); } catch { /* ignore */ }
    }
    this.sources.clear();
    this.activeFetches = 0;
    this.draining = false;
    this.finished = false;
    this.startedAt = 0;
    this.originAt = 0;
    this.firstAudioAt = 0;
    this.firstTtsReported = false;
    this.firstAudioReported = false;
    this.playedStateReported = false;
    this.nextAudioAt = this.context.currentTime + 0.02;
    this.ttsMs = [];
    this.spokenTexts.clear();
    this.messageId = null;
    if (cancelledMessageId) this.ev.onTurnCancelled?.(cancelledMessageId);
    this.ev.onPlayEnd?.();
  }

  destroy() {
    this.cancel();
    this.removeGestureListeners();
    try {
      this.analyser.disconnect();
      void this.context.close();
    } catch { /* ignore */ }
  }
}
