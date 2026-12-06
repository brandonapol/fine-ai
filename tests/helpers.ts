import { loadConfig } from "../src/config.js";
import type { AppContext } from "../src/context.js";
import { openMemoryDb } from "../src/db/client.js";
import type { Project } from "../src/domain/project.js";
import { createApp } from "../src/http/app.js";
import { emptyAssets } from "../src/http/static.js";
import { createApiKey, createProject } from "../src/services/projects.js";

export type Harness = {
  readonly ctx: AppContext;
  readonly app: ReturnType<typeof createApp>;
  readonly clock: { now: Date };
  readonly advance: (ms: number) => void;
  readonly wakes: { count: number };
  readonly addProject: (name: string, keyLabel?: string) => { project: Project; key: string };
};

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) {
    throw new Error(JSON.stringify(result.error));
  }
  return result.value;
};

export const createHarness = (
  options: { adminPasswordHash?: string; env?: Record<string, string> } = {},
): Harness => {
  const clock = { now: new Date("2026-03-01T12:00:00.000Z") };
  const wakes = { count: 0 };
  const config = unwrap(
    loadConfig({
      ADMIN_PASSWORD: "test-password",
      COOKIE_SECURE: "false",
      PUBLIC_URL: "https://fine.test",
      ...options.env,
    }),
  );
  const ctx: AppContext = {
    db: unwrap(openMemoryDb()),
    config,
    now: () => clock.now,
    adminPasswordHash: options.adminPasswordHash ?? "unused",
    wakeWebhooks: () => {
      wakes.count += 1;
    },
  };
  return {
    ctx,
    app: createApp(ctx, emptyAssets),
    clock,
    wakes,
    advance: (ms) => {
      clock.now = new Date(clock.now.getTime() + ms);
    },
    addProject: (name, keyLabel = "worker-1") => {
      const project = unwrap(createProject(ctx.db, { name }, clock.now));
      const created = unwrap(createApiKey(ctx.db, project.id, { label: keyLabel }, clock.now));
      return { project, key: created.plaintext };
    },
  };
};

export const sampleDecision = {
  title: "SQLite or Postgres?",
  context: "We need a **database**.",
  options: [
    { key: "sqlite", label: "SQLite", tradeoffs: "Simple" },
    { key: "postgres", label: "Postgres", tradeoffs: "Scales" },
  ],
  recommendation: "sqlite",
  provisionalChoice: "sqlite",
  urgency: "soon",
  tags: ["Database"],
  links: ["https://github.com/acme/app/pull/1"],
} as const;

export const bearer = (key: string): Record<string, string> => ({
  authorization: `Bearer ${key}`,
  "content-type": "application/json",
});
