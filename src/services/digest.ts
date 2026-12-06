import nodemailer from "nodemailer";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { getSetting, listOpenBlocking, setSetting } from "../db/repo.js";
import { buildDigestMessage, type DigestMessage, planDigest } from "../domain/digest.js";
import { log } from "../log.js";
import { err, ok, type Result } from "../result.js";

const enabledKey = "digest.enabled";
const lastRunKey = "digest.lastRunDate";

export const isDigestEnabled = (db: Db): boolean => getSetting(db, enabledKey) === "true";

export const setDigestEnabled = (db: Db, enabled: boolean): void => {
  setSetting(db, enabledKey, enabled ? "true" : "false");
};

export type DigestSender = (message: DigestMessage) => Promise<Result<string, string>>;

const describe = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export const ntfySender =
  (url: string, token: string | null, fetchFn: typeof fetch): DigestSender =>
  async (message) => {
    try {
      const response = await fetchFn(url, {
        method: "POST",
        headers: {
          title: message.title,
          tags: "inbox_tray",
          ...(message.url === null ? {} : { click: message.url }),
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        },
        body: message.body,
        signal: AbortSignal.timeout(10000),
      });
      return response.ok ? ok("ntfy") : err(`ntfy responded with HTTP ${response.status}`);
    } catch (cause) {
      return err(`ntfy: ${describe(cause)}`);
    }
  };

export const smtpSender =
  (smtpUrl: string, from: string, to: string): DigestSender =>
  async (message) => {
    try {
      await nodemailer
        .createTransport(smtpUrl)
        .sendMail({ from, to, subject: message.title, text: message.body });
      return ok("smtp");
    } catch (cause) {
      return err(`smtp: ${describe(cause)}`);
    }
  };

export const digestSenders = (config: Config, fetchFn: typeof fetch): readonly DigestSender[] => [
  ...(config.digest.ntfyUrl === null
    ? []
    : [ntfySender(config.digest.ntfyUrl, config.digest.ntfyToken, fetchFn)]),
  ...(config.digest.smtpUrl === null || config.digest.emailTo === null
    ? []
    : [
        smtpSender(
          config.digest.smtpUrl,
          config.digest.emailFrom ?? config.digest.emailTo,
          config.digest.emailTo,
        ),
      ]),
];

export type DigestDeps = {
  readonly db: Db;
  readonly config: Config;
  readonly now: () => Date;
  readonly senders: readonly DigestSender[];
};

export const runDigest = async (deps: DigestDeps): Promise<"waited" | "skipped" | "sent"> => {
  const now = deps.now();
  const blocking = listOpenBlocking(deps.db);
  const plan = planDigest({
    enabled: isDigestEnabled(deps.db) && deps.senders.length > 0,
    now,
    hour: deps.config.digest.hour,
    timeZone: deps.config.digest.timeZone,
    lastRunDate: getSetting(deps.db, lastRunKey),
    blockingCount: blocking.length,
  });
  if (plan.action === "wait") {
    return "waited";
  }
  setSetting(deps.db, lastRunKey, plan.localDate);
  if (plan.action === "skip") {
    return "skipped";
  }
  const message = buildDigestMessage(blocking, now, deps.config.publicUrl);
  const outcomes = await Promise.all(deps.senders.map((sender) => sender(message)));
  for (const outcome of outcomes) {
    if (outcome.ok) {
      log.info("Digest sent", { channel: outcome.value, blocking: blocking.length });
    } else {
      log.error("Digest delivery failed", { error: outcome.error });
    }
  }
  return "sent";
};

export const startDigestScheduler = (
  deps: DigestDeps,
  intervalMs = 60000,
): { readonly stop: () => void } => {
  const timer = setInterval(() => {
    runDigest(deps).catch((cause) =>
      log.error("Digest scheduler error", { error: describe(cause) }),
    );
  }, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
};
