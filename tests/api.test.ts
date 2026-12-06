import { beforeEach, describe, expect, it } from "vitest";
import { listApiKeys } from "../src/db/repo.js";
import { resolve } from "../src/services/decisions.js";
import { revokeKey } from "../src/services/projects.js";
import { bearer, createHarness, type Harness, sampleDecision } from "./helpers.js";

type Json = Record<string, any>;

const post = (harness: Harness, key: string, body: unknown) =>
  harness.app.request("/api/decisions", {
    method: "POST",
    headers: bearer(key),
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const get = (harness: Harness, key: string, path: string) =>
  harness.app.request(path, { headers: bearer(key) });

const file = async (harness: Harness, key: string, overrides: Json = {}): Promise<Json> => {
  const response = await post(harness, key, { ...sampleDecision, ...overrides });
  expect(response.status).toBe(201);
  return ((await response.json()) as Json).decision;
};

describe("REST API", () => {
  let harness: Harness;
  let key: string;

  beforeEach(() => {
    harness = createHarness();
    key = harness.addProject("Alpha").key;
  });

  it("answers /healthz without auth", async () => {
    const response = await harness.app.request("/healthz");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("rejects missing, malformed, and revoked keys", async () => {
    expect((await harness.app.request("/api/decisions")).status).toBe(401);
    expect((await get(harness, "fine_not-a-real-key", "/api/decisions")).status).toBe(401);
    expect((await get(harness, key, "/api/decisions")).status).toBe(200);
    const stored = listApiKeys(harness.ctx.db)[0];
    revokeKey(harness.ctx.db, stored?.id ?? "", harness.clock.now);
    const response = await get(harness, key, "/api/decisions");
    expect(response.status).toBe(401);
    expect(((await response.json()) as Json).error.code).toBe("unauthorized");
  });

  it("files a decision and returns it immediately as open", async () => {
    const decision = await file(harness, key);
    expect(decision).toMatchObject({
      title: "SQLite or Postgres?",
      agentName: "worker-1",
      status: "open",
      resolution: null,
      provisionalChoice: "sqlite",
      recommendation: "sqlite",
      urgency: "soon",
      tags: ["database"],
      createdAt: "2026-03-01T12:00:00.000Z",
    });
    expect(decision.id).toMatch(/^dec_[0-9a-z]{12}$/);
    expect(decision.url).toBe(`https://fine.test/decisions/${decision.id}`);
  });

  it("validates the request body", async () => {
    const missing = await post(harness, key, { title: "No options" });
    expect(missing.status).toBe(400);
    const body = (await missing.json()) as Json;
    expect(body.error.code).toBe("validation");
    expect(body.error.issues.map((issue: Json) => issue.path)).toContain("options");

    const unknown = await post(harness, key, { ...sampleDecision, provisionalChoice: "mysql" });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as Json).error.issues[0].path).toBe("provisionalChoice");

    expect((await post(harness, key, "{not json")).status).toBe(400);
  });

  it("fetches a decision by id and hides other projects", async () => {
    const decision = await file(harness, key);
    const found = await get(harness, key, `/api/decisions/${decision.id}`);
    expect(found.status).toBe(200);
    expect(((await found.json()) as Json).decision.id).toBe(decision.id);

    const other = harness.addProject("Beta", "worker-9");
    expect((await get(harness, other.key, `/api/decisions/${decision.id}`)).status).toBe(404);
    expect((await get(harness, key, "/api/decisions/dec_missing")).status).toBe(404);
  });

  it("lists decisions scoped to the key's project with status and since filters", async () => {
    const first = await file(harness, key, { title: "First" });
    harness.advance(60_000);
    const second = await file(harness, key, { title: "Second" });
    const other = harness.addProject("Beta", "worker-9");
    await file(harness, other.key, { title: "Other project" });

    const all = (await (await get(harness, key, "/api/decisions")).json()) as Json;
    expect(all.decisions.map((decision: Json) => decision.title)).toEqual(["First", "Second"]);

    const blank = await get(harness, key, "/api/decisions?status=&since=&project=");
    expect(((await blank.json()) as Json).decisions).toHaveLength(2);

    const since = await get(
      harness,
      key,
      `/api/decisions?since=${encodeURIComponent(first.createdAt)}`,
    );
    expect(((await since.json()) as Json).decisions.map((decision: Json) => decision.id)).toEqual([
      second.id,
    ]);

    harness.advance(60_000);
    resolve(harness.ctx.db, first.id, { kind: "ratify" }, harness.clock.now);
    const open = (await (await get(harness, key, "/api/decisions?status=open")).json()) as Json;
    expect(open.decisions.map((decision: Json) => decision.id)).toEqual([second.id]);
    const ratified = (await (
      await get(harness, key, "/api/decisions?status=ratified&project=alpha")
    ).json()) as Json;
    expect(ratified.decisions.map((decision: Json) => decision.id)).toEqual([first.id]);

    expect((await get(harness, key, "/api/decisions?project=beta")).status).toBe(403);
    expect((await get(harness, key, "/api/decisions?status=bogus")).status).toBe(400);
    expect((await get(harness, key, "/api/decisions?since=yesterday")).status).toBe(400);
  });

  it("reports resolutions since a timestamp for polling agents", async () => {
    const kept = await file(harness, key, { title: "Kept" });
    const changed = await file(harness, key, { title: "Changed" });
    const dropped = await file(harness, key, { title: "Dropped" });
    await file(harness, key, { title: "Still open" });

    const empty = (await (await get(harness, key, "/api/resolutions")).json()) as Json;
    expect(empty).toEqual({ resolutions: [], nextSince: null });

    harness.advance(60_000);
    resolve(harness.ctx.db, kept.id, { kind: "ratify" }, harness.clock.now);
    const firstPoll = (await (await get(harness, key, "/api/resolutions")).json()) as Json;
    expect(firstPoll.resolutions.map((decision: Json) => decision.status)).toEqual(["ratified"]);
    expect(firstPoll.nextSince).toBe("2026-03-01T12:01:00.000Z");

    harness.advance(60_000);
    resolve(
      harness.ctx.db,
      changed.id,
      { kind: "choose", choice: "postgres", note: "We will need replicas" },
      harness.clock.now,
    );
    harness.advance(60_000);
    resolve(harness.ctx.db, dropped.id, { kind: "dismiss" }, harness.clock.now);

    const secondPoll = (await (
      await get(harness, key, `/api/resolutions?since=${encodeURIComponent(firstPoll.nextSince)}`)
    ).json()) as Json;
    expect(
      secondPoll.resolutions.map((decision: Json) => [decision.title, decision.status]),
    ).toEqual([
      ["Changed", "overridden"],
      ["Dropped", "dismissed"],
    ]);
    expect(secondPoll.resolutions[0].resolution).toEqual({
      choice: "postgres",
      note: "We will need replicas",
      resolvedAt: "2026-03-01T12:02:00.000Z",
    });
    expect(secondPoll.nextSince).toBe("2026-03-01T12:03:00.000Z");

    const thirdPoll = (await (
      await get(harness, key, `/api/resolutions?since=${encodeURIComponent(secondPoll.nextSince)}`)
    ).json()) as Json;
    expect(thirdPoll).toEqual({ resolutions: [], nextSince: "2026-03-01T12:03:00.000Z" });

    const other = harness.addProject("Beta", "worker-9");
    const foreign = (await (await get(harness, other.key, "/api/resolutions")).json()) as Json;
    expect(foreign.resolutions).toEqual([]);
  });

  it("supersedes an open decision through the supersedes field", async () => {
    const original = await file(harness, key);
    harness.advance(1000);
    const response = await post(harness, key, {
      ...sampleDecision,
      title: "SQLite, Postgres, or Turso?",
      supersedes: original.id,
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as Json;
    expect(body.decision.supersedes).toBe(original.id);
    expect(body.superseded).toMatchObject({ id: original.id, status: "superseded" });

    const again = await post(harness, key, { ...sampleDecision, supersedes: original.id });
    expect(again.status).toBe(409);

    const missing = await post(harness, key, { ...sampleDecision, supersedes: "dec_missing" });
    expect(missing.status).toBe(404);

    const resolutions = (await (await get(harness, key, "/api/resolutions")).json()) as Json;
    expect(resolutions.resolutions).toEqual([]);
  });

  it("returns JSON for unknown API routes", async () => {
    const response = await get(harness, key, "/api/nope");
    expect(response.status).toBe(404);
    expect(((await response.json()) as Json).error.code).toBe("not_found");
  });
});
