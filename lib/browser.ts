/**
 * Headless browser browsing for Basanti (Playwright Core + installed Chrome/Edge).
 *
 * Emits real steps (opening → clicking → reading) with a screenshot per step
 * and returns the visible page text. No API key needed.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright-core";
import type { ActivityEvent } from "@/lib/activity";

export type FormFieldInput = { name?: string; value: string; selector?: string };
export type FilledField = { field: string; value: string; input: string };

export type BrowseResult =
  | {
      ok: true;
      url: string;
      title: string;
      text: string;
      screenshots: string[];
      needsConfirmation?: boolean;
      actionId?: string;
      summary?: string;
      filled?: FilledField[];
    }
  | { ok: false; error: string };

function findBrowserExecutable(): string | null {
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
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c)) return c;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.slice(0, 40);
  }
}

export function browserScreenshotDir(): string {
  const dir = path.join(process.cwd(), ".data", "browser");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function browseWeb(
  input: { query?: string; url?: string },
  onEvent?: (ev: ActivityEvent) => void
): Promise<BrowseResult> {
  const emit = (ev: ActivityEvent) => {
    try {
      onEvent?.(ev);
    } catch {
      /* listener failed — never break browsing */
    }
  };
  const urlArg = (input.url || "").trim();
  const query = (input.query || "").trim();
  let activeStep: { id: string; label: string; detail?: string } | null = null;
  const setActive = (id: string, label: string, detail?: string) => {
    activeStep = { id, label, detail };
    emit({ type: "step", id, status: "running", label, detail });
  };
  const fail = (message: string): BrowseResult => {
    const err = message.slice(0, 200);
    if (activeStep) {
      emit({ type: "step", id: activeStep.id, status: "error", label: activeStep.label, detail: activeStep.detail, error: err });
    } else {
      emit({ type: "step", id: "browser", status: "error", label: "Browsing the web", error: err });
    }
    return { ok: false, error: err };
  };

  if (!urlArg && !query) return fail("No URL or search query.");
  const executablePath = findBrowserExecutable();
  if (!executablePath) return fail("Browser engine unavailable (Chrome/Edge not found).");

  const runId = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const dir = browserScreenshotDir();
  const shots: string[] = [];
  let shotN = 0;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;

  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-extensions"],
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    const screenshot = async (): Promise<string> => {
      const name = `${runId}-${++shotN}.png`;
      await page.screenshot({ path: path.join(dir, name), type: "png" });
      const url = `/api/browser/screenshot?file=${encodeURIComponent(name)}`;
      shots.push(url);
      return url;
    };

    if (urlArg) {
      const target = /^https?:\/\//i.test(urlArg) ? urlArg : `https://${urlArg}`;
      const label = `Opening ${safeHost(target)}`;
      setActive("opening", label, target);
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 20000 });
      await page.waitForTimeout(800);
      const shot = await screenshot();
      emit({ type: "step", id: "opening", status: "done", label, detail: target, screenshot: shot });
    } else {
      const label = "Opening search";
      setActive("opening", label, `"${query}"`);
      const searchUrl = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
      await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
      const RESULT_SELECTOR = "a.result-link";
      await page.waitForSelector(RESULT_SELECTOR, { timeout: 12000 }).catch(() => null);
      await page.waitForTimeout(600);
      const searchShot = await screenshot();
      emit({ type: "step", id: "opening", status: "done", label, detail: `"${query}"`, screenshot: searchShot });

      const first = await page.evaluate((sel) => {
        const links = Array.from(document.querySelectorAll(sel)) as HTMLAnchorElement[];
        const a = links.find((x) => /^https?:\/\//i.test(x.href)) || links[0];
        if (!a) return null;
        return { title: (a.textContent || "").trim(), href: a.href };
      }, RESULT_SELECTOR);
      let target = first?.href || "";
      try {
        const u = new URL(target);
        const uddg = u.searchParams.get("uddg");
        if (uddg) target = uddg;
      } catch {
        /* keep target */
      }
      if (!first || !/^https?:\/\//i.test(target)) return fail("No search results found.");

      const clickLabel = "Clicking result";
      const clickDetail = (first.title || safeHost(target)).slice(0, 80);
      setActive("clicking", clickLabel, clickDetail);
      try {
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => null),
          page.click(RESULT_SELECTOR, { timeout: 8000 }),
        ]);
      } catch {
        await page.goto(target, { waitUntil: "domcontentloaded", timeout: 15000 });
      }
      await page.waitForTimeout(800);
      const clickShot = await screenshot();
      emit({ type: "step", id: "clicking", status: "done", label: clickLabel, detail: clickDetail, screenshot: clickShot });
    }

    const finalUrl = page.url();
    const readLabel = "Reading page";
    const readHost = safeHost(finalUrl);
    setActive("reading", readLabel, readHost);
    await page.waitForTimeout(400);
    const info = await page.evaluate(() => {
      const title = document.title || "";
      const main = document.querySelector("article, main") as HTMLElement | null;
      const raw = main?.innerText || document.body?.innerText || "";
      const lines = raw
        .replace(/\r/g, "")
        .split("\n")
        .map((l) => l.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      return { title, text: lines.join("\n").slice(0, 7000) };
    });
    const readShot = await screenshot();
    emit({ type: "step", id: "reading", status: "done", label: readLabel, detail: readHost, screenshot: readShot });
    console.log(`[browser] read ${finalUrl} — ${info.text.length} chars`);
    return { ok: true, url: finalUrl, title: info.title || readHost, text: info.text, screenshots: shots };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  } finally {
    try {
      await browser?.close();
    } catch {
      /* ignore */
    }
  }
}

