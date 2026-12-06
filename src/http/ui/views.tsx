import { raw } from "hono/html";
import type { Child, FC } from "hono/jsx";
import type { DeliveryRow } from "../../db/repo.js";
import type { ApiKey } from "../../domain/apiKey.js";
import { ageLabel, type Decision, findOption, type Status } from "../../domain/decision.js";
import { renderMarkdown } from "../../domain/markdown.js";
import type { Project } from "../../domain/project.js";

export type Chrome = {
  readonly assetVersion: string;
  readonly csrfToken: string;
  readonly openCount: number;
};

export type Filters = { readonly project?: string; readonly tag?: string };

export const filterQuery = (filters: Filters, extra: Record<string, string> = {}): string => {
  const params = new URLSearchParams({
    ...(filters.project === undefined ? {} : { project: filters.project }),
    ...(filters.tag === undefined ? {} : { tag: filters.tag }),
    ...extra,
  });
  const query = params.toString();
  return query === "" ? "" : `?${query}`;
};

const flashMessages: Record<string, string> = {
  ratified: "Fine. The agent's choice stands.",
  overridden: "Override recorded. The agent will be told.",
  dismissed: "Dismissed.",
  conflict: "That decision was already settled.",
  saved: "Saved.",
  revoked: "API key revoked.",
  rotated: "Webhook secret rotated.",
};

const statusLabels: Record<Status, string> = {
  open: "Open",
  ratified: "Fine",
  overridden: "Overridden",
  dismissed: "Dismissed",
  superseded: "Superseded",
};

const Head: FC<{ title: string; assetVersion: string }> = ({ title, assetVersion }) => (
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" content="#f6f4ef" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#151513" media="(prefers-color-scheme: dark)" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-title" content="fine" />
    <meta name="robots" content="noindex" />
    <meta name="htmx-config" content='{"includeIndicatorStyles":false}' />
    <title>{title}</title>
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" href="/static/icon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/static/icon-180.png" />
    <link rel="stylesheet" href={`/static/styles.css?v=${assetVersion}`} />
    <script src={`/static/htmx.min.js?v=${assetVersion}`} defer />
    <script src={`/static/app.js?v=${assetVersion}`} defer />
  </head>
);

const Flash: FC<{ code?: string }> = ({ code }) => {
  const message = code === undefined ? undefined : flashMessages[code];
  return message === undefined ? null : (
    <p class="flash" role="status">
      {message}
    </p>
  );
};

export const Layout: FC<{
  title: string;
  active: "inbox" | "resolved" | "settings";
  chrome: Chrome;
  flash?: string;
  children?: Child;
}> = ({ title, active, chrome, flash, children }) => (
  <html lang="en">
    <Head title={`${title} · fine`} assetVersion={chrome.assetVersion} />
    <body hx-boost="true">
      <header class="topbar">
        <a class="wordmark" href="/" data-nav="inbox">
          fine
        </a>
        <nav aria-label="Main">
          <a href="/" aria-current={active === "inbox" ? "page" : undefined}>
            Inbox
            {chrome.openCount > 0 ? <span class="badge">{chrome.openCount}</span> : null}
          </a>
          <a href="/resolved" aria-current={active === "resolved" ? "page" : undefined}>
            Resolved
          </a>
          <a href="/settings" aria-current={active === "settings" ? "page" : undefined}>
            Settings
          </a>
        </nav>
      </header>
      <main>
        <Flash code={flash} />
        {children}
      </main>
    </body>
  </html>
);

export const LoginPage: FC<{
  assetVersion: string;
  csrfToken: string;
  error?: string;
}> = ({ assetVersion, csrfToken, error }) => (
  <html lang="en">
    <Head title="Sign in · fine" assetVersion={assetVersion} />
    <body>
      <main class="login">
        <h1 class="wordmark">fine</h1>
        <p class="muted">The decision inbox for your agents.</p>
        {error === undefined ? null : (
          <p class="flash flash-error" role="alert">
            {error}
          </p>
        )}
        <form method="post" action="/login" class="stack">
          <input type="hidden" name="_csrf" value={csrfToken} />
          <label for="password">Password</label>
          <input
            id="password"
            name="password"
            type="password"
            autocomplete="current-password"
            required
            autofocus
          />
          <button type="submit" class="btn btn-fine">
            Sign in
          </button>
        </form>
      </main>
    </body>
  </html>
);

