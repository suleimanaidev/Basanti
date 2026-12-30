import fs from "node:fs";
import path from "node:path";

/**
 * Saved long results (web search, email, Drive, YouTube, task lists).
 *
 * Long content is written straight into the chat panel by the client and is
 * NEVER sent back to the LLM/TTS. The voice agent only gets a compact
 * FunctionCallResponse: status, one-line summary, message and resultId.
 * Follow-up questions fetch a relevant part by resultId, and PDFs are built
 * from the saved result.
 */

export type ResultSource = { title: string; url: string };

export type SavedResult = {
  id: string;
  kind: string;
  title: string;
  summary: string;
  content: string;
  sources: ResultSource[];
  createdAt: number;
  pdfPath?: string | null;
  pdfName?: string | null;
};

type Store = Record<string, SavedResult>;

const DATA_DIR = path.join(process.cwd(), ".data");
const STORE_FILE = path.join(DATA_DIR, "results.json");
const PDF_DIR = path.join(DATA_DIR, "pdfs");

type GlobalWithStore = typeof globalThis & { __basantiResults?: Store };
const g = globalThis as GlobalWithStore;

function loadStore(): Store {
  if (g.__basantiResults) return g.__basantiResults;
  try {
    const raw = fs.readFileSync(STORE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    g.__basantiResults = parsed && typeof parsed === "object" ? (parsed as Store) : {};
  } catch {
    g.__basantiResults = {};
  }
  return g.__basantiResults;
}

function saveStore(store: Store) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2));
  } catch {
    /* keep in-memory copy if disk write fails */
  }
}

export function newResultId(): string {
  return `res_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function saveResult(input: {
  id?: string;
  kind: string;
  title: string;
  summary: string;
  content: string;
  sources?: ResultSource[];
}): SavedResult {
  const store = loadStore();
  const result: SavedResult = {
    id: input.id || newResultId(),
    kind: input.kind || "result",
    title: input.title || "Result",
    summary: input.summary || "",
    content: input.content || "",
    sources: Array.isArray(input.sources) ? input.sources.filter((s) => s && s.url) : [],
    createdAt: Date.now(),
    pdfPath: null,
    pdfName: null,
  };
  store[result.id] = result;
  // Keep the store bounded (most recent 200 results).
  const ids = Object.keys(store).sort((a, b) => store[a].createdAt - store[b].createdAt);
  while (ids.length > 200) {
    const old = ids.shift();
    if (old) delete store[old];
  }
  saveStore(store);
  return result;
}

export function getResult(id: string): SavedResult | null {
  if (!id) return null;
  const store = loadStore();
  return store[id] ?? null;
}

export function latestResult(): SavedResult | null {
  const store = loadStore();
  const all = Object.values(store);
  if (all.length === 0) return null;
  return all.sort((a, b) => b.createdAt - a.createdAt)[0];
}

export function setResultPdf(id: string, pdfPath: string, pdfName: string): SavedResult | null {
  const store = loadStore();
  const r = store[id];
  if (!r) return null;
  r.pdfPath = pdfPath;
  r.pdfName = pdfName;
  saveStore(store);
  return r;
}

export function pdfDir(): string {
  fs.mkdirSync(PDF_DIR, { recursive: true });
  return PDF_DIR;
}

/** Split markdown content into heading sections (keeps the heading with its body). */
function splitSections(content: string): { heading: string; body: string }[] {
  const lines = content.split(/\r?\n/);
  const sections: { heading: string; body: string }[] = [];
  let cur = { heading: "", body: "" };
  for (const line of lines) {
    if (/^#{1,3}\s+/.test(line)) {
      if (cur.heading || cur.body.trim()) sections.push(cur);
      cur = { heading: line.replace(/^#{1,3}\s+/, "").trim(), body: "" };
    } else {
      cur.body += line + "\n";
    }
  }
  if (cur.heading || cur.body.trim()) sections.push(cur);
  return sections;
}

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "about", "what", "when", "where", "which",
  "who", "how", "why", "did", "does", "was", "were", "are", "is", "of", "to", "in", "on", "at",
  "it", "its", "tell", "me", "more", "say", "said", "does", "please", "result", "article",
]);

const ORDINAL_WORDS: Record<string, number> = {
  first: 1, one: 1, second: 2, two: 2, third: 3, three: 3, fourth: 4, four: 4, fifth: 5, five: 5,
  sixth: 6, six: 6, seventh: 7, seven: 7, eighth: 8, eight: 8, ninth: 9, nine: 9, tenth: 10, ten: 10,
};

/** Detect "second story", "story 2", "2nd", "#3" style references. */
function ordinalIndex(q: string): number | null {
  const s = q.toLowerCase();
  const explicit = s.match(/\b(?:story|item|article|result|headline|link|source|number|no\.?|#)\s*(\d{1,2})\b/);
  if (explicit) return Number(explicit[1]);
  const nth = s.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/);
  if (nth) return Number(nth[1]);
  for (const w of s.split(/[^a-z0-9]+/)) {
    if (ORDINAL_WORDS[w]) return ORDINAL_WORDS[w];
  }
  return null;
}

/**
 * Return only the part of a saved result relevant to a follow-up query.
 * Used by the get_result_part tool so the agent never receives the full text.
 */
export function getResultPart(id: string, query: string): { ok: boolean; id?: string; title?: string; part?: string; error?: string } {
  const result = getResult(id) || latestResult();
  if (!result) return { ok: false, error: "No saved result found for that id." };
  const sections = splitSections(result.content);
  if (sections.length === 0) {
    return { ok: true, id: result.id, title: result.title, part: result.content.slice(0, 1200) };
  }
  const fmt = (sec: { heading: string; body: string }) => `## ${sec.heading}\n${sec.body.trim()}`.trim().slice(0, 1600);

  // "What did the second story say?" → return that numbered section directly.
  const ord = ordinalIndex(query || "");
  if (ord) {
    const numbered = sections.filter((s) => /^\d+\s*[.)]?\s/.test(s.heading));
    const pick =
      sections.find((s) => new RegExp(`^${ord}\\s*[.)]?\\s`).test(s.heading)) ||
      numbered[ord - 1];
    if (pick) return { ok: true, id: result.id, title: result.title, part: fmt(pick) };
  }

  const terms = (query || "")
    .toLowerCase()
    .split(/[^a-z0-9\u0600-\u06FF]+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !ORDINAL_WORDS[w]);
  // Skip the intro/header block (before the first numbered section) when scoring.
  const bodySections = sections.length > 1 && !/^\d/.test(sections[0].heading) ? sections.slice(1) : sections;
  const scored = bodySections
    .map((sec, idx) => {
      const hay = `${sec.heading}\n${sec.body}`.toLowerCase();
      let score = 0;
      for (const t of terms) {
        if (!t) continue;
        if (sec.heading.toLowerCase().includes(t)) score += 3;
        const matches = hay.split(t).length - 1;
        score += Math.min(matches, 4);
      }
      return { sec, idx, score };
    })
    .sort((a, b) => b.score - a.score || a.idx - b.idx);
  const best = scored.filter((s) => s.score > 0).slice(0, 2);
  const chosen = best.length ? best : scored.slice(0, 1);
  const part = chosen.map((s) => fmt(s.sec)).join("\n\n").slice(0, 1600);
  return { ok: true, id: result.id, title: result.title, part };
}
