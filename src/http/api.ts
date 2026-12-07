import { Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { listDecisions, listResolutions } from "../db/repo.js";
import { statuses } from "../domain/decision.js";
import { fileDecision, getProjectDecision } from "../services/decisions.js";
import { httpStatus, type ServiceError, validationError } from "../services/errors.js";
import { type ApiEnv, requireApiKey } from "./apiAuth.js";
import { baseUrlFor, nextSince, presentDecision, presentError } from "./present.js";

const blankToUndefined = (value: unknown): unknown => (value === "" ? undefined : value);

export const sinceSchema = z.preprocess(
  blankToUndefined,
  z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value).toISOString())
    .optional(),
);

const limitSchema = z.preprocess(
  blankToUndefined,
  z.coerce.number().int().min(1).max(200).default(50),
);

const listQuerySchema = z.object({
  status: z.preprocess(blankToUndefined, z.enum(statuses).optional()),
  since: sinceSchema,
  project: z.preprocess(blankToUndefined, z.string().optional()),
  limit: limitSchema,
});

const resolutionsQuerySchema = z.object({ since: sinceSchema, limit: limitSchema });

const forbiddenProject: ServiceError = {
  kind: "forbidden",
  message: "This API key is scoped to a different project",
};

export const createApi = (ctx: AppContext) => {
  const api = new Hono<ApiEnv>();

  api.use("*", requireApiKey(ctx));

  api.post("/decisions", async (c) => {
    const { apiKey, project } = c.get("principal");
    const body = await c.req.json().catch(() => undefined);
    if (body === undefined) {
      return c.json(
        { error: { code: "validation", message: "Request body must be valid JSON" } },
        400,
      );
    }
    const filed = fileDecision(
      ctx.db,
      { projectId: project.id, agentName: apiKey.label },
      body,
      ctx.now(),
    );
    if (!filed.ok) {
      return c.json(presentError(filed.error), httpStatus(filed.error));
    }
    const baseUrl = baseUrlFor(ctx.config, c.req.url);
    return c.json(
      {
        decision: presentDecision(filed.value.decision, baseUrl),
        superseded:
          filed.value.superseded === null ? null : presentDecision(filed.value.superseded, baseUrl),
      },
      201,
    );
  });

  api.get("/decisions", (c) => {
    const { project } = c.get("principal");
    const query = listQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      const error = validationError(query.error);
      return c.json(presentError(error), httpStatus(error));
    }
    const requested = query.data.project;
    if (requested !== undefined && requested !== project.slug && requested !== project.id) {
      return c.json(presentError(forbiddenProject), httpStatus(forbiddenProject));
    }
    const baseUrl = baseUrlFor(ctx.config, c.req.url);
    const found = listDecisions(ctx.db, {
      projectId: project.id,
      status: query.data.status,
      since: query.data.since,
      limit: query.data.limit,
    });
    return c.json({ decisions: found.map((decision) => presentDecision(decision, baseUrl)) });
  });

  api.get("/decisions/:id", (c) => {
    const { project } = c.get("principal");
    const found = getProjectDecision(ctx.db, project.id, c.req.param("id"));
    if (!found.ok) {
      return c.json(presentError(found.error), httpStatus(found.error));
    }
    return c.json({
      decision: presentDecision(found.value, baseUrlFor(ctx.config, c.req.url)),
    });
  });

  api.get("/resolutions", (c) => {
    const { project } = c.get("principal");
    const query = resolutionsQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      const error = validationError(query.error);
      return c.json(presentError(error), httpStatus(error));
    }
    const baseUrl = baseUrlFor(ctx.config, c.req.url);
    const found = listResolutions(ctx.db, {
      projectId: project.id,
      since: query.data.since,
      limit: query.data.limit,
    });
    return c.json({
      resolutions: found.map((decision) => presentDecision(decision, baseUrl)),
      nextSince: nextSince(found, query.data.since),
    });
  });

  api.all("*", (c) => c.json({ error: { code: "not_found", message: "No such API route" } }, 404));

  return api;
};
