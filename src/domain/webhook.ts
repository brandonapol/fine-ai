import { createHmac, timingSafeEqual } from "node:crypto";
import { err, ok, type Result } from "../result.js";
import type { Decision } from "./decision.js";
import type { Project } from "./project.js";

export const webhookEvent = "decision.resolved";
export const signatureHeader = "x-fine-signature";
export const timestampHeader = "x-fine-timestamp";
export const eventHeader = "x-fine-event";
export const deliveryHeader = "x-fine-delivery";

export const retryDelaysMs = [5_000, 30_000, 120_000, 600_000] as const;
export const maxAttempts = retryDelaysMs.length + 1;

export type WebhookPayload = {
  readonly event: typeof webhookEvent;
  readonly project: { readonly id: string; readonly slug: string; readonly name: string };
  readonly decision: Decision;
};

export const buildWebhookPayload = (decision: Decision, project: Project): WebhookPayload => ({
  event: webhookEvent,
  project: { id: project.id, slug: project.slug, name: project.name },
  decision,
});

export const signPayload = (secret: string, timestamp: string, body: string): string =>
  `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

export type SignatureError = "bad_timestamp" | "stale" | "mismatch";

export const verifySignature = (input: {
  readonly secret: string;
  readonly timestamp: string;
  readonly body: string;
  readonly signature: string;
  readonly now: Date;
  readonly toleranceSeconds?: number;
}): Result<true, SignatureError> => {
  const seconds = Number(input.timestamp);
  if (!Number.isInteger(seconds)) {
    return err("bad_timestamp");
  }
  const tolerance = input.toleranceSeconds ?? 300;
  if (Math.abs(input.now.getTime() / 1000 - seconds) > tolerance) {
    return err("stale");
  }
  const expected = Buffer.from(signPayload(input.secret, input.timestamp, input.body));
  const actual = Buffer.from(input.signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual)
    ? ok(true)
    : err("mismatch");
};

export const nextAttemptAt = (attemptsMade: number, now: Date): Date | null => {
  const delay = retryDelaysMs[attemptsMade - 1];
  return delay === undefined ? null : new Date(now.getTime() + delay);
};
