/**
 * Server-side environment variable accessors.
 * Reads standard UPPER_CASE names first and falls back to mixed/lowercase
 * variants so local `.env` files remain resilient.
 */

export function getGeminiApiKey(): string | undefined {
  return process.env.GEMINI_API_KEY?.trim() || undefined;
}

export function getGroqApiKey(): string | undefined {
  return (process.env.GROQ_API_KEY || process.env.Groq_api_key)?.trim() || undefined;
}

export function getDeepgramApiKey(): string | undefined {
  return (process.env.DEEPGRAM_API_KEY || process.env.deepgram_api_key)?.trim() || undefined;
}

export function getTavilyApiKey(): string | undefined {
  return (process.env.TAVILY_API_KEY || process.env.tavily_api_key)?.trim() || undefined;
}
