import { createHash } from "node:crypto";
import { z } from "zod";

export type ApiKey = {
  readonly id: string;
  readonly projectId: string;
  readonly label: string;
  readonly keyPrefix: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
};

export const apiKeyPrefix = "fine_";

export const newApiKeySchema = z.object({
  label: z.string().trim().min(1).max(120),
});

export const formatApiKey = (secret: string): string => `${apiKeyPrefix}${secret}`;

export const hashApiKey = (key: string): string => createHash("sha256").update(key).digest("hex");

export const displayPrefix = (key: string): string => key.slice(0, apiKeyPrefix.length + 6);

export const parseBearer = (header: string | undefined): string | null => {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  const token = match?.[1];
  return token?.startsWith(apiKeyPrefix) ? token : null;
};

export const isActive = (key: ApiKey): boolean => key.revokedAt === null;
