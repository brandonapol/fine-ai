import { beforeEach, describe, expect, it } from "vitest";
import { listDeliveriesForDecision } from "../src/db/repo.js";
import { maxAttempts, verifySignature } from "../src/domain/webhook.js";
import { ok } from "../src/result.js";
import { fileDecision, resolve } from "../src/services/decisions.js";
import { type DigestSender, runDigest, setDigestEnabled } from "../src/services/digest.js";
import { setWebhookUrl } from "../src/services/projects.js";
import { deliverDue } from "../src/services/webhooks.js";
import { createHarness, type Harness, sampleDecision } from "./helpers.js";

type Captured = { url: string; headers: Record<string, string>; body: string };

const fakeFetch = (statuses: number[], captured: Captured[]): typeof fetch =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    captured.push({
      url: String(input),
      headers: init?.headers as Record<string, string>,
      body: String(init?.body),
    });
    const status = statuses[Math.min(captured.length - 1, statuses.length - 1)] ?? 200;
    if (status === 0) {
      throw new Error("connection refused");
    }
    return new Response(null, { status });
  }) as typeof fetch;

describe("webhook delivery", () => {
  let harness: Harness;
  let projectId: string;
  let secret: string;

  const fileAndResolve = (action: unknown = { kind: "ratify" }): string => {
    const filed = fileDecision(
      harness.ctx.db,
      { projectId, agentName: "worker-1" },
      sampleDecision,
      harness.clock.now,
    );
    if (!filed.ok) {
      throw new Error("expected ok");
    }
    resolve(harness.ctx.db, filed.value.decision.id, action, harness.clock.now);
    return filed.value.decision.id;
  };

  const deps = (fetchFn: typeof fetch) => ({
    db: harness.ctx.db,
    now: harness.ctx.now,
    fetch: fetchFn,
    timeoutMs: 1000,
  });

  beforeEach(() => {
    harness = createHarness();
    const { project } = harness.addProject("Alpha");
    projectId = project.id;
    secret = project.webhookSecret;
  });

  it("queues nothing when the project has no webhook url", () => {
    const id = fileAndResolve();
    expect(listDeliveriesForDecision(harness.ctx.db, id)).toEqual([]);
  });

  it("posts a signed payload when a decision is resolved", async () => {
    setWebhookUrl(
      harness.ctx.db,
      projectId,
      { webhookUrl: "https://agent.test/hook" },
      harness.clock.now,
    );
    const id = fileAndResolve({ kind: "choose", choice: "postgres", note: "Go big" });
    const captured: Captured[] = [];
    expect(await deliverDue(deps(fakeFetch([200], captured)))).toBe(1);

    expect(captured).toHaveLength(1);
    const request = captured[0] as Captured;
    expect(request.url).toBe("https://agent.test/hook");
    expect(request.headers["x-fine-event"]).toBe("decision.resolved");
    const payload = JSON.parse(request.body);
    expect(payload).toMatchObject({
      event: "decision.resolved",
      project: { slug: "alpha" },
      decision: { id, status: "overridden", resolution: { choice: "postgres", note: "Go big" } },
    });
    expect(
      verifySignature({
        secret,
        timestamp: request.headers["x-fine-timestamp"] ?? "",
        body: request.body,
        signature: request.headers["x-fine-signature"] ?? "",
        now: harness.clock.now,
      }),
    ).toEqual(ok(true));

    expect(listDeliveriesForDecision(harness.ctx.db, id)[0]).toMatchObject({
      status: "delivered",
      attempts: 1,
    });
    expect(await deliverDue(deps(fakeFetch([200], captured)))).toBe(0);
  });

  it("retries with backoff and gives up after the last attempt", async () => {
    setWebhookUrl(
      harness.ctx.db,
      projectId,
      { webhookUrl: "https://agent.test/hook" },
      harness.clock.now,
    );
    const id = fileAndResolve();
    const captured: Captured[] = [];
    const fetchFn = fakeFetch([500, 0, 503, 500, 500], captured);

    await deliverDue(deps(fetchFn));
    expect(listDeliveriesForDecision(harness.ctx.db, id)[0]).toMatchObject({
      status: "pending",
      attempts: 1,
      lastError: "HTTP 500",
      nextAttemptAt: "2026-03-01T12:00:05.000Z",
    });

    expect(await deliverDue(deps(fetchFn))).toBe(0);
    harness.advance(5_000);
    await deliverDue(deps(fetchFn));
    expect(listDeliveriesForDecision(harness.ctx.db, id)[0]).toMatchObject({
      attempts: 2,
      lastError: "connection refused",
    });

    for (const wait of [30_000, 120_000, 600_000]) {
      harness.advance(wait);
      await deliverDue(deps(fetchFn));
    }
    expect(captured).toHaveLength(maxAttempts);
    expect(listDeliveriesForDecision(harness.ctx.db, id)[0]).toMatchObject({
      status: "failed",
      attempts: maxAttempts,
    });
    harness.advance(86_400_000);
    expect(await deliverDue(deps(fetchFn))).toBe(0);
  });

  it("recovers when a retry succeeds", async () => {
    setWebhookUrl(
      harness.ctx.db,
      projectId,
      { webhookUrl: "https://agent.test/hook" },
      harness.clock.now,
    );
    const id = fileAndResolve();
    const captured: Captured[] = [];
    const fetchFn = fakeFetch([502, 204], captured);
    await deliverDue(deps(fetchFn));
    harness.advance(5_000);
    await deliverDue(deps(fetchFn));
    expect(listDeliveriesForDecision(harness.ctx.db, id)[0]).toMatchObject({
      status: "delivered",
      attempts: 2,
      lastError: null,
    });
  });
});

