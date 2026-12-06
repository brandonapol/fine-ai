import { getConnInfo } from "@hono/node-server/conninfo";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { secureHeaders } from "hono/secure-headers";
import { digestChannels } from "../../config.js";
import type { AppContext } from "../../context.js";
import {
  findDecision,
  findProjectBySlug,
  findSupersededBy,
  listApiKeys,
  listDeliveriesForDecision,
  listOpenDecisions,
  listProjects,
  listRecentlyClosed,
} from "../../db/repo.js";
import {
  collectTags,
  type Decision,
  filterInbox,
  neighbours,
  sortInbox,
} from "../../domain/decision.js";
import { clearRateLimit, emptyRateState, hitRateLimit } from "../../domain/rateLimit.js";
import { newSecret } from "../../ids.js";
import {
  createSession,
  destroySession,
  loadSession,
  type Session,
  tokensMatch,
  verifyPassword,
} from "../../services/auth.js";
import { resolve } from "../../services/decisions.js";
import { isDigestEnabled, setDigestEnabled } from "../../services/digest.js";
import type { ServiceError } from "../../services/errors.js";
import {
  createApiKey,
  createProject,
  revokeKey,
  rotateWebhookSecret,
  setWebhookUrl,
} from "../../services/projects.js";
import { baseUrlFor } from "../present.js";
import {
  type Chrome,
  type CreatedKeyNotice,
  DecisionPage,
  type Filters,
  filterQuery,
  InboxPage,
  LoginPage,
  ResolvedPage,
  SettingsPage,
} from "./views.js";

type UiEnv = { Variables: { session: Session; form: Record<string, unknown> } };

const sessionCookie = "fine_session";
const loginCsrfCookie = "fine_login_csrf";

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const optional = (value: unknown): string | undefined => {
  const trimmed = text(value).trim();
  return trimmed === "" ? undefined : trimmed;
};

const describeError = (error: ServiceError): string =>
  error.kind === "validation" && error.issues.length > 0
    ? error.issues.map((issue) => issue.message).join(". ")
    : error.message;

const toAction = (action: string, note: string): unknown => {
  if (action.startsWith("choose:")) {
    return { kind: "choose", choice: action.slice("choose:".length), note };
  }
  return { kind: action, note };
};

