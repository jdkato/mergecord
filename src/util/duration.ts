/**
 * Parses human-friendly durations ("15m", "1h", "30s") into milliseconds so
 * schedules can be expressed readably in config.
 */

const UNIT_MS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

export class DurationParseError extends Error {}

export function parseDuration(input: string): number {
  const match = /^(\d+)\s*(s|m|h|d)$/i.exec(input.trim());
  if (!match) {
    throw new DurationParseError(
      `Invalid duration ${JSON.stringify(input)}; expected a form like "30s", "15m", "1h", or "1d"`,
    );
  }
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  if (amount <= 0) {
    throw new DurationParseError(`Duration ${JSON.stringify(input)} must be greater than zero`);
  }
  return amount * UNIT_MS[unit]!;
}
