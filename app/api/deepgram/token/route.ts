import { NextResponse } from "next/server";
import { getDeepgramApiKey } from "@/lib/env";

/**
 * Issues a short-lived Deepgram browser token via POST /v1/auth/grant.
 * If the configured Deepgram key does not have permission to mint tokens
 * (Deepgram returns 403), reports `mode: "server_bridge"` so the client uses
 * the server-side streaming STT bridge instead. Token values are never logged.
 */
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST() {
  const key = getDeepgramApiKey();
  if (!key) {
    return NextResponse.json(
      { ok: false, error: "Voice is not configured on the server." },
      { status: 500, headers: NO_STORE }
    );
  }
  try {
    const res = await fetch("https://api.deepgram.com/v1/auth/grant", {
      method: "POST",
      headers: {
        Authorization: `Token ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ttl_seconds: 60 }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      const token = typeof data?.access_token === "string" ? data.access_token : "";
      if (token) {
        const expiresIn = Number(data?.expires_in) || 60;
        console.log(`[deepgram] temporary browser token issued (ttl=${expiresIn}s)`);
        return NextResponse.json(
          { ok: true, mode: "temporary_token", token, expiresIn },
          { headers: NO_STORE }
        );
      }
    }
    console.warn(
      `[deepgram] temporary token grant unavailable (${res.status}); using server-bridged streaming STT`
    );
    return NextResponse.json(
      {
        ok: false,
        mode: "server_bridge",
        upstreamStatus: res.status,
        error: "Temporary browser tokens are not permitted for this Deepgram key; using server-side streaming.",
      },
      { headers: NO_STORE }
    );
  } catch {
    console.warn("[deepgram] temporary token request failed; using server-bridged streaming STT");
    return NextResponse.json(
      { ok: false, mode: "server_bridge", error: "Temporary token request failed; using server-side streaming." },
      { headers: NO_STORE }
    );
  }
}
