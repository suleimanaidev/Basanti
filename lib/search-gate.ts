/**
 * Code-level search gate: decides whether a question is allowed to use
 * Tavily. Every search call goes through this check and logs why it was
 * allowed or blocked.
 *
 * - Simple / general knowledge, greetings, small talk -> answer directly.
 * - Health, legal, money, current news, prices, recent facts, or an explicit
 *   request to research/search -> allowed.
 * - Unclear / random input -> blocked (ask for a clear request).
 */

export type SearchGateCategory =
  | "empty"
  | "explicit_search"
  | "detail_request"
  | "critical_topic"
  | "general_knowledge"
  | "unclear";

export type SearchGateResult = {
  allowed: boolean;
  category: SearchGateCategory;
  reason: string;
};

const IMPERATIVE_SEARCH =
  /^(please\s+)?(can\s+you\s+|could\s+you\s+|would\s+you\s+|i\s+want\s+you\s+to\s+|i\s+need\s+you\s+to\s+|kindly\s+)?(search|research|look\s*up|lookup|google|browse|find\s+(out|info|information|details|more)|check\s+(online|the\s+web|the\s+internet))\b/i;
const SEARCH_PHRASE =
  /\b(search|research|look\s*up)\s+(for|about|on|in|the\s+web|online|the\s+internet)\b|\b(use|using|from|on)\s+(the\s+)?(internet|web|google)\b|\b(internet|web)\s+se\b|\bgoogle\s+it\b/i;
const TIME_SENSITIVE =
  /\b(latest|news|headlines?|breaking|trends?|trending|updates?|recent|current|today|tonight|yesterday|this\s+week|this\s+month|202[4-9])\b/i;
const CRITICAL_TOPIC =
  /\b(health|medical|medicine|medication|medications|symptom\w*|disease\w*|illness|treatment|therapy|dosage|dose|prescription|drug|drugs|vaccine\w*|doctor|hospital|diagnos\w*|pregnan\w*|mental\s+health|diet|nutrition|paracetamol|ibuprofen|antibiotic\w*|pain|fever|cough|allerg\w*|blood|diabetes|cancer|surgery|injury|infection|overdose|vitamin\w*|supplement\w*|calories|weight\s+loss|anxiety|depression|first\s+aid|side\s+effects?|safe|safety|legal|law|laws?uit|lawyer|attorney|contract|tenant|rental|rights|court|regulation\w*|compliance|visa|immigration|sue|police|arrest|divorce|custody|inheritance|landlord|eviction|refund|warranty|consumer|money|finance|financial|invest\w*|stock|stocks|share|shares|crypto|bitcoin|ethereum|loan|loans|mortgage|tax|taxes|salary|budget|price|prices|cost|costs|how\s+much|fee|fees|rate|rates|inflation|economy|insurance|bank|banking|interest|profit|revenue|market|debt|credit|savings|rent|bill|bills|exchange\s+rate|gold\s+rate)\b/i;
const GENERAL_KNOWLEDGE =
  /\b(what\s+is|what's|what\s+are|who\s+is|who\s+was|who\s+are|define|definition|meaning\s+of|explain|describe|tell\s+me\s+about|difference\s+between|how\s+does|how\s+do|how\s+did|why\s+is|why\s+does|why\s+do|when\s+was|when\s+did|where\s+is|where\s+was)\b/i;
// The user is asking for a detailed explanation / information on a topic, not a one-line definition.
const DETAIL_REQUEST =
  /\b(information|info|details?|in\s+detail|detailed|elaborate|explain|describe|tell\s+me\s+(more\s+)?about|types?\s+of|its\s+types|kinds?\s+of|future\s+of|future\s+usage|uses?\s+of|benefits?\s+of|examples?\s+of|resources?|articles?|links?|guides?|compare|comparison|difference\s+between|pros\s+and\s+cons|how\s+it\s+works|how\s+(does|do)\b|why\s+is|why\s+do|why\s+does)\b/i;

export function checkSearchQuery(raw: string): SearchGateResult {
  const q = (raw || "").trim().replace(/\s+/g, " ");
  if (!q) {
    return { allowed: false, category: "empty", reason: "empty query — no search" };
  }
  const imp = q.match(IMPERATIVE_SEARCH) || q.match(SEARCH_PHRASE);
  if (imp) {
    return {
      allowed: true,
      category: "explicit_search",
      reason: `explicit request to research/search ("${imp[0].trim()}")`,
    };
  }
  const ts = q.match(TIME_SENSITIVE);
  if (ts) {
    return {
      allowed: true,
      category: "explicit_search",
      reason: `needs current/recent information ("${ts[0]}")`,
    };
  }
  const detail = q.match(DETAIL_REQUEST);
  if (detail && !/^(hi|hello|hey|salam|assalam\w*|thanks|thank\s+you|ok|okay|how\s+are\s+you)\b/i.test(q)) {
    return {
      allowed: true,
      category: "detail_request",
      reason: `user wants detailed information ("${detail[0]}")`,
    };
  }
  const crit = q.match(CRITICAL_TOPIC);
  if (crit) {
    return {
      allowed: true,
      category: "critical_topic",
      reason: `critical topic: health/legal/money/prices ("${crit[0]}")`,
    };
  }
  if (GENERAL_KNOWLEDGE.test(q)) {
    return {
      allowed: false,
      category: "general_knowledge",
      reason: "simple/general knowledge — answer directly without search",
    };
  }
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length <= 3) {
    return {
      allowed: false,
      category: "unclear",
      reason: "unclear or random input — do not search; ask for a clear request",
    };
  }
  return {
    allowed: false,
    category: "unclear",
    reason: "no search or critical intent — answer directly or ask for clarification",
  };
}

export function logSearchGate(decision: SearchGateResult, query: string, logger: (line: string) => void = console.log) {
  logger(
    `[search-gate] ${decision.allowed ? "ALLOWED" : "BLOCKED"} query=${JSON.stringify(query)} category=${decision.category} reason="${decision.reason}"`
  );
}
