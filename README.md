# fine-ai

fine-ai is an async decision inbox for autonomous coding agents: agents file non-blocking
decisions, keep working on a provisional default, and you ratify or override them later,
usually from your phone. Nothing pushes at you; the inbox is pull-based, with one optional
daily digest that only fires when something is marked blocking.

## Quickstart

```sh
mkdir -p data
docker run -d --name fine-ai \
  -p 8080:8080 \
  -v ./data:/data \
  -e ADMIN_PASSWORD='pick-a-long-password' \
  ghcr.io/brandonapol/fine-ai
```

Open <http://localhost:8080> and sign in with the password.

Then either create a project and an API key under **Settings**, or load demo data:

```sh
docker exec fine-ai node dist/scripts/seed.js
```

The seed script creates a `demo` project with a handful of realistic decisions and prints an
API key once.

Notes:

- The container runs as uid 1000. `./data` must be writable by that user, which is why the
  quickstart creates it first. If Docker created the directory as root, run
  `sudo chown 1000:1000 data`.
- The session cookie is `Secure` by default. Browsers accept that on `http://localhost`, but
  not on a plain-HTTP LAN address. For that case add `-e COOKIE_SECURE=false`, or better, put
  it behind TLS (see [deploy/README.md](deploy/README.md)).
- Every option is an environment variable, documented in [.env.example](.env.example).

## How it works

1. An agent hits a judgment call. It files a decision with the options it considered, the
   one it recommends, and the `provisionalChoice` it is going ahead with.
2. The call returns immediately. The agent keeps working and records the decision id in its
   notes or commit message.
3. You open the inbox whenever you like. Decisions are sorted by urgency, then age. For each
   one you tap **Fine** (ratify), pick a different option (override), or dismiss it, with an
   optional note.
4. The agent finds out by polling `GET /api/resolutions` / `check_resolutions`, or through a
   signed webhook, and follows up on overrides.

Urgency is `someday`, `soon`, or `blocking`. It only affects sort order and the digest.

Keyboard shortcuts on desktop: `j` / `k` move, `o` open or override, `f` fine, `d` dismiss,
`u` back to the inbox.

## REST API

All requests use a project-scoped API key: `Authorization: Bearer fine_...`.

| Method | Path                                            | Purpose                                     |
| ------ | ----------------------------------------------- | ------------------------------------------- |
| `POST` | `/api/decisions`                                | File a decision. Returns `201` immediately. |
| `GET`  | `/api/decisions/:id`                            | Fetch one decision.                         |
| `GET`  | `/api/decisions?status=&since=&project=&limit=` | List decisions, oldest update first.        |
| `GET`  | `/api/resolutions?since=<iso>&limit=`           | Decisions resolved after `since`.           |

File a decision:

```sh
export FINE_URL=http://localhost:8080
export FINE_KEY=fine_your_key_here

curl -sS "$FINE_URL/api/decisions" \
  -H "Authorization: Bearer $FINE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "SQLite or Postgres for the job queue?",
    "context": "Volume is a few hundred jobs a day. I started on **SQLite**.",
    "options": [
      { "key": "sqlite", "label": "SQLite table", "tradeoffs": "No new infrastructure." },
      { "key": "postgres", "label": "Postgres", "tradeoffs": "Scales, but adds a database." }
    ],
    "recommendation": "sqlite",
    "provisionalChoice": "sqlite",
    "urgency": "soon",
    "tags": ["database"],
    "links": ["https://github.com/acme/shop/pull/420"]
  }'
```

The response contains the stored decision, including its `id` and a `url` to the inbox page.
`agentName` defaults to the label of the API key. To replace an open decision, file a new one
with `"supersedes": "<old id>"`.

Poll for resolutions:

```sh
curl -sS "$FINE_URL/api/resolutions?since=2026-01-01T00:00:00Z" \
  -H "Authorization: Bearer $FINE_KEY"
```

```json
{
  "resolutions": [
    {
      "id": "dec_3k9f0q2m7x1b",
      "status": "overridden",
      "provisionalChoice": "sqlite",
      "resolution": {
        "choice": "postgres",
        "note": "We will need replicas by spring.",
        "resolvedAt": "2026-03-01T12:02:00.000Z"
      }
    }
  ],
  "nextSince": "2026-03-01T12:02:00.000Z"
}
```

Pass `nextSince` as `since` on the next poll. `status` is `ratified` (your provisional choice
stands), `overridden` (switch to `resolution.choice`), or `dismissed` (no opinion, carry on).

