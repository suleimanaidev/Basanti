"use client";

/**
 * Browser client for the Basanti Voice Agent relay.
 *
 * - Streams mic audio (echoCancellation + noiseSuppression) as 16 kHz linear16
 *   PCM in ~40-65 ms chunks to the local relay WebSocket.
 * - Plays 24 kHz PCM replies from the first chunk (gapless Web Audio queue)
 *   with an AnalyserNode for lip sync.
 * - Flushes playback immediately when the user starts speaking (barge-in).
 * - Reconnects with transcript context unless the user pressed Stop.
 */

export type AgentFunctionCall = {
  id: string;
  name: string;
  arguments: string;
  client_side?: boolean;
  thought_signature?: string;
};

export type AgentContextItem = { role: "user" | "assistant"; content: string };

export type AgentClientEvents = {
  onStatus?: (status: "connecting" | "ready" | "reconnecting" | "stopped" | "error") => void;
  onConversation?: (role: "user" | "assistant", content: string, behavior?: string) => void;
  onUserStartedSpeaking?: () => void;
  onAgentThinking?: () => void;
  onAgentAudioDone?: () => void;
  onPlaybackStart?: () => void;
  onPlaybackIdle?: () => void;
  onFunctionCall?: (calls: AgentFunctionCall[]) => void;
  onFunctionCallCancelled?: (ids: string[]) => void;
  onError?: (message: string) => void;
  onWarning?: (message: string) => void;
  onFirstAudio?: (ms: number) => void;
  onLog?: (message: string) => void;
};

export type AgentStartOptions = {
  urdu?: boolean;
  context?: AgentContextItem[];
  googleConnected?: boolean;
};

const TARGET_RATE = 16000;
const OUT_RATE = 24000;
// Playback jitter buffer: wait a little before the first chunk of each reply
// and re-buffer briefly if a network gap causes an underrun. Scheduling every
// chunk only ~30 ms ahead made the voice stutter/cut whenever chunks arrived
// unevenly over the internet.
const START_BUFFER = 0.2;
const RESUME_BUFFER = 0.12;
const MIN_LEAD = 0.008;

class AgentAudioPlayer {
  private ctx: AudioContext;
  private analyser: AnalyserNode;
  private sources = new Set<AudioBufferSourceNode>();
  private nextAt = 0;
  private carry: number | null = null;
  private started = false;
  onStart?: () => void;
  onIdle?: () => void;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.75;
    this.analyser.connect(ctx.destination);
  }

  get audioAnalyser(): AnalyserNode {
    return this.analyser;
  }

  get isPlaying(): boolean {
    return this.sources.size > 0;
  }

  push(bytes: Uint8Array) {
    if (!bytes.length) return;
    let data = bytes;
    if (this.carry !== null) {
      const merged = new Uint8Array(bytes.length + 1);
      merged[0] = this.carry;
      merged.set(bytes, 1);
      data = merged;
      this.carry = null;
    }
    const usable = data.length - (data.length % 2);
    if (usable < data.length) this.carry = data[data.length - 1];
    if (usable === 0) return;
    const samples = usable / 2;
    const view = new DataView(data.buffer, data.byteOffset, usable);
    const f32 = new Float32Array(samples);
    for (let i = 0; i < samples; i++) {
      f32[i] = view.getInt16(i * 2, true) / 32768;
    }
    const buffer = this.ctx.createBuffer(1, samples, OUT_RATE);
    buffer.copyToChannel(f32, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.analyser);
    const now = this.ctx.currentTime;
    let when: number;
    if (!this.started) {
      // First chunk of a new reply: pre-buffer to absorb network jitter.
      when = now + START_BUFFER;
      this.started = true;
      this.onStart?.();
    } else if (this.nextAt < now + MIN_LEAD) {
      // Network gap caused an underrun mid-reply: re-buffer briefly instead
      // of playing a tiny fragment right at the edge (which sounds choppy).
      when = now + RESUME_BUFFER;
    } else {
      when = this.nextAt;
    }
    this.nextAt = when + buffer.duration;
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      try {
        src.disconnect();
      } catch {
        /* ignore */
      }
      if (this.sources.size === 0) {
        this.started = false;
        this.nextAt = 0;
        this.onIdle?.();
      }
    };
    try {
      src.start(when);
    } catch {
      this.sources.delete(src);
      if (this.sources.size === 0) {
        this.started = false;
        this.nextAt = 0;
      }
    }
  }

  clear() {
    for (const src of this.sources) {
      try {
        src.onended = null;
        src.stop();
      } catch {
        /* ignore */
      }
      try {
        src.disconnect();
      } catch {
        /* ignore */
      }
    }
    this.sources.clear();
    this.carry = null;
    this.nextAt = 0;
    if (this.started) {
      this.started = false;
      this.onIdle?.();
    }
  }

  destroy() {
    this.clear();
    try {
      this.analyser.disconnect();
    } catch {
      /* ignore */
    }
  }
}

