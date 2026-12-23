# Manual blocking check, 23 Dec 2026

Run by hand by Arwa on the deployed app with the unpacked extension 0.2.1 in a desktop browser. Sites chosen: instagram.com, tiktok.com. Results are Arwa's observation; time and tokens do not apply (no model call).

| Case | Action | Expected | Result |
|---|---|---|---|
| block-1 Connect | Load the extension, open the Focus tab | "Browser extension connected" | pass |
| block-2 Allow and confirm | Start a 5-minute session, allow the sites | Focus Room says "Blocking now" | pass |
| block-3 Blocked site | Open instagram.com, then reload | "Blocked" page, attempt count goes up | pass |
| block-4 Unlisted site | Open web.telegram.org | Loads normally | pass |
| block-5 Urgent override | Press "This is urgent, let me through" | Taken to the site, popup shows a 15-minute pause and 1 urgent pause | pass |
| block-6 Time is up | Leave Amani in a background tab until the timer ends | Three beeps and the tab title "Time is up - Amani" | pass |
| block-7 Count saved | Press Finish | Session list shows minutes and blocked attempts | pass |
| block-8 Stop early | New session, open tiktok.com, stop, open it again | Blocked during the session, loads after stopping | pass |

**Passed: 8 of 8.**

Not checked: blocking ending by itself after the Amani tab is closed, desktop notifications for reminders, phones (not supported).