const Pill: FC<{ decision: Decision }> = ({ decision }) =>
  decision.status === "open" ? (
    <span class={`pill pill-${decision.urgency}`}>{decision.urgency}</span>
  ) : (
    <span class={`pill pill-${decision.status}`}>{statusLabels[decision.status]}</span>
  );

const Meta: FC<{ decision: Decision; project: Project | undefined; now: Date }> = ({
  decision,
  project,
  now,
}) => (
  <span class="meta">
    {project?.name ?? "Unknown project"} · {decision.agentName} ·{" "}
    <time datetime={decision.createdAt}>{ageLabel(decision.createdAt, now)}</time>
  </span>
);

const DecisionCard: FC<{
  decision: Decision;
  project: Project | undefined;
  now: Date;
  filters: Filters;
}> = ({ decision, project, now, filters }) => {
  const settled = decision.resolution?.choice ?? decision.provisionalChoice;
  const label = findOption(decision, settled)?.label ?? settled;
  return (
    <li>
      <a
        class="card"
        href={`/decisions/${decision.id}${filterQuery(filters)}`}
        data-row
        data-id={decision.id}
      >
        <span class="card-top">
          <Pill decision={decision} />
          <Meta decision={decision} project={project} now={now} />
        </span>
        <span class="card-title">{decision.title}</span>
        <span class="going">
          {decision.status === "open" ? "Going with " : "Settled on "}
          <strong>{label}</strong>
        </span>
        {decision.tags.length === 0 ? null : (
          <span class="tags">
            {decision.tags.map((tag) => (
              <span class="tag">{tag}</span>
            ))}
          </span>
        )}
      </a>
    </li>
  );
};

export const InboxPage: FC<{
  chrome: Chrome;
  decisions: readonly Decision[];
  projects: readonly Project[];
  tags: readonly string[];
  filters: Filters;
  now: Date;
  flash?: string;
}> = ({ chrome, decisions, projects, tags, filters, now, flash }) => {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const filtered = filters.project !== undefined || filters.tag !== undefined;
  return (
    <Layout title="Inbox" active="inbox" chrome={chrome} flash={flash}>
      <div class="page-head">
        <h1>Inbox</h1>
        {projects.length < 2 ? null : (
          <form
            method="get"
            action="/"
            class="filter-form"
            hx-get="/"
            hx-trigger="change"
            hx-target="#inbox"
            hx-select="#inbox"
            hx-swap="outerHTML"
            hx-push-url="true"
          >
            <label class="sr-only" for="project-filter">
              Project
            </label>
            <select id="project-filter" name="project">
              <option value="">All projects</option>
              {projects.map((project) => (
                <option value={project.slug} selected={filters.project === project.slug}>
                  {project.name}
                </option>
              ))}
            </select>
            {filters.tag === undefined ? null : (
              <input type="hidden" name="tag" value={filters.tag} />
            )}
            <noscript>
              <button type="submit" class="btn btn-small">
                Apply
              </button>
            </noscript>
          </form>
        )}
      </div>
      <section id="inbox">
        {tags.length === 0 ? null : (
          <nav class="chips" aria-label="Filter by tag">
            {tags.map((tag) => (
              <a
                class="chip"
                aria-current={filters.tag === tag ? "true" : undefined}
                href={`/${filterQuery({
                  project: filters.project,
                  tag: filters.tag === tag ? undefined : tag,
                })}`}
              >
                {tag}
              </a>
            ))}
          </nav>
        )}
        {decisions.length === 0 ? (
          <div class="empty">
            <p class="empty-title">{filtered ? "Nothing matches" : "All clear"}</p>
            <p class="muted">
              {filtered
                ? "No open decisions for this filter."
                : "No decisions are waiting. Your agents are getting on with it."}
            </p>
            {filtered ? (
              <a class="btn btn-small" href="/">
                Clear filters
              </a>
            ) : null}
          </div>
        ) : (
          <ol class="cards">
            {decisions.map((decision) => (
              <DecisionCard
                decision={decision}
                project={byId.get(decision.projectId)}
                now={now}
                filters={filters}
              />
            ))}
          </ol>
        )}
        <form id="quick" method="post" hidden>
          <input type="hidden" name="_csrf" value={chrome.csrfToken} />
          <input type="hidden" name="action" value="" />
          <input type="hidden" name="from" value="inbox" />
          <input type="hidden" name="project" value={filters.project ?? ""} />
          <input type="hidden" name="tag" value={filters.tag ?? ""} />
        </form>
      </section>
      <p class="keys muted">
        <kbd>j</kbd> <kbd>k</kbd> move · <kbd>o</kbd> open · <kbd>f</kbd> fine · <kbd>d</kbd>{" "}
        dismiss
      </p>
    </Layout>
  );
};