function pickChunkSize(sampleRate: number): number {
  if (sampleRate <= 24000) return 1024; // ~43ms at 24k, ~64ms at 16k
  if (sampleRate <= 48000) return 2048; // ~43ms at 48k, ~46ms at 44.1k
  return 4096; // ~43ms at 96k
}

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

export class AgentClient {
  private ev: AgentClientEvents;
  private ws: WebSocket | null = null;
  private stopped = false;
  private ready = false;
  private urdu = false;
  private googleConnected = false;
  // True once SettingsApplied has been received; a later (auto-)reconnect
  // reuses the session and must not replay the greeting.
  private everReady = false;
  private context: AgentContextItem[] = [];
  private relayUrl: string;

  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;
  private player: AgentAudioPlayer | null = null;

  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private turnStartedAt = 0;
  private firstAudioReported = false;
  private agentSpeaking = false;
  private vadAbove = 0;
  private pendingMic = false;

  constructor(events: AgentClientEvents = {}) {
    this.ev = events;
    const port = process.env.NEXT_PUBLIC_AGENT_RELAY_PORT || "3001";
    const proto = typeof window !== "undefined" && window.location.protocol === "https:" ? "wss:" : "ws:";
    const host = typeof window !== "undefined" ? window.location.hostname : "localhost";
    this.relayUrl =
      process.env.NEXT_PUBLIC_AGENT_RELAY_URL || `${proto}//${host}:${port}/agent`;
  }

  get isPlaying(): boolean {
    return Boolean(this.player?.isPlaying);
  }

  get audioAnalyser(): AnalyserNode | null {
    return this.player?.audioAnalyser ?? null;
  }

