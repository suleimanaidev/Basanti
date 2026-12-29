/**
 * Gemini text model ids, verified live against GET /v1beta/models.
 * The retired gemini-2.0 and gemini-1.5 model names now 404.
 */
export const GEMINI_TEXT_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
  "gemini-flash-latest",
] as const;
