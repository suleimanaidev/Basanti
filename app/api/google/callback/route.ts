import { NextResponse } from "next/server";
import { exchangeCode, verifyState } from "@/lib/google";

/** OAuth redirect target: exchanges the code, stores encrypted tokens, back to /app. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = url.origin;
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");
  const state = url.searchParams.get("state");
  const back = (status: string) =>
    NextResponse.redirect(`${origin}/app?google=${encodeURIComponent(status)}`, {
      headers: { "Cache-Control": "no-store" },
    });

  if (error) return back(`error:${error}`);
  if (!code || !verifyState(state)) return back("error:invalid_state");

  const result = await exchangeCode(code, origin);
  return back(result.ok ? "connected" : `error:${encodeURIComponent(result.error || "unknown")}`);
}
