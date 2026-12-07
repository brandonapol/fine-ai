import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";

export type StaticAsset = { readonly body: Buffer; readonly contentType: string };
export type StaticAssets = {
  readonly files: ReadonlyMap<string, StaticAsset>;
  readonly version: string;
};

const contentTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
};

const readDirectory = (directory: string): readonly (readonly [string, StaticAsset])[] =>
  existsSync(directory)
    ? readdirSync(directory)
        .filter((name) => statSync(join(directory, name)).isFile())
        .map(
          (name) =>
            [
              name,
              {
                body: readFileSync(join(directory, name)),
                contentType: contentTypes[extname(name)] ?? "application/octet-stream",
              },
            ] as const,
        )
    : [];

export const loadStaticAssets = (directories: readonly string[]): StaticAssets => {
  const files = new Map([...directories].reverse().flatMap(readDirectory));
  const digest = createHash("sha256");
  for (const name of [...files.keys()].sort()) {
    digest.update(name).update(files.get(name)?.body ?? "");
  }
  return { files, version: digest.digest("hex").slice(0, 12) };
};

export const emptyAssets: StaticAssets = { files: new Map(), version: "dev" };
