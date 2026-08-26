/** Minimal structured logger. Avoids a dependency and keeps output greppable. */

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function envLevel(): LogLevel {
  const raw = (process.env.LOG_LEVEL ?? "info").toLowerCase();
  return raw in LEVEL_ORDER ? (raw as LogLevel) : "info";
}

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

function format(
  level: LogLevel,
  scope: Record<string, unknown>,
  message: string,
  fields?: Record<string, unknown>,
): string {
  const merged = { ...scope, ...fields };
  const parts = Object.entries(merged)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${serialize(value)}`);
  const suffix = parts.length > 0 ? ` ${parts.join(" ")}` : "";
  return `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}${suffix}`;
}

function serialize(value: unknown): string {
  if (value instanceof Error) return JSON.stringify(value.message);
  if (typeof value === "string") return /\s/.test(value) ? JSON.stringify(value) : value;
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return String(value);
}

function make(scope: Record<string, unknown>): Logger {
  const threshold = LEVEL_ORDER[envLevel()];

  const emit = (level: LogLevel, message: string, fields?: Record<string, unknown>) => {
    if (LEVEL_ORDER[level] < threshold) return;
    const line = format(level, scope, message, fields);
    if (level === "error" || level === "warn") process.stderr.write(`${line}\n`);
    else process.stdout.write(`${line}\n`);
  };

  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    child: (bindings) => make({ ...scope, ...bindings }),
  };
}

export const logger: Logger = make({});
