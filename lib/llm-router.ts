/**
 * Shared LLM routing policy (used by /api/chat and /api/task).
 *
 * - Gemini is primary; Groq is the fallback.
 * - 429 / quota exhausted: mark Gemini cooling down and switch to Groq at once
 *   without retrying Gemini on this request.
 * - 503 / timeout / network failure: retry Gemini once, then switch to Groq.
 * - While Gemini is cooling down, requests go straight to Groq; once the
 *   cooldown expires Gemini is tried again automatically.
 */

export type LlmProvider = "gemini" | "groq";

/** How long Gemini is skipped after a quota/429 failure. */
export const GEMINI_QUOTA_COOLDOWN_MS = 60_000;

let geminiCooldownUntil = 0;

export function isGeminiCoolingDown(): boolean {
  return Date.now() < geminiCooldownUntil;
}

export function geminiCooldownRemainingMs(): number {
  return Math.max(0, geminiCooldownUntil - Date.now());
}

export function markGeminiQuotaCooldown(ms: number = GEMINI_QUOTA_COOLDOWN_MS): void {
  geminiCooldownUntil = Date.now() + ms;
  console.warn(`[llm] Gemini quota/429 — cooling down for ${Math.round(ms / 1000)}s (using Groq)`);
}

export function resetGeminiCooldown(): void {
  geminiCooldownUntil = 0;
}

/**
 * Test hook: when LLM_SIMULATE_GEMINI_STATUS is set to an HTTP status code
 * (e.g. 429 or 503), Gemini calls fail immediately with that status so the
 * fallback path can be verified without touching real quota. Never set in
 * normal use.
 */
export function simulatedGeminiStatus(): number | null {
  const raw = process.env.LLM_SIMULATE_GEMINI_STATUS?.trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

export function isGeminiQuotaStatus(status: number): boolean {
  return status === 429;
}

/** 503 overloaded, 5xx gateway errors, timeouts (408/504) and network failures (0). */
export function isGeminiTransientStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 500 || status === 502 || status === 503 || status === 504;
}
