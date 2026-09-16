import { ConfigError } from "./schema.js";

/**
 * Secrets and deployment settings, kept out of the version-controlled YAML.
 */
export interface Secrets {
  discordToken: string;
  discordApplicationId: string;
  githubToken: string;
  githubOAuth: { clientId: string; clientSecret: string } | null;
  githubWebhookSecret: string | null;
  /** Public origin the OAuth callback is reachable at, e.g. https://bot.example.org */
  publicUrl: string | null;
  httpPort: number;
  /** Interface the HTTP server binds. Unset = every interface (what a container needs). */
  httpHost: string | null;
  databasePath: string;
  configPath: string;
  /** Null when documentation search is not configured. */
  gitbookToken: string | null;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === "") {
    throw new ConfigError(`Missing required environment variable ${name}`);
  }
  return value.trim();
}

function optional(env: NodeJS.ProcessEnv, name: string): string | null {
  const value = env[name];
  return value === undefined || value.trim() === "" ? null : value.trim();
}

export function loadSecrets(env: NodeJS.ProcessEnv = process.env): Secrets {
  const clientId = optional(env, "GITHUB_OAUTH_CLIENT_ID");
  const clientSecret = optional(env, "GITHUB_OAUTH_CLIENT_SECRET");

  if ((clientId === null) !== (clientSecret === null)) {
    throw new ConfigError(
      "GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET must be set together; " +
        "account linking is disabled unless both are present",
    );
  }

  const portRaw = optional(env, "PORT") ?? "3000";
  const httpPort = Number(portRaw);
  if (!Number.isInteger(httpPort) || httpPort < 0 || httpPort > 65535) {
    throw new ConfigError(`PORT must be a valid port number, got ${JSON.stringify(portRaw)}`);
  }

  return {
    discordToken: required(env, "DISCORD_TOKEN"),
    discordApplicationId: required(env, "DISCORD_APPLICATION_ID"),
    githubToken: required(env, "GITHUB_TOKEN"),
    githubOAuth: clientId && clientSecret ? { clientId, clientSecret } : null,
    githubWebhookSecret: optional(env, "GITHUB_WEBHOOK_SECRET"),
    publicUrl: optional(env, "PUBLIC_URL")?.replace(/\/+$/, "") ?? null,
    httpPort,
    httpHost: optional(env, "HOST") ?? null,
    databasePath: optional(env, "DATABASE_PATH") ?? "./mergecord.db",
    configPath: optional(env, "CONFIG_PATH") ?? "./config/mergecord.yml",
    gitbookToken: optional(env, "GITBOOK_TOKEN"),
  };
}
