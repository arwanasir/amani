# Amani Focus Blocker: install guide

The extension blocks the websites you chose while an Amani focus session is running. It works in desktop Chrome, Edge and Brave. It does **not** work on phones.

## Install (about 2 minutes, no account, no store)
1. Get the `extension` folder (from the project's GitHub repository or the zip you were given). If it is a zip, unzip it first.
2. Open the extensions page:
   - Chrome: type `chrome://extensions` in the address bar
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
3. Turn on **Developer mode** (top right in Chrome and Brave, bottom left in Edge).
4. Click **Load unpacked** and choose the `extension` folder (the one that contains `manifest.json`).
5. Pin it: click the puzzle-piece icon, then the pin next to **Amani Focus Blocker**.

## Use
1. Sign in to Amani and open **Settings**. Check the list under "Websites to block while you focus". Save.
2. Open the **Focus** tab. It should say "Browser extension connected".
3. Start a focus session. The first time, click the extension icon and press **Allow blocking for my sites**. Your browser asks for permission for those sites only.
4. While the session runs, opening a listed site shows a "Blocked" page instead.
5. Finish or stop the session in Amani. Blocking ends at once.

## Urgent override
If something urgent happens (for example a family emergency), press **This is urgent, let me through** on the blocked page, or **Urgent: pause blocking** in the extension popup. Blocking pauses for 15 minutes and you are taken to the site. No questions asked. Sites you did not list (for example Telegram or Slack) are never blocked.

## Desktop notifications (version 0.2.0)
While an Amani tab is open in the background, Amani's reminders and check-ins also appear as desktop notifications. Clicking one brings the Amani tab to the front. Each reminder is shown once. If you updated from 0.1.0, open `chrome://extensions` (or `edge://extensions`) and press the reload button on the extension; the browser adds the new "notifications" permission. If you never see them, check that your operating system's notifications or focus assist is not muting the browser.

## What it stores and sends
- It stores the focus state, the sites you chose, and **a count** of blocked attempts and urgent pauses for the current session.
- It never records which pages you open, never keeps browsing history, and never uploads anything. The blocked-attempt count is handed to the Amani page you have open, which saves the number with your focus session.
- It has no login and never sees your Amani password or token.

## Honest limits
- Desktop browsers only. Phone blocking needs native apps with operating-system permissions and is the next product phase.
- It supports your focus, it is not a lock: you can switch it off in the browser, and the urgent button always works.
- Notifications only arrive while an Amani tab is open (the extension has no login, so it cannot ask the server by itself). With no Amani tab open, reminders wait in the chat until you open Amani.
- Start and stop the session from the Amani web page. If you close the Amani tab mid-session, blocking stops by itself 15 minutes after the planned end time.
- The blocked-attempt number is reported by the extension and is not independently verified.