export const ResolvedPage: FC<{
  chrome: Chrome;
  decisions: readonly Decision[];
  projects: readonly Project[];
  now: Date;
}> = ({ chrome, decisions, projects, now }) => {
  const byId = new Map(projects.map((project) => [project.id, project]));
  return (
    <Layout title="Resolved" active="resolved" chrome={chrome}>
      <div class="page-head">
        <h1>Resolved</h1>
      </div>
      {decisions.length === 0 ? (
        <div class="empty">
          <p class="empty-title">Nothing yet</p>
          <p class="muted">Decisions you settle will show up here.</p>
        </div>
      ) : (
        <ol class="cards">
          {decisions.map((decision) => (
            <DecisionCard
              decision={decision}
              project={byId.get(decision.projectId)}
              now={now}
              filters={{}}
            />
          ))}
        </ol>
      )}
    </Layout>
  );
};

const Outcome: FC<{
  decision: Decision;
  supersededBy: Decision | null;
  deliveries: readonly DeliveryRow[];
}> = ({ decision, supersededBy, deliveries }) => {
  if (decision.status === "open") {
    return null;
  }
  const chosen = findOption(decision, decision.resolution?.choice ?? null);
  const latest = deliveries.at(-1);
  return (
    <aside class={`outcome outcome-${decision.status}`}>
      <p class="outcome-title">
        {decision.status === "ratified" ? `Fine: kept ${chosen?.label ?? ""}` : null}
        {decision.status === "overridden" ? `Overridden: switch to ${chosen?.label ?? ""}` : null}
        {decision.status === "dismissed" ? "Dismissed" : null}
        {decision.status === "superseded" ? "Superseded by the agent" : null}
      </p>
      {decision.resolution === null || decision.resolution.note === "" ? null : (
        <p class="outcome-note">{decision.resolution.note}</p>
      )}
      {supersededBy === null ? null : (
        <p>
          <a href={`/decisions/${supersededBy.id}`}>Replaced by: {supersededBy.title}</a>
        </p>
      )}
      {decision.resolution === null ? null : (
        <p class="muted small">
          <time datetime={decision.resolution.resolvedAt}>
            {decision.resolution.resolvedAt.slice(0, 16).replace("T", " ")} UTC
          </time>
          {latest === undefined
            ? null
            : ` · webhook ${latest.status} after ${latest.attempts} attempt${
                latest.attempts === 1 ? "" : "s"
              }`}
        </p>
      )}
    </aside>
  );
};

