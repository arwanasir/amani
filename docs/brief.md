# Amani: Project Brief

Last updated: 14 Dec 2026. Submission target: 2 Jan 2027. Hard deadline: 4 Jan 2027.

## 1. About me and the constraints
- Arwa, Electrical and Computer Engineering student at Addis Ababa University (Ethiopia, EAT).
- Strong in backend (Node/TypeScript, Fastify/NestJS, Postgres, Drizzle, REST, auth). Weak at frontend. First time building an AI agent. Never used Lovable or similar AI app builders.
- Budget is zero. Everything must run on free tiers. No paid plans, no credits (the organisers said no credits are provided).
- I want to win by building something genuinely useful that meets every acceptance criterion, not by gaming anything.

## 2. The competition
Create AI Agents Championship, run by the Dubai Chamber of Digital Economy.
- My track: Best Personal AI Agent: "AI agents that help people live better every day. From health and wellbeing to productivity and time management, create an agent that understands individual needs and makes daily life simpler, smarter and more manageable."
- Four tracks, USD 150,000 prize each. The four winners compete for Dubai AI Agent of the Year (USD 270,000+).
- Key dates: submission deadline 4 Jan 2027; semi-finalists announced end of Jan; semi-final pitch days in March; grand finale in Dubai 6 May 2027.
- Scoring: real value and validation 20%; technical execution and reliability 20%; business viability 20%; trust, safety and human oversight 15%; innovation and defensibility 15%; pitch 10%. Judges include investors.

### What must be submitted
1. AI agent prototype: a working link plus a test login, usable by judges with NO installation, live until May 2027.
2. Pitch deck: 12 content slides plus a cover and a closing slide, with the 2-minute demo video embedded on slide 4.
3. Demo video: 2 minutes max, a real screen recording of the trigger, the agent's actions and the outcome (about 280 spoken words, English, my webcam visible in a corner).
4. Pitch video: 6 minutes max (the 2-minute demo plus a 4-minute pitch), English, 1080p, my face visible throughout, unlisted link, checked in a private window.
5. Portal answers: the 12-section Business Canvas, which must match the deck and videos exactly. Also an Agent Card (13 prompts).

### Rules from the guide
- Planned features must NOT be shown as working.
- Every number must come from our own tests or be clearly labelled as an estimate.
- The product must act (use tools), not just chat.
- No-code, low-code and custom code are all allowed.
- The official portal's final instructions are the authority.

## 3. The product: Amani
Amani is a personal AI agent for anyone with an overloaded day: students, teachers, employees, business owners, freelancers. The vision and the market are broad. I store role_type per user so a launch segment can be picked from whatever real feedback I collect.

Why it is an agent and not a chatbot: it takes actions through tools. It turns my plain-language day into structured tasks, builds a schedule, validates it with deterministic code, proposes it for my approval, checks in during the day, re-plans when I fall behind and explains what changed, blocks my distractions during focus time, tracks focus hours, and writes personalised praise from real data. A chatbot only talks.

ONE workflow: plan my day, protect my focus, re-plan when I fall behind.

### Core features to build
- Onboarding profile: role_type, working hours, peak focus time, tone, daily focus goal, fixed commitments.
- Daily intake, scheduler and validator (no overlaps, inside waking hours, deadlines respected, breaks included).
- Estimate calibration: the agent learns how long my tasks really take from past focus sessions.
- Approval flow and an autonomy dial: ask_first (default) or auto.
- Check-ins during the day and re-planning with explanations of what moved and why.
- DISTRACTION BLOCKING (the main part of the app): a desktop browser extension (Chrome, Edge, Brave; Manifest V3) that blocks my chosen sites (for example Instagram, TikTok, Snapchat; NOT Telegram or Slack) while a focus session is active. It has an urgent override (a family emergency must always get through) and syncs with the focus state in the web app. It reports blocked-attempt counts only, never browsing history. Zero-budget delivery: a GitHub or zip unpacked install with a clear install guide, plus the demo video. A Chrome Web Store listing can come later.
- Because judges cannot be required to install anything, the web app also has an in-app Focus Room (full-screen focus mode with timer and goal) they can test with no extension. The demo video shows the real blocking live.
- Focus timer with hour tracking, and personalised praise grounded in what actually happened that day.
- An agent_runs log of every agent action (input, tool calls, output, tokens, estimated cost, duration). It doubles as test evidence and cost per task.

