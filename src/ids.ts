import { randomBytes } from "node:crypto";

const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";

export const newId = (prefix: string): string =>
  `${prefix}_${Array.from(randomBytes(12), (byte) => alphabet[byte & 31]).join("")}`;

export const newSecret = (bytes = 32): string => randomBytes(bytes).toString("base64url");
