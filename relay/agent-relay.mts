/**
 * Local Voice Agent relay: browser <-> this relay <-> Deepgram Voice Agent.
 *
 * - Browser WebSocket: ws://localhost:3001/agent (session cookie required).
 * - Deepgram: wss://agent.deepgram.com/v1/agent/converse with
 *   "Authorization: Token <DEEPGRAM_API_KEY>".
 * - Sends Settings first and only forwards mic audio after SettingsApplied.
 * - Keeps the Deepgram session alive with KeepAlive when idle and reconnects
 *   with conversation history if the connection drops (never after Stop).
 *
 * Run with: node relay/agent-relay.mts  (Node 22.18+/26 strips TS types).
 */
import http from "node:http";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import { DgWebSocket } from "../lib/dg-ws.ts";
import { SESSION_COOKIE, readCookie, verifySessionToken } from "../lib/session-token.ts";
import { buildAgentSettings, buildListenUpdate, toHistoryMessages } from "../lib/agent-config.ts";

// The relay is a separate Node process, so load env files itself. Load
// .env.local first so it takes precedence over .env (loadEnvFile keeps
// already-set variables).
try {
  process.loadEnvFile(".env.local");
} catch {
  /* optional */
}
try {
  process.loadEnvFile(".env");
} catch {
  /* optional */
}

const PORT = Number(process.env.AGENT_RELAY_PORT || 3001);
const DG_URL = "wss://agent.deepgram.com/v1/agent/converse";
const API_KEY = (process.env.DEEPGRAM_API_KEY || "").trim();
const KEEPALIVE_MS = 8000;
const MAX_RECONNECT_ATTEMPTS = 8;

if (!API_KEY) {
  console.error("[relay] DEEPGRAM_API_KEY is not set — relay cannot start.");
  process.exit(1);
}

function rawToBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return Buffer.from(String(data));
}

class RelaySession {
  private ws: WebSocket;
  private dg: DgWebSocket | null = null;
  private stopped = false;
  private closed = false;
  private initialized = false;
  private urdu = false;
  private googleConnected = false;
  private settingsApplied = false;
  // Conversation transcript collected during this browser session; replayed
  // as agent.context.messages when the Deepgram socket has to be re-opened.
  private history: unknown[] = [];
  private initialContext: unknown[] = [];
  private lastAudioAt = 0;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;

  constructor(ws: WebSocket) {
    this.ws = ws;
    this.lastAudioAt = Date.now();
    console.log("[relay] browser connected");

    ws.on("message", (data: unknown, isBinary: boolean) => this.onBrowserMessage(data, isBinary));
    ws.on("close", () => {
      console.log("[relay] browser disconnected");
      this.closed = true;
      this.stopped = true;
      this.cleanup();
    });
    ws.on("error", (err: Error) => {
      console.warn(`[relay] browser socket error: ${err.message}`);
    });

    this.keepAliveTimer = setInterval(() => {
      if (this.stopped || this.closed) return;
      if (!this.dg || !this.settingsApplied) return;
      if (Date.now() - this.lastAudioAt >= KEEPALIVE_MS) {
        this.dg.send(JSON.stringify({ type: "KeepAlive" }));
      }
    }, KEEPALIVE_MS);
  }

  private sendBrowserJson(obj: unknown) {
    if (this.ws.readyState !== 1) return;
    try {
      this.ws.send(JSON.stringify(obj));
    } catch {
      /* socket closed */
    }
  }

  private sendBrowserBinary(buf: Buffer) {
    if (this.ws.readyState !== 1) return;
    try {
      this.ws.send(buf, { binary: true });
    } catch {
      /* socket closed */
    }
  }

  private forwardToDeepgram(obj: Record<string, unknown>) {
    if (!this.dg || !this.settingsApplied) return;
    this.dg.send(JSON.stringify(obj));
  }

