import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { listResolutions } from "../db/repo.js";
import { newDecisionSchema } from "../domain/decision.js";
import { fileDecision, getProjectDecision } from "../services/decisions.js";
import type { ServiceError } from "../services/errors.js";
import type { ApiPrincipal } from "../services/projects.js";
import { type ApiEnv, requireApiKey } from "./apiAuth.js";
import { nextSince, presentDecision, presentError } from "./present.js";

export const serverInstructions = [
  "fine-ai is an asynchronous decision inbox. Use it whenever you reach a judgment call your human owner would plausibly care about.",
  "Never stop and wait for an answer. File the decision with file_decision, keep working on your provisionalChoice, and record the returned decision id in your notes, the PR description, or the commit message.",
  "Call check_resolutions at natural checkpoints such as the start of a session or before opening a PR. If a decision came back overridden, follow up by changing course to the chosen option.",
].join(" ");

export const toolDescriptions = {
  file_decision: [
    "File a non-blocking decision for your human owner to settle later.",
    "This returns immediately and never blocks: do not wait for an answer.",
    "Pick the option you would go with, set it as provisionalChoice, and keep going with it straight away.",
    'Record the returned decision id in your own notes, the PR description, or the commit message (for example "Decision: dec_abc123") so the choice can be traced and revisited.',
    'Use urgency "blocking" only when continuing would be wasteful or risky without an answer; even then, carry on with other work rather than waiting.',
  ].join(" "),
  check_resolutions: [
    "List decisions in your project that the human has resolved (ratified, overridden, or dismissed) since the given ISO-8601 timestamp.",
    "Call this at natural checkpoints rather than in a tight loop.",
    'Status "overridden" means the human picked resolution.choice instead of your provisional choice: follow up and change course.',
    '"ratified" means your provisional choice stands. "dismissed" means the human does not care either way, so keep your provisional choice.',
    "Pass the returned nextSince as since on your next call.",
  ].join(" "),
  get_decision: [
    "Fetch one decision by id, including its current status and resolution if it has one.",
    "Use this to check on a decision id you recorded earlier in your notes or a commit message.",
  ].join(" "),
  supersede_decision: [
    "Replace an open decision with a new one, for example when the options changed or you learned something that reframes the question.",
    "The old decision is marked superseded and leaves the human's inbox; the new one takes its place.",
    "Like file_decision this returns immediately: keep going with the new provisionalChoice and record the new decision id in your notes or commit messages.",
    "Only open decisions can be superseded.",
  ].join(" "),
} as const;

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

const success = (value: unknown): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
});

const failure = (error: ServiceError): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(presentError(error), null, 2) }],
  isError: true,
});

const filedMessage =
  "Filed. Do not wait for an answer: continue with your provisionalChoice and record this decision id in your notes or commit message.";

const buildServer = (ctx: AppContext, principal: ApiPrincipal, baseUrl: string): McpServer => {
  const server = new McpServer(
    { name: "fine-ai", version: "0.1.0" },
    { instructions: serverInstructions },
  );
  const scope = { projectId: principal.project.id, agentName: principal.apiKey.label };

  server.registerTool(
    "file_decision",
    {
      title: "File a decision",
      description: toolDescriptions.file_decision,
      inputSchema: newDecisionSchema.shape,
    },
    (input) => {
      const filed = fileDecision(ctx.db, scope, input, ctx.now());
      return filed.ok
        ? success({
            decisionId: filed.value.decision.id,
            message: filedMessage,
            decision: presentDecision(filed.value.decision, baseUrl),
          })
        : failure(filed.error);
    },
  );

  server.registerTool(
    "check_resolutions",
    {
      title: "Check resolutions",
      description: toolDescriptions.check_resolutions,
      inputSchema: {
        since: z.iso
          .datetime({ offset: true })
          .optional()
          .describe("ISO-8601 timestamp. Only decisions resolved after this are returned"),
      },
    },
    ({ since }) => {
      const normalised = since === undefined ? undefined : new Date(since).toISOString();
      const found = listResolutions(ctx.db, {
        projectId: scope.projectId,
        since: normalised,
        limit: 200,
      });
      return success({
        resolutions: found.map((decision) => presentDecision(decision, baseUrl)),
        nextSince: nextSince(found, normalised),
      });
    },
  );

  server.registerTool(
    "get_decision",
    {
      title: "Get a decision",
      description: toolDescriptions.get_decision,
      inputSchema: { id: z.string().min(1).describe("Decision id, for example dec_abc123") },
    },
    ({ id }) => {
      const found = getProjectDecision(ctx.db, scope.projectId, id);
      return found.ok
        ? success({ decision: presentDecision(found.value, baseUrl) })
        : failure(found.error);
    },
  );

  server.registerTool(
    "supersede_decision",
    {
      title: "Supersede a decision",
      description: toolDescriptions.supersede_decision,
      inputSchema: {
        id: z.string().min(1).describe("Id of the open decision being replaced"),
        newDecision: newDecisionSchema
          .omit({ supersedes: true })
          .describe("The replacement decision, same shape as file_decision"),
      },
    },
    ({ id, newDecision }) => {
      const filed = fileDecision(ctx.db, scope, { ...newDecision, supersedes: id }, ctx.now());
      return filed.ok
        ? success({
            decisionId: filed.value.decision.id,
            supersededId: id,
            message: filedMessage,
            decision: presentDecision(filed.value.decision, baseUrl),
          })
        : failure(filed.error);
    },
  );

  return server;
};

export const createMcp = (ctx: AppContext) => {
  const mcp = new Hono<ApiEnv>();

  mcp.use("*", requireApiKey(ctx));

  mcp.all("/", async (c) => {
    const baseUrl = ctx.config.publicUrl ?? new URL(c.req.url).origin;
    const server = buildServer(ctx, c.get("principal"), baseUrl);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });

  return mcp;
};
