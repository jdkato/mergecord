import { logger } from "../util/logger.js";

/**
 * GitBook full-text search.
 *
 * Community members ask questions that the documentation already answers.
 * This turns "it's in the docs somewhere" into a link, without anybody
 * leaving Discord.
 */

const API_BASE = "https://api.gitbook.com/v1";

/** GitBook rejects anything longer. */
export const MAX_QUERY_LENGTH = 512;

export interface DocsResult {
  title: string;
  /** Page path within the space, used to build a public URL. */
  path: string;
  /** Best matching excerpt, when the API returned a section match. */
  excerpt: string | null;
  /** Breadcrumb of ancestor page titles, outermost first. */
  ancestors: string[];
  /** The GitBook application URL, used only as a fallback. */
  appUrl: string | null;
}

/** What /docs needs from a search backend; GitBook and Algolia both provide it. */
export interface DocsSearch {
  search(query: string, limit?: number): Promise<DocsResult[]>;
}

interface SearchResponse {
  count?: number;
  items?: {
    title?: string;
    description?: string;
    path?: string;
    ancestors?: { title?: string }[];
    sections?: { title?: string; body?: string; path?: string; urls?: { app?: string } }[];
    urls?: { app?: string };
  }[];
}

export class GitBookClient {
  private readonly token: string;
  private readonly spaceId: string;
  private readonly log = logger.child({ component: "gitbook" });

  constructor(options: { token: string; spaceId: string }) {
    this.token = options.token;
    this.spaceId = options.spaceId;
  }

  async search(query: string, limit = 5): Promise<DocsResult[]> {
    const trimmed = query.trim().slice(0, MAX_QUERY_LENGTH);
    if (!trimmed) return [];

    const url = new URL(`${API_BASE}/spaces/${encodeURIComponent(this.spaceId)}/search`);
    url.searchParams.set("query", trimmed);
    url.searchParams.set("limit", String(limit));

    const response = await fetch(url, {
      headers: { authorization: `Bearer ${this.token}`, accept: "application/json" },
    });

    if (!response.ok) {
      throw new Error(`GitBook search failed with ${response.status} ${response.statusText}`);
    }

    const body = (await response.json()) as SearchResponse;
    const results = parseResults(body, limit);

    this.log.debug("Searched documentation", { query: trimmed, results: results.length });
    return results;
  }
}

/** Narrows the API response, tolerating fields the docs mark optional. */
export function parseResults(body: SearchResponse, limit: number): DocsResult[] {
  return (body.items ?? [])
    .filter((item) => Boolean(item.title))
    .slice(0, limit)
    .map((item) => {
      // A section match carries the actual matching text; the page-level
      // description is a weaker fallback.
      const section = item.sections?.find((candidate) => Boolean(candidate.body?.trim()));

      return {
        title: item.title!,
        path: item.path ?? "",
        excerpt: section?.body?.trim() || item.description?.trim() || null,
        ancestors: (item.ancestors ?? [])
          .map((ancestor) => ancestor.title)
          .filter((title): title is string => Boolean(title)),
        appUrl: item.urls?.app ?? null,
      };
    });
}

/**
 * Builds a link a community member can actually open.
 *
 * The search API only returns `urls.app`, which points into the GitBook
 * application rather than the published site. Anyone without edit access
 * would hit a wall, so a configured public site URL is preferred and the app
 * URL is used only when there is nothing better.
 */
export function publicUrl(result: DocsResult, siteUrl: string | null): string | null {
  if (siteUrl && result.path) {
    const base = siteUrl.replace(/\/+$/, "");
    const path = result.path.replace(/^\/+/, "");
    return `${base}/${path}`;
  }

  return result.appUrl;
}
