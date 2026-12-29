/**
 * YouTube search helper for the scheduled-task tool.
 *
 * - Loaded on demand (dynamic import in /api/task) so its code only ships when
 *   the search_youtube tool is actually called.
 * - Results are cached in memory for 10 minutes per normalized query.
 */
const YOUTUBE_CACHE_TTL_MS = 10 * 60 * 1000;

export type YouTubeResult = {
  title: string;
  url: string;
  channel?: string;
  duration?: string;
};

export type YouTubeResponse =
  | { ok: true; results: YouTubeResult[] }
  | { ok: false; error: string };

const cache = new Map<string, { at: number; value: YouTubeResponse }>();

function extractBalancedJson(html: string, marker: string): unknown | null {
  const idx = html.indexOf(marker);
  if (idx < 0) return null;
  const start = html.indexOf("{", idx + marker.length);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export async function searchYouTube(query: string): Promise<YouTubeResponse> {
  const key = query.trim().toLocaleLowerCase();
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < YOUTUBE_CACHE_TTL_MS) {
    return cached.value;
  }

  let value: YouTubeResponse;
  try {
    const res = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en`,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(12000),
      }
    );
    if (!res.ok) {
      value = { ok: false, error: `YouTube returned ${res.status}.` };
    } else {
      const html = await res.text();
      const data = extractBalancedJson(html, "ytInitialData");
      if (!data) {
        value = { ok: false, error: "Could not read YouTube results." };
      } else {
        const results: YouTubeResult[] = [];
        const walk = (node: any) => {
          if (!node || typeof node !== "object" || results.length >= 5) return;
          if (node.videoRenderer) {
            const v = node.videoRenderer;
            const title =
              v.title?.runs?.map((r: any) => r.text).join("") || v.title?.simpleText || "";
            if (v.videoId && title) {
              results.push({
                title,
                url: `https://www.youtube.com/watch?v=${v.videoId}`,
                channel: v.ownerText?.runs?.[0]?.text,
                duration: v.lengthText?.simpleText,
              });
            }
            return;
          }
          for (const k of Object.keys(node)) walk(node[k]);
        };
        walk(data);
        value = results.length
          ? { ok: true, results }
          : { ok: false, error: "No YouTube results found." };
      }
    }
  } catch (e) {
    value = { ok: false, error: `YouTube search failed: ${String(e).slice(0, 100)}` };
  }

  // Cache both hits and misses so repeated failures don't hammer YouTube.
  cache.set(key, { at: Date.now(), value });
  return value;
}
