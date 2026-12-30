import fs from "node:fs";
import path from "node:path";
import { browserScreenshotDir } from "@/lib/browser";

const NO_STORE = { "Cache-Control": "no-store" };

/** GET /api/browser/screenshot?file=<runid-n.png> — serve a browser step screenshot. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const file = url.searchParams.get("file") || "";
  if (!/^[a-z0-9-]+\.png$/i.test(file)) {
    return new Response(JSON.stringify({ ok: false, error: "Invalid file." }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...NO_STORE },
    });
  }
  try {
    const full = path.join(browserScreenshotDir(), file);
    if (!fs.existsSync(full)) {
      return new Response(JSON.stringify({ ok: false, error: "Not found." }), {
        status: 404,
        headers: { "Content-Type": "application/json", ...NO_STORE },
      });
    }
    const buf = fs.readFileSync(full);
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": "image/png", "Content-Length": String(buf.length), ...NO_STORE },
    });
  } catch {
    return new Response(JSON.stringify({ ok: false, error: "Could not read screenshot." }), {
      status: 500,
      headers: { "Content-Type": "application/json", ...NO_STORE },
    });
  }
}
