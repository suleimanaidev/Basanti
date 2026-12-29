# Basanti — Bilingual Voice Assistant

Basanti records voice and transcribes it with Deepgram Nova-3 (STT), streams Gemini chat with Groq as a fallback, and speaks with Deepgram Flux Urdu TTS. Scheduled tasks run while the dashboard is open.

## Features

- **Streaming Urdu voice** — Deepgram Nova-3 transcribes recorded Urdu/English speech (`/api/listen`); Deepgram Flux (`flux-ambreen-ur`) streams raw PCM chunks to the browser's Web Audio player. The first sentence/10-word phrase is synthesized while the rest of the LLM response is still streaming.
- **Full-screen dashboard** — 3-column layout that fills the browser with no
  page-level scroll. Each column scrolls internally. Mobile collapses to a single
  column with toggle buttons.
- **Chat threads** — multiple conversations, auto-titled from the first message,
  persisted in `localStorage`. Rename / delete / switch.
- **Scheduled tasks** — tell Basanti "کل صبح 9 بجے ..." and she computes the
  time, adds the task, and **runs it herself** at that time via `/api/task`
  (a real Gemini call that produces the full result). Results are saved to the
  task and spoken in the chat. Cross-tab safe (running lock).
- **Mic + text input** — barge-in stops speech instantly when you click the mic
  or start typing.
- **Weather** (Open-Meteo, no API key), **clock** (Asia/Karachi), **to-do list**
  with status badges (pending / running / done / failed / needs-review).
- **Password gate** (`APP_PASSWORD`).

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Create `.env`

Create `.env` in the project root and set these server-side values. Do not commit the file or prefix keys with `NEXT_PUBLIC_`.

```env
APP_PASSWORD=your-password
GEMINI_API_KEY=your-gemini-key
GROQ_API_KEY=your-groq-key
DEEPGRAM_API_KEY=your-deepgram-key
```

Gemini Flash-Lite is tried first for text replies and Groq is the fallback. Deepgram Flux `flux-ambreen-ur` generates spoken Urdu through the server-only `DEEPGRAM_API_KEY`; it takes Roman Urdu text, so Urdu-mode chat replies and task summaries are written in Roman Urdu. Gemini and Groq API keys stay server-side for text. Speech recognition uses Deepgram Nova-3 (`ur`/`en`) through `/api/listen` — no browser or Google speech service is used.

### 3. Run the dev server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) (or the port shown). Enter your `APP_PASSWORD`, click the mic, and allow access. Basanti sends the recording after a pause or when you click the mic again. For a deployed app, use HTTPS so the browser can access the microphone.

## How scheduled tasks work

1. You say "میرے لیے ایک ای میل ڈرافٹ لکھو اور اسے کل صبح 9 بجے شیڈول کر دو".
2. The chat model calls `add_task` with `title`, `details`, and `scheduledAt`
   (an ISO 8601 string with `+05:00` offset, computed from the current
   Asia/Karachi time).
3. A client scheduler ticks every 10 s. When `scheduledAt` passes, it claims the
   task (status = `running`, a cross-tab lock) and calls `/api/task`.
4. `/api/task` runs a non-streaming Gemini call that produces the **real result**
   (the full email draft / plan / caption / summary), ending with
   `STATUS: DONE` or `STATUS: NEEDS_YOUR_ACTION`.
5. Basanti speaks the result, saves it to the task and the active chat thread,
   and marks the task done (or needs-review).

## Project structure

```
app/
  page.tsx            Main client component (layout, threads, scheduler, chat)
  layout.tsx          Root layout (full-height, no overflow)
  globals.css         Tailwind v4 + glass/neon styles + full-screen layout
  api/
    chat/route.ts     Streaming chat and function calls (Gemini → Groq)
    listen/route.ts   Deepgram Nova-3 batch transcription (Urdu/English)
    speak/route.ts    Deepgram Flux Urdu TTS → streamed PCM
    task/route.ts     Scheduled task execution (non-streaming, real result)
    auth/route.ts     Password check
components/
  BasantiAvatar.tsx   Animated SVG avatar
lib/
  speak-queue.ts      Streamed PCM playback, ordered queue, barge-in + dedup
  speech-chunks.ts    Early sentence/word chunking for TTS
  threads.ts          Chat threads (localStorage CRUD)
  todos.ts            Tasks (enhanced: status/result/scheduledAt + migration)
  scheduler.ts        Karachi time, due/overdue checks, runScheduledTask
  weather.ts          Open-Meteo + WMO codes
```
