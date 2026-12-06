import { createMiddleware } from "hono/factory";
import type { AppContext } from "../context.js";
import { parseBearer } from "../domain/apiKey.js";
import { type ApiPrincipal, authenticateApiKey } from "../services/projects.js";

export type ApiEnv = { Variables: { principal: ApiPrincipal } };

export const requireApiKey = (ctx: AppContext) =>
  createMiddleware<ApiEnv>(async (c, next) => {
    const token = parseBearer(c.req.header("authorization"));
    const principal = token === null ? null : authenticateApiKey(ctx.db, token, ctx.now());
    if (principal === null) {
      return c.json(
        { error: { code: "unauthorized", message: "Missing, invalid, or revoked API key" } },
        401,
        { "www-authenticate": 'Bearer realm="fine-ai"' },
      );
    }
    c.set("principal", principal);
    return next();
  });
