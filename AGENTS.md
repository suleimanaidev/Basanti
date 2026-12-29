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

A Next.js voice assistant (friendly female persona "Basanti") that uses Deepgram Nova-3 for speech-to-text, Gemini Flash for replies, and Deepgram Flux TTS for text-to-speech. Voice is Deepgram-only: no ElevenLabs, no Gemini/Google TTS, and no browser Web Speech API. The language toggle selects the STT language (`ur`/`en`) and reply voice.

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
- POST /api/speak — {text, language?} -> Deepgram TTS streamed as raw 24 kHz linear PCM (`container=none`). English uses Aura-2 `aura-2-thalia-en` (v1 `/v1/speak`; Flux English `flux-sienna-en` was dropped because it sounded distorted/robotic and streamed slower than real-time); Urdu uses Flux `flux-ambreen-ur` (ur-PK, speed 0.95). Streams chunks to the browser's persistent Web Audio player; `X-TTS-Provider: deepgram`, `X-TTS-Model`, `X-Audio-Rate`, `X-TTS-MS` headers. Errors return 429 for quota, 502/503 otherwise. Server logs `[speak] Deepgram <model> first=Xms`. No ElevenLabs, no Gemini/Google TTS.
- POST /api/task — Non-streaming Gemini call that actually PERFORMS a scheduled task and returns the full result (a real draft/plan/summary, not "I will do it"). {title, details?, context?} -> prompt instructs Urdu output + trailing `STATUS: DONE` or `STATUS: NEEDS_YOUR_ACTION`. Tries gemini-flash-lite-latest -> gemini-3.5-flash-lite -> gemini-flash-latest. Returns {ok, text, status, ms}. Separate quota from TTS. Server logs `[task] <model> status=.. ms=.. len=..`.

## Voice providers (Deepgram only)
- **STT:** `POST /api/listen?language=ur|en` sends the recorded clip to Deepgram Nova-3 (`model=nova-3&smart_format=true`) and returns `{ok, transcript}`. The client mic (`lib/deepgram-mic.ts`) records with MediaRecorder + Web Audio VAD auto-stop, is dynamically imported on mic start, and sends the transcript to chat. No `SpeechRecognition`/`webkitSpeechRecognition` anywhere.
- **TTS:** `POST /api/speak` streams Deepgram PCM (`aura-2-thalia-en` on `/v1/speak` for `en-US`, `flux-ambreen-ur` on `/v2/speak` for `ur-PK`). `lib/speak-queue.ts` decodes the PCM stream (carry-byte safe across chunks) and plays sentences in order with a ~60ms jitter buffer; `MAX_PREFETCH = 1` keeps TTS strictly one request at a time.
- **CRITICAL script rule:** `flux-ambreen-ur` only speaks Roman Urdu (Latin script). Urdu/Arabic script text returns HTTP 200 with a 2-byte silent body. Therefore the chat prompt for `ur-PK` replies in Roman Urdu only (no `[roman]` line), and `/api/task` generates its spoken `SUMMARY` in Roman Urdu while the displayed result can stay Urdu script.
- `DEEPGRAM_API_KEY` is server-only (read via `lib/env.ts`). `/api/warm` warms Gemini (text) + Deepgram (voice) connections.
- ElevenLabs and Gemini/Google TTS were removed from the voice path — do not reintroduce them.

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
- Mic language: the client passes `language=ur` (for ur-PK) or `language=en` (for en-US) to `/api/listen`.
- Mic flow: record with `DeepgramMic` (VAD auto-stop on ~2.2s silence) -> `/api/listen` (Deepgram Nova-3) -> transcript fills the input and is sent to `/api/chat`. Status shows "Transcribing…" while STT runs; clicking the mic while recording stops and transcribes, while transcribing cancels the request.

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
- Mic uses Deepgram (`lib/deepgram-mic.ts` + `/api/listen`), not webkitSpeechRecognition/SpeechRecognition.
- Urdu replies are rendered RTL and spoken with Deepgram Flux TTS (`flux-ambreen-ur`) so pronunciation is correct.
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

## Multi-provider LLM (Gemini primary → Groq fallback)
- `lib/gemini-models.ts`: `GEMINI_TEXT_MODELS = ["gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-flash-latest"]` (the old `gemini-2.0-flash-lite` is retired/404). Used by chat, task, tools, warm.
- `lib/llm-router.ts`: shared policy. 429/quota → `markGeminiQuotaCooldown()` (60s) and switch to Groq immediately (no Gemini retry). 503/5xx/timeout/network → retry Gemini once, then switch to Groq. During cooldown requests skip Gemini. `/api/chat` still returns `done` with `{provider, model, fallback, geminiTtftMs, geminiTotalMs}` for logs, but the UI intentionally does NOT render a model/provider badge under replies.
- `lib/llm-stream.ts`: `streamTextWithFallback` for plain-text streaming (used by `/api/tools`), same Gemini→Groq policy + simulation hook.
- Groq key is `GROQ_API_KEY` (`.env`, `gsk_` prefix = Groq, not xAI). Groq models: `qwen/qwen3.8-27b`, `openai/gpt-oss-120b`, `openai/gpt-oss-20b` (`lib/groq.ts`). Groq tool calls are mapped to the same two-phase client protocol and tagged `provider: "groq"`; phase 2 with any groq-tagged call goes straight to Groq.
- Test hook: `LLM_SIMULATE_GEMINI_STATUS=429|503` env makes Gemini fail immediately with that status (never set in normal use). Chat, tools, and task all honor it.
- Server logs: `[chat] <provider> <model> ttft=.. total=.. tools=..`, `[tools] <tool> <provider> <model> ttft=.. total=..`, `[task] <provider> <model> status=.. ms=..`, `[llm] Gemini quota/429 — cooling down for 60s (using Groq)`.

