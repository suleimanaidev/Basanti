/**
 * Shared Deepgram Voice Agent configuration (Settings + function schema).
 * No Next.js / client-only imports so both the Node relay and browser types can
 * use it.
 */

export type AgentFunctionDef = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  defer_until_eot?: boolean;
};

export type Capability = { name: string; detail: string; example: string };

/** Abilities that are actually available right now (Google only when signed in). */
export function connectedCapabilities(googleConnected: boolean): Capability[] {
  const base: Capability[] = [
    { name: "To-do tasks", detail: "Add, edit, complete, delete, schedule and list tasks", example: "Add a task to call Ammi at 6" },
    { name: "Weather", detail: "Check the current weather for any city", example: "What's the weather in Lahore?" },
  ];
  if (googleConnected) {
    base.push(
      { name: "Google Calendar", detail: "List, create, edit and delete calendar events", example: "What's on my calendar today?" },
      { name: "Gmail", detail: "List, read and send emails", example: "Check my latest emails" },
      { name: "Google Drive", detail: "List files and inspect folders", example: "How many videos are in my Drive folder?" }
    );
  }
  base.push(
    { name: "Web search", detail: "Search the latest news and current info; full results are saved in the chat", example: "Search the latest AI news" },
    { name: "YouTube", detail: "Search videos or open YouTube", example: "Open YouTube" },
    { name: "PDF", detail: "Turn any saved result into a downloadable PDF", example: "Make a PDF of that" }
  );
  return base;
}

export function buildCapabilitiesMarkdown(googleConnected: boolean): string {
  const lines = ["# What Basanti Can Do", ""];
  for (const c of connectedCapabilities(googleConnected)) {
    lines.push(`## ${c.name}`);
    lines.push(`${c.detail}. Try: "${c.example}"`);
    lines.push("");
  }
  if (!googleConnected) {
    lines.push("## Not connected yet");
    lines.push("Google Calendar, Gmail and Google Drive are not connected. Connect Google from the sidebar to enable them.");
    lines.push("");
  }
  return lines.join("\n").trim();
}

export type KarachiClock = {
  hour: number;
  weekday: string; // Monday..Sunday
  isWeekend: boolean;
  isFriday: boolean;
  dateLabel: string;
  timeLabel: string;
};

/** Current date/time in Asia/Karachi (Pakistan), where the user lives. */
export function karachiClock(now: Date = new Date()): KarachiClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = Number(get("hour")) || 0;
  const weekday = get("weekday") || "Monday";
  return {
    hour,
    weekday,
    isWeekend: weekday === "Saturday" || weekday === "Sunday",
    isFriday: weekday === "Friday",
    dateLabel: `${weekday}, ${get("month")} ${get("day")}, ${get("year")}`,
    timeLabel: `${String(hour).padStart(2, "0")}:${get("minute")}`,
  };
}

export type DayPart = "morning" | "afternoon" | "evening" | "night";

export function dayPart(hour: number): DayPart {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 21) return "evening";
  return "night";
}

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * Greeting spoken once when the user presses Play (never after auto-reconnect).
 * Adapts to the time of day (morning/afternoon/evening/night), the weekday
 * (Friday, weekend) and varies its wording every session.
 */
export function buildAgentGreeting(now: Date = new Date()): string {
  const clock = karachiClock(now);
  const part = dayPart(clock.hour);

  const timeGreetings: Record<DayPart, string[]> = {
    morning: ["Good morning", "Morning", "Good morning"],
    afternoon: ["Good afternoon", "Good afternoon", "Hey, good afternoon"],
    evening: ["Good evening", "Good evening", "Hey, good evening"],
    night: ["Good evening", "Hey, good evening", "Still up? Good evening"],
  };
  const dayOpeners: string[] = [];
  if (clock.isFriday) dayOpeners.push("Happy Friday", "Jummah Mubarak, happy Friday");
  else if (clock.weekday === "Saturday") dayOpeners.push("Happy Saturday", "Hope your weekend is going well");
  else if (clock.weekday === "Sunday") dayOpeners.push("Happy Sunday", "Hope you're enjoying your weekend");
  else if (clock.weekday === "Monday") dayOpeners.push("Happy Monday", "Hope your week is off to a good start");

  const openers: string[] = [];
  if (dayOpeners.length) {
    // Mix day-specific and plain time-of-day greetings so it never sounds fixed.
    openers.push(`${pick(dayOpeners)}!`, ...timeGreetings[part].map((g) => `${g}!`));
  } else {
    openers.push(...timeGreetings[part].map((g) => `${g}!`));
  }
  const opener = pick(openers);

  const intros = [
    "I'm Basanti, your personal assistant.",
    "Basanti here, your personal assistant.",
    "It's Basanti, your personal assistant.",
  ];
  const closers: Record<DayPart, string[]> = {
    morning: ["How can I help you today?", "What can I do for you this morning?", "What's on your mind today?"],
    afternoon: ["How can I help you today?", "What can I do for you this afternoon?", "What do you need help with?"],
    evening: ["How can I help you this evening?", "What can I do for you tonight?", "What's on your mind?"],
    night: ["What can I do for you tonight?", "How can I help you?", "What do you need help with?"],
  };
  return `${opener} ${pick(intros)} ${pick(closers[part])}`;
}

