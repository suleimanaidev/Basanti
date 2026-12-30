import https from "node:https";
import http from "node:http";
import crypto from "node:crypto";
import type { Socket } from "node:net";

/**
 * Minimal RFC 6455 WebSocket client over HTTP/1.1 for server-side Deepgram
 * streaming. Node's built-in WebSocket (undici) intermittently fails the
 * handshake against Deepgram, while a plain HTTP/1.1 Upgrade is reliable.
 */
export class DgWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  onopen?: () => void;
  onmessage?: (data: string) => void;
  onbinary?: (data: Buffer) => void;
  onerror?: (err: Error) => void;
  onclose?: () => void;

  private socket: Socket | null = null;
  private req: http.ClientRequest | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private fragOpcode = 0;
  private fragChunks: Buffer[] = [];
  private open = false;
  private closed = false;
  private closeNotified = false;

  get readyState(): number {
    if (this.open) return DgWebSocket.OPEN;
    if (this.closed) return DgWebSocket.CLOSED;
    return DgWebSocket.CONNECTING;
  }

  connect(urlStr: string, apiKey: string, customHeaders?: Record<string, string>) {
    const u = new URL(urlStr);
    const isTls = u.protocol === "wss:";
    const wsKey = crypto.randomBytes(16).toString("base64");
    const mod = isTls ? https : http;
    const headers: Record<string, string> = {
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": wsKey,
      ...(customHeaders || {}),
    };
    // Browser-style protocol auth is used for STT; the Voice Agent expects an
    // Authorization header, so callers passing customHeaders skip the protocol.
    if (!customHeaders || !Object.keys(customHeaders).length) {
      headers["Sec-WebSocket-Protocol"] = `token, ${apiKey}`;
    }
    const req = mod.request({
      host: u.hostname,
      port: u.port || (isTls ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: "GET",
      headers,
    });
    this.req = req;

    req.on("upgrade", (res, socket, head) => {
      if (this.closed) {
        socket.destroy();
        return;
      }
      if (res.statusCode !== 101) {
        socket.destroy();
        this.onerror?.(new Error(`WebSocket handshake failed (${res.statusCode})`));
        this.handleClose();
        return;
      }
      this.socket = socket;
      this.open = true;
      socket.setNoDelay?.(true);
      socket.on("data", (chunk: Buffer) => this.onData(chunk));
      socket.on("close", () => this.handleClose());
      socket.on("end", () => this.handleClose());
      socket.on("error", (err) => {
        this.onerror?.(err);
        this.handleClose();
      });
      this.onopen?.();
      if (head && head.length) this.onData(head);
    });

    req.on("response", (res) => {
      // Any non-101 response ends here.
      res.resume();
      this.onerror?.(new Error(`WebSocket handshake rejected (${res.statusCode})`));
      this.handleClose();
    });

    req.on("error", (err) => {
      if (!this.closed) this.onerror?.(err);
      this.handleClose();
    });

    req.setTimeout(10000, () => {
      req.destroy(new Error("WebSocket handshake timed out"));
    });
    req.end();
  }

  send(data: string | Uint8Array): boolean {
    if (!this.socket || !this.open) return false;
    try {
      const isText = typeof data === "string";
      const payload = isText ? Buffer.from(data) : Buffer.from(data);
      this.socket.write(this.encodeFrame(isText ? 0x1 : 0x2, payload));
      return true;
    } catch {
      return false;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    try {
      if (this.socket) this.socket.write(this.encodeFrame(0x8, Buffer.alloc(0)));
    } catch {
      /* ignore */
    }
    try {
      this.socket?.end();
      this.socket?.destroy();
    } catch {
      /* ignore */
    }
    try {
      this.req?.destroy();
    } catch {
      /* ignore */
    }
  }

  private handleClose() {
    this.open = false;
    this.closed = true;
    if (this.closeNotified) return;
    this.closeNotified = true;
    this.onclose?.();
  }

  private encodeFrame(opcode: number, payload: Buffer): Buffer {
    const len = payload.length;
    let headerLen = 2;
    if (len >= 126 && len <= 0xffff) headerLen = 4;
    else if (len > 0xffff) headerLen = 10;
    const maskKey = crypto.randomBytes(4);
    const frame = Buffer.alloc(headerLen + 4 + len);
    frame[0] = 0x80 | (opcode & 0x0f);
    if (len < 126) {
      frame[1] = 0x80 | len;
    } else if (len <= 0xffff) {
      frame[1] = 0x80 | 126;
      frame.writeUInt16BE(len, 2);
    } else {
      frame[1] = 0x80 | 127;
      const hi = Math.floor(len / 0x100000000);
      frame.writeUInt32BE(hi, 2);
      frame.writeUInt32BE(len >>> 0, 6);
    }
    maskKey.copy(frame, headerLen);
    const bodyStart = headerLen + 4;
    for (let i = 0; i < len; i++) {
      frame[bodyStart + i] = payload[i] ^ maskKey[i & 3];
    }
    return frame;
  }

  private onData(chunk: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (true) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const hi = this.buf.readUInt32BE(2);
        const lo = this.buf.readUInt32BE(6);
        len = hi * 0x100000000 + lo;
        offset = 10;
      }
      let maskKey: Buffer | null = null;
      if (masked) {
        if (this.buf.length < offset + 4) return;
        maskKey = this.buf.subarray(offset, offset + 4);
        offset += 4;
      }
      if (this.buf.length < offset + len) return;
      let payload = this.buf.subarray(offset, offset + len);
      if (maskKey) {
        const copy = Buffer.from(payload);
        for (let i = 0; i < copy.length; i++) copy[i] ^= maskKey[i & 3];
        payload = copy;
      }
      this.buf = this.buf.subarray(offset + len);
      this.handleFrame(fin, opcode, payload);
    }
  }

  private handleFrame(fin: boolean, opcode: number, payload: Buffer) {
    if (opcode === 0x8) {
      // Close frame.
      try {
        if (this.socket && this.open) this.socket.write(this.encodeFrame(0x8, Buffer.alloc(0)));
      } catch {
        /* ignore */
      }
      this.close();
      this.handleClose();
      return;
    }
    if (opcode === 0x9) {
      // Ping -> Pong.
      try {
        if (this.socket && this.open) this.socket.write(this.encodeFrame(0xa, payload));
      } catch {
        /* ignore */
      }
      return;
    }
    if (opcode === 0xa) return; // Pong.
    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) {
        if (opcode === 0x1) this.onmessage?.(payload.toString("utf8"));
        else this.onbinary?.(Buffer.from(payload));
        return;
      }
      this.fragOpcode = opcode;
      this.fragChunks = [Buffer.from(payload)];
      return;
    }
    if (opcode === 0x0) {
      if (!this.fragOpcode) return;
      this.fragChunks.push(Buffer.from(payload));
      if (!fin) return;
      const full = Buffer.concat(this.fragChunks);
      const op = this.fragOpcode;
      this.fragOpcode = 0;
      this.fragChunks = [];
      if (op === 0x1) this.onmessage?.(full.toString("utf8"));
      else this.onbinary?.(full);
    }
  }
}
