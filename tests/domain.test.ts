import { describe, expect, it } from "vitest";
import { digestChannels, loadConfig } from "../src/config.js";
import { displayPrefix, formatApiKey, hashApiKey, parseBearer } from "../src/domain/apiKey.js";
import { createDecision, newDecisionSchema } from "../src/domain/decision.js";
import { buildDigestMessage, localClock, planDigest } from "../src/domain/digest.js";
import { renderMarkdown } from "../src/domain/markdown.js";
import { newProjectSchema, slugify, webhookConfigSchema } from "../src/domain/project.js";
import { clearRateLimit, emptyRateState, hitRateLimit } from "../src/domain/rateLimit.js";
import { maxAttempts, nextAttemptAt, signPayload, verifySignature } from "../src/domain/webhook.js";
import { andThen, err, map, mapErr, ok } from "../src/result.js";
import { sampleDecision } from "./helpers.js";

describe("result", () => {
  it("maps and chains", () => {
    expect(map(ok(2), (value) => value * 2)).toEqual(ok(4));
    expect(map(err("no"), (value: number) => value * 2)).toEqual(err("no"));
    expect(andThen(ok(2), (value) => (value > 1 ? ok("big") : err("small")))).toEqual(ok("big"));
    expect(andThen(err("first"), () => ok(1))).toEqual(err("first"));
    expect(mapErr(err("no"), (error) => error.length)).toEqual(err(2));
  });
});

