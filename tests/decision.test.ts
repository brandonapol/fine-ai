import { describe, expect, it } from "vitest";
import {
  ageLabel,
  collectTags,
  createDecision,
  type Decision,
  filterInbox,
  neighbours,
  newDecisionSchema,
  resolveDecision,
  sortInbox,
  supersedeDecision,
} from "../src/domain/decision.js";
import { sampleDecision } from "./helpers.js";

const now = new Date("2026-03-01T12:00:00.000Z");
const later = new Date("2026-03-02T08:30:00.000Z");
const meta = { id: "dec_1", projectId: "prj_1", agentName: "worker-1", now };

const build = (overrides: Record<string, unknown> = {}, metaOverrides = {}): Decision => {
  const created = createDecision(newDecisionSchema.parse({ ...sampleDecision, ...overrides }), {
    ...meta,
    ...metaOverrides,
  });
  if (!created.ok) {
    throw new Error(created.error.kind);
  }
  return created.value;
};

describe("newDecisionSchema", () => {
  it("applies defaults and normalises tags", () => {
    const parsed = newDecisionSchema.parse({
      title: " Pick one ",
      options: [{ key: "a", label: "A" }],
      provisionalChoice: "a",
      tags: ["API"],
    });
    expect(parsed.title).toBe("Pick one");
    expect(parsed.urgency).toBe("someday");
    expect(parsed.context).toBe("");
    expect(parsed.tags).toEqual(["api"]);
    expect(parsed.options[0]?.tradeoffs).toBe("");
  });

  it("rejects links that are not http or https", () => {
    const parsed = newDecisionSchema.safeParse({
      ...sampleDecision,
      links: ["javascript:alert(1)"],
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects an empty option list and unknown urgency", () => {
    expect(newDecisionSchema.safeParse({ ...sampleDecision, options: [] }).success).toBe(false);
    expect(newDecisionSchema.safeParse({ ...sampleDecision, urgency: "now" }).success).toBe(false);
  });
});

describe("createDecision", () => {
  it("creates an open decision with timestamps from the supplied clock", () => {
    const decision = build();
    expect(decision).toMatchObject({
      id: "dec_1",
      projectId: "prj_1",
      agentName: "worker-1",
      status: "open",
      resolution: null,
      supersedes: null,
      createdAt: "2026-03-01T12:00:00.000Z",
      updatedAt: "2026-03-01T12:00:00.000Z",
      tags: ["database"],
    });
  });

  it("prefers the agent name from the input", () => {
    expect(build({ agentName: "explicit" }).agentName).toBe("explicit");
  });

  it("defaults the recommendation to the provisional choice", () => {
    expect(build({ recommendation: undefined, provisionalChoice: "postgres" }).recommendation).toBe(
      "postgres",
    );
  });

  it("rejects a provisional choice that is not an option", () => {
    const created = createDecision(
      newDecisionSchema.parse({ ...sampleDecision, provisionalChoice: "mysql" }),
      meta,
    );
    expect(created).toEqual({
      ok: false,
      error: { kind: "unknown_option", field: "provisionalChoice", key: "mysql" },
    });
  });

  it("rejects a recommendation that is not an option", () => {
    const created = createDecision(
      newDecisionSchema.parse({ ...sampleDecision, recommendation: "mysql" }),
      meta,
    );
    expect(created.ok).toBe(false);
  });

  it("rejects duplicate option keys", () => {
    const created = createDecision(
      newDecisionSchema.parse({
        ...sampleDecision,
        options: [
          { key: "sqlite", label: "One" },
          { key: "sqlite", label: "Two" },
        ],
      }),
      meta,
    );
    expect(created).toEqual({ ok: false, error: { kind: "duplicate_option_key", key: "sqlite" } });
  });
});

describe("resolveDecision", () => {
  it("ratifies the provisional choice", () => {
    const resolved = resolveDecision(build(), { kind: "ratify", note: "ok" }, later);
    expect(resolved).toMatchObject({
      ok: true,
      value: {
        status: "ratified",
        resolution: { choice: "sqlite", note: "ok", resolvedAt: later.toISOString() },
        updatedAt: later.toISOString(),
      },
    });
  });

  it("treats choosing the provisional option as ratifying", () => {
    const resolved = resolveDecision(
      build(),
      { kind: "choose", choice: "sqlite", note: "" },
      later,
    );
    expect(resolved.ok && resolved.value.status).toBe("ratified");
  });

  it("overrides with a different option", () => {
    const resolved = resolveDecision(
      build(),
      { kind: "choose", choice: "postgres", note: "we will outgrow it" },
      later,
    );
    expect(resolved).toMatchObject({
      ok: true,
      value: { status: "overridden", resolution: { choice: "postgres" } },
    });
  });

  it("dismisses without a choice", () => {
    const resolved = resolveDecision(build(), { kind: "dismiss", note: "" }, later);
    expect(resolved).toMatchObject({
      ok: true,
      value: { status: "dismissed", resolution: { choice: null } },
    });
  });

  it("rejects an unknown choice", () => {
    const resolved = resolveDecision(build(), { kind: "choose", choice: "mysql", note: "" }, later);
    expect(resolved).toEqual({
      ok: false,
      error: { kind: "unknown_option", field: "choice", key: "mysql" },
    });
  });

  it("refuses to resolve twice and leaves the input untouched", () => {
    const original = build();
    const first = resolveDecision(original, { kind: "ratify", note: "" }, later);
    expect(original.status).toBe("open");
    if (!first.ok) {
      throw new Error("expected ok");
    }
    expect(resolveDecision(first.value, { kind: "dismiss", note: "" }, later)).toEqual({
      ok: false,
      error: { kind: "not_open", status: "ratified" },
    });
  });
});

describe("supersedeDecision", () => {
  it("marks an open decision as superseded", () => {
    const superseded = supersedeDecision(build(), later);
    expect(superseded).toMatchObject({
      ok: true,
      value: { status: "superseded", resolution: null, updatedAt: later.toISOString() },
    });
  });

  it("refuses when the decision is already resolved", () => {
    const resolved = resolveDecision(build(), { kind: "ratify", note: "" }, later);
    if (!resolved.ok) {
      throw new Error("expected ok");
    }
    expect(supersedeDecision(resolved.value, later).ok).toBe(false);
  });
});

describe("inbox helpers", () => {
  const at = (iso: string) => ({ now: new Date(iso) });
  const oldSomeday = build({ urgency: "someday" }, { id: "a", ...at("2026-01-01T00:00:00Z") });
  const newBlocking = build({ urgency: "blocking" }, { id: "b", ...at("2026-02-20T00:00:00Z") });
  const oldBlocking = build({ urgency: "blocking" }, { id: "c", ...at("2026-02-01T00:00:00Z") });
  const soon = build(
    { urgency: "soon", tags: ["api"] },
    { id: "d", projectId: "prj_2", ...at("2026-02-10T00:00:00Z") },
  );
  const all = [oldSomeday, newBlocking, soon, oldBlocking];

  it("sorts by urgency, then oldest first", () => {
    expect(sortInbox(all).map((decision) => decision.id)).toEqual(["c", "b", "d", "a"]);
    expect(all.map((decision) => decision.id)).toEqual(["a", "b", "d", "c"]);
  });

  it("filters by project and tag", () => {
    expect(filterInbox(all, { projectId: "prj_2" }).map((decision) => decision.id)).toEqual(["d"]);
    expect(filterInbox(all, { tag: "database" })).toHaveLength(3);
    expect(filterInbox(all, { projectId: "prj_1", tag: "api" })).toHaveLength(0);
    expect(filterInbox(all, {})).toHaveLength(4);
  });

  it("collects unique sorted tags", () => {
    expect(collectTags(all)).toEqual(["api", "database"]);
  });

  it("finds neighbours in the sorted queue", () => {
    const sorted = sortInbox(all);
    expect(neighbours(sorted, "c")).toMatchObject({ previous: null, next: { id: "b" } });
    expect(neighbours(sorted, "a")).toMatchObject({ previous: { id: "d" }, next: null });
    expect(neighbours(sorted, "missing")).toMatchObject({ previous: null, next: { id: "c" } });
  });

  it("labels ages compactly", () => {
    const created = "2026-03-01T12:00:00.000Z";
    const plus = (ms: number) => new Date(Date.parse(created) + ms);
    expect(ageLabel(created, plus(20_000))).toBe("now");
    expect(ageLabel(created, plus(5 * 60_000))).toBe("5m");
    expect(ageLabel(created, plus(3 * 3_600_000))).toBe("3h");
    expect(ageLabel(created, plus(4 * 86_400_000))).toBe("4d");
    expect(ageLabel(created, plus(90 * 86_400_000))).toBe("3mo");
  });
});
