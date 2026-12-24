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

A Next.js voice assistant (friendly female persona "Basanti") that uses the browser Web Speech API for speech-to-text, Gemini Flash for replies, and ElevenLabs for text-to-speech. Supports Urdu (ur-PK) and English (en-US).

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
- POST /api/speak — {text} -> ElevenLabs eleven_turbo_v2_5 (lowest-latency, Urdu-capable, free plan) -> MP3. Response header `X-TTS-MS` carries latency. Server logs `[speak] elevenlabs tts=Xms`. Error JSON includes `detail` (exact ElevenLabs response).

## Streaming & avatar architecture
- app/page.tsx is a 3-column desktop layout (left: greeting + AI Tools grid + shortcuts; center: avatar + chat + mic waveform; right: clock + weather + to-do). Responsive: collapses to single column on mobile with avatar/chat/mic first (CSS order). Glassmorphism cards (`.glass`, `.glass-glow`), dark navy bg, blue-purple-cyan neon accents.
- AI Tools (Summarize, Translate, Write, Analyze, Code) and Shortcuts (Meeting Summary, Email Draft, Study Helper, Plan My Day) prefilled the input with a ready prompt.
- Right column: live clock, weather via Open-Meteo (lib/weather.ts, geolocation + city search, real data only), to-do list in localStorage (lib/todos.ts).
- app/page.tsx reads the SSE stream, appends text to a streaming chat bubble as it arrives, and splits the growing text into sentences. Each completed sentence is sent to /api/speak immediately (pipelined) but played in strict order via lib/speak-queue.ts (single persistent <audio> element).
- Client console logs `[timing] STT .. | Gemini TTFT .. | TTS [..] | first-audio .. | speak-total ..` per turn. A compact timing line renders under the avatar.
- components/BasantiAvatar.tsx is an original inline SVG of Basanti (paranda braid+tassel, jhumkay, dupatta, salwar kameez, maang tikka, sindoor, nose ring) with a rotating holographic light ring + state-colored glow. Four states: idle (CSS blink), listening (sound waves), thinking (bouncing dots), speaking (CSS mouth talk animation — NO Web Audio, which was breaking audio playback). Colors changed to neon blue/purple/cyan to match the new theme.
- History sent to Gemini is the last 6 non-streaming turns. System prompt enforces 1-3 short sentences, Urdu script (never Roman/Devanagari) for Urdu input, weather answered only from fetched data, and "plan my day" uses existing tasks.
- Mic language: Chrome Web Speech API does NOT support "ur-PK"; page maps ur-PK -> "ur-IN" for recognition.
- Mic preview: recognized text fills the input for review/edit before sending; asks to speak again if unclear.

## Function calling architecture
- Gemini tools: add_task, edit_task, complete_task, delete_task, count_tasks, change_city, refresh_weather.
- Two-phase flow (state lives on the CLIENT; server is stateless):
  1. Phase 1: client sends {text, history, context}. If Gemini returns functionCall parts, server emits `{t:"tool_calls", calls:[{name,args,id,thoughtSignature}]}` via SSE.
  2. Phase 2: client executes tools locally (updates screen immediately), then sends {text (original), history, context (rebuilt), toolCalls, toolResults}. Server replays user→model(functionCall)→user(functionResponse) so Gemini streams the final reply.
- CRITICAL: Gemini requires `thoughtSignature` on replayed functionCall parts (400 "missing thought_signature" otherwise). Server captures it from the stream and forwards it; client sends it back verbatim.
- CRITICAL: functionCall turn must come immediately after a user turn. Phase 2 must replay the original user text (not empty).
- Screen context sent every message: {lang, city, weather, datetime (Asia/Karachi ISO), todos}.
- change_city/refresh_weather fetch weather synchronously and include tempC/code/etc in the function response so the model can answer weather questions immediately.
- Todo type has optional `time` ("HH:MM" 24h Asia/Karachi). Timed tasks announced via speak-queue when karachiHHMM() matches (15s interval, deduped by id+minute).
- State lifted to Home (todos, weather, city); WeatherCard/TodoCard are presentational. todosRef/cityRef mirror state for synchronous reads in executeTool.

## Notes
- .gitignore already covers .env* (create-next-app default).
- Mic uses webkitSpeechRecognition/SpeechRecognition; Chrome/Edge recommended.
- Urdu replies are rendered RTL and spoken with the multilingual/turbo model so pronunciation is correct.
- `next build` fails on `/_global-error` prerender in Next 16.5.3 with a null useContext error — this is a pre-existing framework issue, NOT caused by app code. `next dev` and `npx tsc --noEmit` both pass.
