import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { loadConfig } from "./config.js";
import type { AppContext } from "./context.js";
import { closeDb, openDb } from "./db/client.js";
import { createApp } from "./http/app.js";
import { loadStaticAssets } from "./http/static.js";
import { log } from "./log.js";
import { hashPassword } from "./services/auth.js";
import { digestSenders, startDigestScheduler } from "./services/digest.js";
import { startWebhookWorker } from "./services/webhooks.js";

const here = dirname(fileURLToPath(import.meta.url));

const main = async (): Promise<void> => {
  const config = loadConfig(process.env);
  if (!config.ok) {
    for (const issue of config.error) {
      log.error("Invalid configuration", { variable: issue.path, problem: issue.message });
    }
    process.exit(1);
  }
  const opened = openDb(config.value.databasePath);
  if (!opened.ok) {
    log.error("Could not open the database", {
      path: config.value.databasePath,
      error: opened.error,
      hint: "The directory must exist and be writable by the container user (uid 1000). Try: mkdir -p data && sudo chown 1000:1000 data",
    });
    process.exit(1);
  }
  const db = opened.value;
  const now = (): Date => new Date();
  const worker = startWebhookWorker({
    db,
    now,
    fetch,
    timeoutMs: config.value.webhookTimeoutMs,
  });
  const digest = startDigestScheduler({
    db,
    config: config.value,
    now,
    senders: digestSenders(config.value, fetch),
  });
  const ctx: AppContext = {
    db,
    config: config.value,
    now,
    adminPasswordHash: await hashPassword(config.value.adminPassword),
    wakeWebhooks: worker.wake,
  };
  const assets = loadStaticAssets([join(here, "public"), join(process.cwd(), "dist", "public")]);
  const app = createApp(ctx, assets);
  const server = serve(
    { fetch: app.fetch, port: config.value.port, hostname: config.value.host },
    (info) => {
      log.info("fine-ai listening", { host: info.address, port: info.port });
    },
  );
  worker.wake();

  const shutdown = (signal: string): void => {
    log.info("Shutting down", { signal });
    worker.stop();
    digest.stop();
    server.close(() => {
      closeDb(db);
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
};

main().catch((cause) => {
  log.error("Fatal startup error", {
    error: cause instanceof Error ? cause.message : String(cause),
  });
  process.exit(1);
});
