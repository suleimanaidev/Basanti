import { NextResponse } from "next/server";
import { searchWeb } from "@/lib/web-search";
import { saveResult } from "@/lib/results";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/web-search { query }
 * Runs a Tavily advanced search with raw page content, has Gemini (Groq
 * fallback) write the answer, saves ONLY that answer (sources are stored
 * separately, never shown as raw snippets), and returns the result id +
 * one-line summary. On LLM failure it returns an error, never raw results.
 */
export async function POST(request: Request) {
  let body: { query?: string; detailed?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400, headers: NO_STORE });
  }
  const query = String(body?.query ?? "").trim();
  if (!query) {
    return NextResponse.json({ ok: false, error: "No search query." }, { status: 400, headers: NO_STORE });
  }
  try {
    const r = await searchWeb(query, { detailed: body?.detailed !== false });
    if (!r.ok) {
      return NextResponse.json(
        {
          ok: false,
          blocked: Boolean(r.blocked),
          category: r.category,
          reason: r.blocked ? r.error : undefined,
          error: r.error || "Could not write an answer.",
        },
        { status: 200, headers: NO_STORE }
      );
    }
    const saved = saveResult({
      kind: "web_search",
      title: r.title,
      summary: r.summary,
      content: r.content,
      sources: r.sources,
    });
    console.log(`[web-search] saved ${saved.id} (${r.provider}/${r.model}, ${saved.content.length} chars)`);
    return NextResponse.json(
      {
        ok: true,
        resultId: saved.id,
        title: saved.title,
        summary: saved.summary,
        content: saved.content,
        count: saved.sources.length,
      },
      { headers: NO_STORE }
    );
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: `Web search failed: ${e instanceof Error ? e.message : String(e)}` },
      { status: 502, headers: NO_STORE }
    );
  }
}