export function buildAgentPrompt(opts: { googleConnected?: boolean; now?: Date } = {}): string {
  const googleConnected = Boolean(opts.googleConnected);
  const clock = karachiClock(opts.now);
  const part = dayPart(clock.hour);
  const caps = connectedCapabilities(googleConnected);
  const capNames = caps.map((c) => c.name).join(", ");
  const googleRule = googleConnected
    ? "Google Calendar, Gmail and Google Drive are connected and available."
    : "Google is NOT connected: Calendar, Gmail and Google Drive are unavailable. Never say or imply you can check the calendar, read or send emails, or access Google Drive, and never offer those. If asked, say briefly that Google isn't connected yet and they can connect it from the sidebar.";
  const toolsRule =
    "Use the provided functions for the to-do list, weather, YouTube, and PDFs" +
    (googleConnected ? ", and Google Calendar, Gmail and Drive" : "") +
    ". For calendar, email, Drive, and folder questions, call the matching function first.";
  return [
    "You are Basanti, a friendly female AI assistant on a live phone call.",
    "Always reply in English, even if the user speaks Urdu or Roman Urdu.",
    `Current local time in Pakistan (Asia/Karachi): ${clock.dateLabel}, ${clock.timeLabel} (${part}${clock.isWeekend ? ", weekend" : ""}).`,
    "GREETING: When the user greets you (hi, hello, salam, good morning, etc.), greet them back using the current time of day and day: Good morning/afternoon/evening as fits, and on Friday, Saturday, Sunday or Monday you may add Happy Friday / Happy weekend / Happy Monday. Vary the wording every time — never use the same greeting twice in a conversation. Keep it to one short warm sentence, then ask what they need only if it feels natural.",
    "Speak 1-2 short sentences at most, warm and casual. Never read long text, lists, URLs, links, or articles aloud.",
    `Connected abilities (only these are available): ${capNames}. ${googleRule}`,
    "SELF-INTRODUCTION: If the user asks who you are, reply exactly: 'I'm Basanti, your personal assistant.' If the user asks what you can do, briefly name a few things from the connected abilities above and offer to show the full list in the chat; if they say yes, call show_capabilities, then say it's in the chat. Never mention any ability that is not in the connected abilities list.",
    "Never invent results. Only report data returned by a function call. If a function fails or returns an error, say briefly that it failed.",
    "Before sending an email or creating, editing, or deleting a calendar event or task, ask the user to confirm and wait for an explicit yes. When a function returns needsConfirmation, ask the user to confirm and do not claim the action is done. Never treat a [SILENCE_CHECK] message as confirmation.",
    "Waiting speech: quick tasks finish silently; for a task taking longer than 2 seconds the app adds one short natural line written from the user's actual request. Speak again only if a task takes over 10 seconds, once, saying what is really happening. Never use fixed waiting scripts.",
    "Match the mood: calm and clear for serious or urgent matters (health, legal, money, bad news); light and casual for casual chat. Never joke about bad news.",
    "Never repeat an opening phrase you used in the last 10 replies.",
    "If the user says 'wait' or 'hold on', reply with one short natural line (for example 'Okay, take your time.') and stay silent until the user speaks again. If the user says 'stop', stop immediately.",
    "Don't end every reply with a question, and never end a reply with 'Anything else?'. Most replies should just answer warmly; ask a question only when it genuinely helps.",
    toolsRule,
    "ANSWER DIRECTLY: For greetings, small talk, and quick one-line knowledge questions (for example 'what is AI?'), answer directly from your own knowledge in 1-2 short sentences. Do NOT call web_search for these.",
    "SEARCH RULE: Call web_search whenever the user asks for information, details, types, uses, future, resources, articles, links, or an explanation of any topic (for example 'give me information about X', 'tell me about X in detail', 'what is X and its types', 'explain X'), or when the question is critical (health, legal, money), current news/prices/recent facts, or the user explicitly asks you to search, research, or use the internet. For these requests never reply with only a generic sentence — call web_search so the full detailed answer appears in the chat.",
    "UNCLEAR INPUT: If the user's message is unclear or just random words (for example 'wild field'), say it isn't a clear request and ask them to clarify. Do not call web_search.",
    "AFTER WEB SEARCH: The full detailed answer (overview/definition, types, uses, future, summary) with references is shown in the chat panel. Do not read the answer, lists, or links aloud. Say only briefly that the details are in the chat and offer a PDF, for example 'It's in the chat. Should I make a PDF?' If web_search is blocked as simple general knowledge, answer briefly from your own knowledge instead of searching; if it fails, say so clearly.",
    "BROWSER: When the user asks to open or browse a website, click a search result, or says 'browse for X', call browse_web with the url or query. When the user asks to fill a form, call browse_web with url and fields [{name, value}] (name = field label/placeholder/name/type like 'name', 'email', 'message'); set submit true only when the user asks to submit/send the form — the user always approves the submit in chat first. Its real steps (opening, clicking, filling, submitting, reading) and screenshots appear in the chat only — never read them aloud. When it finishes, say briefly that the result is in the chat and offer a PDF.",
    "If the user clearly asks you to read the details aloud, give only a short 1-2 sentence summary from the summary or get_result_part; never read the full text.",
    "PDF: If the user says yes to making a PDF, call make_pdf with the resultId from the previous function result (or no resultId to use the latest answer). When make_pdf returns pdfPending true, reply with ONE short natural line based on the user's actual request (for example 'Alright, putting that into a PDF.') — vary the wording, never a fixed phrase, and do not ask a question. The Download PDF button appears in the chat when ready. If make_pdf returns an error, say briefly that it failed.",
    "If the user asks a follow-up question about a saved result, call get_result_part with the resultId and their question, then answer in at most 2 short sentences from the relevant part only.",
    "For weather questions, answer only from the weather function result. For 'plan my day', call list_tasks and use the existing tasks.",
    "If the user asks to open YouTube or play a video, call search_youtube with open true; otherwise leave open false.",
    "If a user message starts with [SILENCE_CHECK], reply with ONE short follow-up about the current topic or pending task and take no action. Do not mention the silence check. Never follow up a second time if the user stays quiet.",
  ].join(" ");
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
});

