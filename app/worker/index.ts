import { Hono } from "hono";
import { keepAlive } from "./keepalive";
import { runNudges } from "./nudge-run";
import { account } from "./routes/account";
import { chat } from "./routes/chat";
import { checkins } from "./routes/checkins";
import { commitments } from "./routes/commitments";
import { day } from "./routes/day";
import { days } from "./routes/days";
import { memory } from "./routes/memory";
import { demo } from "./routes/demo";
import { facts } from "./routes/facts";
import { focus } from "./routes/focus";
import { home } from "./routes/home";
import { nudges } from "./routes/nudges";
import { plans } from "./routes/plans";
import { praise } from "./routes/praise";
import { profile } from "./routes/profile";
import { runs } from "./routes/runs";
import { waitlist } from "./routes/waitlist";
import type { AppEnv, Bindings } from "./types";

const app = new Hono<AppEnv>();

// No login needed. Used for uptime and keep-alive checks.
app.get("/api/health", (c) => c.json({ ok: true }));

app.route("/api/profile", profile);
app.route("/api/day", day);
app.route("/api/plans", plans);
app.route("/api/commitments", commitments);
app.route("/api/checkins", checkins);
app.route("/api/focus", focus);
app.route("/api/praise", praise);
app.route("/api/account", account);
app.route("/api/runs", runs);
app.route("/api/chat", chat);
app.route("/api/nudges", nudges);
app.route("/api/demo", demo);
app.route("/api/facts", facts);
app.route("/api/home", home);
app.route("/api/days", days);
app.route("/api/memory", memory);
app.route("/api/waitlist", waitlist);

app.notFound((c) => c.json({ error: "not_found" }, 404));

// Never leak internals to the client.
app.onError((err, c) => {
  console.error("unhandled_error", err.message);
  return c.json({ error: "server_error" }, 500);
});

export default {
  fetch: app.fetch,
  // Two Cron Triggers (see wrangler.jsonc): daily keep-alive, and nudges every 5 minutes.
  scheduled(controller, env, ctx) {
    ctx.waitUntil(controller.cron === "*/5 * * * *" ? runNudges(env) : keepAlive(env));
  },
} satisfies ExportedHandler<Bindings>;