  get isReady(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN && this.ready);
  }

  get isActive(): boolean {
    return !this.stopped;
  }

  async start(opts: AgentStartOptions = {}) {
    this.stopped = false;
    this.ready = false;
    this.everReady = false;
    this.urdu = Boolean(opts.urdu);
    this.googleConnected = Boolean(opts.googleConnected);
    this.context = opts.context ? [...opts.context] : [];
    this.reconnectAttempts = 0;
    this.firstAudioReported = false;
    this.agentSpeaking = false;
    this.vadAbove = 0;
    this.turnStartedAt = performance.now();
    this.ev.onStatus?.("connecting");

    // Audio graph (created inside the Play click gesture so it can run).
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) throw new Error("Web Audio is not supported in this browser.");
      const ctx = new Ctx();
      this.ctx = ctx;
      void ctx.resume().catch(() => {});
      const player = new AgentAudioPlayer(ctx);
      player.onStart = () => {
        this.agentSpeaking = true;
        this.ev.onPlaybackStart?.();
      };
      player.onIdle = () => {
        this.agentSpeaking = false;
        this.ev.onPlaybackIdle?.();
      };
      this.player = player;
    } catch (err) {
      this.ev.onError?.(err instanceof Error ? err.message : "Audio playback is not supported.");
      this.stop();
      return;
    }

    // Microphone capture.
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone is not supported in this browser.");
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (err) {
      const name = (err as { name?: string })?.name;
      this.ev.onError?.(
        name === "NotAllowedError" || name === "PermissionDeniedError"
          ? "Microphone permission denied. Allow mic access and press Play again."
          : "Could not access the microphone. Press Play and try again."
      );
      this.stop();
      return;
    }

    if (this.stopped) {
      this.stop();
      return;
    }

    try {
      const ctx = this.ctx!;
      const source = ctx.createMediaStreamSource(this.stream);
      const chunk = pickChunkSize(ctx.sampleRate || 48000);
      const processor = ctx.createScriptProcessor(chunk, 1, 1);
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
        if (this.stopped) return;
        const input = ev.inputBuffer.getChannelData(0);

        // Local VAD barge-in: if she is talking and the user starts speaking,
        // stop her audio immediately (echo cancellation keeps her own voice out).
        // Require a slightly higher level for a few consecutive chunks so
        // background noise or faint speaker echo does not cut her off.
        let sumSq = 0;
        for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
        const rms = Math.sqrt(sumSq / input.length);
        if (this.agentSpeaking && rms >= 0.06) {
          this.vadAbove++;
          if (this.vadAbove >= 3) {
            this.vadAbove = 0;
            this.agentSpeaking = false;
            this.player?.clear();
            this.ev.onUserStartedSpeaking?.();
          }
        } else if (rms < 0.03) {
          this.vadAbove = 0;
        }

        if (!this.isReady) return;
        const pcm = downsampleToInt16(input, inRate, TARGET_RATE);
        if (!pcm.byteLength) return;
        try {
          this.ws?.send(pcm);
        } catch {
          /* socket closing */
        }
      };
    } catch {
      this.ev.onError?.("Could not start the microphone.");
      this.stop();
      return;
    }

    this.connect();
  }

  private connect() {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.relayUrl);
    } catch {
      this.ev.onError?.("Could not reach the voice relay.");
      this.ev.onStatus?.("error");
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    this.ready = false;

    ws.onopen = () => {
      if (this.ws !== ws || this.stopped) return;
      try {
        ws.send(JSON.stringify({
          type: "init",
          urdu: this.urdu,
          context: this.context,
          googleConnected: this.googleConnected,
          reconnect: this.everReady,
        }));
      } catch {
        /* ignore */
      }
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws || this.stopped) return;
      if (typeof event.data === "string") {
        this.handleMessage(event.data);
        return;
      }
      // Binary audio (24 kHz linear16 PCM).
      if (event.data instanceof ArrayBuffer) {
        this.player?.push(new Uint8Array(event.data));
        if (!this.firstAudioReported && this.ready) {
          this.firstAudioReported = true;
          this.ev.onFirstAudio?.(Math.round(performance.now() - this.turnStartedAt));
        }
      } else if (event.data instanceof Blob) {
        void event.data.arrayBuffer().then((ab) => {
          if (this.stopped) return;
          this.player?.push(new Uint8Array(ab));
          if (!this.firstAudioReported && this.ready) {
            this.firstAudioReported = true;
            this.ev.onFirstAudio?.(Math.round(performance.now() - this.turnStartedAt));
          }
        });
      }
    };

    ws.onerror = () => {
      if (this.ws !== ws || this.stopped) return;
      this.ev.onError?.("Voice relay connection error.");
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.ready = false;
      if (this.stopped) return;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect() {
    if (this.stopped || this.reconnectTimer !== null) return;
    if (this.reconnectAttempts >= 5) {
      this.ev.onError?.("Voice connection lost. Press Stop and Play to reconnect.");
      this.ev.onStatus?.("error");
      return;
    }
    const attempt = this.reconnectAttempts++;
    const delay = Math.min(5000, 400 * Math.pow(2, attempt));
    this.ev.onStatus?.("reconnecting");
    this.ev.onLog?.(`reconnecting to voice relay (attempt ${attempt + 1})`);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.connect();
    }, delay);
  }

  private handleMessage(raw: string) {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const type = typeof msg.type === "string" ? msg.type : "";
    switch (type) {
      case "SettingsApplied": {
        this.ready = true;
        this.everReady = true;
        this.reconnectAttempts = 0;
        this.turnStartedAt = performance.now();
        this.ev.onStatus?.("ready");
        this.ev.onLog?.("SettingsApplied");
        break;
      }
      case "ConversationText": {
        const role = msg.role === "assistant" ? "assistant" : "user";
        const content = typeof msg.content === "string" ? msg.content : "";
        const behavior = typeof msg.conversational_behavior === "string" ? msg.conversational_behavior : undefined;
        // [SILENCE_CHECK] is hidden everywhere and never treated as user input.
        if (content.trim().startsWith("[SILENCE_CHECK]")) break;
        if (role === "user") this.turnStartedAt = performance.now();
        this.ev.onConversation?.(role, content, behavior);
        break;
      }
      case "UserStartedSpeaking": {
        this.agentSpeaking = false;
        this.player?.clear();
        this.ev.onUserStartedSpeaking?.();
        break;
      }
      case "AgentThinking": {
        this.ev.onAgentThinking?.();
        break;
      }
      case "AgentAudioDone": {
        this.ev.onAgentAudioDone?.();
        break;
      }
      case "FunctionCallRequest": {
        const rawCalls = Array.isArray(msg.functions) ? msg.functions : [];
        const calls: AgentFunctionCall[] = [];
        for (const c of rawCalls) {
          if (!c || typeof c !== "object") continue;
          const o = c as Record<string, unknown>;
          if (o.client_side === false) continue;
          calls.push({
            id: String(o.id ?? ""),
            name: String(o.name ?? ""),
            arguments: typeof o.arguments === "string" ? o.arguments : JSON.stringify(o.arguments ?? {}),
            client_side: true,
            thought_signature: typeof o.thought_signature === "string" ? o.thought_signature : undefined,
          });
        }
        if (calls.length) this.ev.onFunctionCall?.(calls);
        break;
      }
      case "FunctionCallCancelled": {
        const rawCalls = Array.isArray(msg.functions) ? msg.functions : [];
        const ids: string[] = [];
        for (const c of rawCalls) {
          if (c && typeof c === "object" && typeof (c as { id?: unknown }).id === "string") {
            ids.push((c as { id: string }).id);
          }
        }
        if (ids.length) this.ev.onFunctionCallCancelled?.(ids);
        break;
      }
      case "Error": {
        const text =
          typeof msg.description === "string"
            ? msg.description
            : typeof msg.message === "string"
              ? msg.message
              : JSON.stringify(msg).slice(0, 300);
        this.ev.onError?.(`Deepgram: ${text}`);
        break;
      }
      case "Warning": {
        const text =
          typeof msg.description === "string"
            ? msg.description
            : typeof msg.message === "string"
              ? msg.message
              : JSON.stringify(msg).slice(0, 300);
        this.ev.onWarning?.(`Deepgram: ${text}`);
        break;
      }
      case "InjectionRefused": {
        this.ev.onWarning?.("Message injection refused by the agent.");
        break;
      }
      case "relay_error": {
        this.ev.onError?.(typeof msg.message === "string" ? msg.message : "Voice relay error.");
        break;
      }
      case "relay_status": {
        if (msg.status === "reconnecting") {
          this.ready = false;
          this.ev.onStatus?.("reconnecting");
        }
        break;
      }
      case "History":
      case "Welcome":
      case "ListenUpdated":
      case "AgentStartedSpeaking":
      default:
        break;
    }
  }

  sendInjectUserMessage(content: string) {
    if (!this.isReady) return false;
    try {
      this.ws?.send(JSON.stringify({ type: "InjectUserMessage", content }));
      return true;
    } catch {
      return false;
    }
  }

  sendInjectAgentMessage(message: string, behavior: "queue" | "interrupt" | "default" = "queue") {
    if (!this.isReady) return false;
    try {
      this.ws?.send(JSON.stringify({ type: "InjectAgentMessage", message, behavior }));
      return true;
    } catch {
      return false;
    }
  }

  sendFunctionCallResponse(id: string, name: string, content: string, thoughtSignature?: string) {
    if (!this.isReady) return false;
    try {
      this.ws?.send(
        JSON.stringify({
          type: "FunctionCallResponse",
          id,
          name,
          content,
          ...(thoughtSignature ? { thought_signature: thoughtSignature } : {}),
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  setUrdu(urdu: boolean) {
    this.urdu = urdu;
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.ready) {
      try {
        this.ws.send(JSON.stringify({ type: "setLanguage", urdu }));
      } catch {
        /* ignore */
      }
    }
  }

  updateContext(context: AgentContextItem[]) {
    this.context = context;
  }

  stop() {
    this.stopped = true;
    this.ready = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "stop" }));
          ws.close(1000, "stopped");
        } else if (ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        /* ignore */
      }
    }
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
    this.processor = null;
    this.source = null;
    this.sink = null;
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
    this.player?.destroy();
    this.player = null;
    if (this.ctx) {
      try {
        void this.ctx.close();
      } catch {
        /* ignore */
      }
      this.ctx = null;
    }
    this.agentSpeaking = false;
    this.ev.onStatus?.("stopped");
  }
}
