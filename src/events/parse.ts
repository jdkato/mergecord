/**
 * Reading community events out of a project's own event list.
 *
 * The event files projects keep are written for humans: a date in one field
 * and a time range as prose in another. Discord needs two precise instants,
 * and an external event must have an end. Everything here is about crossing
 * that gap without guessing — an entry that cannot be read confidently is
 * reported and skipped rather than turned into an event at the wrong time.
 */

export interface EventWindow {
  start: Date;
  end: Date;
}

export interface ProjectEvent {
  /** Stable key for deduplication, derived from the URL or title and date. */
  key: string;
  title: string;
  host: string | null;
  location: string | null;
  url: string | null;
  window: EventWindow;
}

/** Separators seen between the two halves of a time range. */
const RANGE_SEPARATORS = /\s*(?:–|—|-|to)\s*/;

/** Time zones this can honour without a full time zone database. */
const UTC_LABELS = new Set(["UTC", "GMT", "Z", "UTC+0", "UTC+00:00"]);

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export class EventParseError extends Error {}

/**
 * Turns a date and a prose time range into a start and end instant.
 *
 * Only UTC is honoured. Interpreting a local time zone correctly needs rules
 * this has no access to, and an event announced an hour off is worse than one
 * that is skipped with a warning.
 */
export function parseEventWindow(
  date: string,
  time: string | null | undefined,
  defaultDurationMinutes = 60,
  endDate?: string | null,
): EventWindow {
  const day = parseDate(date);
  const lastDay = endDate?.trim() ? parseDate(endDate) : null;

  if (lastDay && lastDay.getTime() < day.getTime()) {
    throw new EventParseError(`End date ${JSON.stringify(endDate)} is before ${JSON.stringify(date)}`);
  }

  const spansDays = lastDay !== null && lastDay.getTime() > day.getTime();

  if (!time?.trim()) {
    // No time at all: start at midnight UTC, which at least puts it on the
    // right day. A multi-day entry runs to the end of its final day.
    if (spansDays) return { start: day, end: new Date(lastDay!.getTime() + DAY_MS - 1) };
    return { start: day, end: new Date(day.getTime() + defaultDurationMinutes * MINUTE_MS) };
  }

  const { text, isUtc } = stripZone(time);
  if (!isUtc) {
    throw new EventParseError(
      `Time ${JSON.stringify(time)} is not in UTC; only UTC times can be scheduled without ambiguity`,
    );
  }

  const parts = text.split(RANGE_SEPARATORS).filter((part) => part.trim().length > 0);
  const startClock = parseClock(parts[0]);

  // Explicitly null, not falsy: midnight is zero milliseconds past midnight.
  if (startClock === null) {
    throw new EventParseError(`Could not read a start time from ${JSON.stringify(time)}`);
  }

  const start = new Date(day.getTime() + startClock);
  const endClock = parts.length > 1 ? parseClock(parts[1]) : null;

  if (parts.length > 1 && endClock === null) {
    throw new EventParseError(`Could not read the end time from ${JSON.stringify(time)}`);
  }

  // A multi-day entry runs from the first day's start to the last day's end.
  // Discord can only show one continuous block, so a daily recurring window
  // becomes the whole span rather than the first day alone.
  if (spansDays) {
    const closing = endClock ?? startClock + defaultDurationMinutes * MINUTE_MS;
    return { start, end: new Date(lastDay!.getTime() + closing) };
  }

  if (endClock === null) {
    return { start, end: new Date(start.getTime() + defaultDurationMinutes * MINUTE_MS) };
  }

  // An end at or before the start means the session runs past midnight.
  const end =
    endClock > startClock
      ? new Date(day.getTime() + endClock)
      : new Date(day.getTime() + endClock + DAY_MS);

  return { start, end };
}

