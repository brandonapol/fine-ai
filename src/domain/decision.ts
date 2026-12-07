import { z } from "zod";
import { err, ok, type Result } from "../result.js";

export const urgencies = ["someday", "soon", "blocking"] as const;
export const statuses = ["open", "ratified", "overridden", "dismissed", "superseded"] as const;
export const resolvedStatuses = ["ratified", "overridden", "dismissed"] as const;

export type Urgency = (typeof urgencies)[number];
export type Status = (typeof statuses)[number];
export type ResolvedStatus = (typeof resolvedStatuses)[number];

export const httpUrlSchema = z.url({ protocol: /^https?$/ }).max(2000);

export const optionSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_.-]+$/, "Option keys may only contain letters, digits, _ . and -")
    .describe('Short stable identifier for this option, for example "sqlite"'),
  label: z.string().trim().min(1).max(200).describe("Human readable name of the option"),
  tradeoffs: z
    .string()
    .max(4000)
    .default("")
    .describe("What this option costs and what it buys, in a sentence or two of markdown"),
});

export const newDecisionSchema = z.object({
  agentName: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe("Name of the agent filing this. Defaults to the label of the API key"),
  title: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("The question being decided, phrased so it can be answered at a glance"),
  context: z
    .string()
    .max(50000)
    .default("")
    .describe("Markdown background a human needs to judge the options without opening the code"),
  options: z.array(optionSchema).min(1).max(12).describe("The options that were considered"),
  recommendation: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Key of the option you recommend. Defaults to provisionalChoice"),
  provisionalChoice: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe("Key of the option you are proceeding with right now"),
  urgency: z
    .enum(urgencies)
    .default("someday")
    .describe(
      "someday: cheap to change later. soon: gets more expensive to change as work continues. blocking: work cannot sensibly continue past this point",
    ),
  tags: z
    .array(z.string().trim().toLowerCase().min(1).max(40))
    .max(20)
    .default([])
    .describe('Free-form labels such as "database" or "api-design"'),
  links: z
    .array(httpUrlSchema)
    .max(20)
    .default([])
    .describe("URLs to the relevant PRs, commits, or files"),
  supersedes: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Id of an open decision that this one replaces"),
});

export const resolveActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ratify"), note: z.string().max(4000).default("") }),
  z.object({
    kind: z.literal("choose"),
    choice: z.string().trim().min(1).max(64),
    note: z.string().max(4000).default(""),
  }),
  z.object({ kind: z.literal("dismiss"), note: z.string().max(4000).default("") }),
]);

export type DecisionOption = z.infer<typeof optionSchema>;
export type NewDecisionInput = z.infer<typeof newDecisionSchema>;
export type ResolveAction = z.infer<typeof resolveActionSchema>;

export type Resolution = {
  readonly choice: string | null;
  readonly note: string;
  readonly resolvedAt: string;
};

