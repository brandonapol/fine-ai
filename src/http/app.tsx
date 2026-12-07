import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { AppContext } from "../context.js";
import { createApi } from "./api.js";
import { createMcp } from "./mcp.js";
import type { StaticAssets } from "./static.js";
import { createUi } from "./ui/routes.js";

export const createApp = (ctx: AppContext, assets: StaticAssets) => {
  const app = new Hono();

  const serve = (name: string, cacheControl: string) => {
    const asset = assets.files.get(name);
    return asset === undefined
      ? new Response("Not found", { status: 404 })
      : new Response(new Uint8Array(asset.body), {
          headers: {
            "content-type": asset.contentType,
            "cache-control": cacheControl,
            "x-content-type-options": "nosniff",
          },
        });
  };

  app.get("/healthz", (c) => {
    try {
      ctx.db.run(sql`select 1`);
      return c.json({ status: "ok" });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });

  app.get("/static/:name", (c) =>
    serve(
      c.req.param("name"),
      c.req.query("v") === undefined
        ? "public, max-age=3600"
        : "public, max-age=31536000, immutable",
    ),
  );

  app.get("/manifest.webmanifest", () => serve("manifest.webmanifest", "public, max-age=3600"));

  app.route("/api", createApi(ctx));
  app.route("/mcp", createMcp(ctx));
  app.route("/", createUi(ctx, assets.version));

  return app;
};