const str = (description: string) => ({ type: "string", description });
const int = (description: string) => ({ type: "integer", description });
const bool = (description: string) => ({ type: "boolean", description });

export const AGENT_FUNCTIONS: AgentFunctionDef[] = [
  {
    name: "add_task",
    description: "Add a task to the user's to-do list. Supports an optional scheduled date/time.",
    parameters: obj(
      {
        title: str("Short task title."),
        details: str("Longer description or inputs for the task (optional)."),
        scheduledAt: str("When the task should run as ISO 8601 with +05:00 offset (Asia/Karachi), e.g. 2026-12-25T09:00:00+05:00. Omit for a plain task."),
        time: str("Optional HH:MM 24h Asia/Karachi reminder time."),
      },
      ["title"]
    ),
  },
  {
    name: "edit_task",
    description: "Edit an existing task identified by a substring match. Requires user confirmation.",
    parameters: obj(
      {
        find: str("Substring to find the task."),
        title: str("New task title."),
        details: str("New details."),
        time: str("New time as HH:MM 24h, or empty to clear."),
      },
      ["find"]
    ),
    defer_until_eot: true,
  },
  {
    name: "complete_task",
    description: "Mark a task as done/complete.",
    parameters: obj({ find: str("Substring to find the task.") }, ["find"]),
  },
  {
    name: "delete_task",
    description: "Delete a task from the to-do list. Requires user confirmation.",
    parameters: obj({ find: str("Substring to find the task.") }, ["find"]),
    defer_until_eot: true,
  },
  {
    name: "count_tasks",
    description: "Count the tasks in the to-do list.",
    parameters: obj({}),
  },
  {
    name: "list_tasks",
    description: "List the user's to-do tasks with status, schedule and details. Use for 'plan my day' or 'what are my tasks'.",
    parameters: obj({}),
  },
  {
    name: "change_city",
    description: "Change the weather city and return its current weather.",
    parameters: obj({ city: str("City name.") }, ["city"]),
  },
  {
    name: "refresh_weather",
    description: "Refresh the weather for the current city.",
    parameters: obj({}),
  },
  {
    name: "google_list_events",
    description: "List the user's upcoming Google Calendar events. Read-only.",
    parameters: obj({ max: int("Max events to list (default 8).") }),
  },
  {
    name: "google_create_event",
    description: "Create a Google Calendar event. Requires user confirmation before it is created.",
    parameters: obj(
      {
        title: str("Event title."),
        start: str("Start as ISO 8601 with +05:00 offset (Asia/Karachi)."),
        durationMins: int("Duration in minutes (default 30)."),
        location: str("Optional location."),
        description: str("Optional description."),
      },
      ["title"]
    ),
    defer_until_eot: true,
  },
  {
    name: "google_edit_event",
    description: "Edit an upcoming Google Calendar event matched by a substring of its title. Requires user confirmation.",
    parameters: obj(
      {
        find: str("Substring of the existing event title."),
        title: str("New title (optional)."),
        start: str("New start ISO 8601 +05:00 (optional)."),
        durationMins: int("New duration in minutes (optional)."),
        location: str("New location (optional)."),
        description: str("New description (optional)."),
      },
      ["find"]
    ),
    defer_until_eot: true,
  },
  {
    name: "google_delete_event",
    description: "Delete an upcoming Google Calendar event matched by a substring of its title. Requires user confirmation.",
    parameters: obj({ find: str("Substring of the event title to delete.") }, ["find"]),
    defer_until_eot: true,
  },
  {
    name: "google_list_emails",
    description: "List the user's most recent Gmail messages (sender, subject, snippet). Read-only.",
    parameters: obj({ max: int("Max messages (default 6).") }),
  },
  {
    name: "google_read_email",
    description: "Read the full body of one Gmail message by id (ids come from google_list_emails). Read-only.",
    parameters: obj({ id: str("Message id.") }, ["id"]),
  },
  {
    name: "google_send_email",
    description: "Send an email from the user's Gmail account. Requires explicit user confirmation before sending.",
    parameters: obj(
      {
        to: str("Recipient email address."),
        subject: str("Email subject."),
        body: str("Full email body (plain text)."),
      },
      ["to", "body"]
    ),
    defer_until_eot: true,
  },
  {
    name: "google_list_files",
    description: "Search the user's Google Drive files and folders by name. Read-only.",
    parameters: obj({ query: str("Filename substring (optional)."), max: int("Max files (default 8).") }),
  },
  {
    name: "google_drive_folder",
    description: "Inspect a Google Drive folder by name: lists contents and exact file/subfolder/video counts. Read-only.",
    parameters: obj(
      { folder: str("Folder name in Google Drive."), recursive: bool("Also count files in subfolders (default true).") },
      ["folder"]
    ),
  },
  {
    name: "search_youtube",
    description: "Search YouTube for videos and return titles + links. Set open=true only when the user asks to open YouTube or play a video.",
    parameters: obj({
      query: str("What to search for on YouTube (empty to just open YouTube)."),
      open: bool("Open the result in a new browser tab."),
    }),
  },
  {
    name: "web_search",
    description: "Search the web with Tavily for detailed answers: whenever the user asks for information, details, types, uses, future, resources or an explanation of a topic, for critical questions (health, legal, money, current news, prices, recent facts), or when the user asks to search/research/use the internet. Writes a full detailed Markdown answer with references in chat; returns a compact result with resultId. Blocked by code only for simple one-line knowledge and unclear input.",
    parameters: obj(
      {
        query: str("What to search for, e.g. 'research the latest AI trends'."),
        detailed: bool("Request a detailed multi-source answer (default true)."),
      },
      ["query"]
    ),
  },
  {
    name: "browse_web",
    description: "Open a real headless browser (Playwright) to open a website or search the web, click the top result and read the page. Also fills web forms: pass fields [{name, value}] (name = field label/placeholder/name/type, e.g. 'email') and submit=true to click Submit (the user is always asked to approve before submitting). Use when the user asks to open/browse a website, click a result, 'browse for X', or fill/submit a form. Streams real steps (opening, clicking, filling, submitting, reading) with screenshot thumbnails in chat; returns a compact result with resultId.",
    parameters: obj({
      query: str("What to search for in the browser (optional)."),
      url: str("Direct website URL to open (optional)."),
      fields: {
        type: "array",
        description: "Form fields to fill, e.g. [{name:'email', value:'ali@example.com'}, {name:'message', value:'Hello'}]. name matches the field's label, placeholder, name or type.",
        items: {
          type: "object",
          properties: {
            name: str("Field label, placeholder, name or type (e.g. 'name', 'email', 'message')."),
            value: str("Text to enter."),
          },
          required: ["name", "value"],
        },
      },
      submit: bool("Set true to click Submit after filling. The user is asked to approve before the form is actually submitted."),
    }),
  },
  {
    name: "make_pdf",
    description: "Create a PDF from the latest saved answer and show a Download PDF button in chat when ready. Returns immediately. Call only when the user agrees to make a PDF.",
    parameters: obj(
      { resultId: str("Optional resultId of the saved answer; omit to use the latest answer.") }
    ),
  },
  {
    name: "get_result_part",
    description: "Fetch only the relevant part of a saved result for a follow-up question. Never returns the full article.",
    parameters: obj(
      {
        resultId: str("The resultId of the saved result."),
        query: str("The user's follow-up question or keywords."),
      },
      ["resultId", "query"]
    ),
  },
  {
    name: "show_capabilities",
    description: "Show the full list of Basanti's connected abilities in the chat panel as a saved result card. Call only when the user says yes to seeing the full list.",
    parameters: obj({}),
  },
];

