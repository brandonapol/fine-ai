import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findDecision, listApiKeys } from "../src/db/repo.js";
import { hashPassword } from "../src/services/auth.js";
import { fileDecision } from "../src/services/decisions.js";
import { isDigestEnabled } from "../src/services/digest.js";
import { createHarness, type Harness, sampleDecision } from "./helpers.js";

const cookiesFrom = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

const csrfFrom = (html: string): string => /name="_csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";

const form = (fields: Record<string, string>, cookie: string): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", cookie },
  body: new URLSearchParams(fields).toString(),
});

describe("web UI", () => {
  let adminPasswordHash: string;
  let harness: Harness;
  let projectId: string;

  const login = async (password = "test-password"): Promise<Response> => {
    const page = await harness.app.request("/login");
    const cookie = cookiesFrom(page);
    return harness.app.request(
      "/login",
      form({ _csrf: csrfFrom(await page.text()), password }, cookie),
    );
  };

  const session = async (): Promise<{ cookie: string; csrf: string }> => {
    const response = await login();
    const cookie = cookiesFrom(response);
    const inbox = await harness.app.request("/settings", { headers: { cookie } });
    return { cookie, csrf: csrfFrom(await inbox.text()) };
  };

  const file = (overrides: Record<string, unknown> = {}): string => {
    const filed = fileDecision(
      harness.ctx.db,
      { projectId, agentName: "worker-1" },
      { ...sampleDecision, ...overrides },
      harness.clock.now,
    );
    if (!filed.ok) {
      throw new Error("expected ok");
    }
    harness.advance(1000);
    return filed.value.decision.id;
  };

  beforeAll(async () => {
    adminPasswordHash = await hashPassword("test-password");
  });

  beforeEach(() => {
    harness = createHarness({ adminPasswordHash, env: { LOGIN_RATE_LIMIT_MAX: "3" } });
    projectId = harness.addProject("Alpha").project.id;
  });

  it("redirects anonymous visitors to the login page", async () => {
    const response = await harness.app.request("/");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/login");
  });

  it("logs in with the admin password and sets an http-only session cookie", async () => {
    const response = await login();
    expect(response.status).toBe(303);
    const cookie = response.headers
      .getSetCookie()
      .find((entry) => entry.startsWith("fine_session="));
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const inbox = await harness.app.request("/", { headers: { cookie: cookiesFrom(response) } });
    expect(inbox.status).toBe(200);
    expect(inbox.headers.get("content-security-policy")).toContain("script-src 'self'");
  });

  it("marks the session cookie secure by default", async () => {
    harness = createHarness({ adminPasswordHash, env: { COOKIE_SECURE: "true" } });
    const response = await login();
    expect(response.headers.getSetCookie().join("\n")).toMatch(/fine_session=[^;]+;.*Secure/);
  });

  it("rejects a wrong password and a missing CSRF token", async () => {
    expect((await login("wrong-password")).status).toBe(401);
    const response = await harness.app.request("/login", form({ password: "test-password" }, ""));
    expect(response.status).toBe(403);
  });

  it("rate limits repeated login attempts", async () => {
    const statuses = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      statuses.push((await login("wrong-password")).status);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
    const blocked = await login();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("900");
    harness.advance(901_000);
    expect((await login()).status).toBe(303);
  });

  it("shows the inbox sorted by urgency then age and filters by tag", async () => {
    file({ title: "Someday thing", urgency: "someday", tags: ["frontend"] });
    file({ title: "Blocking thing", urgency: "blocking", tags: ["database"] });
    file({ title: "Soon thing", urgency: "soon", tags: ["database"] });
    const { cookie } = await session();
    const html = await (await harness.app.request("/", { headers: { cookie } })).text();
    const order = ["Blocking thing", "Soon thing", "Someday thing"].map((title) =>
      html.indexOf(title),
    );
    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    const filtered = await (
      await harness.app.request("/?tag=frontend", { headers: { cookie } })
    ).text();
    expect(filtered).toContain("Someday thing");
    expect(filtered).not.toContain("Blocking thing");
  });

  it("renders a decision with sanitised markdown and the provisional choice marked", async () => {
    const id = file({ context: "Use **bold**\n\n<script>alert(1)</script>" });
    const { cookie } = await session();
    const html = await (
      await harness.app.request(`/decisions/${id}`, { headers: { cookie } })
    ).text();
    expect(html).toContain("<strong>bold</strong>");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("Agent is going with this");
    expect(html).toContain('value="choose:postgres"');
    expect(html).toContain('value="ratify"');
    expect(html).toContain('value="dismiss"');
  });

  it("ratifies with Fine, wakes the webhook worker, and moves to the next decision", async () => {
    const first = file({ title: "First", urgency: "blocking" });
    const second = file({ title: "Second", urgency: "soon" });
    const { cookie, csrf } = await session();
    const response = await harness.app.request(
      `/decisions/${first}/resolve`,
      form({ _csrf: csrf, action: "ratify", note: "ship it" }, cookie),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`/decisions/${second}?flash=ratified`);
    expect(findDecision(harness.ctx.db, first)).toMatchObject({
      status: "ratified",
      resolution: { choice: "sqlite", note: "ship it" },
    });
    expect(harness.wakes.count).toBe(1);
  });

  it("overrides, dismisses, and returns to the inbox when the queue is empty", async () => {
    const first = file({ title: "First" });
    const second = file({ title: "Second" });
    const { cookie, csrf } = await session();
    const overridden = await harness.app.request(
      `/decisions/${first}/resolve`,
      form({ _csrf: csrf, action: "choose:postgres", note: "" }, cookie),
    );
    expect(overridden.headers.get("location")).toBe(`/decisions/${second}?flash=overridden`);
    expect(findDecision(harness.ctx.db, first)?.status).toBe("overridden");

    const dismissed = await harness.app.request(
      `/decisions/${second}/resolve`,
      form({ _csrf: csrf, action: "dismiss", note: "" }, cookie),
    );
    expect(dismissed.headers.get("location")).toBe("/?flash=dismissed");
    expect(findDecision(harness.ctx.db, second)?.status).toBe("dismissed");

    const again = await harness.app.request(
      `/decisions/${second}/resolve`,
      form({ _csrf: csrf, action: "ratify", note: "" }, cookie),
    );
    expect(again.headers.get("location")).toBe(`/decisions/${second}?flash=conflict`);
  });

  it("refuses state changes without a valid CSRF token", async () => {
    const id = file();
    const { cookie } = await session();
    const response = await harness.app.request(
      `/decisions/${id}/resolve`,
      form({ _csrf: "forged", action: "ratify" }, cookie),
    );
    expect(response.status).toBe(403);
    expect(findDecision(harness.ctx.db, id)?.status).toBe("open");
  });

  it("creates an API key that is shown once and can be revoked", async () => {
    const { cookie, csrf } = await session();
    const created = await harness.app.request(
      `/settings/projects/${projectId}/keys`,
      form({ _csrf: csrf, label: "saddle-worker-3" }, cookie),
    );
    const html = await created.text();
    const plaintext = /fine_[A-Za-z0-9_-]{43}/.exec(html)?.[0] ?? "";
    expect(plaintext).not.toBe("");
    expect(html).toContain("claude mcp add");

    const settings = await (await harness.app.request("/settings", { headers: { cookie } })).text();
    expect(settings).toContain("saddle-worker-3");
    expect(settings).not.toContain(plaintext);

    const authed = { headers: { authorization: `Bearer ${plaintext}` } };
    expect((await harness.app.request("/api/decisions", authed)).status).toBe(200);
    const keyId = listApiKeys(harness.ctx.db).find((key) => key.label === "saddle-worker-3")?.id;
    await harness.app.request(`/settings/keys/${keyId}/revoke`, form({ _csrf: csrf }, cookie));
    expect((await harness.app.request("/api/decisions", authed)).status).toBe(401);
  });

  it("manages projects, webhook config, and the digest toggle", async () => {
    const { cookie, csrf } = await session();
    const created = await harness.app.request(
      "/settings/projects",
      form({ _csrf: csrf, name: "Beta Service" }, cookie),
    );
    expect(created.status).toBe(303);
    const duplicate = await harness.app.request(
      "/settings/projects",
      form({ _csrf: csrf, name: "Beta Service" }, cookie),
    );
    expect(duplicate.status).toBe(400);

    const bad = await harness.app.request(
      `/settings/projects/${projectId}/webhook`,
      form({ _csrf: csrf, webhookUrl: "not a url" }, cookie),
    );
    expect(bad.status).toBe(400);
    await harness.app.request(
      `/settings/projects/${projectId}/webhook`,
      form({ _csrf: csrf, webhookUrl: "https://agent.test/hook" }, cookie),
    );
    const settings = await (await harness.app.request("/settings", { headers: { cookie } })).text();
    expect(settings).toContain("https://agent.test/hook");
    expect(settings).toContain("beta-service");

    expect(isDigestEnabled(harness.ctx.db)).toBe(false);
    await harness.app.request("/settings/digest", form({ _csrf: csrf, enabled: "true" }, cookie));
    expect(isDigestEnabled(harness.ctx.db)).toBe(true);
  });

  it("logs out", async () => {
    const { cookie, csrf } = await session();
    await harness.app.request("/logout", form({ _csrf: csrf }, cookie));
    expect((await harness.app.request("/", { headers: { cookie } })).status).toBe(302);
  });
});