// ---- Form filling (fill fields, then confirm before submit) ----

type FormSession = {
  id: string;
  runId: string;
  createdAt: number;
  browser: Browser;
  page: Page;
  url: string;
  title: string;
  summary: string;
  filled: FilledField[];
  screenshots: string[];
};

const FORM_TTL_MS = 5 * 60 * 1000;
const formStore = globalThis as unknown as { __basantiFormSessions?: Map<string, FormSession> };
const formSessions: Map<string, FormSession> = formStore.__basantiFormSessions ?? new Map();
formStore.__basantiFormSessions = formSessions;

function pruneFormSessions() {
  const now = Date.now();
  for (const [id, s] of formSessions) {
    if (now - s.createdAt > FORM_TTL_MS) {
      formSessions.delete(id);
      void s.browser.close().catch(() => {});
    }
  }
}

function normText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[_\-[\]]+/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const FIELD_ALIASES: Record<string, string[]> = {
  email: ["email", "e mail", "mail"],
  phone: ["phone", "telephone", "mobile", "tel", "cell"],
  message: ["message", "comment", "comments", "body", "details", "textarea", "description"],
  name: ["name", "full name", "your name", "username"],
  subject: ["subject", "title", "topic"],
  address: ["address", "street", "location"],
  city: ["city", "town"],
  zip: ["zip", "postal", "postcode", "post code"],
  company: ["company", "organization", "organisation"],
};

type DetectedField = { index: number; tag: string; type: string; text: string; label: string; name: string };

function scoreField(query: string, field: DetectedField): number {
  const q = normText(query);
  if (!q) return 0;
  const variants = [q, ...(FIELD_ALIASES[q] || []).map(normText)];
  const nameNorm = normText(field.name);
  let best = 0;
  for (const v of variants) {
    if (!v) continue;
    let s = 0;
    if (nameNorm && nameNorm === v) s = 100;
    else if (normText(field.label) === v) s = 90;
    else if (field.text.includes(v)) s = 70;
    else {
      const parts = v.split(" ").filter(Boolean);
      if (parts.length && parts.every((p) => field.text.includes(p))) s = 55;
      else if (parts.some((p) => p.length >= 3 && field.text.includes(p))) s = 30;
    }
    if (field.type && (v === field.type || v.includes(field.type))) s += 10;
    if (s > best) best = s;
  }
  return best;
}

