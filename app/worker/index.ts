import { Hono } from "hono";
import { profile } from "./routes/profile";
import type { AppEnv } from "./types";

const app = new Hono<AppEnv>();

// No login needed. Used for uptime and keep-alive checks.
app.get("/api/health", (c) => c.json({ ok: true }));

app.route("/api/profile", profile);

app.notFound((c) => c.json({ error: "not_found" }, 404));

// Never leak internals to the client.
app.onError((err, c) => {
  console.error("unhandled_error", err.message);
  return c.json({ error: "server_error" }, 500);
});

export default app;
