import { EventParseError, parseEventWindow } from "./parse.js";

/**
 * Adding an event to the project's own event list.
 *
 * The list in git is the source of truth, exactly as it is for the showcase
 * and the FAQ: the command produces a pull request against it, and the event
 * reaches Discord through the ordinary sync once a maintainer merges. Nothing
 * here writes to Discord directly, so an event cannot exist in one place and
 * not the other.
 */

/** The shape an entry takes in the event file — written for humans. */
export interface EventFileEntry {
  title: string;
  host?: string;
  date: string;
  time?: string;
  location?: string;
  url?: string;
}

export class EventValidationError extends Error {}

/** Narrows the raw file into entries; anything else is a malformed list. */
export function parseEventList(content: string): EventFileEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new EventValidationError("The event file is not valid JSON.");
  }

  if (!Array.isArray(parsed)) {
    throw new EventValidationError("The event file is not a JSON array.");
  }
  return parsed as EventFileEntry[];
}

/**
 * Builds a new entry from modal input, dropping the fields left blank.
 */
export function buildEventEntry(input: {
  title: string;
  date: string;
  time: string;
  host: string;
  url: string;
}): EventFileEntry {
  const entry: EventFileEntry = {
    title: input.title.trim(),
    date: input.date.trim(),
    location: "Online",
  };

  if (input.host.trim()) entry.host = input.host.trim();
  if (input.time.trim()) entry.time = input.time.trim();
  if (input.url.trim()) entry.url = input.url.trim();

  return entry;
}

/**
 * Validates an entry the way the sync will read it, so a mistake surfaces in
 * the modal reply rather than as a skipped event after the merge.
 */
export function validateEventEntry(
  entry: EventFileEntry,
  existing: EventFileEntry[],
  defaultDurationMinutes: number,
): void {
  if (!entry.title) throw new EventValidationError("The event needs a title.");

  try {
    parseEventWindow(entry.date, entry.time ?? null, defaultDurationMinutes);
  } catch (error) {
    if (error instanceof EventParseError) throw new EventValidationError(error.message);
    throw error;
  }

  if (entry.url && !/^https:\/\//.test(entry.url)) {
    throw new EventValidationError("The link must be an https:// URL.");
  }

  const duplicate = existing.find(
    (candidate) =>
      (entry.url && candidate.url === entry.url) ||
      (candidate.title.toLowerCase() === entry.title.toLowerCase() && candidate.date === entry.date),
  );
  if (duplicate) {
    throw new EventValidationError(
      `The list already has ${JSON.stringify(duplicate.title)} on ${duplicate.date}.`,
    );
  }
}

/** Inserts in date order, so the file reads as a calendar. */
export function insertEvent(existing: EventFileEntry[], entry: EventFileEntry): EventFileEntry[] {
  const events = [...existing, entry];
  return events.sort((a, b) => a.date.localeCompare(b.date));
}

/** Matches the file's existing style: tab-indented, trailing newline. */
export function serializeEvents(events: EventFileEntry[]): string {
  return `${JSON.stringify(events, null, "\t")}\n`;
}