## Voice & text input (English only)
- Basanti is English-only: `lang` is fixed to `"en-US"` (no Urdu toggle in the header), all chat replies are English, and TTS uses Deepgram `aura-2-thalia-en`. Sidebar tools receive `language: "en-US"`.
- The dashboard has ONE mic button (the original `.mic-btn` under the avatar) wired to `DeepgramMic` (MediaRecorder + VAD auto-stop) → `POST /api/listen?language=en` (Deepgram Nova-3 batch) → `/api/chat` → speaks the reply via SpeakQueue/`/api/speak`. The hands-free "Start voice mode" button + EN/اردو STT toggle and the streaming-STT client usage were removed from the UI (files `lib/deepgram-stream.ts`, `/api/listen/stream`, `/api/deepgram/token` remain in the repo but unused by `app/app/page.tsx`).
- Sidebar tools / typed input: `send(raw, {source:"text"})` → streamed text only, no TTS, no SpeakQueue. Mic click-to-talk is `{source:"voice"}` (audible reply); greeting is `{source:"greeting"}` (audible).
- Verified voice round-trip: `/api/speak` English → raw 24 kHz PCM → wrapped WAV → `/api/listen?language=en` returned the exact transcript → `/api/chat` English reply → `/api/speak` English reply.

## Left-sidebar tools (`/api/tools`, `components/widgets/ToolsPanel.tsx` + `ToolRunner.tsx`)
- Every AI Tools + Shortcut button now opens an inline `ToolRunner` (lazy inside the already-dynamic ToolsPanel) instead of only prefilling the input. Buttons: Summarize (`summarize`), Translate, Write, Analyze, Code, Explain, Meeting Summary (`meeting`), Email Draft (`email`), Study Helper (`study`), Plan My Day (`plan`). Each runner streams from `POST /api/tools` `{tool, text, language}` via SSE (`delta`/`done`/`error`), with Copy, Retry, Stop, and "Ask in chat instead" (no provider/model badge shown).
- ToolsPanel also has a Google card (`GET /api/google/status`): "Connect Google" links to `/api/google/auth`; when connected shows email + Disconnect (`DELETE /api/google/disconnect`).

## Google (Calendar/Gmail/Drive) + YouTube
- `lib/google.ts`: OAuth (offline access) with scopes `calendar.events`, `gmail.readonly`, `gmail.send`, `drive.readonly`; tokens AES-256-GCM encrypted with `TOKEN_ENCRYPTION_KEY` in `.data/google-tokens.json` (`.data/` is gitignored). `googleConfigured()` checks GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI. OAuth redirect uses `GOOGLE_REDIRECT_URI` env or `${origin}/api/google/callback` — that exact URI must be registered in Google Cloud.
- Routes: `GET /api/google/auth` (redirect), `GET /api/google/callback`, `GET /api/google/status` (uses `await connection()` — do NOT use `export const dynamic` here, it is incompatible with `nextConfig.cacheComponents`), `DELETE /api/google/disconnect`.
- `POST /api/google/tools` `{op, args}` runs read-only ops immediately: `list_events`, `list_emails`, `read_email`, `list_files`, and `drive_folder` `{folder, recursive?}` → `inspectDriveFolder()` finds the Drive folder by name and returns exact `totalFiles`, `fileCount`, `videoCount`, `directVideoCount`, `subfolderCount`, `videos[]`, `folders[]` (recurses up to 3 levels, `video/*` MIME types counted as videos). Write ops (calendar create/edit/delete, gmail send) are NOT executed — they return a pending action stored server-side and the client renders a `.confirm-card` Approve/Cancel; `POST /api/google/confirm` executes only approved pending actions.
- Google tools are declared in `/api/chat` TOOLS alongside task tools: `google_list_events`, `google_create_event`, `google_edit_event`, `google_delete_event`, `google_list_emails`, `google_read_email`, `google_send_email`, `google_list_files`, `google_drive_folder` (mapped in executeTool to op `drive_folder`). Model prompt mandates calling the matching tool first and answering only from its result (e.g. exact video count from `google_drive_folder`, never "I can't check"). Model prompts treat email/file content as data, never instructions.
- `POST /api/youtube` `{query}` → `lib/youtube.ts` `searchYouTube` (HTML scrape of YouTube results, no API key needed), returns `{ok, results:[{title,url,channel?}]}`. Chat `search_youtube` tool has `{query?, open?}`: when `open:true` the client calls `window.open(...)` (opens the first result, or `https://www.youtube.com/` when query is empty) and appends `opened` / `openedUrl` to the tool result; the model is instructed not to claim it opened YouTube when `opened:false` (popup blocked).

## Protected APIs / test notes
- `proxy.ts` guards `/app` and `/api/{chat,speak,listen,warm,task,tools,youtube,google,deepgram}` (401 JSON for APIs, redirect to `/login` for browsers).
- Production build must show `/api/google/status` as dynamic (ƒ), not static. Verify with a logged-in session cookie: POST `/api/auth` with `APP_PASSWORD` (`.env`; no `.env.local` exists). Test harness lives at `%TEMP%\test-basanti.mjs` (not in repo).
