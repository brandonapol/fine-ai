import { z } from "zod";
import { openDb } from "../db/client.js";
import { findProjectBySlug } from "../db/repo.js";
import { fileDecision, resolve } from "../services/decisions.js";
import { createApiKey, createProject } from "../services/projects.js";

const hour = 3600000;

const samples = [
  {
    ageHours: 30,
    agentName: "saddle-worker-3",
    input: {
      title: "Ship the orders backfill without a dry run?",
      urgency: "blocking",
      tags: ["database", "migration"],
      links: ["https://github.com/acme/shop/pull/412"],
      context: [
        "The `orders.currency` backfill touches **4.1M rows**. I have the migration ready in PR 412.",
        "",
        "A dry run against a production snapshot would take about three hours of wall clock time, mostly restoring the snapshot.",
        "",
        "- The migration is idempotent and batched (5k rows per batch).",
        "- It has passed against the staging copy, which is 3% of production size.",
        "- I have not run it yet. Everything else in the PR is done.",
      ].join("\n"),
      options: [
        {
          key: "dry-run",
          label: "Dry run on a prod snapshot first",
          tradeoffs: "Costs about three hours. Catches data shapes staging does not have.",
        },
        {
          key: "ship",
          label: "Run it directly",
          tradeoffs: "Fast. Rollback is a second migration, and bad rows would be live meanwhile.",
        },
      ],
      recommendation: "dry-run",
      provisionalChoice: "dry-run",
    },
  },
  {
    ageHours: 9,
    agentName: "saddle-worker-1",
    input: {
      title: "SQLite or Postgres for the job queue?",
      urgency: "soon",
      tags: ["database", "architecture"],
      links: ["https://github.com/acme/shop/pull/420"],
      context: [
        "The new export feature needs a durable job queue. Volume is low: a few hundred jobs a day.",
        "",
        "I started on SQLite because the service already has a local database and it means no new infrastructure. Switching later means rewriting the claim query and the deploy config, which gets more annoying once more job types exist.",
      ].join("\n"),
      options: [
        {
          key: "sqlite",
          label: "SQLite table with a polling worker",
          tradeoffs: "No new infrastructure. One writer at a time, which is fine at this volume.",
        },
        {
          key: "postgres",
          label: "Postgres with SKIP LOCKED",
          tradeoffs: "Scales to many workers. Adds a managed database and a connection pool.",
        },
        {
          key: "redis",
          label: "Redis with BullMQ",
          tradeoffs: "Best tooling and retries. Another service to run, and jobs are less durable.",
        },
      ],
      recommendation: "sqlite",
      provisionalChoice: "sqlite",
    },
  },
  {
    ageHours: 5,
    agentName: "saddle-worker-3",
    input: {
      title: "Return 404 or 403 for resources in other tenants?",
      urgency: "soon",
      tags: ["api-design", "security"],
      links: [],
      context:
        "While adding tenant scoping to the invoices API I had to pick a status for requests that hit another tenant's invoice. The existing endpoints are inconsistent: `/orders` returns 403 and `/customers` returns 404.",
      options: [
        {
          key: "404",
          label: "404 everywhere",
          tradeoffs:
            "Does not leak that the resource exists. Slightly harder to debug for clients.",
        },
        {
          key: "403",
          label: "403 everywhere",
          tradeoffs: "Clearer for integrators. Confirms that ids exist in other tenants.",
        },
      ],
      recommendation: "404",
      provisionalChoice: "404",
    },
  },
  {
    ageHours: 50,
    agentName: "saddle-worker-2",
    input: {
      title: "Replace moment.js now or leave it?",
      urgency: "someday",
      tags: ["dependencies", "frontend"],
      links: [],
      context:
        "moment.js adds 72 kB gzipped to the dashboard bundle and is used in 14 files. I only needed to touch one of them for the date range picker fix.",
      options: [
        {
          key: "leave",
          label: "Leave it, fix only the picker",
          tradeoffs: "Smallest diff. The bundle stays heavy.",
        },
        {
          key: "date-fns",
          label: "Migrate all 14 files to date-fns",
          tradeoffs: "About 60 kB saved. A wide diff that touches code with thin test coverage.",
        },
      ],
      recommendation: "leave",
      provisionalChoice: "leave",
    },
  },
  {
    ageHours: 2,
    agentName: "saddle-worker-2",
    input: {
      title: "Name for the new export endpoint",
      urgency: "someday",
      tags: ["api-design"],
      links: [],
      context:
        "The export job needs a public route. Existing routes mix styles, so there is no clear precedent.",
      options: [
        {
          key: "exports",
          label: "POST /exports",
          tradeoffs: "Treats an export as a resource you can list and fetch later.",
        },
        {
          key: "orders-export",
          label: "POST /orders/export",
          tradeoffs: "Reads naturally, but each new exportable type needs its own route.",
        },
      ],
      recommendation: "exports",
      provisionalChoice: "exports",
    },
  },
  {
    ageHours: 80,
    agentName: "saddle-worker-1",
    resolution: { kind: "ratify", note: "" },
    input: {
      title: "Pin CI to Node 22 or track current?",
      urgency: "someday",
      tags: ["ci"],
      links: [],
      context: "CI was floating on `lts/*`, which flipped versions under us last month.",
      options: [
        { key: "pin", label: "Pin to 22", tradeoffs: "Predictable. Needs a manual bump." },
        { key: "float", label: "Keep lts/*", tradeoffs: "No upkeep. Surprise breakage." },
      ],
      recommendation: "pin",
      provisionalChoice: "pin",
    },
  },
  {
    ageHours: 100,
    agentName: "saddle-worker-3",
    resolution: {
      kind: "choose",
      choice: "soft",
      note: "Finance needs deleted customers for seven years.",
    },
    input: {
      title: "Hard delete or soft delete customers?",
      urgency: "soon",
      tags: ["database", "compliance"],
      links: [],
      context: "The delete endpoint did not exist yet. I went with the simpler option.",
      options: [
        { key: "hard", label: "Hard delete", tradeoffs: "Simple. Data is gone for good." },
        {
          key: "soft",
          label: "Soft delete with deleted_at",
          tradeoffs: "Recoverable. Every query needs the filter.",
        },
      ],
      recommendation: "hard",
      provisionalChoice: "hard",
    },
  },
] as const;