function parseDate(date: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) throw new EventParseError(`Expected a date like 2026-08-04, got ${JSON.stringify(date)}`);

  const [, year, month, day] = match;
  const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));

  // Date.UTC rolls over out-of-range values, so 2026-13-45 would silently
  // become a real date somewhere else entirely.
  if (
    parsed.getUTCFullYear() !== Number(year) ||
    parsed.getUTCMonth() !== Number(month) - 1 ||
    parsed.getUTCDate() !== Number(day)
  ) {
    throw new EventParseError(`${JSON.stringify(date)} is not a real date`);
  }

  return parsed;
}

/** Removes a trailing time zone label and reports whether it meant UTC. */
function stripZone(time: string): { text: string; isUtc: boolean } {
  const trimmed = time.trim();
  const match = /\s*\(?([A-Za-z]+(?:[+-]\d{1,2}(?::\d{2})?)?)\)?$/.exec(trimmed);

  if (!match) return { text: trimmed, isUtc: true };

  const label = match[1]!.toUpperCase();
  // A trailing AM/PM belongs to the clock, not to a zone.
  if (label === "AM" || label === "PM") return { text: trimmed, isUtc: true };

  return { text: trimmed.slice(0, match.index).trim(), isUtc: UTC_LABELS.has(label) };
}

/** Milliseconds past midnight for a `HH:MM` or `H:MM am/pm` clock time. */
function parseClock(raw: string | undefined): number | null {
  if (!raw) return null;

  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(raw.trim());
  if (!match) return null;

  let hours = Number(match[1]);
  const minutes = match[2] ? Number(match[2]) : 0;
  const meridiem = match[3]?.toLowerCase();

  if (minutes > 59) return null;

  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    if (meridiem === "pm" && hours !== 12) hours += 12;
    if (meridiem === "am" && hours === 12) hours = 0;
  } else if (hours > 23) {
    return null;
  }

  return (hours * 60 + minutes) * MINUTE_MS;
}

/** Narrows one entry from a project's event list. */
export function parseEvent(raw: unknown, defaultDurationMinutes = 60): ProjectEvent {
  if (typeof raw !== "object" || raw === null) {
    throw new EventParseError("Event entry is not an object");
  }

  const record = raw as Record<string, unknown>;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  const date = typeof record.date === "string" ? record.date : "";

  if (!title) throw new EventParseError("Event entry has no title");
  if (!date) throw new EventParseError(`Event ${JSON.stringify(title)} has no date`);

  const url = typeof record.url === "string" && record.url.trim() ? record.url.trim() : null;
  const window = parseEventWindow(
    date,
    typeof record.time === "string" ? record.time : null,
    defaultDurationMinutes,
    typeof record.endDate === "string" ? record.endDate : null,
  );

  return {
    // A URL identifies an event across edits to its title; without one the
    // title and date together are the best available key.
    key: url ?? `${title}|${date}`,
    title,
    host: typeof record.host === "string" && record.host.trim() ? record.host.trim() : null,
    location: typeof record.location === "string" && record.location.trim() ? record.location.trim() : null,
    url,
    window,
  };
}

export interface ParsedEvents {
  events: ProjectEvent[];
  /** Entries that could not be read, with the reason, for logging. */
  skipped: { entry: unknown; reason: string }[];
}

export function parseEvents(document: unknown, defaultDurationMinutes = 60): ParsedEvents {
  const items = Array.isArray(document)
    ? document
    : typeof document === "object" && document !== null && Array.isArray((document as { events?: unknown }).events)
      ? (document as { events: unknown[] }).events
      : null;

  if (!items) {
    throw new EventParseError("Event list is neither an array nor an object with an `events` array");
  }

  const result: ParsedEvents = { events: [], skipped: [] };

  for (const item of items) {
    try {
      result.events.push(parseEvent(item, defaultDurationMinutes));
    } catch (error) {
      result.skipped.push({
        entry: item,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  result.events.sort((a, b) => a.window.start.getTime() - b.window.start.getTime());
  return result;
}
