<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

# Basanti — Voice Assistant (project notes)

A Next.js voice assistant (friendly female persona "Basanti") that uses the browser Web Speech API for speech-to-text, Gemini Flash for replies, and Gemini TTS (Aoede voice) for text-to-speech. Urdu-only voice: the UI defaults to Urdu (ur-PK), mic recognition maps ur-PK -> "ur-IN", and Basanti always replies and speaks in Urdu script — even when the user types in English.

## Stack
- Next.js 16 (App Router, Turbopack, TypeScript, Tailwind v4)
- Routes live in app/api/*; keys read from .env.local (never shipped to browser)

## Key commands
- Dev: npm run dev (http://localhost:3000)
- Typecheck: npx tsc --noEmit
- Build: npm run build

## Routes
- POST /api/auth — checks APP_PASSWORD. 500 if unset, 401 if wrong, 200 {ok:true} if correct.
- POST /api/chat — SSE stream. {text, history, context, toolCalls?, toolResults?} -> Gemini gemini-flash-lite-latest with function calling -> streamed `data: {t:"delta"|"tool_calls"|"done"|"error"}` events. Server logs `[chat] gemini ttft=Xms total=Yms tools=N`. Fallback model gemini-3.5-flash-lite on 400/404.
- POST /api/speak — {text} -> Gemini TTS (Aoede voice via prebuiltVoiceConfig) -> WAV (raw 24kHz PCM wrapped in a WAV header). Models tried in order: gemini-3.8-flash-lite-tts (fastest, ~1.7s), gemini-3.8-flash-tts, gemini-2.5-flash-preview-tts, gemini-3.1-flash-tts-preview. 429/503 now returns 429 IMMEDIATELY (does NOT fall through to other models — quota is account-wide so all models 429 together; trying them burns 4x quota). Network errors retry up to 3x with short backoff. Response header `X-TTS-MS` carries latency. Server logs `[speak] gemini <model> voice=Aoede tts=Xms`. Error JSON includes `detail` (exact Gemini response). No ElevenLabs.
- POST /api/task — Non-streaming Gemini call that actually PERFORMS a scheduled task and returns the full result (a real draft/plan/summary, not "I will do it"). {title, details?, context?} -> prompt instructs Urdu output + trailing `STATUS: DONE` or `STATUS: NEEDS_YOUR_ACTION`. Tries gemini-flash-lite-latest -> gemini-3.5-flash-lite -> gemini-flash-latest. Returns {ok, text, status, ms}. Separate quota from TTS. Server logs `[task] <model> status=.. ms=.. len=..`.

## CRITICAL: Gemini TTS free-tier quota
- Free tier limit is **10 requests per day PER MODEL** (gemini-3.8-flash-lite-tts, gemini-3.8-flash-tts, gemini-3.1-flash-tts-preview each have their own 10/day quota).
- A single chat reply split into 3 clauses = 3 requests. Greeting = 3 more. One conversation can burn 6+ requests. Quota exhausts FAST.
- When exhausted, API returns 429 with "Please retry in ~13h" (resets daily, ~midnight PT).
- This is the #1 cause of "voice not working" — NOT a code bug. Verify with: `curl .../models/<model>:generateContent?key=$KEY ...` and check for "per day limit exceeded".
- MITIGATION: a paid/billing-enabled Gemini API key raises limits dramatically. Free tier is inadequate for a voice assistant.

## Layout & streaming architecture
- app/layout.tsx: html/body `h-full overflow-hidden` (no page scroll). `lang="ur"`.
- app/globals.css: `.app-shell` (100dvh flex column), `.app-grid` (280px / 1fr / 320px, each column `min-height:0` + internal scroll). Mobile (`max-width:1024px`) collapses to single column + `.mobile-only` toggle buttons (باتیں / ٹاسک) show/hide the side columns.
- app/page.tsx is a 3-column full-screen dashboard: LEFT = chat threads list ("باتیں") + New Chat button + AI Tools/Shortcuts; CENTER = avatar + chat (flex-1, internal scroll) + mic/waveform/input; RIGHT = clock (Asia/Karachi) + weather + todo list. No page-level scroll on desktop.
- AI Tools (Summarize, Translate, Write, Analyze, Code) and Shortcuts (Meeting Summary, Email Draft, Study Helper, Plan My Day) prefill the input with a ready prompt.
- Chat threads (lib/threads.ts): Thread {id,title,messages,createdAt,updatedAt} in localStorage ("basanti-threads"). Active thread id in "basanti-active-thread". Auto-titled from the first user message (titleFromFirst, truncated 38 chars). createThread/switchThread/renameThread/deleteThread. send() persists both the user message and Basanti's final reply to the active thread. Switching threads restores that thread's messages into the turns view.
- app/page.tsx reads the SSE stream, appends text to a streaming chat bubble as it arrives, and splits the growing text into sentences. Each completed sentence is sent to /api/speak immediately (pipelined) but played in strict order via lib/speak-queue.ts (single persistent <audio> element).
- SENTENCE_SPLIT and CLAUSE_SPLIT regexes MUST include Urdu period `۔` (U+06D4) and Urdu comma `،` (U+060C). Previously used Chinese period `。` (U+3002) which never matched Urdu — long sentences were never split for early TTS. Without splitting, the entire reply must finish streaming before TTS starts (huge latency).
- Greeting is staggered: 3 short parts fetched with 250ms offsets to avoid 429 burst. First part plays ~1.8s after unlock.
- Client console logs `[timing] STT .. | Gemini TTFT .. | TTS [..] | first-audio .. | speak-total ..` per turn. A compact timing line renders under the avatar.
- components/BasantiAvatar.tsx is an original inline SVG of Basanti (modern kameez/kurti + dupatta drape, paranda braid+tassel, jhumkay, maang tikka, bindi) with two counter-rotating holographic rings + state-colored glow. The SAME character is used on landing, login, and dashboard. Six states drive her actual FACE (not just indicators): idle (blink + breathe + head sway), listening (attentive raised brows + head tilt + sound waves), thinking (side-glance eyes + furrowed brows + pressed lips + floating particles), speaking (mouth opens in sync with real audio amplitude via Web Audio AnalyserNode), done (bright smile), error (concerned face). Expression transitions glide via CSS transitions on the head group + expression paths (never a hard jump cut). Audio amplitude is fed from app/app/page.tsx (AnalyserNode on the persistent <audio>); if unavailable, mouth falls back to a baseline value. prefers-reduced-motion disables all loops.
- components/HeroBackground.tsx: real Three.js 3D animated hero background — glowing neural particle network (drifting nodes + near-pair connection strands in blue/purple/cyan/magenta), two counter-rotating holographic torus rings, mouse parallax. Perf-safe: caps devicePixelRatio at 1.5, reduces particle count on mobile, pauses render loop when off-screen (IntersectionObserver) or tab hidden (visibilitychange), respects prefers-reduced-motion (one static frame), and bails to the CSS gradient fallback if WebGL is unavailable.
- components/TiltCard.tsx: client floating glass card that tilts in 3D toward the cursor (perspective rotateX/rotateY) on hover. Used in the landing hero feature-card stack.
- History sent to Gemini is the last 6 non-streaming turns. System prompt enforces 1-3 short sentences, Urdu script (never Roman/Devanagari) for all replies, weather answered only from fetched data, "plan my day" uses existing tasks, and SCHEDULING: computes scheduledAt ISO (+05:00) from natural language ("kal", "aaj shaam", etc.).
- Mic language: Chrome Web Speech API does NOT support "ur-PK"; page maps ur-PK -> "ur-IN" for recognition.
- Mic preview: recognized text fills the input for review/edit before sending; asks to speak again if unclear.

## Scheduled tasks (lib/scheduler.ts + lib/todos.ts)
- Todo type enhanced: {id, text, title, details, scheduledAt (ISO +05:00), status (pending|running|done|failed|needs_review), result, threadId, startedAt, time (legacy HH:MM)}. `norm()` migrates old {text,done,time} entries on load.
- karachiParts/karachiHHMM/karachiISO moved to lib/scheduler.ts (shared by page.tsx + /api/chat + /api/task context).
- Client scheduler ticks every 10s (+ once 1.5s after unlock for overdue tasks). overdueTasks() returns due, unclaimed tasks sorted by time. runScheduledTask() claims via status="running"+startedAt (cross-tab lock, 5min stale timeout), calls /api/task, speaks start+result+done messages, appends to the active chat thread, saves result to the task, marks done/needs_review/failed.
- TodoCard shows status badges (.task-badge--*) + scheduled time (formatScheduled, Asia/Karachi) + expandable result (click title).

## Function calling architecture
- Gemini tools: add_task (title/details/scheduledAt/time), edit_task (find/title/details/time), complete_task, delete_task, count_tasks, change_city, refresh_weather.
- Two-phase flow (state lives on the CLIENT; server is stateless):
  1. Phase 1: client sends {text, history, context}. If Gemini returns functionCall parts, server emits `{t:"tool_calls", calls:[{name,args,id,thoughtSignature}]}` via SSE.
  2. Phase 2: client executes tools locally (updates screen immediately), then sends {text (original), history, context (rebuilt), toolCalls, toolResults}. Server replays user→model(functionCall)→user(functionResponse) so Gemini streams the final reply.
- CRITICAL: Gemini requires `thoughtSignature` on replayed functionCall parts (400 "missing thought_signature" otherwise). Server captures it from the stream and forwards it; client sends it back verbatim.
- CRITICAL: functionCall turn must come immediately after a user turn. Phase 2 must replay the original user text (not empty).
- Screen context sent every message: {lang, city, weather, datetime (Asia/Karachi ISO), todos (with title/details/status/scheduledAt/result)}.
- change_city/refresh_weather fetch weather synchronously and include tempC/code/etc in the function response so the model can answer weather questions immediately.
- State lifted to Home (todos, weather, city, threads, activeThreadId); WeatherCard/TodoCard are presentational. todosRef/cityRef/threadsRef/activeThreadIdRef mirror state for synchronous reads in executeTool + scheduler.

## Notes
- .gitignore already covers .env* (create-next-app default).
- Mic uses webkitSpeechRecognition/SpeechRecognition; Chrome/Edge recommended.
- Urdu replies are rendered RTL and spoken with the Gemini TTS Aoede voice so pronunciation is correct.
- `next build` now passes cleanly (TypeScript + static generation, all routes). `next dev` and `npx tsc --noEmit` both pass. (An earlier `/_global-error` prerender null-useContext error is resolved.)

## Auth & routing architecture (login page)
- App is split into public + protected routes:
  - `/` public landing (app/page.tsx) — navbar + hero + features + how + FAQ.
  - `/login` public sign-in (app/login/page.tsx server wrapper + app/login/login-client.tsx client form). Dark split layout: Basanti avatar visual left, password form right; navbar with Home/Features/How/FAQ + Sign In; mobile hamburger.
  - `/app` protected dashboard (app/app/page.tsx — moved from old app/page.tsx). PasswordGate removed; proxy.ts guards it. Logout button added to top bar (DELETE /api/auth → redirect /login).
- Session: lib/auth.ts implements stateless HMAC-SHA256 signed cookie (no extra deps, node:crypto). createSession/verifySession/destroySession + constantTimeEqual. Cookie name `basanti_session`, HttpOnly, 7-day expiry. Secret = SESSION_SECRET env, else derived from APP_PASSWORD.
- /api/auth: POST (verify pw → set cookie), GET (status), DELETE (logout). Uses constantTimeEqual for pw check.
- proxy.ts (Next 16 renamed middleware→proxy): protects /app + /api/chat + /api/speak + /api/task; redirects unauthed browsers to /login, 401 for protected APIs; /api/auth + static always public; authed users hitting /login redirect to /app. Runs on Node runtime (crypto available).
- Globals: body overflow changed to auto; .app-shell still locks the dashboard (100dvh + overflow:hidden). Public pages scroll naturally.
- Import paths in app/app/page.tsx use @/ alias (one level deeper now).
- .env.example documents SESSION_SECRET (optional).
