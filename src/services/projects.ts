import type { Db } from "../db/client.js";
import {
  findActiveApiKeyByHash,
  findProject,
  findProjectBySlug,
  insertApiKey,
  insertProject,
  revokeApiKey,
  touchApiKey,
  updateProject,
} from "../db/repo.js";
import {
  type ApiKey,
  displayPrefix,
  formatApiKey,
  hashApiKey,
  newApiKeySchema,
} from "../domain/apiKey.js";
import { newProjectSchema, type Project, webhookConfigSchema } from "../domain/project.js";
import { newId, newSecret } from "../ids.js";
import { err, ok, type Result } from "../result.js";
import { conflict, notFound, type ServiceError, validationError } from "./errors.js";

export const createProject = (db: Db, raw: unknown, now: Date): Result<Project, ServiceError> => {
  const parsed = newProjectSchema.safeParse(raw);
  if (!parsed.success) {
    return err(validationError(parsed.error));
  }
  if (findProjectBySlug(db, parsed.data.slug) !== null) {
    return err(conflict(`A project with slug "${parsed.data.slug}" already exists`));
  }
  const timestamp = now.toISOString();
  const project: Project = {
    id: newId("prj"),
    name: parsed.data.name,
    slug: parsed.data.slug,
    webhookUrl: null,
    webhookSecret: newSecret(),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  insertProject(db, project);
  return ok(project);
};

export const setWebhookUrl = (
  db: Db,
  projectId: string,
  raw: unknown,
  now: Date,
): Result<Project, ServiceError> => {
  const parsed = webhookConfigSchema.safeParse(raw);
  if (!parsed.success) {
    return err(validationError(parsed.error));
  }
  const project = findProject(db, projectId);
  if (project === null) {
    return err(notFound("Project"));
  }
  const updatedAt = now.toISOString();
  updateProject(db, projectId, { webhookUrl: parsed.data.webhookUrl, updatedAt });
  return ok({ ...project, webhookUrl: parsed.data.webhookUrl, updatedAt });
};

export const rotateWebhookSecret = (
  db: Db,
  projectId: string,
  now: Date,
): Result<Project, ServiceError> => {
  const project = findProject(db, projectId);
  if (project === null) {
    return err(notFound("Project"));
  }
  const webhookSecret = newSecret();
  const updatedAt = now.toISOString();
  updateProject(db, projectId, { webhookSecret, updatedAt });
  return ok({ ...project, webhookSecret, updatedAt });
};

export type CreatedApiKey = { readonly apiKey: ApiKey; readonly plaintext: string };

export const createApiKey = (
  db: Db,
  projectId: string,
  raw: unknown,
  now: Date,
): Result<CreatedApiKey, ServiceError> => {
  const parsed = newApiKeySchema.safeParse(raw);
  if (!parsed.success) {
    return err(validationError(parsed.error));
  }
  if (findProject(db, projectId) === null) {
    return err(notFound("Project"));
  }
  const plaintext = formatApiKey(newSecret());
  const apiKey: ApiKey = {
    id: newId("key"),
    projectId,
    label: parsed.data.label,
    keyPrefix: displayPrefix(plaintext),
    createdAt: now.toISOString(),
    lastUsedAt: null,
    revokedAt: null,
  };
  insertApiKey(db, apiKey, hashApiKey(plaintext));
  return ok({ apiKey, plaintext });
};

export const revokeKey = (db: Db, keyId: string, now: Date): void => {
  revokeApiKey(db, keyId, now.toISOString());
};

export type ApiPrincipal = { readonly apiKey: ApiKey; readonly project: Project };

export const authenticateApiKey = (db: Db, plaintext: string, now: Date): ApiPrincipal | null => {
  const apiKey = findActiveApiKeyByHash(db, hashApiKey(plaintext));
  if (apiKey === null) {
    return null;
  }
  const project = findProject(db, apiKey.projectId);
  if (project === null) {
    return null;
  }
  touchApiKey(db, apiKey.id, now.toISOString());
  return { apiKey, project };
};
