# Amani: guide for judges

Amani is a personal AI agent with one workflow: plan my day, protect my focus, re-plan when I fall behind.

**Link:** https://amani.arwanasir04.workers.dev
**Nothing to install.** Use a desktop or phone browser. You must be 18 or older.

## Demo login

| | |
|---|---|
| Email | `<demo email: given in the submission portal>` |
| Password | `<demo password: given in the submission portal>` |

The demo account holds **sample data only** (the banner says so on every screen).

## Try it (about 5 minutes)

1. Sign in, then press **Reset demo data** at the top. This gives you a fresh sample plan for today (or for tomorrow, if it is already evening).
2. **Approve the plan.** On **Today**, the **Needs your OK** card asks before anything applies. Check the times in the day below, then press **Approve**.
   **Reality check.** The same card warns that this plan holds more than the sample user usually focuses in a day, and names a task that could wait. It compares the plan with the timed focus sessions of the last 14 days, by plain calculation, and stays quiet with fewer than 3 days of history. It only suggests; nothing is moved or dropped for you.
3. **Estimate calibration.** The sample history shows tasks taking about a third longer than estimated, so the plan allows more time than the raw estimate.
4. **Re-plan.** Type `I'm behind` in the box at the bottom and follow the buttons. Amani proposes a new plan and lists what would move. Press **Approve** or **Keep as is**.
5. **Focus.** Type `focus for 5 minutes`. The Focus Room opens with a countdown; at zero it beeps and changes the tab title.
6. **Reminder.** Type `remind me to call mom tomorrow at 9`, then answer `am`.
7. **Talk to it.** Tell it how your day is going, in your own words. **Open the full conversation** shows the whole chat.
8. **Take the plan with you.** With an approved plan, **Add to my calendar** downloads a file for Google Calendar or Outlook. It is a one-way copy, not a sync.
9. **Memory across days.** Open **Past days**: a read-only journal of the sample history, one short summary per day, written by code from the logged plans and focus sessions. Each day can be deleted. The chat itself shows only today; on a new day Amani speaks first and names what is still open.
10. **See and delete what it remembers.** **Settings > What Amani remembers** lists saved facts and daily summaries, each with a delete button, plus **Forget everything** (Reset demo data brings the samples back).
11. **Check the agent's work.** Open **Activity** to see the log of what the agent did, with the model used, tokens and time.

## Limits you may meet (all run on free tiers)

| Limit | Value |
|---|---|
| Chat messages answered by the AI model | 5 per minute, 60 per day (demo account) |
| New day plans read from your words | 20 per 24 hours (demo account) |
| Praise messages | 3 per 24 hours |

When a chat limit is reached, or every model provider is unavailable, Amani still answers with scripted replies and adds **"I'm in simple mode right now."** Buttons, focus sessions and simple reminders keep working.

## Shared account

- Other people may use the same demo login. Their changes are visible to you, and **Reset demo data** replaces everything for everyone.
- The account keeps one time zone. If your device shows a different time, a **Check the time** bar offers to switch (or press **Reset demo data**, which also uses your time).
- The activity log is not cleared by a reset.
- Please do not change the password and do not enter personal information.

## Privacy

Chat messages and the minimum context needed (name, role, tasks, today's schedule, weekly commitments, the facts Amani remembers and short summaries of the last few days) are sent to an AI provider (Google Gemini or Groq). On free tiers the provider **may keep prompts, use them to improve its products, and have people review them**. Use made-up details.

Facts you mention can be saved. They and the daily summaries are listed, with a delete button each, in **Settings > What Amani remembers**. Deleting a day or pressing **Forget everything** erases chat messages and summaries; plans, tasks, focus sessions and reminders stay. Chat messages, tool inputs and Amani's replies are also kept in your activity log, which lasts until the account is deleted.

## Blocking websites (optional)

Real blocking needs the browser extension ([install guide](extension-install.md)); the demo video shows it working. Without it, the Focus Room, timer and hour tracking work, and the app says that no sites are being blocked.

## Not built yet

Blocking apps on phones, two-way calendar sync, other languages, pattern learning, and native apps.
