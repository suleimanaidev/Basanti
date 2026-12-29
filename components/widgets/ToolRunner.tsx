"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Lang } from "@/lib/lang";

/**
 * Streamed runner for one left-sidebar AI tool (Summarize, Translate, Write,
 * Analyze, Code, Explain, Meeting Summary, Email Draft, Study Helper,
 * Plan My Day). Calls POST /api/tools (Gemini primary -> Groq fallback) and
 * streams the delta events into the result box. Copy + Retry on every result.
 * Loaded lazily inside ToolsPanel (which the dashboard code-splits).
 */

export type ToolDef = { key: string; label: string; icon: string; placeholder: string };

export default function ToolRunner({
  tool,
  lang,
  onClose,
  onAskInChat,
}: {
  tool: ToolDef;
  lang: Lang;
  onClose: () => void;
  onAskInChat: (prompt: string) => void;
}) {
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [lastInput, setLastInput] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const outRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output]);

  const run = useCallback(
    async (text: string) => {
      if (running) {
        abortRef.current?.abort();
        return;
      }
      setRunning(true);
      setError(null);
      setOutput("");
      setCopied(false);
      setLastInput(text);
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await fetch("/api/tools", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tool: tool.key, text, language: lang }),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j?.error || j?.detail || `Tool request failed (${res.status}).`);
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        let acc = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() || "";
          for (const line of lines) {
            const s = line.trim();
            if (!s.startsWith("data:")) continue;
            const raw = s.slice(5).trim();
            if (!raw) continue;
            let ev: any;
            try {
              ev = JSON.parse(raw);
            } catch {
              continue;
            }
            if (ev.t === "delta" && typeof ev.text === "string") {
              acc += ev.text;
              setOutput(acc);
            } else if (ev.t === "error") {
              setError(ev.detail || "The tool failed. Try again.");
            }
          }
        }
        if (!acc && !controller.signal.aborted) setError((e) => e ?? "No output was returned. Try Retry.");
      } catch (e) {
        if (!controller.signal.aborted) {
          setError(e instanceof Error ? e.message : "Tool request failed.");
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setRunning(false);
      }
    },
    [lang, running, tool.key]
  );

  const copy = useCallback(async () => {
    if (!output) return;
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Could not copy. Select the text and copy manually.");
    }
  }, [output]);

  return (
    <div className="tool-runner">
      <div className="tool-runner-head">
        <button type="button" className="tool-runner-back" onClick={onClose} aria-label="Back to tools">
          ←
        </button>
        <h3 className="text-xs uppercase tracking-widest text-[var(--neon-cyan)]">
          {tool.icon} {tool.label}
        </h3>
      </div>

      <textarea
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder={tool.placeholder}
        rows={3}
        dir="auto"
        className="tool-runner-input"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            if (!running && !output) void run(input.trim());
          }
        }}
      />

      <div className="tool-runner-actions">
        <button
          type="button"
          className="tool-runner-run"
          onClick={() => void (running ? run(lastInput ?? "") : run(input.trim()))}
          disabled={!running && !input.trim() && tool.key !== "plan"}
        >
          {running ? "■ Stop" : "▶ Run"}
        </button>
        {lastInput !== null && !running && (
          <button type="button" className="tool-runner-secondary" onClick={() => void run(lastInput)}>
            ↻ Retry
          </button>
        )}
        {output && (
          <button type="button" className="tool-runner-secondary" onClick={() => void copy()}>
            {copied ? "✓ Copied" : "⧉ Copy"}
          </button>
        )}
      </div>

      {error && (
        <div className="tool-runner-error" role="alert">
          {error}
          {lastInput !== null && (
            <button type="button" className="tool-runner-retry-inline" onClick={() => void run(lastInput)}>
              Retry
            </button>
          )}
        </div>
      )}

      {(running || output) && (
        <div ref={outRef} className="tool-runner-output" dir="auto" aria-live="polite">
          {output || "…"}
          {running && <span className="stream-caret inline-block w-1.5 h-3.5 ml-1 align-middle bg-[var(--neon-cyan)]" />}
        </div>
      )}

      <button
        type="button"
        className="tool-runner-ask"
        onClick={() => onAskInChat(`${{ summarize: "Summarize", translate: "Translate", write: "Write", analyze: "Analyze", code: "Code", explain: "Explain", meeting: "Meeting Summary", email: "Email Draft", study: "Study Helper", plan: "Plan My Day" }[tool.key] ?? tool.label}: ${input.trim()}`.trim())}
      >
        Ask in chat instead →
      </button>
    </div>
  );
}
