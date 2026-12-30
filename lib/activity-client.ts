"use client";

import type { ActivityEvent } from "@/lib/activity";

/**
 * Read an SSE response whose `data:` lines are ActivityEvent JSON objects.
 * Resolves when the server closes the stream.
 */
export async function readActivityStream(
  response: Response,
  onEvent: (ev: ActivityEvent) => void
): Promise<void> {
  if (!response.body) throw new Error("No response stream.");
  const reader = response.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    while (true) {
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
        try {
          onEvent(JSON.parse(payload) as ActivityEvent);
        } catch {
          /* ignore malformed line */
        }
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}

export function isEventStreamResponse(res: Response): boolean {
  return (res.headers.get("content-type") || "").toLowerCase().includes("text/event-stream");
}
