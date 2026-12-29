import { NextResponse } from "next/server";
import { buildAuthUrl, googleConfigured } from "@/lib/google";

/** Starts the Google OAuth consent flow (Calendar + Gmail + Drive scopes). */
export async function GET(request: Request) {
  if (!googleConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Google sign-in is not configured on the server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
  const origin = new URL(request.url).origin;
  return NextResponse.redirect(buildAuthUrl(origin), { headers: { "Cache-Control": "no-store" } });
}
