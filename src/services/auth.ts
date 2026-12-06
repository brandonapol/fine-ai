import { createHash, timingSafeEqual } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import type { Db } from "../db/client.js";
import {
  deleteExpiredSessions,
  deleteSession,
  findSession,
  insertSession,
} from "../db/repo.js";
import { newSecret } from "../ids.js";

export type Session = { readonly token: string; readonly csrfToken: string };

const sessionId = (token: string): string => createHash("sha256").update(token).digest("hex");

export const hashPassword = (password: string): Promise<string> => hash(password);

export const verifyPassword = async (passwordHash: string, candidate: string): Promise<boolean> => {
  try {
    return await verify(passwordHash, candidate);
  } catch {
    return false;
  }
};

export const createSession = (db: Db, now: Date, ttlDays: number): Session => {
  const token = newSecret();
  const csrfToken = newSecret();
  deleteExpiredSessions(db, now.toISOString());
  insertSession(db, {
    id: sessionId(token),
    csrfToken,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttlDays * 86400000).toISOString(),
  });
  return { token, csrfToken };
};

export const loadSession = (db: Db, token: string | undefined, now: Date): Session | null => {
  if (token === undefined || token === "") {
    return null;
  }
  const row = findSession(db, sessionId(token));
  return row === null || row.expiresAt <= now.toISOString()
    ? null
    : { token, csrfToken: row.csrfToken };
};

export const destroySession = (db: Db, token: string): void => {
  deleteSession(db, sessionId(token));
};

export const tokensMatch = (expected: string, actual: unknown): boolean => {
  if (typeof actual !== "string") {
    return false;
  }
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
};
