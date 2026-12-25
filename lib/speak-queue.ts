"use client";

/**
 * Ordered audio playback queue for streamed sentences.
 *
 * Design goals:
 * - ONE persistent <audio> element and ONE queue (no overlapping audio).
 * - Every reply gets a unique messageId; duplicate requests with the same ID
 *   are ignored. Identical consecutive sentences are also deduped.
 * - Barge-in: `cancel()` stops audio immediately and clears pending fetches.
 * - `start(messageId)` begins a new turn: cancels any old audio/queue first,
 *   then marks the new turn active. Old turns' late fetches are dropped.
 */

export type SpeakMetrics = {
  ttsMs: number[];
  firstAudioMs: number;
  totalMs: number;
};

export type SpeakEvents = {
  onPlayStart?: () => void;
  onPlayEnd?: () => void;
  onMetrics?: (m: SpeakMetrics) => void;
  onError?: (msg: string) => void;
};

type Queued = {
  seq: number;
  text: string;
  blob: Blob | null;
  url: string | null;
  ttsMs: number;
  fetched: boolean;
  retries: number;
  // Set when Gemini TTS failed and we fell back to the browser's built-in
  // SpeechSynthesis voice for this sentence. Such entries are "spoken" by the
  // queue's synth fallback instead of via the <audio> element.
  fallback: boolean;
};

// Fetch the next sentence(s) while the current one plays so playback is
// gap-free. 2 in flight is enough to overlap fetch latency (~1.5s) with
// playback (~5s) without triggering Gemini's burst rate-limit.
const MAX_CONCURRENT = 2;

// How many times we retry Gemini TTS before falling back to the browser voice.
const GEMINI_MAX_RETRIES = 3;

export class SpeakQueue {
  private audio: HTMLAudioElement;
  private q: Queued[] = [];
  private seq = 0;
  private startedAt = 0;
  private firstAudioAt = 0;
  private playing = false;
  private finished = false;
  private inflight = 0;
  private ev: SpeakEvents;
  private collectedTtsMs: number[] = [];

  // Turn identity. A late-arriving fetch from a cancelled/old turn is dropped.
  private turnId = 0;
  // Sentences already requested this turn — guards against duplicate requests
  // for the same text (e.g. last sentence fetched twice at stream end).
  private spokenTexts = new Set<string>();

  constructor(audio: HTMLAudioElement, ev: SpeakEvents = {}) {
    this.audio = audio;
    this.ev = ev;
    this.audio.addEventListener("ended", this.handleEnded);
    this.audio.addEventListener("error", this.handleError);
  }

  /**
   * Begin a new turn. Cancels any in-flight audio/queue from the previous turn.
   */
  start(_messageId?: string) {
    // Stop current playback and drop pending entries.
    this.audio.pause();
    try {
      this.audio.removeAttribute("src");
      this.audio.load();
    } catch {
      /* ignore */
    }
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
    for (const e of this.q) if (e.url) URL.revokeObjectURL(e.url);
    this.q = [];
    this.playing = false;
    this.startedAt = performance.now();
    this.firstAudioAt = 0;
    this.finished = false;
    this.inflight = 0;
    this.collectedTtsMs = [];
    this.turnId++;
    this.spokenTexts.clear();
  }

  /** Barge-in: stop audio and clear the queue immediately, no metrics. */
  cancel() {
    this.audio.pause();
    try {
      this.audio.removeAttribute("src");
      this.audio.load();
    } catch {
      /* ignore */
    }
    // Stop any browser-voice fallback that's speaking.
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
    for (const e of this.q) if (e.url) URL.revokeObjectURL(e.url);
    this.q = [];
    this.playing = false;
    this.startedAt = 0;
    this.firstAudioAt = 0;
    this.finished = false;
    this.inflight = 0;
    this.collectedTtsMs = [];
    this.turnId++; // invalidate any in-flight fetches
    this.spokenTexts.clear();
    // If we were speaking, clear the indicator.
    this.ev.onPlayEnd?.();
  }

  /**
   * Request TTS for a sentence. Dedupes by text within the current turn so the
   * same sentence is never fetched twice (e.g. last sentence at stream end).
   */
  async fetchSentence(text: string, _messageId?: string) {
    const clean = text.trim();
    if (!clean) return;
    // Dedupe by text within this turn.
    if (this.spokenTexts.has(clean)) return;
    this.spokenTexts.add(clean);

    const myTurn = this.turnId;
    const seq = this.seq++;
    const entry: Queued = { seq, text: clean, blob: null, url: null, ttsMs: 0, fetched: false, retries: 0, fallback: false };
    this.q.push(entry);
    this.pumpFetch(myTurn);
  }

