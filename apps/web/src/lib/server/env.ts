import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

let cachedDotEnv: Record<string, string> | null = null;

export function getServerEnv(name: string) {
  return process.env[name] ?? readLocalDotEnv()[name];
}

function readLocalDotEnv() {
  if (cachedDotEnv && process.env.NODE_ENV === "production") {
    return cachedDotEnv;
  }

  const cwd = process.cwd();
  const candidates = uniquePaths([
    resolve(cwd, "..", "..", ".env"),
    resolve(cwd, "..", "..", ".env.local"),
    resolve(cwd, ".env"),
    resolve(cwd, ".env.local"),
    resolve(cwd, "apps", "web", ".env"),
    resolve(cwd, "apps", "web", ".env.local"),
  ]);
  const values: Record<string, string> = {};

  for (const filePath of candidates) {
    if (!existsSync(filePath)) {
      continue;
    }

    Object.assign(values, parseDotEnv(readFileSync(filePath, "utf8")));
  }

  if (process.env.NODE_ENV === "production") {
    cachedDotEnv = values;
  }

  return values;
}

function parseDotEnv(content: string) {
  const values: Record<string, string> = {};

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) {
      continue;
    }

    values[match[1]] = unquote(match[2].trim());
  }

  return values;
}

function unquote(value: string) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

function uniquePaths(paths: string[]) {
  return Array.from(new Set(paths.map((path) => join(path))));
}