export type Decision = {
  readonly id: string;
  readonly projectId: string;
  readonly agentName: string;
  readonly title: string;
  readonly context: string;
  readonly options: readonly DecisionOption[];
  readonly recommendation: string;
  readonly provisionalChoice: string;
  readonly urgency: Urgency;
  readonly tags: readonly string[];
  readonly links: readonly string[];
  readonly status: Status;
  readonly resolution: Resolution | null;
  readonly supersedes: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type DecisionError =
  | { readonly kind: "duplicate_option_key"; readonly key: string }
  | {
      readonly kind: "unknown_option";
      readonly field: "recommendation" | "provisionalChoice" | "choice";
      readonly key: string;
    }
  | { readonly kind: "not_open"; readonly status: Status };

export const describeDecisionError = (error: DecisionError): string => {
  switch (error.kind) {
    case "duplicate_option_key":
      return `Option key "${error.key}" is used more than once`;
    case "unknown_option":
      return `${error.field} "${error.key}" does not match any option key`;
    case "not_open":
      return `Decision is already ${error.status} and can no longer change`;
  }
};

const firstDuplicate = (keys: readonly string[]): string | undefined =>
  keys.find((key, index) => keys.indexOf(key) !== index);

export const createDecision = (
  input: NewDecisionInput,
  meta: {
    readonly id: string;
    readonly projectId: string;
    readonly agentName: string;
    readonly now: Date;
  },
): Result<Decision, DecisionError> => {
  const keys = input.options.map((option) => option.key);
  const duplicate = firstDuplicate(keys);
  if (duplicate !== undefined) {
    return err({ kind: "duplicate_option_key", key: duplicate });
  }
  if (!keys.includes(input.provisionalChoice)) {
    return err({
      kind: "unknown_option",
      field: "provisionalChoice",
      key: input.provisionalChoice,
    });
  }
  const recommendation = input.recommendation ?? input.provisionalChoice;
  if (!keys.includes(recommendation)) {
    return err({ kind: "unknown_option", field: "recommendation", key: recommendation });
  }
  const timestamp = meta.now.toISOString();
  return ok({
    id: meta.id,
    projectId: meta.projectId,
    agentName: input.agentName ?? meta.agentName,
    title: input.title,
    context: input.context,
    options: input.options,
    recommendation,
    provisionalChoice: input.provisionalChoice,
    urgency: input.urgency,
    tags: [...new Set(input.tags)],
    links: input.links,
    status: "open",
    resolution: null,
    supersedes: input.supersedes ?? null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
};

export const resolveDecision = (
  decision: Decision,
  action: ResolveAction,
  now: Date,
): Result<Decision, DecisionError> => {
  if (decision.status !== "open") {
    return err({ kind: "not_open", status: decision.status });
  }
  const resolvedAt = now.toISOString();
  if (action.kind === "dismiss") {
    return ok({
      ...decision,
      status: "dismissed",
      resolution: { choice: null, note: action.note, resolvedAt },
      updatedAt: resolvedAt,
    });
  }
  const choice = action.kind === "ratify" ? decision.provisionalChoice : action.choice;
  if (!decision.options.some((option) => option.key === choice)) {
    return err({ kind: "unknown_option", field: "choice", key: choice });
  }
  return ok({
    ...decision,
    status: choice === decision.provisionalChoice ? "ratified" : "overridden",
    resolution: { choice, note: action.note, resolvedAt },
    updatedAt: resolvedAt,
  });
};

export const supersedeDecision = (
  decision: Decision,
  now: Date,
): Result<Decision, DecisionError> =>
  decision.status === "open"
    ? ok({ ...decision, status: "superseded", updatedAt: now.toISOString() })
    : err({ kind: "not_open", status: decision.status });

export const isResolved = (status: Status): status is ResolvedStatus =>
  (resolvedStatuses as readonly string[]).includes(status);

const urgencyRank: Record<Urgency, number> = { blocking: 0, soon: 1, someday: 2 };

export const compareInbox = (a: Decision, b: Decision): number =>
  urgencyRank[a.urgency] - urgencyRank[b.urgency] ||
  a.createdAt.localeCompare(b.createdAt) ||
  a.id.localeCompare(b.id);

export const sortInbox = (decisions: readonly Decision[]): readonly Decision[] =>
  [...decisions].sort(compareInbox);

export type InboxFilter = {
  readonly projectId?: string;
  readonly tag?: string;
};

export const filterInbox = (
  decisions: readonly Decision[],
  filter: InboxFilter,
): readonly Decision[] =>
  decisions.filter(
    (decision) =>
      (filter.projectId === undefined || decision.projectId === filter.projectId) &&
      (filter.tag === undefined || decision.tags.includes(filter.tag)),
  );

export const collectTags = (decisions: readonly Decision[]): readonly string[] =>
  [...new Set(decisions.flatMap((decision) => decision.tags))].sort();

export const findOption = (decision: Decision, key: string | null): DecisionOption | undefined =>
  decision.options.find((option) => option.key === key);

export const neighbours = (
  sorted: readonly Decision[],
  id: string,
): { readonly previous: Decision | null; readonly next: Decision | null } => {
  const index = sorted.findIndex((decision) => decision.id === id);
  if (index === -1) {
    return { previous: null, next: sorted[0] ?? null };
  }
  return { previous: sorted[index - 1] ?? null, next: sorted[index + 1] ?? null };
};

export const ageLabel = (createdAt: string, now: Date): string => {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(createdAt)) / 60000));
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  return days < 60 ? `${days}d` : `${Math.floor(days / 30)}mo`;
};
