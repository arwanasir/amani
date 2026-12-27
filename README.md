# Amani

A personal AI agent for an overloaded day: it plans your day, protects your focus, and re-plans when you fall behind.

**Live:** https://amani.arwanasir04.workers.dev (judges: see [docs/judge-guide.md](docs/judge-guide.md)). For people aged 18 or older.

## What it does

- Turns plain language into tasks and a schedule, checked by deterministic code (no overlaps, inside your hours, deadlines, breaks).
- Asks for approval before applying or changing a plan (autonomy can be set to auto).
- Learns how long tasks really take from past focus sessions.
- Chat companion that acts through tools: plans, reminders, focus sessions, finishing tasks, settings.
- Check-ins, nudges and re-planning with an explanation of what moved.
- Focus Room with timer and hour tracking, and praise based on what actually happened.
- Optional water reminders during working hours.
- Export of the approved plan to a calendar file (`.ics`). One-way, not a sync.
- A public waitlist page (`/waitlist`) with price choices, to gauge interest.
- A desktop browser extension that blocks the sites you choose during a focus session.
- A tool loop: the model calls tools, code runs them with the approval rules, and the model answers from the results (at most 3 model calls a turn).
- A memory of facts you mention, listed and deletable in Settings.
- An activity log of agent actions: tools and arguments, replies, model, tokens, estimated list cost and duration.

## How it is built

| Part | Technology |
|---|---|
| Web app | React, TypeScript, Vite |
| API and scheduled jobs | Cloudflare Workers, Hono |
| Database and sign-in | Supabase (Postgres with row-level security) |
| Chat models | Gemini free tier, then Qwen on Groq, then gpt-oss-20b on Groq, then scripted replies |
| Extension | Chrome, Edge and Brave, Manifest V3 |

Planning input and praise currently use Groq only.

## Run it locally

Needs Node.js, a free Supabase project and a free Groq key. A free Gemini key is optional.

1. In the Supabase SQL editor, run the files in `app/db/migrations` in order, then `app/db/sql/0001_grants.sql`.
2. In `app`, copy `.env.example` to `.env` and `.dev.vars.example` to `.dev.vars`, and fill them in. Both files are git-ignored.
3. In `app/wrangler.jsonc`, set your own Supabase URL and publishable key.
4. Then:

```
npm ci
npm run dev
```

Checks: `npm test` (uses the Supabase project, creating and deleting temporary users; no model calls), `npm run lint`, `npm run build`.

Agent scenarios with the real model: `npm run scenarios` writes a pass/fail table to `app/test-logs/` (needs a model key in `app/.dev.vars`; set `SCENARIO_ONLY=std-1,safe-1` to run a few).

## Deploy

Set the secrets once with `npx wrangler secret put NAME`, then run `npm run deploy` in `app`.

| Name | Needed | Purpose |
|---|---|---|
| `SUPABASE_SECRET_KEY` | yes | Server-side database jobs |
| `GROQ_API_KEY` | yes | Groq models |
| `GEMINI_API_KEY` | no | Gemini as the first chat model |
| `GEMINI_MODEL` | no | Another Gemini model ID |
| `LLM2_BASE_URL`, `LLM2_API_KEY`, `LLM2_MODEL` | no | One extra OpenAI-compatible fallback |

The extension is installed unpacked: see [docs/extension-install.md](docs/extension-install.md).

## Demo account

Create a user in Supabase, mark it with `app_metadata.demo = true` in the SQL editor, sign in and press **Reset demo data**. It gets sample data, a higher chat limit, and cannot be deleted from the app.

## Honest limits

- Free tiers: model quotas are small, so chat can drop to simple mode.
- **Free-tier model providers may keep prompts, use them to improve their products, and have people review them.** Do not enter sensitive information. Gemini is skipped for European time zones.
- Blocking works in desktop browsers only. Phone blocking is not built.
- Reminders and nudges appear in the app (and as desktop notifications while an Amani tab is open with the extension).
- The system is not claimed to be fully secure. You can delete your account and data in Settings.

## Planned, not built

Pattern learning, Arabic and other languages, class summaries and quizzes, two-way calendar sync, native apps, school and team versions.