describe("api keys", () => {
  it("hashes deterministically without storing the key", () => {
    const key = formatApiKey("abc123secret");
    expect(key).toBe("fine_abc123secret");
    expect(hashApiKey(key)).toBe(hashApiKey(key));
    expect(hashApiKey(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApiKey(key)).not.toContain("abc123");
    expect(displayPrefix(key)).toBe("fine_abc123");
  });

  it("parses bearer headers", () => {
    expect(parseBearer("Bearer fine_abc")).toBe("fine_abc");
    expect(parseBearer("bearer fine_abc")).toBe("fine_abc");
    expect(parseBearer("Bearer other_abc")).toBeNull();
    expect(parseBearer("Basic fine_abc")).toBeNull();
    expect(parseBearer(undefined)).toBeNull();
  });
});

describe("projects", () => {
  it("slugifies names", () => {
    expect(slugify("  Saddle: Worker Pool! ")).toBe("saddle-worker-pool");
    expect(newProjectSchema.parse({ name: "My App" })).toEqual({ name: "My App", slug: "my-app" });
    expect(newProjectSchema.safeParse({ name: "!!!" }).success).toBe(false);
    expect(newProjectSchema.safeParse({ name: "X", slug: "Bad Slug" }).success).toBe(false);
  });

  it("validates webhook urls and treats blank as none", () => {
    expect(webhookConfigSchema.parse({ webhookUrl: "  " })).toEqual({ webhookUrl: null });
    expect(webhookConfigSchema.parse({ webhookUrl: "https://example.com/hook" })).toEqual({
      webhookUrl: "https://example.com/hook",
    });
    expect(webhookConfigSchema.safeParse({ webhookUrl: "ftp://example.com" }).success).toBe(false);
  });
});

describe("webhook signing", () => {
  const now = new Date("2026-03-01T12:00:00.000Z");
  const timestamp = String(now.getTime() / 1000);
  const body = '{"event":"decision.resolved"}';
  const signature = signPayload("secret", timestamp, body);

  it("produces a stable sha256 signature", () => {
    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(signPayload("secret", timestamp, body)).toBe(signature);
    expect(signPayload("other", timestamp, body)).not.toBe(signature);
  });

  it("verifies a good signature", () => {
    expect(verifySignature({ secret: "secret", timestamp, body, signature, now })).toEqual(
      ok(true),
    );
  });

  it("rejects tampering, staleness, and bad timestamps", () => {
    expect(
      verifySignature({ secret: "secret", timestamp, body: `${body} `, signature, now }),
    ).toEqual(err("mismatch"));
    expect(verifySignature({ secret: "wrong", timestamp, body, signature, now })).toEqual(
      err("mismatch"),
    );
    expect(
      verifySignature({
        secret: "secret",
        timestamp,
        body,
        signature,
        now: new Date(now.getTime() + 301_000),
      }),
    ).toEqual(err("stale"));
    expect(verifySignature({ secret: "secret", timestamp: "soon", body, signature, now })).toEqual(
      err("bad_timestamp"),
    );
  });

  it("backs off and then gives up", () => {
    expect(nextAttemptAt(1, now)?.getTime()).toBe(now.getTime() + 5_000);
    expect(nextAttemptAt(4, now)?.getTime()).toBe(now.getTime() + 600_000);
    expect(nextAttemptAt(maxAttempts, now)).toBeNull();
    expect(maxAttempts).toBe(5);
  });
});

describe("digest planning", () => {
  const base = {
    enabled: true,
    hour: 9,
    timeZone: "UTC",
    lastRunDate: null,
    blockingCount: 2,
    now: new Date("2026-03-01T09:05:00.000Z"),
  };

  it("waits when disabled or before the hour", () => {
    expect(planDigest({ ...base, enabled: false })).toEqual({ action: "wait" });
    expect(planDigest({ ...base, now: new Date("2026-03-01T08:59:00.000Z") })).toEqual({
      action: "wait",
    });
  });

  it("sends once a day when blocking items exist", () => {
    expect(planDigest(base)).toEqual({ action: "send", localDate: "2026-03-01" });
    expect(planDigest({ ...base, lastRunDate: "2026-03-01" })).toEqual({ action: "wait" });
    expect(planDigest({ ...base, lastRunDate: "2026-02-28" })).toEqual({
      action: "send",
      localDate: "2026-03-01",
    });
  });

  it("skips the day when nothing is blocking", () => {
    expect(planDigest({ ...base, blockingCount: 0 })).toEqual({
      action: "skip",
      localDate: "2026-03-01",
    });
  });

  it("uses the configured time zone", () => {
    expect(localClock(new Date("2026-03-01T03:30:00.000Z"), "America/Anchorage")).toEqual({
      date: "2026-02-28",
      hour: 18,
    });
    expect(
      planDigest({ ...base, timeZone: "Asia/Tokyo", now: new Date("2026-03-01T00:10:00.000Z") }),
    ).toEqual({ action: "send", localDate: "2026-03-01" });
  });

  it("builds a message listing blocking decisions", () => {
    const created = createDecision(
      newDecisionSchema.parse({ ...sampleDecision, urgency: "blocking" }),
      {
        id: "dec_1",
        projectId: "prj_1",
        agentName: "worker-1",
        now: new Date("2026-02-27T09:05:00.000Z"),
      },
    );
    if (!created.ok) {
      throw new Error("expected ok");
    }
    const message = buildDigestMessage([created.value], base.now, "https://fine.test");
    expect(message.title).toBe("fine-ai: 1 blocking decision waiting");
    expect(message.body).toContain("SQLite or Postgres? (worker-1, waiting 2d)");
    expect(message.body).toContain("https://fine.test");
  });
});

describe("rate limiting", () => {
  const options = { limit: 2, windowMs: 1000 };

  it("allows up to the limit and then blocks until the window resets", () => {
    const first = hitRateLimit(emptyRateState, "ip", 0, options);
    const second = hitRateLimit(first.state, "ip", 10, options);
    const third = hitRateLimit(second.state, "ip", 20, options);
    expect([first.allowed, second.allowed, third.allowed]).toEqual([true, true, false]);
    expect(third.retryAfterMs).toBe(980);
    expect(hitRateLimit(third.state, "other", 20, options).allowed).toBe(true);
    expect(hitRateLimit(third.state, "ip", 1001, options).allowed).toBe(true);
    expect(emptyRateState.size).toBe(0);
  });

  it("clears a key", () => {
    const first = hitRateLimit(emptyRateState, "ip", 0, { limit: 1, windowMs: 1000 });
    const cleared = clearRateLimit(first.state, "ip");
    expect(hitRateLimit(cleared, "ip", 1, { limit: 1, windowMs: 1000 }).allowed).toBe(true);
  });
});

describe("markdown", () => {
  it("renders formatting", () => {
    expect(renderMarkdown("**bold** and `code`")).toContain("<strong>bold</strong>");
  });

  it("escapes raw html and refuses script urls and images", () => {
    const html = renderMarkdown(
      "<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n![pixel](https://evil.test/p.png)\n\n<img src=x onerror=alert(1)>",
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('href="javascript:');
  });

  it("opens links safely in a new tab", () => {
    expect(renderMarkdown("[pr](https://example.com)")).toContain(
      'rel="noopener noreferrer nofollow"',
    );
  });
});

describe("config", () => {
  it("requires an admin password", () => {
    const loaded = loadConfig({});
    expect(loaded.ok).toBe(false);
    expect(!loaded.ok && loaded.error[0]?.path).toBe("ADMIN_PASSWORD");
  });

  it("applies defaults", () => {
    const loaded = loadConfig({ ADMIN_PASSWORD: "long-enough" });
    expect(loaded).toMatchObject({
      ok: true,
      value: {
        port: 8080,
        databasePath: "/data/fine.db",
        cookieSecure: true,
        trustProxy: false,
        publicUrl: null,
        digest: { hour: 9, timeZone: "UTC", ntfyUrl: null },
      },
    });
    expect(loaded.ok && digestChannels(loaded.value)).toEqual([]);
  });

  it("reads overrides and reports configured digest channels", () => {
    const loaded = loadConfig({
      ADMIN_PASSWORD: "long-enough",
      PORT: "9000",
      PUBLIC_URL: "https://fine.example.com/",
      COOKIE_SECURE: "false",
      DIGEST_NTFY_URL: "https://ntfy.sh/my-topic",
      SMTP_URL: "smtps://user:pass@smtp.example.com",
      DIGEST_EMAIL_TO: "me@example.com",
      DIGEST_TIMEZONE: "America/Anchorage",
    });
    expect(loaded).toMatchObject({
      ok: true,
      value: { port: 9000, publicUrl: "https://fine.example.com", cookieSecure: false },
    });
    expect(loaded.ok && digestChannels(loaded.value)).toEqual(["ntfy", "smtp"]);
  });

  it("rejects bad values", () => {
    expect(loadConfig({ ADMIN_PASSWORD: "short" }).ok).toBe(false);
    expect(loadConfig({ ADMIN_PASSWORD: "long-enough", DIGEST_TIMEZONE: "Mars/Base" }).ok).toBe(
      false,
    );
    expect(loadConfig({ ADMIN_PASSWORD: "long-enough", PORT: "abc" }).ok).toBe(false);
  });
});