const main = (): number => {
  const env = z
    .object({ DATABASE_PATH: z.string().min(1).default("/data/fine.db") })
    .parse(process.env);
  const opened = openDb(env.DATABASE_PATH);
  if (!opened.ok) {
    console.error(`Could not open ${env.DATABASE_PATH}: ${opened.error}`);
    return 1;
  }
  const db = opened.value;
  if (findProjectBySlug(db, "demo") !== null) {
    console.log("Demo project already exists, nothing to do.");
    return 0;
  }
  const now = new Date();
  const project = createProject(db, { name: "Demo", slug: "demo" }, now);
  if (!project.ok) {
    console.error(project.error.message);
    return 1;
  }
  const key = createApiKey(db, project.value.id, { label: "saddle-worker-1" }, now);
  if (!key.ok) {
    console.error(key.error.message);
    return 1;
  }
  for (const sample of samples) {
    const filedAt = new Date(now.getTime() - sample.ageHours * hour);
    const filed = fileDecision(
      db,
      { projectId: project.value.id, agentName: sample.agentName },
      sample.input,
      filedAt,
    );
    if (!filed.ok) {
      console.error(`${sample.input.title}: ${filed.error.message}`);
      return 1;
    }
    if ("resolution" in sample) {
      resolve(db, filed.value.decision.id, sample.resolution, new Date(filedAt.getTime() + hour));
    }
  }
  console.log(`Seeded project "demo" with ${samples.length} decisions.`);
  console.log(`API key (shown once): ${key.value.plaintext}`);
  return 0;
};

process.exit(main());