export const DecisionPage: FC<{
  chrome: Chrome;
  decision: Decision;
  project: Project | undefined;
  supersededBy: Decision | null;
  deliveries: readonly DeliveryRow[];
  previous: Decision | null;
  next: Decision | null;
  filters: Filters;
  now: Date;
  flash?: string;
}> = ({
  chrome,
  decision,
  project,
  supersededBy,
  deliveries,
  previous,
  next,
  filters,
  now,
  flash,
}) => {
  const open = decision.status === "open";
  const provisional = findOption(decision, decision.provisionalChoice);
  return (
    <Layout title={decision.title} active="inbox" chrome={chrome} flash={flash}>
      <article class={open ? "decision has-actionbar" : "decision"}>
        <div class="crumbs">
          <a href={`/${filterQuery(filters)}`} data-nav="inbox">
            Back to inbox
          </a>
          <span class="pager">
            {previous === null ? null : (
              <a href={`/decisions/${previous.id}${filterQuery(filters)}`} data-nav="previous">
                Previous
              </a>
            )}
            {next === null ? null : (
              <a href={`/decisions/${next.id}${filterQuery(filters)}`} data-nav="next">
                Next
              </a>
            )}
          </span>
        </div>
        <div class="card-top">
          <Pill decision={decision} />
          <Meta decision={decision} project={project} now={now} />
        </div>
        <h1 class="decision-title">{decision.title}</h1>
        <Outcome decision={decision} supersededBy={supersededBy} deliveries={deliveries} />
        {decision.context.trim() === "" ? null : (
          <div class="prose">{raw(renderMarkdown(decision.context))}</div>
        )}
        {decision.links.length === 0 ? null : (
          <ul class="links">
            {decision.links.map((link) => (
              <li>
                <a href={link} target="_blank" rel="noopener noreferrer nofollow">
                  {link.replace(/^https?:\/\//, "")}
                </a>
              </li>
            ))}
          </ul>
        )}
        <h2 class="section-title">Options</h2>
        <ol class="options">
          {decision.options.map((option) => {
            const isProvisional = option.key === decision.provisionalChoice;
            const isChosen = decision.resolution?.choice === option.key;
            return (
              <li
                class={[
                  "option",
                  isProvisional ? "is-provisional" : "",
                  isChosen ? "is-chosen" : "",
                ].join(" ")}
              >
                <div class="option-head">
                  <h3>{option.label}</h3>
                  <span class="option-flags">
                    {isProvisional ? (
                      <span class="flag flag-going">Agent is going with this</span>
                    ) : null}
                    {option.key === decision.recommendation ? (
                      <span class="flag">Recommended</span>
                    ) : null}
                    {isChosen ? <span class="flag flag-chosen">Your call</span> : null}
                  </span>
                </div>
                {option.tradeoffs.trim() === "" ? null : (
                  <div class="prose prose-small">{raw(renderMarkdown(option.tradeoffs))}</div>
                )}
                {open && !isProvisional ? (
                  <button
                    type="submit"
                    form="resolve"
                    name="action"
                    value={`choose:${option.key}`}
                    class="btn btn-override"
                    data-action="override"
                  >
                    Pick this instead
                  </button>
                ) : null}
              </li>
            );
          })}
        </ol>
        {open ? (
          <form
            id="resolve"
            method="post"
            action={`/decisions/${decision.id}/resolve`}
            class="resolve"
          >
            <input type="hidden" name="_csrf" value={chrome.csrfToken} />
            <input type="hidden" name="project" value={filters.project ?? ""} />
            <input type="hidden" name="tag" value={filters.tag ?? ""} />
            <label for="note">
              Note <span class="muted">optional, sent to the agent</span>
            </label>
            <textarea id="note" name="note" rows={2} maxlength={4000} />
            <div class="actionbar">
              <button
                type="submit"
                name="action"
                value="dismiss"
                class="btn btn-quiet"
                data-action="dismiss"
              >
                Dismiss
              </button>
              <button
                type="submit"
                name="action"
                value="ratify"
                class="btn btn-fine"
                data-action="fine"
              >
                Fine
                <span class="btn-sub">keep {provisional?.label ?? decision.provisionalChoice}</span>
              </button>
            </div>
          </form>
        ) : null}
        <p class="keys muted">
          <kbd>j</kbd> <kbd>k</kbd> next / previous · <kbd>f</kbd> fine · <kbd>o</kbd> override ·{" "}
          <kbd>d</kbd> dismiss · <kbd>u</kbd> inbox
        </p>
        <p class="muted small ident">{decision.id}</p>
      </article>
    </Layout>
  );
};

export type CreatedKeyNotice = {
  readonly plaintext: string;
  readonly label: string;
  readonly baseUrl: string;
};

const ProjectSection: FC<{
  project: Project;
  keys: readonly ApiKey[];
  csrfToken: string;
}> = ({ project, keys, csrfToken }) => (
  <section class="panel">
    <header class="panel-head">
      <h2>{project.name}</h2>
      <code>{project.slug}</code>
    </header>

    <h3>API keys</h3>
    {keys.length === 0 ? (
      <p class="muted">No keys yet. Create one per agent so each can be revoked on its own.</p>
    ) : (
      <ul class="keylist">
        {keys.map((key) => (
          <li class={key.revokedAt === null ? "" : "is-revoked"}>
            <span>
              <strong>{key.label}</strong>
              <span class="muted small">
                {" "}
                {key.keyPrefix}… ·{" "}
                {key.revokedAt !== null
                  ? "revoked"
                  : key.lastUsedAt === null
                    ? "never used"
                    : `last used ${key.lastUsedAt.slice(0, 10)}`}
              </span>
            </span>
            {key.revokedAt === null ? (
              <form method="post" action={`/settings/keys/${key.id}/revoke`} hx-boost="false">
                <input type="hidden" name="_csrf" value={csrfToken} />
                <button type="submit" class="btn btn-small btn-danger">
                  Revoke
                </button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    )}
    <form
      method="post"
      action={`/settings/projects/${project.id}/keys`}
      class="inline-form"
      hx-boost="false"
    >
      <input type="hidden" name="_csrf" value={csrfToken} />
      <label class="sr-only" for={`label-${project.id}`}>
        Key label
      </label>
      <input
        id={`label-${project.id}`}
        name="label"
        placeholder="Label, e.g. saddle-worker-3"
        required
        maxlength={120}
      />
      <button type="submit" class="btn btn-small">
        Create key
      </button>
    </form>

    <h3>Webhook</h3>
    <p class="muted small">
      Resolved decisions are POSTed here, signed with HMAC-SHA256. Leave empty to rely on polling.
    </p>
    <form
      method="post"
      action={`/settings/projects/${project.id}/webhook`}
      class="inline-form"
      hx-boost="false"
    >
      <input type="hidden" name="_csrf" value={csrfToken} />
      <label class="sr-only" for={`webhook-${project.id}`}>
        Webhook URL
      </label>
      <input
        id={`webhook-${project.id}`}
        name="webhookUrl"
        type="url"
        inputmode="url"
        placeholder="https://example.com/hooks/fine"
        value={project.webhookUrl ?? ""}
      />
      <button type="submit" class="btn btn-small">
        Save
      </button>
    </form>
    <details class="secret">
      <summary>Signing secret</summary>
      <code class="block">{project.webhookSecret}</code>
      <form
        method="post"
        action={`/settings/projects/${project.id}/rotate-secret`}
        hx-boost="false"
      >
        <input type="hidden" name="_csrf" value={csrfToken} />
        <button type="submit" class="btn btn-small btn-danger">
          Rotate secret
        </button>
      </form>
    </details>
  </section>
);

export const SettingsPage: FC<{
  chrome: Chrome;
  projects: readonly Project[];
  keys: readonly ApiKey[];
  digestEnabled: boolean;
  digestChannels: readonly string[];
  digestHour: number;
  digestTimeZone: string;
  createdKey?: CreatedKeyNotice;
  error?: string;
  flash?: string;
}> = ({
  chrome,
  projects,
  keys,
  digestEnabled,
  digestChannels,
  digestHour,
  digestTimeZone,
  createdKey,
  error,
  flash,
}) => (
  <Layout title="Settings" active="settings" chrome={chrome} flash={flash}>
    <div class="page-head">
      <h1>Settings</h1>
    </div>
    {error === undefined ? null : (
      <p class="flash flash-error" role="alert">
        {error}
      </p>
    )}
    {createdKey === undefined ? null : (
      <section class="panel panel-notice">
        <h2>New API key for {createdKey.label}</h2>
        <p>Copy it now. It is stored hashed and will not be shown again.</p>
        <code class="block">{createdKey.plaintext}</code>
        <p class="muted small">Connect Claude Code:</p>
        <code class="block">
          {`claude mcp add --transport http fine-ai ${createdKey.baseUrl}/mcp --header "Authorization: Bearer ${createdKey.plaintext}"`}
        </code>
      </section>
    )}

    {projects.map((project) => (
      <ProjectSection
        project={project}
        keys={keys.filter((key) => key.projectId === project.id)}
        csrfToken={chrome.csrfToken}
      />
    ))}

    <section class="panel">
      <h2>New project</h2>
      <form method="post" action="/settings/projects" class="inline-form" hx-boost="false">
        <input type="hidden" name="_csrf" value={chrome.csrfToken} />
        <label class="sr-only" for="project-name">
          Project name
        </label>
        <input id="project-name" name="name" placeholder="Project name" required maxlength={120} />
        <button type="submit" class="btn btn-small">
          Create project
        </button>
      </form>
    </section>

    <section class="panel">
      <h2>Daily digest</h2>
      <p class="muted">
        At most one message a day, at {String(digestHour).padStart(2, "0")}:00 {digestTimeZone}, and
        only when blocking decisions are waiting. Everything else stays quiet.
      </p>
      <p class="small">
        {digestChannels.length === 0
          ? "No delivery channel is configured. Set DIGEST_NTFY_URL or SMTP_URL and DIGEST_EMAIL_TO in the environment."
          : `Delivers via ${digestChannels.join(" and ")}.`}
      </p>
      <form method="post" action="/settings/digest" hx-boost="false">
        <input type="hidden" name="_csrf" value={chrome.csrfToken} />
        <input type="hidden" name="enabled" value={digestEnabled ? "false" : "true"} />
        <p>
          Digest is <strong>{digestEnabled ? "on" : "off"}</strong>.
        </p>
        <button type="submit" class="btn btn-small">
          {digestEnabled ? "Turn off" : "Turn on"}
        </button>
      </form>
    </section>

    <form method="post" action="/logout" class="logout" hx-boost="false">
      <input type="hidden" name="_csrf" value={chrome.csrfToken} />
      <button type="submit" class="btn btn-quiet">
        Sign out
      </button>
    </form>
  </Layout>
);
