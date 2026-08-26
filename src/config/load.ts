import { readFile } from "node:fs/promises";

import { parse as parseYaml } from "yaml";
import { z } from "zod";

import { ConfigError, configSchema, normalize, type ForgecordConfig } from "./schema.js";

/**
 * Expands `${VAR}` and `${VAR:-fallback}` references inside string scalars so
 * that a committed config can point at deployment-specific values without
 * hardcoding them.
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

/** Renders zod issues as a config-shaped error rather than a stack trace. */
function describe(error: z.ZodError): string {
  const lines = error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `  - ${path}: ${issue.message}`;
  });
  return `Invalid configuration:\n${lines.join("\n")}`;
}

export function parseConfig(source: string, env: NodeJS.ProcessEnv = process.env): ForgecordConfig {
  const expanded = interpolate(source, env);

  let document: unknown;
  try {
    document = parseYaml(expanded);
  } catch (cause) {
    throw new ConfigError(`Could not parse config as YAML: ${(cause as Error).message}`);
  }

  if (document === null || typeof document !== "object") {
    throw new ConfigError("Config file is empty or is not a YAML mapping");
  }

  const result = configSchema.safeParse(document);
  if (!result.success) throw new ConfigError(describe(result.error));

  return normalize(result.data);
}

export async function loadConfig(path: string, env: NodeJS.ProcessEnv = process.env): Promise<ForgecordConfig> {
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (cause) {
    throw new ConfigError(`Could not read config file at ${path}: ${(cause as Error).message}`);
  }
  return parseConfig(source, env);
}
