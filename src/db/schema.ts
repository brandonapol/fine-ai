import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { DecisionOption, Status, Urgency } from "../domain/decision.js";

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  webhookUrl: text("webhook_url"),
  webhookSecret: text("webhook_secret").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    label: text("label").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    keyPrefix: text("key_prefix").notNull(),
    createdAt: text("created_at").notNull(),
    lastUsedAt: text("last_used_at"),
    revokedAt: text("revoked_at"),
  },
  (table) => [index("api_keys_project_idx").on(table.projectId)],
);

export const decisions = sqliteTable(
  "decisions",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    agentName: text("agent_name").notNull(),
    title: text("title").notNull(),
    context: text("context").notNull(),
    options: text("options", { mode: "json" }).$type<readonly DecisionOption[]>().notNull(),
    recommendation: text("recommendation").notNull(),
    provisionalChoice: text("provisional_choice").notNull(),
    urgency: text("urgency").$type<Urgency>().notNull(),
    tags: text("tags", { mode: "json" }).$type<readonly string[]>().notNull(),
    links: text("links", { mode: "json" }).$type<readonly string[]>().notNull(),
    status: text("status").$type<Status>().notNull(),
    resolutionChoice: text("resolution_choice"),
    resolutionNote: text("resolution_note"),
    resolvedAt: text("resolved_at"),
    supersedes: text("supersedes"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("decisions_project_status_idx").on(table.projectId, table.status),
    index("decisions_project_updated_idx").on(table.projectId, table.updatedAt),
    index("decisions_project_resolved_idx").on(table.projectId, table.resolvedAt),
    index("decisions_supersedes_idx").on(table.supersedes),
  ],
);

export const webhookDeliveries = sqliteTable(
  "webhook_deliveries",
  {
    id: text("id").primaryKey(),
    decisionId: text("decision_id")
      .notNull()
      .references(() => decisions.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    url: text("url").notNull(),
    payload: text("payload").notNull(),
    status: text("status").$type<"pending" | "delivered" | "failed">().notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: text("next_attempt_at").notNull(),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("webhook_deliveries_due_idx").on(table.status, table.nextAttemptAt)],
);

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  csrfToken: text("csrf_token").notNull(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
