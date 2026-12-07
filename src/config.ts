import { z } from "zod";
import { err, ok, type Result } from "./result.js";

const flag = (fallback: boolean) =>
  z
    .enum(["true", "false", "1", "0"])
    .default(fallback ? "true" : "false")
    .transform((value) => value === "true" || value === "1");

const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value === undefined || value === "" ? null : value));

const timeZone = z
  .string()
  .default("UTC")
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "Unknown IANA time zone");

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_PATH: z.string().min(1).default("/data/fine.db"),
  ADMIN_PASSWORD: z.string().min(8, "ADMIN_PASSWORD must be at least 8 characters"),
  PUBLIC_URL: optionalString.pipe(z.url({ protocol: /^https?$/ }).nullable()),
  COOKIE_SECURE: flag(true),
  TRUST_PROXY: flag(false),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(5),
  LOGIN_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).default(900),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(100).default(10000),
  DIGEST_HOUR: z.coerce.number().int().min(0).max(23).default(9),
  DIGEST_TIMEZONE: timeZone,
  DIGEST_NTFY_URL: optionalString.pipe(z.url({ protocol: /^https?$/ }).nullable()),
  DIGEST_NTFY_TOKEN: optionalString,
  SMTP_URL: optionalString.pipe(z.url({ protocol: /^smtps?$/ }).nullable()),
  DIGEST_EMAIL_FROM: optionalString,
  DIGEST_EMAIL_TO: optionalString,
});

export type Config = {
  readonly port: number;
  readonly host: string;
  readonly databasePath: string;
  readonly adminPassword: string;
  readonly publicUrl: string | null;
  readonly cookieSecure: boolean;
  readonly trustProxy: boolean;
  readonly sessionTtlDays: number;
  readonly loginRateLimit: { readonly limit: number; readonly windowMs: number };
  readonly webhookTimeoutMs: number;
  readonly digest: {
    readonly hour: number;
    readonly timeZone: string;
    readonly ntfyUrl: string | null;
    readonly ntfyToken: string | null;
    readonly smtpUrl: string | null;
    readonly emailFrom: string | null;
    readonly emailTo: string | null;
  };
};

export type ConfigIssue = { readonly path: string; readonly message: string };

export const formatIssues = (error: z.ZodError): readonly ConfigIssue[] =>
  error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));

export const loadConfig = (
  env: Record<string, string | undefined>,
): Result<Config, readonly ConfigIssue[]> => {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    return err(formatIssues(parsed.error));
  }
  const value = parsed.data;
  return ok({
    port: value.PORT,
    host: value.HOST,
    databasePath: value.DATABASE_PATH,
    adminPassword: value.ADMIN_PASSWORD,
    publicUrl: value.PUBLIC_URL === null ? null : value.PUBLIC_URL.replace(/\/+$/, ""),
    cookieSecure: value.COOKIE_SECURE,
    trustProxy: value.TRUST_PROXY,
    sessionTtlDays: value.SESSION_TTL_DAYS,
    loginRateLimit: {
      limit: value.LOGIN_RATE_LIMIT_MAX,
      windowMs: value.LOGIN_RATE_LIMIT_WINDOW_SECONDS * 1000,
    },
    webhookTimeoutMs: value.WEBHOOK_TIMEOUT_MS,
    digest: {
      hour: value.DIGEST_HOUR,
      timeZone: value.DIGEST_TIMEZONE,
      ntfyUrl: value.DIGEST_NTFY_URL,
      ntfyToken: value.DIGEST_NTFY_TOKEN,
      smtpUrl: value.SMTP_URL,
      emailFrom: value.DIGEST_EMAIL_FROM,
      emailTo: value.DIGEST_EMAIL_TO,
    },
  });
};

export const digestChannels = (config: Config): readonly ("ntfy" | "smtp")[] => [
  ...(config.digest.ntfyUrl === null ? [] : (["ntfy"] as const)),
  ...(config.digest.smtpUrl !== null && config.digest.emailTo !== null ? (["smtp"] as const) : []),
];
