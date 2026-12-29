/**
 * Groq OpenAI-compatible LLM fallback (tried after Gemini).
 *
 * Models verified live against https://api.groq.com/openai/v1/models:
 *  - qwen/qwen3.8-27b      (fast ~340ms, strong Urdu + tool calling, no reasoning overhead)
 *  - openai/gpt-oss-120b   (high quality Urdu + tool calling; uses reasoning_effort: "low")
 *  - openai/gpt-oss-20b    (fast lightweight backup; uses reasoning_effort: "low")
 */

export const GROQ_MODELS = [
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
] as const;

export const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";

export type OpenAIToolDef = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type GroqToolCall = {
  name: string;
  args: Record<string, unknown>;
  id?: string;
};

export type GroqMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

export function toOpenAITools(
  declarations: { name: string; description: string; parameters: Record<string, unknown> }[]
): OpenAIToolDef[] {
  return declarations.map((d) => ({
    type: "function",
    function: {
      name: d.name,
      description: d.description,
      parameters: d.parameters,
    },
  }));
}

export function buildGroqChatMessages(
  systemPrompt: string,
  userText: string | null,
  history: { role: "user" | "model"; text: string }[],
  toolCalls: GroqToolCall[],
  toolResults: { name: string; id?: string; response: unknown }[]
): GroqMessage[] {
  const messages: GroqMessage[] = [{ role: "system", content: systemPrompt }];
  for (const m of history.slice(-6)) {
    messages.push({
      role: m.role === "model" ? "assistant" : "user",
      content: m.text,
    });
  }
  if (userText) {
    messages.push({ role: "user", content: userText });
  }
  if (toolCalls.length > 0) {
    const ids = toolCalls.map((c, idx) => c.id || `call_${idx}_${c.name}`);
    messages.push({
      role: "assistant",
      content: null,
      tool_calls: toolCalls.map((c, idx) => ({
        id: ids[idx],
        type: "function",
        function: {
          name: c.name,
          arguments: JSON.stringify(c.args || {}),
        },
      })),
    });
    for (let i = 0; i < toolResults.length; i++) {
      const r = toolResults[i];
      const matchId = r.id || ids[i] || `call_${i}_${r.name}`;
      messages.push({
        role: "tool",
        tool_call_id: matchId,
        content: JSON.stringify(r.response ?? {}),
      });
    }
  }
  return messages;
}

export function groqExtraParams(model: string): Record<string, unknown> {
  // gpt-oss models are reasoning models; keep reasoning_effort low so chat
  // stays fast and doesn't exhaust max_tokens on internal thoughts.
  if (model.startsWith("openai/gpt-oss-")) {
    return { reasoning_effort: "low" };
  }
  return {};
}

export type GroqStreamResult =
  | { ok: true; ttftMs: number; totalMs: number; toolCalls: GroqToolCall[]; model: string }
  | { ok: false; status: number; detail: string };

const encoder = new TextEncoder();
const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;

export async function streamGroqChat(
  model: string,
  apiKey: string,
  messages: GroqMessage[],
  tools: OpenAIToolDef[],
  controller: Pick<ReadableStreamDefaultController<Uint8Array>, "enqueue">,
  opts?: { maxTokens?: number; temperature?: number },
  signal?: AbortSignal
): Promise<GroqStreamResult> {
  const t0 = performance.now();
  let ttftMs = 0;

  const payload: Record<string, unknown> = {
    model,
    messages,
    stream: true,
    temperature: opts?.temperature ?? 0.7,
    max_tokens: opts?.maxTokens ?? 450,
    ...groqExtraParams(model),
  };
  if (tools.length > 0) {
    payload.tools = tools;
    payload.tool_choice = "auto";
  }

  let res: Response | null = null;
  try {
    res = await fetch(GROQ_CHAT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(30000)]),
    });
  } catch (e) {
    return { ok: false, status: 0, detail: String(e) };
  }

  if (!res || !res.ok || !res.body) {
    return {
      ok: false,
      status: res?.status ?? 0,
      detail: (await res?.text().catch(() => "")) ?? "",
    };
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const tcAccum = new Map<number, { id?: string; name: string; argsStr: string }>();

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
        const raw = s.slice(5).trim();
        if (!raw || raw === "[DONE]") continue;
        let obj: any;
        try {
          obj = JSON.parse(raw);
        } catch {
          continue;
        }
        const delta = obj?.choices?.[0]?.delta;
        if (!delta) continue;

        if (typeof delta.content === "string" && delta.content) {
          if (!ttftMs) ttftMs = Math.round(performance.now() - t0);
          controller.enqueue(encoder.encode(sse({ t: "delta", text: delta.content })));
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = typeof tc.index === "number" ? tc.index : 0;
            const cur = tcAccum.get(idx) ?? { id: undefined, name: "", argsStr: "" };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name += tc.function.name;
            if (typeof tc.function?.arguments === "string") cur.argsStr += tc.function.arguments;
            tcAccum.set(idx, cur);
          }
        }
      }
    }

    const toolCalls: GroqToolCall[] = [];
    for (const [, entry] of Array.from(tcAccum.entries()).sort((a, b) => a[0] - b[0])) {
      if (!entry.name) continue;
      let args: Record<string, unknown> = {};
      if (entry.argsStr.trim()) {
        try {
          const parsed = JSON.parse(entry.argsStr);
          if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
        } catch {
          args = {};
        }
      }
      toolCalls.push({ name: entry.name, args, id: entry.id });
    }

    if (!ttftMs && !toolCalls.length) return { ok: false, status: 502, detail: "Empty response." };
    const totalMs = Math.round(performance.now() - t0);
    return { ok: true, ttftMs, totalMs, toolCalls, model };
  } finally {
    reader.releaseLock?.();
  }
}

export type GroqGenResult =
  | { ok: true; data: any }
  | { ok: false; status: number; detail: string };

export async function generateGroqOnce(
  model: string,
  apiKey: string,
  messages: GroqMessage[],
  tools?: OpenAIToolDef[],
  opts?: { maxTokens?: number; temperature?: number }
): Promise<GroqGenResult> {
  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature: opts?.temperature ?? 0.7,
    max_tokens: opts?.maxTokens ?? 4096,
    ...groqExtraParams(model),
  };
  if (tools && tools.length > 0) {
    payload.tools = tools;
    payload.tool_choice = "auto";
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(GROQ_CHAT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        if ((res.status === 429 || res.status === 503 || res.status === 502) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 700));
          continue;
        }
        return { ok: false, status: res.status, detail };
      }
      const data = await res.json();
      return { ok: true, data };
    } catch (e) {
      if (attempt === 1) return { ok: false, status: 0, detail: String(e) };
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return { ok: false, status: 0, detail: "Groq request failed." };
}