export const createUi = (ctx: AppContext, assetVersion: string) => {
  const ui = new Hono<UiEnv>();
  const limiter = { state: emptyRateState };

  const cookieOptions = {
    httpOnly: true,
    secure: ctx.config.cookieSecure,
    sameSite: "Lax",
    path: "/",
  } as const;

  const clientAddress = (c: Context): string => {
    if (ctx.config.trustProxy) {
      const forwarded = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
      if (forwarded !== undefined && forwarded !== "") {
        return forwarded;
      }
    }
    try {
      return getConnInfo(c).remote.address ?? "unknown";
    } catch {
      return "unknown";
    }
  };

  const chromeFor = (session: Session): Chrome => ({
    assetVersion,
    csrfToken: session.csrfToken,
    openCount: listOpenDecisions(ctx.db).length,
  });

  const filtersFrom = (project: unknown, tag: unknown): Filters => ({
    project: optional(project),
    tag: optional(tag),
  });

  const openQueue = (filters: Filters): readonly Decision[] => {
    const project =
      filters.project === undefined ? null : findProjectBySlug(ctx.db, filters.project);
    return sortInbox(
      filterInbox(listOpenDecisions(ctx.db), {
        projectId: filters.project === undefined ? undefined : (project?.id ?? "none"),
        tag: filters.tag,
      }),
    );
  };

  const settingsPage = (
    session: Session,
    c: Context,
    extra: { createdKey?: CreatedKeyNotice; error?: string; flash?: string } = {},
  ) => (
    <SettingsPage
      chrome={chromeFor(session)}
      projects={listProjects(ctx.db)}
      keys={listApiKeys(ctx.db)}
      digestEnabled={isDigestEnabled(ctx.db)}
      digestChannels={digestChannels(ctx.config)}
      digestHour={ctx.config.digest.hour}
      digestTimeZone={ctx.config.digest.timeZone}
      createdKey={extra.createdKey}
      error={extra.error}
      flash={extra.flash ?? optional(c.req.query("flash"))}
    />
  );

  ui.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        objectSrc: ["'none'"],
      },
      referrerPolicy: "same-origin",
    }),
  );

  ui.get("/login", (c) => {
    if (loadSession(ctx.db, getCookie(c, sessionCookie), ctx.now()) !== null) {
      return c.redirect("/");
    }
    const csrfToken = getCookie(c, loginCsrfCookie) ?? newSecret();
    setCookie(c, loginCsrfCookie, csrfToken, { ...cookieOptions, maxAge: 3600 });
    return c.html(<LoginPage assetVersion={assetVersion} csrfToken={csrfToken} />);
  });

  ui.post("/login", async (c) => {
    const form = await c.req.parseBody();
    const csrfToken = getCookie(c, loginCsrfCookie) ?? "";
    const fail = (message: string, status: 400 | 401 | 403 | 429) =>
      c.html(
        <LoginPage assetVersion={assetVersion} csrfToken={csrfToken} error={message} />,
        status,
      );
    const address = clientAddress(c);
    const rate = hitRateLimit(
      limiter.state,
      address,
      ctx.now().getTime(),
      ctx.config.loginRateLimit,
    );
    limiter.state = rate.state;
    if (!rate.allowed) {
      c.header("retry-after", String(Math.ceil(rate.retryAfterMs / 1000)));
      return fail("Too many attempts. Try again later.", 429);
    }
    if (csrfToken === "" || !tokensMatch(csrfToken, form._csrf)) {
      return fail("The form expired. Please try again.", 403);
    }
    if (!(await verifyPassword(ctx.adminPasswordHash, text(form.password)))) {
      return fail("Wrong password.", 401);
    }
    limiter.state = clearRateLimit(limiter.state, address);
    const session = createSession(ctx.db, ctx.now(), ctx.config.sessionTtlDays);
    setCookie(c, sessionCookie, session.token, {
      ...cookieOptions,
      maxAge: ctx.config.sessionTtlDays * 86400,
    });
    deleteCookie(c, loginCsrfCookie, { path: "/" });
    return c.redirect("/", 303);
  });

  const requireSession = createMiddleware<UiEnv>(async (c, next) => {
    const session = loadSession(ctx.db, getCookie(c, sessionCookie), ctx.now());
    if (session === null) {
      return c.redirect("/login");
    }
    c.set("session", session);
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const form = await c.req.parseBody();
      if (!tokensMatch(session.csrfToken, form._csrf)) {
        return c.text("Invalid CSRF token", 403);
      }
      c.set("form", form);
    }
    return next();
  });

  ui.use("*", requireSession);

  ui.post("/logout", (c) => {
    destroySession(ctx.db, c.get("session").token);
    deleteCookie(c, sessionCookie, { path: "/" });
    return c.redirect("/login", 303);
  });

  ui.get("/", (c) => {
    const filters = filtersFrom(c.req.query("project"), c.req.query("tag"));
    const projects = listProjects(ctx.db);
    const projectId = projects.find((project) => project.slug === filters.project)?.id;
    const scoped = filterInbox(listOpenDecisions(ctx.db), {
      projectId: filters.project === undefined ? undefined : (projectId ?? "none"),
    });
    return c.html(
      <InboxPage
        chrome={chromeFor(c.get("session"))}
        decisions={openQueue(filters)}
        projects={projects}
        tags={collectTags(scoped)}
        filters={filters}
        now={ctx.now()}
        flash={optional(c.req.query("flash"))}
      />,
    );
  });

  ui.get("/resolved", (c) =>
    c.html(
      <ResolvedPage
        chrome={chromeFor(c.get("session"))}
        decisions={listRecentlyClosed(ctx.db, 100)}
        projects={listProjects(ctx.db)}
        now={ctx.now()}
      />,
    ),
  );

  ui.get("/decisions/:id", (c) => {
    const decision = findDecision(ctx.db, c.req.param("id"));
    if (decision === null) {
      return c.notFound();
    }
    const filters = filtersFrom(c.req.query("project"), c.req.query("tag"));
    const around =
      decision.status === "open"
        ? neighbours(openQueue(filters), decision.id)
        : { previous: null, next: null };
    return c.html(
      <DecisionPage
        chrome={chromeFor(c.get("session"))}
        decision={decision}
        project={listProjects(ctx.db).find((project) => project.id === decision.projectId)}
        supersededBy={
          decision.status === "superseded" ? findSupersededBy(ctx.db, decision.id) : null
        }
        deliveries={listDeliveriesForDecision(ctx.db, decision.id)}
        previous={around.previous}
        next={around.next}
        filters={filters}
        now={ctx.now()}
        flash={optional(c.req.query("flash"))}
      />,
    );
  });

  ui.post("/decisions/:id/resolve", (c) => {
    const form = c.get("form");
    const id = c.req.param("id");
    const filters = filtersFrom(form.project, form.tag);
    const around = neighbours(openQueue(filters), id);
    const resolved = resolve(ctx.db, id, toAction(text(form.action), text(form.note)), ctx.now());
    if (!resolved.ok) {
      return resolved.error.kind === "not_found"
        ? c.notFound()
        : c.redirect(`/decisions/${id}${filterQuery(filters, { flash: "conflict" })}`, 303);
    }
    ctx.wakeWebhooks();
    const flash = { flash: resolved.value.status };
    const upNext = around.next ?? around.previous;
    return c.redirect(
      form.from === "inbox" || upNext === null
        ? `/${filterQuery(filters, flash)}`
        : `/decisions/${upNext.id}${filterQuery(filters, flash)}`,
      303,
    );
  });

  ui.get("/settings", (c) => c.html(settingsPage(c.get("session"), c)));

  ui.post("/settings/digest", (c) => {
    setDigestEnabled(ctx.db, c.get("form").enabled === "true");
    return c.redirect("/settings?flash=saved", 303);
  });

  ui.post("/settings/projects", (c) => {
    const created = createProject(ctx.db, { name: text(c.get("form").name) }, ctx.now());
    return created.ok
      ? c.redirect("/settings?flash=saved", 303)
      : c.html(settingsPage(c.get("session"), c, { error: describeError(created.error) }), 400);
  });

  ui.post("/settings/projects/:id/webhook", (c) => {
    const saved = setWebhookUrl(
      ctx.db,
      c.req.param("id"),
      { webhookUrl: text(c.get("form").webhookUrl) },
      ctx.now(),
    );
    return saved.ok
      ? c.redirect("/settings?flash=saved", 303)
      : c.html(settingsPage(c.get("session"), c, { error: describeError(saved.error) }), 400);
  });

  ui.post("/settings/projects/:id/rotate-secret", (c) => {
    const rotated = rotateWebhookSecret(ctx.db, c.req.param("id"), ctx.now());
    return rotated.ok ? c.redirect("/settings?flash=rotated", 303) : c.notFound();
  });

  ui.post("/settings/projects/:id/keys", (c) => {
    const created = createApiKey(
      ctx.db,
      c.req.param("id"),
      { label: text(c.get("form").label) },
      ctx.now(),
    );
    if (!created.ok) {
      return c.html(
        settingsPage(c.get("session"), c, { error: describeError(created.error) }),
        400,
      );
    }
    c.header("cache-control", "no-store");
    return c.html(
      settingsPage(c.get("session"), c, {
        createdKey: {
          plaintext: created.value.plaintext,
          label: created.value.apiKey.label,
          baseUrl: baseUrlFor(ctx.config, c.req.url),
        },
      }),
    );
  });

  ui.post("/settings/keys/:id/revoke", (c) => {
    revokeKey(ctx.db, c.req.param("id"), ctx.now());
    return c.redirect("/settings?flash=revoked", 303);
  });

  return ui;
};
