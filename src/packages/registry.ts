import type { GitHubClient } from "../github/client.js";
import { logger } from "../util/logger.js";

/**
 * The package registry.
 *
 * Many projects keep a machine-readable list of community packages, plugins,
 * or styles. Vale's is `library.json` in vale-cli/packages. Reading it lets
 * the bot recognize the people who maintain those packages, which merged pull
 * request counts never see.
 */

export interface RegistryEntry {
  name: string;
  description: string | null;
  homepage: string | null;
  url: string | null;
  tags: string[];
  /** GitHub owner the package is published from, when it can be determined. */
  owner: string | null;
  /** `owner/repo` the package is published from. */
  repository: string | null;
}

const log = logger.child({ component: "packages" });

/**
 * Pulls the GitHub owner and repository out of a package URL.
 *
 * Registry entries point at a release asset, so the owner is the account that
 * publishes the package. The homepage is a weaker fallback: it may be a
 * documentation site rather than a repository.
 */
export function extractRepository(url: string | null | undefined): { owner: string; repo: string } | null {
  if (!url) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");

  if (host === "github.com") {
    const [owner, repo] = parsed.pathname.split("/").filter(Boolean);
    if (owner && repo) return { owner, repo: repo.replace(/\.git$/, "") };
    return null;
  }

  // A GitHub Pages site identifies the owner but not the repository.
  if (host.endsWith(".github.io")) {
    const owner = host.slice(0, -".github.io".length);
    const [repo] = parsed.pathname.split("/").filter(Boolean);
    if (owner && repo) return { owner, repo };
    return null;
  }

  return null;
}

/** Narrows one registry record, tolerating fields a project may not use. */
export function parseEntry(raw: unknown): RegistryEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;

  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!name) return null;

  const url = typeof record.url === "string" ? record.url : null;
  const homepage = typeof record.homepage === "string" ? record.homepage : null;

  // The release URL is the stronger signal; the homepage may be a docs site.
  const repository = extractRepository(url) ?? extractRepository(homepage);

  return {
    name,
    description: typeof record.description === "string" ? record.description.trim() || null : null,
    homepage,
    url,
    tags: Array.isArray(record.tags)
      ? record.tags.filter((tag): tag is string => typeof tag === "string" && tag.length > 0)
      : [],
    owner: repository?.owner ?? null,
    repository: repository ? `${repository.owner}/${repository.repo}` : null,
  };
}

export function parseRegistry(document: unknown): RegistryEntry[] {
  // Accept either a bare array or an object wrapping one, since projects
  // structure these files differently.
  const items = Array.isArray(document)
    ? document
    : typeof document === "object" && document !== null && Array.isArray((document as { packages?: unknown }).packages)
      ? (document as { packages: unknown[] }).packages
      : null;

  if (!items) {
    throw new Error("Registry is neither an array nor an object with a `packages` array");
  }

  return items
    .map(parseEntry)
    .filter((entry): entry is RegistryEntry => entry !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Reads the registry file from GitHub. */
export async function fetchRegistry(
  github: GitHubClient,
  options: { repository: string; path: string },
): Promise<RegistryEntry[]> {
  const raw = await github.getFileContents(options.repository, options.path);

  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`Registry at ${options.repository}/${options.path} is not valid JSON`);
  }

  const entries = parseRegistry(document);
  log.info("Read package registry", { entries: entries.length, repository: options.repository });

  return entries;
}

/**
 * Counts packages per GitHub owner, lowercased for matching against identity
 * links.
 *
 * One repository can publish several packages — Vale's `vale-at-red-hat`
 * provides three — so an owner's count is packages, not repositories.
 * Excluded owners are dropped entirely: the project's own organization
 * publishes most of its packages, and Package Author is meant to recognize
 * the wider ecosystem rather than the maintainers themselves.
 */
export function countByOwner(entries: RegistryEntry[], excludeOwners: string[] = []): Map<string, number> {
  const excluded = new Set(excludeOwners.map((owner) => owner.toLowerCase()));
  const counts = new Map<string, number>();

  for (const entry of entries) {
    if (!entry.owner) continue;

    const owner = entry.owner.toLowerCase();
    if (excluded.has(owner)) continue;

    counts.set(owner, (counts.get(owner) ?? 0) + 1);
  }

  return counts;
}
