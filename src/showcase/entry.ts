/**
 * Promoting a showcase post into the project's adopters list.
 *
 * The site validates this file in CI, so the same rules are enforced here.
 * A pull request that fails the project's own checks is worse than no pull
 * request: it lands review work on a maintainer instead of saving it.
 */

export interface AdopterEntry {
  name: string;
  category: string;
  context: string;
  url: string;
  /** GitHub org or user, used by the site to fetch an avatar at build time. */
  github?: string;
}

export class ShowcaseValidationError extends Error {}

/** Fields the site's validator accepts; anything else fails its check. */
const ALLOWED_FIELDS = ["name", "category", "context", "url", "icon", "github", "avatar", "logo"];

export interface ValidateOptions {
  categories: string[];
  existing: AdopterEntry[];
}

/**
 * Checks one proposed entry against the rules the site enforces.
 *
 * Every message names what to change rather than what is wrong, because these
 * are shown to whoever is filling in the form.
 */
export function validateEntry(entry: AdopterEntry, options: ValidateOptions): void {
  for (const field of ["name", "category", "context", "url"] as const) {
    if (!entry[field]?.trim()) {
      throw new ShowcaseValidationError(`${field} is required.`);
    }
  }

  if (!options.categories.includes(entry.category)) {
    throw new ShowcaseValidationError(
      `Category must be one of: ${options.categories.join(", ")}.`,
    );
  }

  if (!/[.!?]$/.test(entry.context.trim())) {
    throw new ShowcaseValidationError(
      "Context should be a complete sentence ending in a full stop, question mark, or exclamation mark.",
    );
  }

  if (!entry.url.startsWith("https://")) {
    throw new ShowcaseValidationError("URL must start with https://.");
  }

  const name = entry.name.trim().toLowerCase();
  if (options.existing.some((candidate) => candidate.name.trim().toLowerCase() === name)) {
    throw new ShowcaseValidationError(`${entry.name} is already listed.`);
  }

  const url = entry.url.trim();
  if (options.existing.some((candidate) => candidate.url.trim() === url)) {
    throw new ShowcaseValidationError("That URL is already listed for another adopter.");
  }

  if (entry.github && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(entry.github)) {
    throw new ShowcaseValidationError(`${entry.github} is not a valid GitHub account name.`);
  }
}

/**
 * Inserts an entry in case-insensitive name order, matching how the file is
 * already kept. Appending would work but would read as an unrelated change.
 */
export function insertEntry(existing: AdopterEntry[], entry: AdopterEntry): AdopterEntry[] {
  const next = [...existing];
  const key = entry.name.trim().toLowerCase();

  const index = next.findIndex((candidate) => candidate.name.trim().toLowerCase() > key);
  if (index === -1) next.push(entry);
  else next.splice(index, 0, entry);

  return next;
}

/**
 * Serializes the list the way the file is already written: tab indentation and
 * a trailing newline, so the diff is the added entry and nothing else.
 */
export function serialize(entries: AdopterEntry[]): string {
  return `${JSON.stringify(entries, null, "\t")}\n`;
}

export function parseAdopters(raw: string): AdopterEntry[] {
  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch {
    throw new ShowcaseValidationError("The adopters file is not valid JSON.");
  }

  if (!Array.isArray(document)) {
    throw new ShowcaseValidationError("The adopters file is not a JSON array.");
  }

  return document as AdopterEntry[];
}

/** Drops keys the site's validator would reject as unknown. */
export function stripUnknownFields(entry: Record<string, unknown>): AdopterEntry {
  const cleaned: Record<string, unknown> = {};

  for (const field of ALLOWED_FIELDS) {
    const value = entry[field];
    if (typeof value === "string" && value.trim()) cleaned[field] = value.trim();
  }

  return cleaned as unknown as AdopterEntry;
}

/**
 * Builds the entry, deliberately omitting `avatar`.
 *
 * The site's sync script downloads the avatar from the `github` field and
 * fills the path in, so a pull request never has to carry an image.
 */
export function buildEntry(input: {
  name: string;
  category: string;
  context: string;
  url: string;
  github?: string | null;
}): AdopterEntry {
  const entry: AdopterEntry = {
    name: input.name.trim(),
    category: input.category.trim(),
    context: input.context.trim(),
    url: input.url.trim(),
  };

  if (input.github?.trim()) entry.github = input.github.trim().replace(/^@/, "");

  return entry;
}
