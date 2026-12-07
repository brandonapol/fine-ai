import type { Db } from "../db/client.js";
import { type DeliveryRow, findProject, listDueDeliveries, updateDelivery } from "../db/repo.js";
import {
  deliveryHeader,
  eventHeader,
  maxAttempts,
  nextAttemptAt,
  signatureHeader,
  signPayload,
  timestampHeader,
  webhookEvent,
} from "../domain/webhook.js";
import { log } from "../log.js";
import { err, ok, type Result } from "../result.js";

export type WebhookDeps = {
  readonly db: Db;
  readonly now: () => Date;
  readonly fetch: typeof fetch;
  readonly timeoutMs: number;
};

const send = async (
  deps: WebhookDeps,
  delivery: DeliveryRow,
  secret: string,
): Promise<Result<number, string>> => {
  const timestamp = String(Math.floor(deps.now().getTime() / 1000));
  try {
    const response = await deps.fetch(delivery.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "fine-ai-webhooks/1",
        [eventHeader]: webhookEvent,
        [deliveryHeader]: delivery.id,
        [timestampHeader]: timestamp,
        [signatureHeader]: signPayload(secret, timestamp, delivery.payload),
      },
      body: delivery.payload,
      redirect: "manual",
      signal: AbortSignal.timeout(deps.timeoutMs),
    });
    return response.status >= 200 && response.status < 300
      ? ok(response.status)
      : err(`HTTP ${response.status}`);
  } catch (cause) {
    return err(cause instanceof Error ? cause.message : String(cause));
  }
};

const attempt = async (deps: WebhookDeps, delivery: DeliveryRow): Promise<void> => {
  const project = findProject(deps.db, delivery.projectId);
  const outcome =
    project === null
      ? err("Project no longer exists")
      : await send(deps, delivery, project.webhookSecret);
  const now = deps.now();
  const attempts = delivery.attempts + 1;
  const updatedAt = now.toISOString();
  if (outcome.ok) {
    updateDelivery(deps.db, delivery.id, {
      status: "delivered",
      attempts,
      nextAttemptAt: delivery.nextAttemptAt,
      lastError: null,
      updatedAt,
    });
    return;
  }
  const retryAt = attempts >= maxAttempts ? null : nextAttemptAt(attempts, now);
  if (retryAt === null) {
    updateDelivery(deps.db, delivery.id, {
      status: "failed",
      attempts,
      nextAttemptAt: delivery.nextAttemptAt,
      lastError: outcome.error,
      updatedAt,
    });
    log.error("Webhook delivery abandoned", {
      deliveryId: delivery.id,
      decisionId: delivery.decisionId,
      url: delivery.url,
      attempts,
      error: outcome.error,
    });
    return;
  }
  updateDelivery(deps.db, delivery.id, {
    status: "pending",
    attempts,
    nextAttemptAt: retryAt.toISOString(),
    lastError: outcome.error,
    updatedAt,
  });
  log.warn("Webhook delivery failed, will retry", {
    deliveryId: delivery.id,
    attempts,
    retryAt: retryAt.toISOString(),
    error: outcome.error,
  });
};

export const deliverDue = async (deps: WebhookDeps): Promise<number> => {
  const due = listDueDeliveries(deps.db, deps.now().toISOString(), 20);
  await Promise.all(due.map((delivery) => attempt(deps, delivery)));
  return due.length;
};

export type WebhookWorker = {
  readonly wake: () => void;
  readonly stop: () => void;
};

export const startWebhookWorker = (deps: WebhookDeps, intervalMs = 5000): WebhookWorker => {
  const state = { running: false, stopped: false };
  const run = (): void => {
    if (state.running || state.stopped) {
      return;
    }
    state.running = true;
    deliverDue(deps)
      .catch((cause) => log.error("Webhook worker error", { error: String(cause) }))
      .finally(() => {
        state.running = false;
      });
  };
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return {
    wake: () => {
      setImmediate(run);
    },
    stop: () => {
      state.stopped = true;
      clearInterval(timer);
    },
  };
};