Errors look like `{ "error": { "code": "validation", "message": "...", "issues": [...] } }`
with status `400`, `401`, `403`, `404`, or `409`.

## MCP

The same API key works against a streamable HTTP MCP server at `/mcp`.

```sh
claude mcp add --transport http fine-ai https://fine.example.com/mcp \
  --header "Authorization: Bearer fine_your_key_here"
```

Tools:

| Tool                                  | What it does                                |
| ------------------------------------- | ------------------------------------------- |
| `file_decision`                       | Files a decision and returns immediately.   |
| `check_resolutions(since)`            | Lists decisions resolved since a timestamp. |
| `get_decision(id)`                    | Fetches one decision.                       |
| `supersede_decision(id, newDecision)` | Replaces an open decision with a new one.   |

The tool descriptions tell the agent to file, keep going with its provisional choice, and
record the decision id in its notes or commit messages.

## Webhooks

Set a webhook URL per project in **Settings**. When a decision is resolved, fine-ai sends:

```
POST <your url>
Content-Type: application/json
X-Fine-Event: decision.resolved
X-Fine-Delivery: whd_...
X-Fine-Timestamp: 1772366520
X-Fine-Signature: sha256=<hex>
```

```json
{
  "event": "decision.resolved",
  "project": { "id": "prj_...", "slug": "demo", "name": "Demo" },
  "decision": {
    "id": "dec_...",
    "status": "overridden",
    "resolution": { "choice": "postgres", "note": "", "resolvedAt": "..." }
  }
}
```

The signature is HMAC-SHA256 over `<timestamp>.<raw body>` using the project's signing
secret. Any 2xx response counts as delivered. Failures are retried after 5 seconds, 30
seconds, 2 minutes, and 10 minutes, then abandoned and logged.

Verify it in TypeScript:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export const verifyFineWebhook = (input: {
  secret: string;
  rawBody: string;
  timestamp: string | undefined;
  signature: string | undefined;
  toleranceSeconds?: number;
}): boolean => {
  const { secret, rawBody, timestamp, signature, toleranceSeconds = 300 } = input;
  if (timestamp === undefined || signature === undefined) {
    return false;
  }
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > toleranceSeconds) {
    return false;
  }
  const expected = Buffer.from(
    `sha256=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`,
  );
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
};
```

For example, in a Hono handler:

```ts
app.post("/hooks/fine", async (c) => {
  const rawBody = await c.req.text();
  const valid = verifyFineWebhook({
    secret: process.env.FINE_WEBHOOK_SECRET ?? "",
    rawBody,
    timestamp: c.req.header("x-fine-timestamp"),
    signature: c.req.header("x-fine-signature"),
  });
  if (!valid) {
    return c.text("bad signature", 401);
  }
  const { decision } = JSON.parse(rawBody);
  return c.text("ok");
});
```

Always verify against the raw request body, not a re-serialised object.

## Daily digest

Off by default. Turn it on in **Settings** after configuring a channel with `DIGEST_NTFY_URL`
or `SMTP_URL` plus `DIGEST_EMAIL_TO`. Once a day at `DIGEST_HOUR` in `DIGEST_TIMEZONE` it
checks for open `blocking` decisions and sends one message if there are any. Otherwise it
stays silent.

## Install on your phone

Open the site in Safari or Chrome and choose **Add to Home Screen**. It launches standalone.

## Development

Requires Node 22.

```sh
npm install
cp .env.example .env
ADMIN_PASSWORD=dev-password DATABASE_PATH=./data/fine.db COOKIE_SECURE=false npm run dev
```

| Command               | What it does                                            |
| --------------------- | ------------------------------------------------------- |
| `npm run dev`         | Run the server with reload.                             |
| `npm run seed`        | Load demo data into `DATABASE_PATH`.                    |
| `npm run lint`        | Biome lint and format check.                            |
| `npm run typecheck`   | Strict TypeScript for the server and the client script. |
| `npm test`            | Vitest unit and integration tests on in-memory SQLite.  |
| `npm run build`       | Compile to `dist/`.                                     |
| `npm run db:generate` | Generate a migration after editing `src/db/schema.ts`.  |

Architecture and data model are described in [PLAN.md](PLAN.md). Judgment calls made while
building the MVP are logged in [DECISIONS.md](DECISIONS.md).

## Deploy

See [deploy/README.md](deploy/README.md) for a DigitalOcean Droplet with a block volume,
Caddy for TLS, and optional Litestream backups to Spaces.
