import type { Config } from "../config.js";
import type { Decision } from "../domain/decision.js";
import type { ServiceError } from "../services/errors.js";

export type PresentedDecision = Decision & { readonly url: string };

export const baseUrlFor = (config: Config, requestUrl: string): string =>
  config.publicUrl ?? new URL(requestUrl).origin;

export const presentDecision = (decision: Decision, baseUrl: string): PresentedDecision => ({
  ...decision,
  url: `${baseUrl}/decisions/${decision.id}`,
});

export const presentError = (error: ServiceError) => ({
  error: {
    code: error.kind,
    message: error.message,
    ...(error.kind === "validation" ? { issues: error.issues } : {}),
  },
});

export const nextSince = (
  decisions: readonly Decision[],
  since: string | undefined,
): string | null => decisions.at(-1)?.resolution?.resolvedAt ?? since ?? null;
