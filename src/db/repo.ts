import { and, asc, desc, eq, gt, inArray, isNull, lt, lte } from "drizzle-orm";
import type { ApiKey } from "../domain/apiKey.js";
import {
  type Decision,
  resolvedStatuses,
  type Status,
} from "../domain/decision.js";
import type { Project } from "../domain/project.js";
import type { Db } from "./client.js";
import { apiKeys, decisions, projects, sessions, settings, webhookDeliveries } from "./schema.js";

type DecisionRow = typeof decisions.$inferSelect;
type ApiKeyRow = typeof apiKeys.$inferSelect;
export type DeliveryRow = typeof webhookDeliveries.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;

type Reader = Pick<Db, "select">;
type Writer = Pick<Db, "select" | "insert" | "update" | "delete">;

const toDecision = (row: DecisionRow): Decision => ({
  id: row.id,
  projectId: row.projectId,
  agentName: row.agentName,
  title: row.title,
  context: row.context,
  options: row.options,
  recommendation: row.recommendation,
  provisionalChoice: row.provisionalChoice,
  urgency: row.urgency,
  tags: row.tags,
  links: row.links,
  status: row.status,
  resolution:
    row.resolvedAt === null
      ? null
      : {
          choice: row.resolutionChoice,
          note: row.resolutionNote ?? "",
          resolvedAt: row.resolvedAt,
        },
  supersedes: row.supersedes,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const fromDecision = (decision: Decision): typeof decisions.$inferInsert => ({
  id: decision.id,
  projectId: decision.projectId,
  agentName: decision.agentName,
  title: decision.title,
  context: decision.context,
  options: decision.options,
  recommendation: decision.recommendation,
  provisionalChoice: decision.provisionalChoice,
  urgency: decision.urgency,
  tags: decision.tags,
  links: decision.links,
  status: decision.status,
  resolutionChoice: decision.resolution?.choice ?? null,
  resolutionNote: decision.resolution?.note ?? null,
  resolvedAt: decision.resolution?.resolvedAt ?? null,
  supersedes: decision.supersedes,
  createdAt: decision.createdAt,
  updatedAt: decision.updatedAt,
});

const toApiKey = (row: ApiKeyRow): ApiKey => ({
  id: row.id,
  projectId: row.projectId,
  label: row.label,
  keyPrefix: row.keyPrefix,
  createdAt: row.createdAt,
  lastUsedAt: row.lastUsedAt,
  revokedAt: row.revokedAt,
});

export const insertDecision = (db: Writer, decision: Decision): void => {
  db.insert(decisions).values(fromDecision(decision)).run();
};

export const saveDecision = (db: Writer, decision: Decision): void => {
  db.update(decisions).set(fromDecision(decision)).where(eq(decisions.id, decision.id)).run();
};

export const findDecision = (db: Reader, id: string): Decision | null => {
  const row = db.select().from(decisions).where(eq(decisions.id, id)).get();
  return row === undefined ? null : toDecision(row);
};

export const findSupersededBy = (db: Reader, id: string): Decision | null => {
  const row = db.select().from(decisions).where(eq(decisions.supersedes, id)).get();
  return row === undefined ? null : toDecision(row);
};

export type DecisionQuery = {
  readonly projectId?: string;
  readonly status?: Status;
  readonly since?: string;
  readonly limit: number;
};

export const listDecisions = (db: Reader, query: DecisionQuery): readonly Decision[] =>
  db
    .select()
    .from(decisions)
    .where(
      and(
        query.projectId === undefined ? undefined : eq(decisions.projectId, query.projectId),
        query.status === undefined ? undefined : eq(decisions.status, query.status),
        query.since === undefined ? undefined : gt(decisions.updatedAt, query.since),
      ),
    )
    .orderBy(asc(decisions.updatedAt), asc(decisions.id))
    .limit(query.limit)
    .all()
    .map(toDecision);

export const listResolutions = (
  db: Reader,
  query: { readonly projectId: string; readonly since?: string; readonly limit: number },
): readonly Decision[] =>
  db
    .select()
    .from(decisions)
    .where(
      and(
        eq(decisions.projectId, query.projectId),
        inArray(decisions.status, [...resolvedStatuses]),
        query.since === undefined ? undefined : gt(decisions.resolvedAt, query.since),
      ),
    )
    .orderBy(asc(decisions.resolvedAt), asc(decisions.id))
    .limit(query.limit)
    .all()
    .map(toDecision);

export const listOpenDecisions = (db: Reader): readonly Decision[] =>
  db.select().from(decisions).where(eq(decisions.status, "open")).all().map(toDecision);

export const listRecentlyClosed = (db: Reader, limit: number): readonly Decision[] =>
  db
    .select()
    .from(decisions)
    .where(inArray(decisions.status, [...resolvedStatuses, "superseded"]))
    .orderBy(desc(decisions.updatedAt))
    .limit(limit)
    .all()
    .map(toDecision);

export const listOpenBlocking = (db: Reader): readonly Decision[] =>
  db
    .select()
    .from(decisions)
    .where(and(eq(decisions.status, "open"), eq(decisions.urgency, "blocking")))
    .all()
    .map(toDecision);

export const insertProject = (db: Writer, project: Project): void => {
  db.insert(projects).values(project).run();
};

export const listProjects = (db: Reader): readonly Project[] =>
  db.select().from(projects).orderBy(asc(projects.name)).all();

export const findProject = (db: Reader, id: string): Project | null =>
  db.select().from(projects).where(eq(projects.id, id)).get() ?? null;

export const findProjectBySlug = (db: Reader, slug: string): Project | null =>
  db.select().from(projects).where(eq(projects.slug, slug)).get() ?? null;

export const updateProject = (
  db: Writer,
  id: string,
  patch: Partial<Pick<Project, "webhookUrl" | "webhookSecret">> & { readonly updatedAt: string },
): void => {
  db.update(projects).set(patch).where(eq(projects.id, id)).run();
};

export const insertApiKey = (db: Writer, key: ApiKey, keyHash: string): void => {
  db.insert(apiKeys)
    .values({ ...key, keyHash })
    .run();
};

export const findActiveApiKeyByHash = (db: Reader, keyHash: string): ApiKey | null => {
  const row = db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
    .get();
  return row === undefined ? null : toApiKey(row);
};

export const listApiKeys = (db: Reader): readonly ApiKey[] =>
  db.select().from(apiKeys).orderBy(asc(apiKeys.createdAt)).all().map(toApiKey);

export const revokeApiKey = (db: Writer, id: string, revokedAt: string): void => {
  db.update(apiKeys)
    .set({ revokedAt })
    .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)))
    .run();
};

