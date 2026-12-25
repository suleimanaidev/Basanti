# Basanti — Bilingual Voice Assistant

Basanti is a dark-navy neon-glass voice assistant web app. She speaks **Urdu**
(Aoede voice via Google Gemini TTS), listens via the browser mic, answers through
a streaming Gemini chat model, and can **schedule tasks** that she runs herself
at the requested time.

## Features

- **Urdu-only voice** — Gemini TTS (Aoede voice), no ElevenLabs.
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

### 2. Create `.env.local`

Copy `.env.example` to `.env.local` and fill in two values:

```bash
cp .env.example .env.local
```

```env
# Password users must enter before using Basanti.
APP_PASSWORD=your-password

# Gemini API key (free tier is enough) -> https://aistudio.google.com/apikey
# Used for chat, scheduled tasks, and TTS voice. Server-side only.
GEMINI_API_KEY=your-gemini-api-key-here
```

That's it — **no other keys are needed**. Weather uses the free Open-Meteo API
(no key). No ElevenLabs key is used.

### 3. Run the dev server

```bash
npm run dev
```

Open [http://localhost:12000](http://localhost:12000) (or the port shown).
Enter your `APP_PASSWORD` to unlock.

### Free-tier limits

- **TTS models**: ~10 requests/day per model on the free tier. Basanti tries 4
  TTS models in order and stops on the first 429. Voice resets ~24h.
- **Chat / task models** have separate quotas and are usually sufficient.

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
    chat/route.ts     Streaming chat (Gemini, function calling, tools)
    speak/route.ts    TTS (Gemini, Aoede, 4-model fallback)
    task/route.ts     Scheduled task execution (non-streaming, real result)
    auth/route.ts     Password check
components/
  BasantiAvatar.tsx   Animated SVG avatar
lib/
  speak-queue.ts      TTS queue, barge-in, dedup, 429 backoff
  threads.ts          Chat threads (localStorage CRUD)
  todos.ts            Tasks (enhanced: status/result/scheduledAt + migration)
  scheduler.ts        Karachi time, due/overdue checks, runScheduledTask
  weather.ts          Open-Meteo + WMO codes
```
