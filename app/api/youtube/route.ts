import { NextResponse } from "next/server";
import { searchYouTube } from "@/lib/youtube";

/** POST /api/youtube { query } -> top YouTube matches (titles + links). */
export async function POST(request: Request) {
  let body: { query?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const query = String(body?.query ?? "").trim();
  if (!query) {
    return NextResponse.json({ error: "No search query." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const result = await searchYouTube(query);
  return NextResponse.json(result, {
    status: result.ok ? 200 : 502,
    headers: { "Cache-Control": "no-store" },
  });
}
