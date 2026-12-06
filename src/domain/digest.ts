import type { Decision } from "./decision.js";
import { ageLabel, sortInbox } from "./decision.js";

export type DigestPlan =
  | { readonly action: "wait" }
  | { readonly action: "skip"; readonly localDate: string }
  | { readonly action: "send"; readonly localDate: string };

export type DigestMessage = {
  readonly title: string;
  readonly body: string;
  readonly url: string | null;
};

export const localClock = (
  now: Date,
  timeZone: string,
): { readonly date: string; readonly hour: number } => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string): string => parts.find((entry) => entry.type === type)?.value ?? "";
  return { date: `${part("year")}-${part("month")}-${part("day")}`, hour: Number(part("hour")) };
};

export const planDigest = (input: {
  readonly enabled: boolean;
  readonly now: Date;
  readonly hour: number;
  readonly timeZone: string;
  readonly lastRunDate: string | null;
  readonly blockingCount: number;
}): DigestPlan => {
  if (!input.enabled) {
    return { action: "wait" };
  }
  const clock = localClock(input.now, input.timeZone);
  if (clock.hour < input.hour || input.lastRunDate === clock.date) {
    return { action: "wait" };
  }
  return input.blockingCount > 0
    ? { action: "send", localDate: clock.date }
    : { action: "skip", localDate: clock.date };
};

export const buildDigestMessage = (
  blocking: readonly Decision[],
  now: Date,
  publicUrl: string | null,
): DigestMessage => {
  const count = blocking.length;
  const lines = sortInbox(blocking).map(
    (decision) =>
      `- ${decision.title} (${decision.agentName}, waiting ${ageLabel(decision.createdAt, now)})`,
  );
  return {
    title: `fine-ai: ${count} blocking decision${count === 1 ? "" : "s"} waiting`,
    body: [...lines, ...(publicUrl === null ? [] : ["", publicUrl])].join("\n"),
    url: publicUrl,
  };
};