async function detectFields(page: Page): Promise<DetectedField[]> {
  return page.evaluate(() => {
    const els = Array.from(document.querySelectorAll("input, textarea, select")) as Array<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >;
    const visible = els.filter((el) => {
      const t = (el.getAttribute("type") || "").toLowerCase();
      if (["hidden", "submit", "button", "reset", "file", "image"].includes(t)) return false;
      const r = el.getBoundingClientRect();
      const st = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
    });
    const out: Array<{ index: number; tag: string; type: string; text: string; label: string; name: string }> = [];
    visible.forEach((el, i) => {
      el.setAttribute("data-basanti-field", String(i));
      const parts: string[] = [];
      const byFor = el.id ? (document.querySelector(`label[for="${CSS.escape(el.id)}"]`) as HTMLElement | null) : null;
      if (byFor?.innerText) parts.push(byFor.innerText);
      const wrap = el.closest("label") as HTMLElement | null;
      if (wrap?.innerText) parts.push(wrap.innerText);
      const attrs = ["aria-label", "placeholder", "name", "id", "autocomplete", "type", "title"];
      for (const at of attrs) {
        const v = el.getAttribute(at);
        if (v) parts.push(v);
      }
      const label = (
        (byFor?.innerText || wrap?.innerText || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || el.id || el.tagName) +
        ""
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40);
      out.push({
        index: i,
        tag: el.tagName.toLowerCase(),
        type: (el.getAttribute("type") || "").toLowerCase(),
        text: parts.join(" ").toLowerCase().replace(/[_\-[\]]+/g, " ").replace(/\s+/g, " ").trim(),
        label,
        name: el.getAttribute("name") || "",
      });
    });
    return out;
  });
}

async function readPageInfo(page: Page): Promise<{ url: string; title: string; text: string }> {
  const info = await page.evaluate(() => {
    const title = document.title || "";
    const main = document.querySelector("article, main") as HTMLElement | null;
    const raw = main?.innerText || document.body?.innerText || "";
    const lines = raw
      .replace(/\r/g, "")
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    return { title, text: lines.join("\n").slice(0, 7000) };
  });
  return { url: page.url(), ...info };
}

/**
 * Open a page (URL or search → top result), fill form fields matched by
 * label/placeholder/name/type, and either finish (submit=false) or hold the
 * live browser session and return a confirmation id so the user can approve
 * the actual submit.
 */
