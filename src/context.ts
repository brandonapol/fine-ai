import type { Config } from "./config.js";
import type { Db } from "./db/client.js";

export type AppContext = {
  readonly db: Db;
  readonly config: Config;
  readonly now: () => Date;
  readonly adminPasswordHash: string;
  readonly wakeWebhooks: () => void;
};
