import type { DocsResult } from "../gitbook/client.js";
import { logger } from "../util/logger.js";

/**
 * Algolia DocSearch, as an alternative documentation search backend.
 *
 * Projects whose docs site runs DocSearch already have a crawled index with
 * public search-only credentials — they ship in the site's own JavaScript.
 * Searching that index needs no GitBook token, and its hits carry the public
 * site URLs directly, so there is nothing to map.
 */

/** Matches the GitBook limit so /docs behaves the same on either backend. */
export const MAX_QUERY_LENGTH = 512;

/** DocSearch records describe their place in the page as a heading ladder. */
interface Hit {
  url?: string;
  content?: string | null;
  hierarchy?: Record<string, string | null>;
  _snippetResult?: { content?: { value?: string } };
}

interface QueryResponse {
  hits?: Hit[];
}

export class AlgoliaDocsClient {
  private readonly appId: string;
  private readonly searchKey: string;
  private readonly index: string;
  private readonly log = logger.child({ component: "algolia" });

  constructor(options: { appId: string; searchKey: string; index: string }) {
    this.appId = options.appId;
    this.searchKey = options.searchKey;
    this.index = options.index;
  }

  async search(query: string, limit = 5): Promise<DocsResult[]> {
    const trimmed = query.trim().slice(0, MAX_QUERY_LENGTH);
    if (!trimmed) return [];

    const url = `https://${this.appId}-dsn.algolia.net/1/indexes/${encodeURIComponent(this.index)}/query`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "x-algolia-application-id": this.appId,
        "x-algolia-api-key": this.searchKey,
        "content-type": "application/json",
      },
      // DocSearch indexes one record per section; distinct collapses them so
      // five results mean five pages, not one page five times. The snippet is
      // asked for explicitly: raw `content` is whatever text matched, which
      // for a keyword hit is a single useless word.
      body: JSON.stringify({
        query: trimmed,
        hitsPerPage: limit,
        distinct: true,
        attributesToSnippet: ["content:30"],
        snippetEllipsisText: "…",
      }),
    });

    if (!response.ok) {
      throw new Error(`Algolia search failed with ${response.status} ${response.statusText}`);
    }

    const body = (await response.json()) as QueryResponse;
    const results = parseHits(body.hits ?? [], limit);

    this.log.debug("Searched documentation", { query: trimmed, results: results.length });
    return results;
  }
}

/** Narrows DocSearch hits into the shape /docs renders. */
export function parseHits(hits: Hit[], limit: number): DocsResult[] {
  const results: DocsResult[] = [];

  for (const hit of hits) {
    if (!hit.url) continue;

    // The deepest filled heading is the title; everything above it is the
    // breadcrumb, exactly how DocSearch's own UI presents a hit.
    const ladder = ["lvl0", "lvl1", "lvl2", "lvl3", "lvl4", "lvl5", "lvl6"]
      .map((level) => hit.hierarchy?.[level])
      .filter((value): value is string => Boolean(value));
    const title = ladder.at(-1);
    if (!title) continue;

    results.push({
      title,
      path: pathOf(hit.url),
      excerpt: cleanSnippet(hit._snippetResult?.content?.value) ?? hit.content?.trim() ?? null,
      ancestors: ladder.slice(0, -1),
      appUrl: hit.url,
    });

    if (results.length === limit) break;
  }

  return results;
}

/**
 * Snippets arrive as HTML: matches wrapped in <em>, entities escaped. Discord
 * wants markdown, so the emphasis becomes bold and the entities become
 * characters again.
 */
export function cleanSnippet(value: string | null | undefined): string | null {
  if (!value) return null;

  const text = value
    .replace(/<span class="[^"]*highlight[^"]*">([^<]*)<\/span>/g, "**$1**")
    .replace(/<\/?em>/g, "**")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();

  return text || null;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname.replace(/^\/+/, "");
  } catch {
    return "";
  }
}
