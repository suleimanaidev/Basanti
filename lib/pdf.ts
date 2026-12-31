import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, type ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";
import { pdfDir, setResultPdf, type SavedResult } from "./results";

/**
 * Build a PDF from a saved result using headless Chrome/Edge.
 *
 * Using the browser's print engine gives correct Arabic/Urdu shaping and
 * right-to-left layout (which plain PDF libraries do not do). The HTML sets
 * dir="rtl" + lang="ur" on Urdu blocks and uses installed Urdu/Naskh fonts.
 */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineMd(text: string): string {
  let out = escapeHtml(text);
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    const t = String(label).trim();
    if (/^\d{1,2}$/.test(t)) return `<a class="ref" href="${url}">[${t}]</a>`;
    return `<a href="${url}">${t}</a>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|\s)_([^_]+)_(?=\s|$|[.,;:!?])/g, "$1<em>$2</em>");
  return out;
}

function isUrdu(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text);
}

function dirAttrs(text: string): string {
  return isUrdu(text) ? 'dir="rtl" lang="ur" class="rtl"' : 'dir="auto"';
}

/** Minimal markdown -> HTML (headings, lists, paragraphs, links, bold). */
export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let para: string[] = [];
  let list: { type: "ul" | "ol"; items: string[] } | null = null;

  const flushPara = () => {
    if (para.length === 0) return;
    const text = para.join(" ");
    out.push(`<p ${dirAttrs(text)}>${inlineMd(text)}</p>`);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const attrs = dirAttrs(list.items.join(" "));
    out.push(`<${list.type} ${attrs}>${list.items.map((it) => `<li>${inlineMd(it)}</li>`).join("")}</${list.type}>`);
    list = null;
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      flushPara();
      flushList();
      const level = h[1].length;
      const text = h[2].trim();
      out.push(`<h${level} ${dirAttrs(text)}>${inlineMd(text)}</h${level}>`);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const ul = line.match(/^\s*[-*]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const type = ul ? "ul" : "ol";
      if (list && list.type !== type) flushList();
      if (!list) list = { type, items: [] };
      list.items.push((ul ? ul[1] : ol![1]).trim());
      continue;
    }
    flushList();
    para.push(line.trim());
  }
  flushPara();
  flushList();
  return out.join("\n");
}

function buildHtml(result: SavedResult): string {
  const body = markdownToHtml(result.content || result.summary || result.title);
  const created = new Date(result.createdAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(result.title)}</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  body {
    font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
    color: #111827; font-size: 11.5pt; line-height: 1.55; margin: 0;
  }
  header { border-bottom: 2px solid #6d28d9; padding-bottom: 10px; margin-bottom: 18px; }
  .brand { font-size: 10pt; color: #6d28d9; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
  .meta { font-size: 9pt; color: #6b7280; margin-top: 4px; }
  h1 { font-size: 20pt; line-height: 1.25; margin: 14px 0 10px; color: #1f2937; }
  h2 { font-size: 14pt; line-height: 1.35; margin: 18px 0 6px; color: #4c1d95; page-break-after: avoid; }
  h3 { font-size: 12pt; margin: 14px 0 4px; color: #374151; page-break-after: avoid; }
  p { margin: 6px 0; }
  ul, ol { margin: 6px 0 10px; padding-inline-start: 20px; }
  li { margin: 3px 0; }
  a { color: #2563eb; text-decoration: underline; word-break: break-all; }
  a.ref { font-size: 8pt; vertical-align: super; text-decoration: none; color: #6d28d9; font-weight: 700; }
  strong { font-weight: 700; }
  .rtl, [dir="rtl"] {
    direction: rtl; text-align: right; unicode-bidi: plaintext;
    font-family: "Noto Nastaliq Urdu", "Jameel Noori Nastaleeq", "Urdu Typesetting",
      "Noto Naskh Arabic", "Segoe UI", Tahoma, Arial, sans-serif;
    line-height: 2.05;
  }
  footer { margin-top: 22px; padding-top: 8px; border-top: 1px solid #e5e7eb; font-size: 9pt; color: #6b7280; }
</style>
</head>
<body>
  <header>
    <div class="brand">Basanti</div>
    <div class="meta">${escapeHtml(result.title)} · ${escapeHtml(created)}</div>
  </header>
  ${body}
  <footer>Generated by Basanti Voice Assistant · Result ID: ${escapeHtml(result.id)}</footer>
</body>
</html>`;
}

function findBrowsers(): string[] {
  const env = (process.env.CHROME_PATH || process.env.BROWSER_PATH || "").trim();
  const candidates: string[] = [];
  if (env) candidates.push(env);
  if (process.platform === "win32") {
    const pf = process.env.PROGRAMFILES || "C:/Program Files";
    const pf86 = process.env["PROGRAMFILES(X86)"] || "C:/Program Files (x86)";
    const local = process.env.LOCALAPPDATA || "";
    candidates.push(
      `${pf}/Google/Chrome/Application/chrome.exe`,
      `${pf86}/Google/Chrome/Application/chrome.exe`,
      `${local}/Google/Chrome/Application/chrome.exe`,
      `${pf86}/Microsoft/Edge/Application/msedge.exe`,
      `${pf}/Microsoft/Edge/Application/msedge.exe`
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium"
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/microsoft-edge"
    );
  }
  const found: string[] = [];
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && !found.includes(c)) found.push(c);
    } catch {
      /* ignore */
    }
  }
  return found;
}

