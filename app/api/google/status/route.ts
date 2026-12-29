import { connection, NextResponse } from "next/server";
import { googleConfigured, loadTokens } from "@/lib/google";

/** GET /api/google/status -> connection state for the dashboard widget. */
export async function GET() {
  // Always read live token state at request time (cacheComponents enabled).
  await connection();
  if (!googleConfigured()) {
    return NextResponse.json(
      { connected: false, configured: false },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  const t = loadTokens();
  return NextResponse.json(
    { connected: Boolean(t?.refreshToken), configured: true, email: t?.email ?? null },
    { headers: { "Cache-Control": "no-store" } }
  );
}