describe("daily digest", () => {
  let harness: Harness;
  let projectId: string;
  let sent: { title: string; body: string }[];

  const sender: DigestSender = async (message) => {
    sent.push(message);
    return ok("test");
  };

  const run = () =>
    runDigest({
      db: harness.ctx.db,
      config: harness.ctx.config,
      now: harness.ctx.now,
      senders: [sender],
    });

  const fileWith = (urgency: string): void => {
    fileDecision(
      harness.ctx.db,
      { projectId, agentName: "worker-1" },
      { ...sampleDecision, urgency },
      harness.clock.now,
    );
  };

  beforeEach(() => {
    harness = createHarness();
    projectId = harness.addProject("Alpha").project.id;
    sent = [];
  });

  it("is off by default, even with blocking items", async () => {
    fileWith("blocking");
    expect(await run()).toBe("waited");
    expect(sent).toEqual([]);
  });

  it("stays quiet when nothing is blocking", async () => {
    setDigestEnabled(harness.ctx.db, true);
    fileWith("soon");
    expect(await run()).toBe("skipped");
    expect(sent).toEqual([]);
  });

  it("sends at most once a day when blocking items are waiting", async () => {
    setDigestEnabled(harness.ctx.db, true);
    fileWith("blocking");
    expect(await run()).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe("fine-ai: 1 blocking decision waiting");

    harness.advance(3_600_000);
    fileWith("blocking");
    expect(await run()).toBe("waited");
    expect(sent).toHaveLength(1);

    harness.advance(24 * 3_600_000);
    expect(await run()).toBe("sent");
    expect(sent[1]?.title).toBe("fine-ai: 2 blocking decisions waiting");
  });

  it("does nothing when no delivery channel is configured", async () => {
    setDigestEnabled(harness.ctx.db, true);
    fileWith("blocking");
    const outcome = await runDigest({
      db: harness.ctx.db,
      config: harness.ctx.config,
      now: harness.ctx.now,
      senders: [],
    });
    expect(outcome).toBe("waited");
  });
});