/** Kill the browser and all of its child processes (Windows leaves children behind). */
function killTree(child: ChildProcess) {
  try {
    if (process.platform === "win32" && child.pid) {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    /* ignore */
  }
}

// 45 s per browser attempt: print-to-pdf of a small local file takes ~2-7 s on
// a calm machine and ~14 s under normal load, but during heavy parallel work
// (QA suite, many open Chrome windows) Chrome can stall for 30+ s. Two
// attempts fit inside the 120 s route deadline below. A genuinely hung
// browser is still killed so the next browser gets its turn.
const PDF_TIMEOUT_MS = 45000;

function slugify(s: string): string {
  const slug = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  return slug || "result";
}

export type PdfGenResult =
  | { ok: true; pdfPath: string; pdfName: string }
  | { ok: false; error: string };

export async function generateResultPdf(result: SavedResult): Promise<PdfGenResult> {
  const browsers = findBrowsers();
  if (browsers.length === 0) {
    return { ok: false, error: "PDF engine unavailable (Chrome/Edge not found on this machine)." };
  }
  const dir = pdfDir();
  const pdfName = `basanti-${slugify(result.title)}.pdf`;
  const pdfPath = path.join(dir, `${result.id}.pdf`);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "basanti-pdf-"));
  const htmlPath = path.join(tmpDir, "result.html");
  try {
    fs.writeFileSync(htmlPath, buildHtml(result), "utf8");
    const fileUrl = pathToFileURL(htmlPath).href;

    // Headless Chrome/Edge print-to-pdf. Each attempt uses a fresh profile and
    // a short timeout; a hung browser is killed with its whole process tree
    // and the next browser is tried.
    for (let i = 0; i < browsers.length; i++) {
      const browser = browsers[i];
      const profileDir = path.join(tmpDir, `profile-${i}`);
      fs.mkdirSync(profileDir, { recursive: true });
      if (fs.existsSync(pdfPath)) fs.unlinkSync(pdfPath);
      const args = [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-default-apps",
        "--disable-component-update",
        "--disable-dev-shm-usage",
        "--disable-features=Translate,MediaRouter,OptimizationHints,CalculateNativeWinOcclusion",
        "--no-pdf-header-footer",
        `--user-data-dir=${profileDir}`,
        `--print-to-pdf=${pdfPath}`,
        fileUrl,
      ];
      const started = Date.now();
      const code = await new Promise<number | null>((resolve) => {
        let done = false;
        const child = spawn(browser, args, { stdio: "ignore", windowsHide: true });
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          killTree(child);
          resolve(-1);
        }, PDF_TIMEOUT_MS);
        child.on("error", () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(-1);
        });
        child.on("exit", (c) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(c);
        });
      });
      const ms = Date.now() - started;
      const okFile = code === 0 && fs.existsSync(pdfPath) && fs.statSync(pdfPath).size > 100;
      if (okFile) {
        console.log(`[pdf] ${path.basename(browser)} generated ${result.id} in ${ms}ms`);
        return { ok: true, pdfPath, pdfName };
      }
      console.warn(`[pdf] ${path.basename(browser)} failed for ${result.id} (exit=${code}, ${ms}ms)`);
    }
    return { ok: false, error: "PDF generation failed." };
  } catch (e) {
    return { ok: false, error: `PDF generation failed: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export type PdfJobState = { status: "generating" | "ready" | "error"; error?: string };

type GlobalWithPdf = typeof globalThis & {
  __basantiPdfJobs?: Map<string, Promise<PdfGenResult>>;
  __basantiPdfState?: Map<string, PdfJobState>;
};
const pg = globalThis as GlobalWithPdf;
function pdfJobs() {
  if (!pg.__basantiPdfJobs) pg.__basantiPdfJobs = new Map();
  return pg.__basantiPdfJobs;
}
function pdfStates() {
  if (!pg.__basantiPdfState) pg.__basantiPdfState = new Map();
  return pg.__basantiPdfState;
}

export function pdfJobState(id: string): PdfJobState | null {
  return pdfStates().get(id) ?? null;
}

/**
 * Start PDF generation in the background (deduplicated per result id) and
 * return the shared promise. The HTTP route does not await this.
 */
export function startPdfJob(result: SavedResult): Promise<PdfGenResult> {
  const jobs = pdfJobs();
  const existing = jobs.get(result.id);
  if (existing) return existing;
  pdfStates().set(result.id, { status: "generating" });
  const p = generateResultPdf(result)
    .then((gen) => {
      if (gen.ok) {
        setResultPdf(result.id, gen.pdfPath, gen.pdfName);
        pdfStates().set(result.id, { status: "ready" });
      } else {
        pdfStates().set(result.id, { status: "error", error: gen.error });
      }
      return gen;
    })
    .finally(() => {
      jobs.delete(result.id);
    });
  jobs.set(result.id, p);
  return p;
}