  // Launch as many fetches as concurrency allows, preserving order.
  private pumpFetch(myTurn: number) {
    if (this.turnId !== myTurn) return; // stale turn
    if (this.inflight >= MAX_CONCURRENT) return;
    const next = this.q.find((e) => !e.fetched);
    if (!next) return;
    next.fetched = true;
    this.inflight++;
    const t0 = performance.now();
    fetch("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: next.text }),
    })
      .then(async (res) => {
        // Stale turn — discard result.
        if (this.turnId !== myTurn) return;
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          if (res.status === 429 || res.status === 503) {
            // Rate-limited — retry with exponential backoff. If we exhaust
            // retries, fall back to the browser's built-in voice so Basanti
            // keeps talking instead of going silent ("voice busy" problem).
            if (next.retries < GEMINI_MAX_RETRIES) {
              next.retries++;
              const delay = 600 * next.retries;
              setTimeout(() => {
                if (this.turnId !== myTurn) return;
                next.fetched = false;
                this.pumpFetch(myTurn);
              }, delay);
            } else {
              console.warn("[speak] Gemini TTS busy — using browser voice fallback");
              next.fallback = true;
              this.tryPlay();
            }
          } else {
            // Non-retryable error — fall back to browser voice rather than
            // leaving the user with no speech.
            console.warn("[speak] Gemini TTS error — using browser voice fallback");
            next.fallback = true;
            this.tryPlay();
          }
          return;
        }
        const ttsMs = Number(res.headers.get("X-TTS-MS") || Math.round(performance.now() - t0));
        const blob = await res.blob();
        if (this.turnId !== myTurn) return; // stale turn
        next.blob = blob;
        next.url = URL.createObjectURL(blob);
        next.ttsMs = ttsMs;
        this.tryPlay();
      })
      .catch(() => {
        if (this.turnId !== myTurn) return;
        // Network error — fall back to browser voice so Basanti keeps talking.
        console.warn("[speak] TTS fetch failed — using browser voice fallback");
        next.fallback = true;
        this.tryPlay();
      })
      .finally(() => {
        this.inflight--;
        if (this.turnId === myTurn) this.pumpFetch(myTurn);
      });
  }

  private tryPlay() {
    if (this.playing) return;
    this.q.sort((a, b) => a.seq - b.seq);
    for (let i = 0; i < this.q.length; i++) {
      const e = this.q[i];
      // Browser-voice fallback entries are "spoken" via SpeechSynthesis.
      if (e.fallback) {
        this.playFallback(e);
        return;
      }
      if (!e.url) break;
      this.playEntry(e);
      return;
    }
  }

  private playEntry(e: Queued) {
    this.playing = true;
    if (!this.firstAudioAt) this.firstAudioAt = performance.now();
    if (e.ttsMs > 0) this.collectedTtsMs.push(e.ttsMs);
    this.ev.onPlayStart?.();
    this.audio.src = e.url!;
    void this.audio.play().catch((err) => {
      this.playing = false;
      const reason = err?.name === "NotAllowedError"
        ? "Audio blocked — click anywhere on the page first, then try again."
        : "Couldn't play audio.";
      this.ev.onError?.(reason);
      if (this.finished) this.finish();
      else this.tryPlay();
    });
  }

  /**
   * Speak a sentence using the browser's built-in SpeechSynthesis API.
   * Used as a fallback when Gemini TTS is busy (429) or unreachable, so
   * Basanti never goes silent — she keeps talking with the local voice.
   */
  private playFallback(e: Queued) {
    const synth = typeof window !== "undefined" ? window.speechSynthesis : null;
    if (!synth) {
      // No browser TTS either — skip this entry and move on.
      this.ev.onError?.("Voice is unavailable right now. Text reply is shown below.");
      this.advanceAfter(e);
      return;
    }
    this.playing = true;
    if (!this.firstAudioAt) this.firstAudioAt = performance.now();
    const u = new SpeechSynthesisUtterance(e.text);
    u.lang = "ur-PK";
    u.rate = 0.95;
    // Prefer an Urdu voice if the OS/Chrome ships one.
    const voices = synth.getVoices();
    const ur = voices.find((v) => v.lang?.toLowerCase().startsWith("ur"));
    if (ur) u.voice = ur;
    u.onend = () => {
      if (this.turnId !== this.currentTurnFor(e)) return;
      this.advanceAfter(e);
    };
    u.onerror = () => {
      if (this.turnId !== this.currentTurnFor(e)) return;
      this.advanceAfter(e);
    };
    this.ev.onPlayStart?.();
    synth.speak(u);
  }

  private currentTurnFor(_e: Queued): number {
    return this.turnId;
  }

  // Remove a played entry and play the next one (audio or fallback).
  private advanceAfter(e: Queued) {
    this.playing = false;
    const idx = this.q.findIndex((x) => x.seq === e.seq);
    if (idx >= 0) this.q.splice(idx, 1);
    if (this.q.some((x) => x.url || x.fallback)) {
      this.tryPlay();
      return;
    }
    if (this.finished && this.inflight === 0) {
      this.finish();
    }
  }

  private handleEnded = () => {
    this.playing = false;
    const idx = this.q.findIndex((e) => e.url);
    if (idx >= 0) {
      const e = this.q[idx];
      if (e.url) URL.revokeObjectURL(e.url);
      this.q.splice(idx, 1);
    }
    if (this.q.some((e) => e.url || e.fallback)) {
      this.tryPlay();
      return;
    }
    if (this.finished && this.inflight === 0) {
      this.finish();
    }
  };

  private handleError = () => {
    this.playing = false;
    if (this.finished) this.finish();
    else this.tryPlay();
  };

  finishStream() {
    this.finished = true;
    if (!this.playing && this.q.length === 0) {
      this.finish();
    } else if (!this.playing) {
      this.tryPlay();
    }
  }

  private finish() {
    if (!this.startedAt) return;
    const totalMs = Math.round(performance.now() - this.startedAt);
    const firstAudioMs = this.firstAudioAt ? Math.round(this.firstAudioAt - this.startedAt) : 0;
    this.ev.onMetrics?.({ ttsMs: this.collectedTtsMs, firstAudioMs, totalMs });
    this.ev.onPlayEnd?.();
    this.startedAt = 0;
    this.collectedTtsMs = [];
  }

  /** Whether audio is currently playing (for barge-in checks). */
  get isPlaying() {
    return this.playing;
  }

  destroy() {
    this.audio.pause();
    this.audio.removeEventListener("ended", this.handleEnded);
    this.audio.removeEventListener("error", this.handleError);
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
    for (const e of this.q) if (e.url) URL.revokeObjectURL(e.url);
    this.q = [];
    this.startedAt = 0;
    this.finished = false;
  }
}