### Honest limits (state these openly)
- Blocking apps on phones needs native apps with OS permissions (Android Accessibility and Usage access, iOS Screen Time API), so it is NOT in the submission and is described as the next product phase.
- The extension blocks sites in the desktop browser only.

### Planned only (say so openly)
Pattern learning, Arabic and other languages, class summaries and quizzes, water reminders, calendar integration, native mobile and desktop apps, school and team versions.

## 4. Human oversight and safety
- Approval is needed to apply or change a schedule, drop a task or change a deadline.
- Never silently drop a task due within 24 hours, even in auto mode.
- Out of scope (medical, mental-health crisis, legal): no advice, redirect calmly to a real person or professional.
- If the model fails or the validator keeps failing: keep the current plan unchanged and tell me; show a flagged best-effort plan and ask.
- Data: store only what the product needs (account, tasks, schedules, check-ins, focus logs). Send the model only the minimum. The extension never uploads browsing history. Delete all data on request. Do not claim the system is fully secure.

## 5. Business hypothesis and cost honesty
- Free tier plus a monthly subscription; later team and university licences. Price comes from whatever willingness-to-pay feedback I collect and from measured cost per task.
- A simple waitlist page with price options is a nice-to-have demand signal.
- Even if the build runs on free tiers, calculate cost per task from logged tokens at normal paid list prices, and show both numbers (actual and at list price).

## 6. Build approach and hosting
- Not decided yet. Step 1 compares current FREE limits of: Lovable's free plan, Supabase (including project pausing rules), free hosting (and whether its terms allow a competition entry), and free LLM API options with tool calling. My leaning, given my skills and zero budget: custom TypeScript on free tiers, using Lovable only if its free limits are enough for the UI. Recommend one approach and explain why.
- Keep the model call in one function so the LLM provider can be swapped.
- Proposed data model (adapt to the approach chosen): profiles, tasks, fixed_commitments, plans, schedule_blocks, check_ins, focus_sessions, day_inputs, agent_runs, with per-user access control.
- Hosting must stay live until May 2027 on free tiers. Check pausing rules, rate limits and usage caps, and plan keep-alive and a fallback.

## 7. Evidence we must produce
- About 20 test cases: standard days, conflicts, ambiguous input, re-planning, safety and out-of-scope, adversarial, plus blocking checks. Record input, expected result, actual result, pass or fail, time, tokens. Report pass rates with sample sizes, at least one real failure with its fix and retest, and cost per task.
- Validation: I will try to survey and talk to people around me, but the project must be finished whether or not that happens. Never invent survey numbers: report only the real sample size, however small, and label anything else as an assumption. Do not make the build wait on any survey.
- A fair competitor comparison that I verify myself (features and pricing change).

## 8. Calendar
- 14-15 Dec: setup, deployed skeleton with a live link.
- 16-21 Dec: core workflow (intake, scheduler, validator, agent, approval, check-ins, re-planning).
- 22-25 Dec: focus timer, Focus Room, blocking extension, praise, write the tests. FEATURE FREEZE at the end of 25 Dec. If the extension slips, tell me early and we keep the Focus Room as the working feature.
- 26-28 Dec: run tests, fix, retest, measure cost.
- 29 Dec-1 Jan: pitch deck, demo video, pitch video.
- 2 Jan: submit. 3-4 Jan: buffer; check every link in a private window and test the judge login from a fresh browser.

## 9. Other files in this folder
Put these in docs/: the championship pitch deck template PDF, the Submission Workbook, and the Project Roadmap (older; where they conflict with this brief, this brief wins).