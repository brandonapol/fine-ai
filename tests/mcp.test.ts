import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findDecision } from "../src/db/repo.js";
import { resolve } from "../src/services/decisions.js";
import { createHarness, type Harness, sampleDecision } from "./helpers.js";

type Json = Record<string, any>;

const connect = async (harness: Harness, key: string): Promise<Client> => {
  const transport = new StreamableHTTPClientTransport(new URL("http://fine.test/mcp"), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: (input, init) => Promise.resolve(harness.app.request(input as string | URL, init)),
  });
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(transport);
  return client;
};

const call = async (
  client: Client,
  name: string,
  args: Json,
): Promise<{ isError: boolean; body: Json }> => {
  const result = (await client.callTool({ name, arguments: args })) as Json;
  const text = result.content[0].text as string;
  const parsed = (() => {
    try {
      return JSON.parse(text) as Json;
    } catch {
      return { raw: text };
    }
  })();
  return { isError: result.isError === true, body: parsed };
};

describe("MCP endpoint", () => {
  let harness: Harness;
  let key: string;
  let client: Client;

  beforeEach(async () => {
    harness = createHarness();
    key = harness.addProject("Alpha", "saddle-worker-3").key;
    client = await connect(harness, key);
  });

  afterEach(async () => {
    await client.close();
  });

  it("requires an API key", async () => {
    const response = await harness.app.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
    await expect(connect(harness, "fine_wrong")).rejects.toThrow();
  });

  it("tells agents to file, keep going, and record the id", async () => {
    expect(client.getInstructions()).toMatch(/Never stop and wait/);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "check_resolutions",
      "file_decision",
      "get_decision",
      "supersede_decision",
    ]);
    const describeTool = (name: string): string =>
      tools.find((tool) => tool.name === name)?.description ?? "";
    expect(describeTool("file_decision")).toMatch(/never blocks/);
    expect(describeTool("file_decision")).toMatch(/keep going/);
    expect(describeTool("file_decision")).toMatch(/Record the returned decision id/);
    expect(describeTool("file_decision")).toMatch(/commit message/);
    expect(describeTool("supersede_decision")).toMatch(/record the new decision id/);
    expect(describeTool("check_resolutions")).toMatch(/overridden/);
  });

  it("files a decision that is immediately open, defaulting the agent name to the key label", async () => {
    const filed = await call(client, "file_decision", { ...sampleDecision });
    expect(filed.isError).toBe(false);
    expect(filed.body.decisionId).toMatch(/^dec_/);
    expect(filed.body.message).toMatch(/Do not wait/);
    expect(filed.body.decision).toMatchObject({
      status: "open",
      agentName: "saddle-worker-3",
      provisionalChoice: "sqlite",
      url: `https://fine.test/decisions/${filed.body.decisionId}`,
    });
    expect(findDecision(harness.ctx.db, filed.body.decisionId)?.status).toBe("open");
  });

  it("reports domain validation failures as tool errors", async () => {
    const filed = await call(client, "file_decision", {
      ...sampleDecision,
      provisionalChoice: "mysql",
    });
    expect(filed.isError).toBe(true);
    expect(filed.body.error.code).toBe("validation");
  });

  it("gets a decision by id, scoped to the project", async () => {
    const filed = await call(client, "file_decision", { ...sampleDecision });
    const found = await call(client, "get_decision", { id: filed.body.decisionId });
    expect(found.body.decision.title).toBe("SQLite or Postgres?");

    const other = await connect(harness, harness.addProject("Beta").key);
    const hidden = await call(other, "get_decision", { id: filed.body.decisionId });
    expect(hidden.isError).toBe(true);
    expect(hidden.body.error.code).toBe("not_found");
    await other.close();
  });

  it("checks resolutions since a timestamp", async () => {
    const first = await call(client, "file_decision", { ...sampleDecision, title: "First" });
    const second = await call(client, "file_decision", { ...sampleDecision, title: "Second" });
    expect((await call(client, "check_resolutions", {})).body).toEqual({
      resolutions: [],
      nextSince: null,
    });

    harness.advance(60_000);
    resolve(
      harness.ctx.db,
      first.body.decisionId,
      { kind: "choose", choice: "postgres", note: "Use Postgres" },
      harness.clock.now,
    );
    const firstPoll = await call(client, "check_resolutions", {});
    expect(firstPoll.body.resolutions).toHaveLength(1);
    expect(firstPoll.body.resolutions[0]).toMatchObject({
      id: first.body.decisionId,
      status: "overridden",
      resolution: { choice: "postgres", note: "Use Postgres" },
    });

    harness.advance(60_000);
    resolve(harness.ctx.db, second.body.decisionId, { kind: "ratify" }, harness.clock.now);
    const secondPoll = await call(client, "check_resolutions", {
      since: firstPoll.body.nextSince,
    });
    expect(secondPoll.body.resolutions.map((decision: Json) => decision.id)).toEqual([
      second.body.decisionId,
    ]);
    expect(secondPoll.body.resolutions[0].status).toBe("ratified");
  });

  it("supersedes an open decision", async () => {
    const original = await call(client, "file_decision", { ...sampleDecision });
    const replacement = await call(client, "supersede_decision", {
      id: original.body.decisionId,
      newDecision: { ...sampleDecision, title: "SQLite, Postgres, or Turso?" },
    });
    expect(replacement.isError).toBe(false);
    expect(replacement.body.supersededId).toBe(original.body.decisionId);
    expect(replacement.body.decision).toMatchObject({
      status: "open",
      supersedes: original.body.decisionId,
    });
    const old = await call(client, "get_decision", { id: original.body.decisionId });
    expect(old.body.decision.status).toBe("superseded");

    const again = await call(client, "supersede_decision", {
      id: original.body.decisionId,
      newDecision: { ...sampleDecision },
    });
    expect(again.isError).toBe(true);
    expect(again.body.error.code).toBe("conflict");
  });
});
