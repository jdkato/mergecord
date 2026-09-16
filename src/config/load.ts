import { readFile } from "node:fs/promises";

import { parse as parseYaml } from "yaml";
import { z } from "zod";

import { ConfigError, configSchema, normalize, type MergecordConfig } from "./schema.js";

/**
 * Expands `${VAR}` and `${VAR:-fallback}` references in a single string.
 *
 * Applied to parsed values rather than to raw file text, so that a `${...}`
 * written inside a YAML comment is left alone.
 */
export function interpolate(source: string, env: NodeJS.ProcessEnv = process.env): string {
  return source.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name: string, fallback?: string) => {
    const value = env[name];
    if (value !== undefined && value !== "") return value;
    if (fallback !== undefined) return fallback;
    throw new ConfigError(
      `Config references environment variable ${JSON.stringify(name)}, which is not set. ` +
        `Set it, or give it a default with \${${name}:-default}.`,
    );
  });
}

/** Recursively expands environment references in every string in the document. */
export function interpolateValues(value: unknown, env: NodeJS.ProcessEnv = process.env): unknown {
  if (typeof value === "string") return interpolate(value, env);
  if (Array.isArray(value)) return value.map((entry) => interpolateValues(entry, env));

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, interpolateValues(entry, env)]),
    );
  }

  return value;
}

/** Renders zod issues as a config-shaped error rather than a stack trace. */
function describe(error: z.ZodError): string {
  const lines = error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `  - ${path}: ${issue.message}`;
  });
  return `Invalid configuration:\n${lines.join("\n")}`;
}

export function parseConfig(source: string, env: NodeJS.ProcessEnv = process.env): MergecordConfig {
  let document: unknown;
  try {
    document = parseYaml(source);
  } catch (cause) {
    throw new ConfigError(`Could not parse config as YAML: ${(cause as Error).message}`);
  }

  if (document === null || typeof document !== "object") {
    throw new ConfigError("Config file is empty or is not a YAML mapping");
  }

  const result = configSchema.safeParse(interpolateValues(document, env));
  if (!result.success) throw new ConfigError(describe(result.error));

  return normalize(result.data);
}

/**
 * Reads the configuration from a file, or from a URL when `path` is one.
 *
 * A project that keeps its configuration in its own repository can point
 * CONFIG_PATH at the raw file there and skip copying it to the server; the
 * bot reads it once at startup, like a file, so a bad edit still fails at
 * the next restart rather than mid-run.
 */
export async function loadConfig(
  path: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<MergecordConfig> {
  return parseConfig(await readSource(path, fetchImpl), env);
}

const URL_PATTERN = /^https?:\/\//i;

async function readSource(path: string, fetchImpl: typeof fetch): Promise<string> {
  if (!URL_PATTERN.test(path)) {
    try {
      return await readFile(path, "utf8");
    } catch (cause) {
      throw new ConfigError(`Could not read config file at ${path}: ${(cause as Error).message}`);
    }
  }

  let response: Response;
  try {
    response = await fetchImpl(path, {
      headers: { accept: "application/yaml, text/yaml, text/plain" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (cause) {
    throw new ConfigError(`Could not fetch config from ${path}: ${(cause as Error).message}`);
  }
  if (!response.ok) {
    throw new ConfigError(`Could not fetch config from ${path}: ${response.status} ${response.statusText}`);
  }
  return response.text();
}