export async function fillForm(
  input: { query?: string; url?: string; fields: FormFieldInput[]; submit?: boolean },
  onEvent?: (ev: ActivityEvent) => void
): Promise<BrowseResult> {
  const emit = (ev: ActivityEvent) => {
    try {
      onEvent?.(ev);
    } catch {
      /* ignore */
    }
  };
  const urlArg = (input.url || "").trim();
  const query = (input.query || "").trim();
  const fields = input.fields || [];
  let activeStep: { id: string; label: string; detail?: string } | null = null;
  const setActive = (id: string, label: string, detail?: string) => {
    activeStep = { id, label, detail };
    emit({ type: "step", id, status: "running", label, detail });
  };
  const fail = (message: string, close?: Browser | null): BrowseResult => {
    const err = message.slice(0, 240);
    if (activeStep) {
      emit({ type: "step", id: activeStep.id, status: "error", label: activeStep.label, detail: activeStep.detail, error: err });
    } else {
      emit({ type: "step", id: "form", status: "error", label: "Filling form", error: err });
    }
    if (close) void close.close().catch(() => {});
    return { ok: false, error: err };
  };

  if (!urlArg && !query) return fail("No URL or search query.");
  if (!fields.length) return fail("No form fields given.");
  const executablePath = findBrowserExecutable();
  if (!executablePath) return fail("Browser engine unavailable (Chrome/Edge not found).");

  pruneFormSessions();
  const runId = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const dir = browserScreenshotDir();
  const shots: string[] = [];
  let shotN = 0;
  let browser: Browser | null = null;

  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-extensions"],
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    const screenshot = async (): Promise<string> => {
      const name = `${runId}-${++shotN}.png`;
      await page.screenshot({ path: path.join(dir, name), type: "png" });
      const url = `/api/browser/screenshot?file=${encodeURIComponent(name)}`;
      shots.push(url);
      return url;
    };

    if (urlArg) {
      const target = /^https?:\/\//i.test(urlArg) ? urlArg : `https://${urlArg}`;
      const label = `Opening ${safeHost(target)}`;
      setActive("opening", label, target);
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 20000 });
      await page.waitForTimeout(700);
      const shot = await screenshot();
      emit({ type: "step", id: "opening", status: "done", label, detail: target, screenshot: shot });
    } else {
      const label = "Opening search";
      setActive("opening", label, `"${query}"`);
      await page.goto(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`, {
        waitUntil: "domcontentloaded",
        timeout: 20000,
      });
      const RESULT_SELECTOR = "a.result-link";
      await page.waitForSelector(RESULT_SELECTOR, { timeout: 12000 }).catch(() => null);
      await page.waitForTimeout(600);
      const searchShot = await screenshot();
      emit({ type: "step", id: "opening", status: "done", label, detail: `"${query}"`, screenshot: searchShot });
      const first = await page.evaluate((sel) => {
        const a = (document.querySelector(sel) as HTMLAnchorElement | null) || null;
        return a ? { title: (a.textContent || "").trim(), href: a.href } : null;
      }, RESULT_SELECTOR);
      if (!first || !/^https?:\/\//i.test(first.href)) return fail("No search results found.", browser);
      const clickLabel = "Clicking result";
      const clickDetail = (first.title || safeHost(first.href)).slice(0, 80);
      setActive("clicking", clickLabel, clickDetail);
      try {
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => null),
          page.click(RESULT_SELECTOR, { timeout: 8000 }),
        ]);
      } catch {
        await page.goto(first.href, { waitUntil: "domcontentloaded", timeout: 15000 });
      }
      await page.waitForTimeout(700);
      const clickShot = await screenshot();
      emit({ type: "step", id: "clicking", status: "done", label: clickLabel, detail: clickDetail, screenshot: clickShot });
    }

    const detected = await detectFields(page);
    if (!detected.length) return fail("No fillable fields found on this page.", browser);

    // Match each requested field to a detected input (best score, each input used once).
    const used = new Set<number>();
    const plan: Array<{ field: FormFieldInput; target: DetectedField; score: number }> = [];
    for (const f of fields) {
      if (f.selector) {
        const el = detected.find((d) => d.name && f.selector === d.name) || detected.find((d) => d.label === f.selector);
        if (el) {
          plan.push({ field: f, target: el, score: 100 });
          used.add(el.index);
        }
        continue;
      }
      const queryName = f.name || "";
      let best: DetectedField | null = null;
      let bestScore = 0;
      for (const d of detected) {
        if (used.has(d.index)) continue;
        const s = scoreField(queryName, d);
        if (s > bestScore) {
          bestScore = s;
          best = d;
        }
      }
      if (best && bestScore >= 30) {
        plan.push({ field: f, target: best, score: bestScore });
        used.add(best.index);
      }
    }
    if (!plan.length) {
      const available = detected.map((d) => d.label).slice(0, 8).join(", ");
      return fail(`No matching form field found. Available fields: ${available}`, browser);
    }

    const fillLabel = "Filling form";
    const fillDetail = plan.map((p) => p.target.label || p.field.name || "field").join(", ").slice(0, 100);
    setActive("filling", fillLabel, fillDetail);
    const filled: FilledField[] = [];
    for (const p of plan) {
      const loc = page.locator(`[data-basanti-field="${p.target.index}"]`).first();
      const val = p.field.value;
      if (p.target.tag === "select") {
        try {
          await loc.selectOption({ value: val });
        } catch {
          await loc.selectOption({ label: val });
        }
      } else if (p.target.type === "checkbox" || p.target.type === "radio") {
        const on = /^(true|yes|on|1|checked)$/i.test(val.trim());
        if (on) await loc.check();
        else await loc.uncheck();
      } else {
        await loc.fill(val);
      }
      filled.push({
        field: p.target.label || p.field.name || "field",
        value: val,
        input: p.target.name || p.target.label,
      });
    }
    await page.waitForTimeout(400);
    const fillShot = await screenshot();
    emit({ type: "step", id: "filling", status: "done", label: fillLabel, detail: fillDetail, screenshot: fillShot });

    const missing = fields.filter((f) => !plan.some((p) => p.field === f));
    const pageInfo = await readPageInfo(page);
    const host = safeHost(pageInfo.url);

    if (input.submit) {
      if (missing.length) {
        const available = detected.map((d) => d.label).slice(0, 8).join(", ");
        return fail(
          `Could not find field: ${missing.map((m) => m.name || "?").join(", ")}. Available fields: ${available}`,
          browser
        );
      }
      const actionId = randomBytes(8).toString("hex");
      const summary = `Submit form on ${host}: ${filled.map((f) => `${f.field} = "${f.value.slice(0, 40)}"`).join(", ")}`.slice(0, 220);
      formSessions.set(actionId, {
        id: actionId,
        runId,
        createdAt: Date.now(),
        browser,
        page,
        url: pageInfo.url,
        title: pageInfo.title,
        summary,
        filled,
        screenshots: shots,
      });
      if (formSessions.size > 10) {
        const oldest = formSessions.keys().next().value as string;
        if (oldest && oldest !== actionId) {
          const s = formSessions.get(oldest);
          formSessions.delete(oldest);
          if (s) void s.browser.close().catch(() => {});
        }
      }
      console.log(`[browser] filled ${filled.length} field(s) on ${host} — waiting for submit approval`);
      // Keep the browser open; the caller decides after user approval.
      browser = null;
      return {
        ok: true,
        needsConfirmation: true,
        actionId,
        summary,
        filled,
        url: pageInfo.url,
        title: pageInfo.title || host,
        text: pageInfo.text,
        screenshots: shots,
      };
    }

    await browser.close().catch(() => {});
    browser = null;
    console.log(`[browser] filled ${filled.length} field(s) on ${host} (not submitted)`);
    return {
      ok: true,
      url: pageInfo.url,
      title: pageInfo.title || host,
      text: pageInfo.text,
      screenshots: shots,
      filled,
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e), browser);
  }
}

/** Click the submit button on a held form session after user approval. */
export async function submitPendingForm(
  actionId: string,
  onEvent?: (ev: ActivityEvent) => void
): Promise<BrowseResult> {
  const emit = (ev: ActivityEvent) => {
    try {
      onEvent?.(ev);
    } catch {
      /* ignore */
    }
  };
  const session = formSessions.get(actionId);
  if (!session) return { ok: false, error: "This form confirmation expired or was already used. Ask me again." };
  formSessions.delete(actionId);
  const { browser, page } = session;
  const label = "Submitting form";
  const host = safeHost(session.url);
  emit({ type: "step", id: "submit", status: "running", label, detail: host });
  let shotN = session.screenshots.length;
  const runId = session.runId;
  try {
    const btn = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button, input[type="submit"], input[type="button"]')) as HTMLElement[];
      const visible = buttons.filter((el) => {
        const r = el.getBoundingClientRect();
        const st = window.getComputedStyle(el);
        return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && !(el as HTMLButtonElement).disabled;
      });
      const isSubmit = (el: HTMLElement) => {
        const tag = el.tagName.toLowerCase();
        if (tag === "input") return ((el as HTMLInputElement).type || "").toLowerCase() === "submit";
        const t = (el.getAttribute("type") || "").toLowerCase();
        if (t === "submit") return true;
        const txt = ((el as HTMLButtonElement).innerText || el.getAttribute("aria-label") || el.getAttribute("value") || "").toLowerCase();
        return /\b(submit|send|apply|save|continue|register|sign up|signup|order|book|confirm|subscribe|login|log in)\b/.test(txt);
      };
      const chosen = visible.find(isSubmit);
      if (!chosen) return null;
      chosen.setAttribute("data-basanti-submit", "1");
      return ((chosen as HTMLButtonElement).innerText || chosen.getAttribute("value") || "Submit").replace(/\s+/g, " ").trim().slice(0, 40);
    });
    if (!btn) {
      const err = "No submit button found on this page.";
      emit({ type: "step", id: "submit", status: "error", label, detail: host, error: err });
      await browser.close().catch(() => {});
      return { ok: false, error: err };
    }
    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => null),
      page.click('[data-basanti-submit="1"]', { timeout: 8000 }),
    ]);
    await page.waitForTimeout(800);
    const name = `${runId}-${++shotN}.png`;
    await page.screenshot({ path: path.join(browserScreenshotDir(), name), type: "png" });
    const shotUrl = `/api/browser/screenshot?file=${encodeURIComponent(name)}`;
    const shots = [...session.screenshots, shotUrl];
    const info = await readPageInfo(page);
    const finalHost = safeHost(info.url);
    emit({ type: "step", id: "submit", status: "done", label, detail: finalHost, screenshot: shotUrl });
    console.log(`[browser] submitted form on ${host} → ${info.url} — ${info.text.length} chars`);
    await browser.close().catch(() => {});
    return {
      ok: true,
      url: info.url,
      title: info.title || finalHost,
      text: info.text,
      screenshots: shots,
      filled: session.filled,
    };
  } catch (e) {
    const err = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    emit({ type: "step", id: "submit", status: "error", label, detail: host, error: err });
    await browser.close().catch(() => {});
    return { ok: false, error: err };
  }
}

export async function cancelPendingForm(actionId: string): Promise<boolean> {
  const session = formSessions.get(actionId);
  if (!session) return false;
  formSessions.delete(actionId);
  await session.browser.close().catch(() => {});
  return true;
}