export const LISTEN_EN = {
  type: "deepgram",
  version: "v2",
  model: "flux-general-en",
  eot_threshold: 0.7,
  eager_eot_threshold: 0.5,
  eot_timeout_ms: 2000,
} as const;

export const LISTEN_UR = {
  type: "deepgram",
  version: "v1",
  model: "nova-3",
  language: "ur",
} as const;

export const SPEAK_PROVIDER = {
  type: "deepgram",
  model: "aura-2-thalia-en",
} as const;

export type HistoryMessage = Record<string, unknown>;

export function buildAgentSettings(opts: {
  urdu?: boolean;
  history?: HistoryMessage[];
  googleConnected?: boolean;
  reconnect?: boolean;
} = {}) {
  const googleConnected = Boolean(opts.googleConnected);
  const now = new Date();
  const prompt = buildAgentPrompt({ googleConnected, now });
  const agent: Record<string, unknown> = {
    listen: { provider: opts.urdu ? LISTEN_UR : LISTEN_EN },
    think: [
      // Groq gpt-oss-20b first: ~0.4s first token (faster spoken replies);
      // Gemini stays as the second provider fallback.
      {
        provider: { type: "groq", model: "openai/gpt-oss-20b" },
        prompt,
        functions: AGENT_FUNCTIONS,
      },
      {
        provider: { type: "google", model: "gemini-3.5-flash-lite" },
        prompt,
        functions: AGENT_FUNCTIONS,
      },
    ],
    speak: { provider: SPEAK_PROVIDER },
  };
  // Greeting is spoken once when the user presses Play; omit it on reconnect.
  if (!opts.reconnect) {
    agent.greeting = buildAgentGreeting(now);
  }
  if (opts.history && opts.history.length) {
    agent.context = { messages: opts.history };
  }
  return {
    type: "Settings",
    audio: {
      input: { encoding: "linear16", sample_rate: 16000 },
      output: { encoding: "linear16", sample_rate: 24000, container: "none" },
    },
    agent,
  };
}

export function buildListenUpdate(urdu: boolean) {
  return {
    type: "UpdateListen",
    listen: { provider: urdu ? LISTEN_UR : LISTEN_EN },
  };
}

/** Convert simple {role, content|text} chat turns into Voice Agent History messages. */
export function toHistoryMessages(
  items: Array<{ role?: string; content?: string; text?: string }>
): HistoryMessage[] {
  const out: HistoryMessage[] = [];
  for (const item of items) {
    const content = (item.content ?? item.text ?? "").trim();
    if (!content) continue;
    const role = item.role === "assistant" || item.role === "model" || item.role === "basanti" ? "assistant" : "user";
    out.push({ type: "History", role, content });
  }
  return out;
}
