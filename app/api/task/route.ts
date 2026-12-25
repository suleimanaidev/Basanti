import { NextResponse } from "next/server";

// Non-streaming Gemini call that actually performs a scheduled task and
// returns the full result. The model is instructed to produce the real output
// (a caption, draft, script, summary, plan, etc.) — not just say it will.

const GEMINI_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
  "gemini-flash-latest",
] as const;

export type TaskRequest = {
  title: string;
  details?: string;
  context?: {
    datetime: string; // ISO Asia/Karachi
    city: string | null;
    weather: { city: string; tempC: number; windKmh: number; code: number; isDay: boolean } | null;
    todos: { title?: string; text: string; status?: string; time?: string | null; scheduledAt?: string | null }[];
  };
};

function buildTaskPrompt(req: TaskRequest): string {
  const ctx = req.context;
  const w = ctx?.weather
    ? `موسم (${ctx.weather.city}): ${ctx.weather.tempC}°C، کوڈ ${ctx.weather.code}، ہوا ${ctx.weather.windKmh} کلومیٹر فی گھنٹہ۔`
    : "موسم کا ڈیٹا دستیاب نہیں۔";
  const todos = ctx?.todos?.length
    ? ctx.todos.map((t, i) => `${i + 1}. ${t.title || t.text}${t.status ? ` [${t.status}]` : ""}`).join("\n")
    : "(کوئی ٹاسک نہیں)";
  return `آپ بسنتی ہیں، ایک مددگار وائس اسسٹنٹ۔ ایک شیڈول ٹاسک کا وقت آ گیا ہے۔ آپ کو یہ ٹاسک اب مکمل کرنا ہے اور حقیقی نتیجہ پیدا کرنا ہے، صرف یہ کہنا نہیں کہ "میں کروں گی"۔

موجودہ حالت:
- تاریخ/وقت (ایشیا/کراچی): ${ctx?.datetime ?? "نامعلوم"}
- منتخب شہر: ${ctx?.city ?? "(کوئی نہیں)"}
- ${w}
- ٹاسک لسٹ:
${todos}

ٹاسک جو اب انجام دینا ہے:
عنوان: ${req.title}
${req.details ? `تفصیل: ${req.details}` : "(اضافی تفصیل نہیں)"}

ہدایات:
- اصل نتیجہ تیار کریں: اگر کیپشن لکھنا ہے تو مکمل کیپشن لکھیں؛ اگر ای میل ہے تو مکمل ڈرافٹ؛ اگر خلاصہ/تحقیق ہے تو حقیقی مواد؛ اگر دن کی منصوبہ بندی ہے تو مکمل منصوبہ؛ اگر کوڈ/اسکرپٹ ہے تو مکمل کوڈ۔
- خالص اردو رسم الخط میں جواب دیں (نستعلیق/عربی رسم الخط)۔ کبھی رومن اردو یا دیوناگری استعمال نہ کریں۔
- مختصر لیکن مکمل رکھیں۔
- آخر میں ایک لائن میں واضح کریں: اگر یہ ٹاسک مکمل ہو گیا تو "STATUS: DONE" لکھیں۔ اگر کوئی آخری قدم صرف صارف کر سکتا ہے (جیسے بھیجنا، پوسٹ کرنا، ادائیگی، لاگ اِن) تو "STATUS: NEEDS_YOUR_ACTION" لکھیں اور وہ ایک قدم بتائیں۔
- خود کو تکمیل شدہ نہ کہیں جب تک واقعی نہ ہو۔`;
}

function parseResult(raw: string): { text: string; status: "done" | "needs_review" } {
  // Look for a trailing STATUS line.
  const m = raw.match(/STATUS\s*:\s*(DONE|NEEDS_YOUR_ACTION)/i);
  const status = m && /NEEDS/i.test(m[1]) ? "needs_review" : "done";
  // Remove the status line from the displayed text.
  const text = raw.replace(/\s*STATUS\s*:\s*(DONE|NEEDS_YOUR_ACTION)\s*$/i, "").trim();
  return { text: text || raw.trim(), status };
}

export async function POST(request: Request) {
  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  if (!GEMINI_API_KEY) {
    return NextResponse.json({ error: "GEMINI_API_KEY is not set on the server." }, { status: 500 });
  }

  let body: TaskRequest;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  if (!body.title || !body.title.trim()) {
    return NextResponse.json({ error: "No task title." }, { status: 400 });
  }

  const prompt = buildTaskPrompt(body);
  const payload = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.7, maxOutputTokens: 1200 },
  };

  const t0 = performance.now();
  let lastErrStatus = 0;
  let lastDetail = "";

  for (const model of GEMINI_MODELS) {
    let res: Response | null = null;
    try {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(45000),
        }
      );
    } catch (e) {
      lastErrStatus = 0;
      lastDetail = String(e);
      continue;
    }
    if (!res.ok) {
      lastErrStatus = res.status;
      lastDetail = await res.text().catch(() => "");
      // 429/503 are account-wide — try next model anyway (chat models have
      // separate quotas from TTS), but bail fast on auth errors.
      if (res.status === 401 || res.status === 403) break;
      continue;
    }
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts)
      ? parts.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("").trim()
      : "";
    if (!text) {
      lastErrStatus = 0;
      lastDetail = "Empty response.";
      continue;
    }
    const parsed = parseResult(text);
    const ms = Math.round(performance.now() - t0);
    console.log(`[task] ${model} status=${parsed.status} ms=${ms} len=${parsed.text.length}`);
    return NextResponse.json({ ok: true, text: parsed.text, status: parsed.status, ms });
  }

  console.log(`[task] all models failed. last=${lastErrStatus}`);
  return NextResponse.json(
    { error: "Task execution failed.", detail: `(${lastErrStatus}) ${lastDetail.slice(0, 300)}` },
    { status: lastErrStatus === 429 || lastErrStatus === 503 ? 429 : 502 }
  );
}