  private onBrowserMessage(data: unknown, isBinary: boolean) {
    if (this.stopped || this.closed) return;

    if (isBinary) {
      // Audio is only allowed after SettingsApplied.
      if (!this.settingsApplied || !this.dg) return;
      const buf = rawToBuffer(data);
      if (buf.length && this.dg.send(buf)) this.lastAudioAt = Date.now();
      return;
    }

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawToBuffer(data).toString("utf8"));
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "init": {
        if (this.initialized) return;
        this.initialized = true;
        this.urdu = Boolean(msg.urdu);
        this.googleConnected = Boolean(msg.googleConnected);
        if (Array.isArray(msg.context)) {
          this.initialContext = toHistoryMessages(msg.context as Array<{ role?: string; content?: string; text?: string }>);
        }
        this.connectDeepgram(Boolean(msg.reconnect));
        break;
      }
      case "stop": {
        console.log("[relay] stop requested by browser");
        this.stopped = true;
        this.cleanup();
        try {
          this.ws.close(1000, "stopped");
        } catch {
          /* ignore */
        }
        break;
      }
      case "setLanguage": {
        this.urdu = Boolean(msg.urdu);
        if (this.dg && this.settingsApplied) {
          this.dg.send(JSON.stringify(buildListenUpdate(this.urdu)));
        }
        break;
      }
      case "InjectUserMessage": {
        const content = typeof msg.content === "string" ? msg.content : "";
        if (content) this.forwardToDeepgram({ type: "InjectUserMessage", content });
        break;
      }
      case "InjectAgentMessage": {
        const message = typeof msg.message === "string" ? msg.message : "";
        if (message) {
          this.forwardToDeepgram({
            type: "InjectAgentMessage",
            behavior: typeof msg.behavior === "string" ? msg.behavior : "queue",
            message,
          });
        }
        break;
      }
      case "FunctionCallResponse": {
        const out: Record<string, unknown> = {
          type: "FunctionCallResponse",
          id: msg.id,
          name: msg.name,
          content: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? null),
        };
        if (typeof msg.thought_signature === "string" && msg.thought_signature) {
          out.thought_signature = msg.thought_signature;
        }
        this.forwardToDeepgram(out);
        break;
      }
      case "KeepAlive": {
        this.forwardToDeepgram({ type: "KeepAlive" });
        break;
      }
      default:
        break;
    }
  }

  private connectDeepgram(reconnect = false) {
    if (this.stopped || this.closed) return;
    this.closeDeepgram();

    const dg = new DgWebSocket();
    this.dg = dg;
    this.settingsApplied = false;

    dg.onopen = () => {
      if (this.dg !== dg || this.stopped) return;
      const history = this.history.length ? this.history : this.initialContext;
      const settings = buildAgentSettings({
        urdu: this.urdu,
        history: history as Record<string, unknown>[],
        googleConnected: this.googleConnected,
        reconnect,
      });
      const ok = dg.send(JSON.stringify(settings));
      console.log(`[relay] deepgram open — Settings sent (${ok ? "ok" : "failed"}, urdu=${this.urdu}, history=${history.length}, reconnect=${reconnect}, greeting=${reconnect ? "off" : "on"})`);
    };

    dg.onmessage = (raw: string) => {
      if (this.dg !== dg) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      const type = typeof msg.type === "string" ? msg.type : "";
      if (type === "SettingsApplied") {
        this.settingsApplied = true;
        this.reconnectAttempts = 0;
        this.lastAudioAt = Date.now();
        console.log("[relay] SettingsApplied");
      } else if (type === "ConversationText") {
        const role = msg.role === "assistant" ? "assistant" : "user";
        const content = typeof msg.content === "string" ? msg.content : "";
        // Collect a fallback transcript for reconnect (skip hidden silence checks).
        if (content && !content.trim().startsWith("[SILENCE_CHECK]") && this.history.length < 200) {
          this.history.push({ type: "History", role, content });
        }
      } else if (type === "Error") {
        console.warn(`[relay] deepgram Error: ${JSON.stringify(msg).slice(0, 400)}`);
      } else if (type === "Warning") {
        console.warn(`[relay] deepgram Warning: ${JSON.stringify(msg).slice(0, 400)}`);
      }
      this.sendBrowserJson(msg);
    };

    dg.onbinary = (buf: Buffer) => {
      if (this.dg !== dg) return;
      this.sendBrowserBinary(buf);
    };

    dg.onerror = (err: Error) => {
      if (this.dg !== dg) return;
      console.warn(`[relay] deepgram socket error: ${err.message}`);
      this.sendBrowserJson({ type: "relay_error", message: `Voice connection error: ${err.message}` });
    };

    dg.onclose = () => {
      if (this.dg !== dg) return;
      this.dg = null;
      this.settingsApplied = false;
      if (this.stopped || this.closed) return;
      console.warn("[relay] deepgram closed unexpectedly — scheduling reconnect");
      this.scheduleReconnect();
    };

    dg.connect(DG_URL, API_KEY, { Authorization: `Token ${API_KEY}` });
  }

  private scheduleReconnect() {
    if (this.stopped || this.closed || this.reconnectTimer) return;
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      console.error("[relay] giving up reconnecting to Deepgram");
      this.sendBrowserJson({ type: "relay_error", message: "Voice connection lost. Press Stop and Play to reconnect." });
      return;
    }
    const attempt = this.reconnectAttempts++;
    const delay = Math.min(5000, 300 * Math.pow(2, attempt));
    this.sendBrowserJson({ type: "relay_status", status: "reconnecting", attempt: attempt + 1 });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped && !this.closed) this.connectDeepgram(true);
    }, delay);
  }

  private closeDeepgram() {
    const dg = this.dg;
    this.dg = null;
    this.settingsApplied = false;
    if (dg) {
      dg.onopen = undefined;
      dg.onmessage = undefined;
      dg.onbinary = undefined;
      dg.onerror = undefined;
      dg.onclose = undefined;
      try {
        dg.close();
      } catch {
        /* ignore */
      }
    }
  }

  private cleanup() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeDeepgram();
  }
}

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "basanti-agent-relay" }));
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  let pathname = "/";
  try {
    pathname = new URL(req.url || "/", "http://localhost").pathname;
  } catch {
    /* ignore */
  }
  if (pathname !== "/agent") {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  const token = readCookie(req.headers.cookie, SESSION_COOKIE);
  if (!verifySessionToken(token)) {
    console.warn("[relay] rejected unauthenticated WebSocket upgrade");
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

wss.on("connection", (ws) => {
  new RelaySession(ws);
});

server.listen(PORT, () => {
  console.log(`[relay] listening on ws://localhost:${PORT}/agent (auth required)`);
});

process.on("SIGINT", () => {
  console.log("[relay] shutting down");
  process.exit(0);
});
process.on("SIGTERM", () => {
  process.exit(0);
});