export const touchApiKey = (db: Writer, id: string, lastUsedAt: string): void => {
  db.update(apiKeys).set({ lastUsedAt }).where(eq(apiKeys.id, id)).run();
};

export const insertDelivery = (db: Writer, delivery: DeliveryRow): void => {
  db.insert(webhookDeliveries).values(delivery).run();
};

export const listDueDeliveries = (db: Reader, now: string, limit: number): readonly DeliveryRow[] =>
  db
    .select()
    .from(webhookDeliveries)
    .where(and(eq(webhookDeliveries.status, "pending"), lte(webhookDeliveries.nextAttemptAt, now)))
    .orderBy(asc(webhookDeliveries.nextAttemptAt))
    .limit(limit)
    .all();

export const listDeliveriesForDecision = (db: Reader, decisionId: string): readonly DeliveryRow[] =>
  db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.decisionId, decisionId))
    .orderBy(asc(webhookDeliveries.createdAt))
    .all();

export const updateDelivery = (
  db: Writer,
  id: string,
  patch: Pick<DeliveryRow, "status" | "attempts" | "nextAttemptAt" | "lastError" | "updatedAt">,
): void => {
  db.update(webhookDeliveries).set(patch).where(eq(webhookDeliveries.id, id)).run();
};

export const insertSession = (db: Writer, session: SessionRow): void => {
  db.insert(sessions).values(session).run();
};

export const findSession = (db: Reader, id: string): SessionRow | null =>
  db.select().from(sessions).where(eq(sessions.id, id)).get() ?? null;

export const deleteSession = (db: Writer, id: string): void => {
  db.delete(sessions).where(eq(sessions.id, id)).run();
};

export const deleteExpiredSessions = (db: Writer, now: string): void => {
  db.delete(sessions).where(lt(sessions.expiresAt, now)).run();
};

export const getSetting = (db: Reader, key: string): string | null =>
  db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;

export const setSetting = (db: Writer, key: string, value: string): void => {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
};
