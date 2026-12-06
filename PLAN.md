# fine-ai MVP plan

## What it is

An async decision inbox. Agents file non-blocking decisions over REST or MCP and keep
working on a provisional default. One human owner works through the queue in a
mobile-first web UI and ratifies, overrides, or dismisses each one. Agents learn about
resolutions by polling or by a signed webhook. Nothing pushes to the human except an
optional once-a-day digest that only fires when `blocking` items are waiting.

## Architecture

One Node 22 process, one SQLite file, one Docker image.

```
agents ──REST /api──┐
agents ──MCP  /mcp──┤                       ┌── webhook worker ──> project webhookUrl
                    ├─ Hono app ─ services ─┤
owner ──UI (JSX)────┘        │              └── digest scheduler ─> ntfy / SMTP
                          Drizzle
                             │
                      SQLite /data/fine.db
```

- **Domain** is pure: types, zod schemas, state transitions, sorting, signing, scheduling
  maths. Every function takes `now` and ids as arguments and returns a `Result`.
- **Services** join domain functions to the database and are the only layer the HTTP,
  MCP, and UI edges call.
- **Edges** (HTTP handlers, MCP tools, webhook worker, digest scheduler, `server.ts`)
  own all I/O, timers, randomness, and the clock.

## Module layout

```
src/
  result.ts              Result<T, E> and helpers
  config.ts              env -> Config via zod
  ids.ts                 id and secret generation (edge: randomness)
  domain/
    decision.ts          Decision types, schemas, create/resolve/supersede, inbox sort
    project.ts           Project schema, slug rules
    apiKey.ts            key format, hashing, display prefix
    webhook.ts           payload, HMAC signature, verification, backoff schedule
    digest.ts            due-check and message building
    rateLimit.ts         pure fixed-window limiter
    markdown.ts          safe markdown rendering
  db/
    schema.ts            Drizzle tables
    client.ts            open + migrate
    repo.ts              row <-> domain mapping and queries
  services/
    decisions.ts         file, get, list, resolve, supersede
    projects.ts          projects, API keys, webhook config
    webhooks.ts          delivery queue worker with retry
    digest.ts            scheduler, ntfy and SMTP senders
    auth.ts              admin password, sessions, CSRF tokens
  http/
    app.ts               composes everything, /healthz, static assets
    api.ts               REST routes
    mcp.ts               MCP streamable HTTP endpoint
    apiAuth.ts           bearer API key middleware
    ui/                  session middleware, routes, JSX views
  client/app.ts          keyboard shortcuts (bundled by esbuild)
  public/                css, manifest, icons, service worker
  scripts/seed.ts        demo project and decisions
  server.ts              boot: config, db, migrations, workers, listen
drizzle/                 generated SQL migrations
tests/                   vitest: unit (domain) and integration (REST, MCP)
deploy/                  DigitalOcean docs, compose, Caddy, Litestream
```

## Data model

| Table                | Columns                                                                                                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects`           | id, name, slug (unique), webhook_url, webhook_secret, created_at, updated_at                                                                                                                                                    |
| `api_keys`           | id, project_id, label, key_hash (unique), key_prefix, created_at, last_used_at, revoked_at                                                                                                                                      |
| `decisions`          | id, project_id, agent_name, title, context, options (json), recommendation, provisional_choice, urgency, tags (json), links (json), status, resolution_choice, resolution_note, resolved_at, supersedes, created_at, updated_at |
| `webhook_deliveries` | id, decision_id, project_id, url, payload, status, attempts, next_attempt_at, last_error, created_at, updated_at                                                                                                                |
| `sessions`           | id (token hash), csrf_token, created_at, expires_at                                                                                                                                                                             |
| `settings`           | key, value                                                                                                                                                                                                                      |

Timestamps are UTC ISO-8601 strings, so they sort lexicographically.

## Decision lifecycle

```
            ┌─ choice == provisionalChoice ─> ratified
open ───────┼─ choice != provisionalChoice ─> overridden
            ├─ dismiss ─────────────────────> dismissed
            └─ agent supersedes ────────────> superseded (new decision is open)
```

Only `open` decisions can change state. Ratified, overridden, and dismissed are
"resolutions" and are what `/api/resolutions`, `check_resolutions`, and webhooks report.

## Auth

- Agents: `Authorization: Bearer fine_...`. Keys are random 256-bit values, stored as
  SHA-256 hashes, scoped to one project, revocable.
- Owner: `ADMIN_PASSWORD` hashed with argon2id at boot, session token in a secure
  HTTP-only SameSite=Lax cookie, synchronizer CSRF token on every form, in-memory
  rate limit on login.

## Build and ship

- `tsc` compiles the server, `esbuild` bundles the one client script.
- Multi-stage Dockerfile on `node:22-alpine`, non-root, port 8080, `/data` volume.
- CI: biome, typecheck, vitest on PRs. Image pushed to GHCR on main.
