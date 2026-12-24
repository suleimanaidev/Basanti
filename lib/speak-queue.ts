"use client";

/**
 * Ordered audio playback queue for streamed sentences.
 *
 * - fetchSentence(text) requests TTS for a sentence the moment it completes.
 *   Requests run in parallel (pipelined) but playback is strictly ordered.
 * - Plays through a single persistent <audio> element.
 * - Reports timing via onMetrics.
 *
 * NOTE: We intentionally do NOT route audio through a Web Audio
 * MediaElementAudioSourceNode. Doing so requires an AudioContext that is
 * often suspended until a user gesture, which silently breaks playback.
 * Mouth animation is driven by CSS instead (see BasantiAvatar).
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
};

export class SpeakQueue {
  private audio: HTMLAudioElement;
  private q: Queued[] = [];
  private seq = 0;
  private startedAt = 0;
  private firstAudioAt = 0;
  private playing = false;
  private finished = false;
  private ev: SpeakEvents;
  private collectedTtsMs: number[] = [];

  constructor(audio: HTMLAudioElement, ev: SpeakEvents = {}) {
    this.audio = audio;
    this.ev = ev;
    this.audio.addEventListener("ended", this.handleEnded);
    this.audio.addEventListener("error", this.handleError);
  }

  start() {
    // A previous turn may have left `playing` true if play() was rejected
    // (e.g. autoplay blocked) — no 'ended'/'error' event ever fires in that
    // case, so the queue would be permanently stuck. Reset everything.
    this.audio.pause();
    try {
      this.audio.removeAttribute("src");
      this.audio.load();
    } catch {
      /* ignore */
    }
    this.playing = false;
    this.startedAt = performance.now();
    this.firstAudioAt = 0;
    this.finished = false;
    this.collectedTtsMs = [];
    for (const e of this.q) if (e.url) URL.revokeObjectURL(e.url);
    this.q = [];
  }

  async fetchSentence(text: string) {
    const seq = this.seq++;
    const entry: Queued = { seq, text, blob: null, url: null, ttsMs: 0 };
    this.q.push(entry);
    const t0 = performance.now();
    try {
      const res = await fetch("/api/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        const detail = j.detail ? ` — ${String(j.detail).slice(0, 200)}` : "";
        this.ev.onError?.(`${j.error || "TTS failed."}${detail}`);
        return;
      }
      const ttsMs = Number(res.headers.get("X-TTS-MS") || Math.round(performance.now() - t0));
      const blob = await res.blob();
      entry.blob = blob;
      entry.url = URL.createObjectURL(blob);
      entry.ttsMs = ttsMs;
      this.tryPlay();
    } catch {
      this.ev.onError?.("Could not fetch audio.");
    }
  }

  private tryPlay() {
    if (this.playing) return;
    this.q.sort((a, b) => a.seq - b.seq);
    for (let i = 0; i < this.q.length; i++) {
      const e = this.q[i];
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
      // Autoplay can be blocked until the user has interacted with the page.
      // Surface it so the user knows why there's no sound, then unstick the
      // queue so later sentences (and later turns) can still play.
      this.playing = false;
      const reason = err?.name === "NotAllowedError"
        ? "Audio blocked — click anywhere on the page first, then try again."
        : "Couldn't play audio.";
      this.ev.onError?.(reason);
      // If more audio is ready, give it another shot.
      this.tryPlay();
    });
  }

  private handleEnded = () => {
    this.playing = false;
    const idx = this.q.findIndex((e) => e.url);
    if (idx >= 0) {
      const e = this.q[idx];
      if (e.url) URL.revokeObjectURL(e.url);
      this.q.splice(idx, 1);
    }
    if (this.q.some((e) => e.url)) {
      this.tryPlay();
      return;
    }
    if (this.finished) this.finish();
  };

  private handleError = () => {
    this.playing = false;
    if (this.finished) this.finish();
    else this.tryPlay();
  };

  finishStream() {
    this.finished = true;
    if (!this.playing && this.q.every((e) => !e.url)) {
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

  cancel() {
    this.audio.pause();
    this.audio.removeEventListener("ended", this.handleEnded);
    this.audio.removeEventListener("error", this.handleError);
    for (const e of this.q) if (e.url) URL.revokeObjectURL(e.url);
    this.q = [];
    this.startedAt = 0;
    this.finished = false;
  }
}
