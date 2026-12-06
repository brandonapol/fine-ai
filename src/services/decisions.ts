import type { Db } from "../db/client.js";
import {
  findDecision,
  findProject,
  insertDecision,
  insertDelivery,
  saveDecision,
} from "../db/repo.js";
import {
  createDecision,
  type Decision,
  type DecisionError,
  describeDecisionError,
  newDecisionSchema,
  resolveActionSchema,
  resolveDecision,
  supersedeDecision,
} from "../domain/decision.js";
import { buildWebhookPayload } from "../domain/webhook.js";
import { newId } from "../ids.js";
import { err, ok, type Result } from "../result.js";
import { conflict, invalid, notFound, type ServiceError, validationError } from "./errors.js";

const fromDecisionError = (error: DecisionError): ServiceError =>
  error.kind === "not_open"
    ? conflict(describeDecisionError(error))
    : invalid(
        error.kind === "unknown_option" ? error.field : "options",
        describeDecisionError(error),
      );

export type FileDecisionResult = {
  readonly decision: Decision;
  readonly superseded: Decision | null;
};

export const fileDecision = (
  db: Db,
  scope: { readonly projectId: string; readonly agentName: string },
  raw: unknown,
  now: Date,
): Result<FileDecisionResult, ServiceError> => {
  const parsed = newDecisionSchema.safeParse(raw);
  if (!parsed.success) {
    return err(validationError(parsed.error));
  }
  const created = createDecision(parsed.data, {
    id: newId("dec"),
    projectId: scope.projectId,
    agentName: scope.agentName,
    now,
  });
  if (!created.ok) {
    return err(fromDecisionError(created.error));
  }
  const decision = created.value;
  if (decision.supersedes === null) {
    insertDecision(db, decision);
    return ok({ decision, superseded: null });
  }
  const previous = findDecision(db, decision.supersedes);
  if (previous === null || previous.projectId !== scope.projectId) {
    return err(notFound(`Decision ${decision.supersedes}`));
  }
  const superseded = supersedeDecision(previous, now);
  if (!superseded.ok) {
    return err(fromDecisionError(superseded.error));
  }
  db.transaction((tx) => {
    saveDecision(tx, superseded.value);
    insertDecision(tx, decision);
  });
  return ok({ decision, superseded: superseded.value });
};

export const getProjectDecision = (
  db: Db,
  projectId: string,
  id: string,
): Result<Decision, ServiceError> => {
  const decision = findDecision(db, id);
  return decision === null || decision.projectId !== projectId
    ? err(notFound(`Decision ${id}`))
    : ok(decision);
};

export const resolve = (
  db: Db,
  id: string,
  rawAction: unknown,
  now: Date,
): Result<Decision, ServiceError> => {
  const action = resolveActionSchema.safeParse(rawAction);
  if (!action.success) {
    return err(validationError(action.error));
  }
  const decision = findDecision(db, id);
  if (decision === null) {
    return err(notFound(`Decision ${id}`));
  }
  const resolved = resolveDecision(decision, action.data, now);
  if (!resolved.ok) {
    return err(fromDecisionError(resolved.error));
  }
  const project = findProject(db, decision.projectId);
  const timestamp = now.toISOString();
  db.transaction((tx) => {
    saveDecision(tx, resolved.value);
    if (project !== null && project.webhookUrl !== null) {
      insertDelivery(tx, {
        id: newId("whd"),
        decisionId: resolved.value.id,
        projectId: project.id,
        url: project.webhookUrl,
        payload: JSON.stringify(buildWebhookPayload(resolved.value, project)),
        status: "pending",
        attempts: 0,
        nextAttemptAt: timestamp,
        lastError: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }
  });
  return ok(resolved.value);
};
