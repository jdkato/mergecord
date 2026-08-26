import { logger } from "../util/logger.js";

/**
 * Open Collective's public GraphQL API. No credentials are required for the
 * member data the bot reads, though supplying an API key raises rate limits.
 *
 * Only the fields needed to establish sponsorship status are requested. Email
 * addresses are never fetched: matching happens through the GitHub handle a
 * backer has published on their Open Collective profile, or through their
 * Open Collective slug, both of which are already public.
 */

const API_URL = "https://api.opencollective.com/graphql/v2";

export interface OpenCollectiveMember {
  /** Open Collective account ID, stable across slug changes. */
  accountId: string;
  slug: string;
  /** The backer's own display name — "GitBook" rather than "gitbook". */
  name: string | null;
  /** GitHub login when the backer has linked a GitHub profile. */
  githubLogin: string | null;
  monthlyAmountCents: number;
  isActive: boolean;
  /** False for incognito contributions, which are counted but never named. */
  isPublic: boolean;
}

interface OrdersResponse {
  collective: {
    orders: {
      totalCount: number;
      nodes: {
        frequency: string | null;
        amount: { valueInCents: number } | null;
        fromAccount: {
          id: string;
          slug: string;
          name: string | null;
          isIncognito?: boolean;
          socialLinks: { type: string; url: string }[] | null;
        } | null;
      }[];
    };
  } | null;
}

/**
 * Active subscriptions, not members. A recurring contribution on Open
 * Collective does not need a named tier, so a backer's tier says nothing
 * about whether they are currently giving — and `Member.isActive` stays true
 * for one-time donors long after the fact. The orders connection is the one
 * place that actually answers "who is giving right now, and how much".
 */
const ORDERS_QUERY = `
  query CollectiveSubscriptions($slug: String!, $limit: Int!, $offset: Int!) {
    collective(slug: $slug) {
      orders(status: ACTIVE, onlyActiveSubscriptions: true, limit: $limit, offset: $offset) {
        totalCount
        nodes {
          frequency
          amount { valueInCents }
          fromAccount {
            id
            slug
            name
            # Only an individual can contribute incognito; an organization
            # always gives under its own name.
            ... on Individual { isIncognito }
            socialLinks { type url }
          }
        }
      }
    }
  }
`;

export class OpenCollectiveClient {
  private readonly slug: string;
  private readonly apiKey: string | null;
  private readonly log = logger.child({ component: "opencollective" });

  constructor(slug: string, apiKey: string | null = null) {
    this.slug = slug;
    this.apiKey = apiKey;
  }

  private async query<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.apiKey ? { "api-key": this.apiKey } : {}),
      },
      body: JSON.stringify({ query, variables }),
    });

    if (!response.ok) {
      throw new Error(`Open Collective responded with ${response.status} ${response.statusText}`);
    }

    const body = (await response.json()) as { data?: T; errors?: { message: string }[] };
    if (body.errors?.length) {
      throw new Error(`Open Collective query failed: ${body.errors.map((e) => e.message).join("; ")}`);
    }
    if (!body.data) throw new Error("Open Collective returned no data");

    return body.data;
  }

  /** Everyone with an active recurring contribution to the collective. */
  async listMembers(): Promise<OpenCollectiveMember[]> {
    const members: OpenCollectiveMember[] = [];
    const limit = 100;
    let offset = 0;
    let total = Infinity;

    while (offset < total) {
      const data = await this.query<OrdersResponse>(ORDERS_QUERY, {
        slug: this.slug,
        limit,
        offset,
      });

      const connection = data.collective?.orders;
      if (!connection) break;

      total = connection.totalCount;

      for (const node of connection.nodes) {
        if (!node.fromAccount) continue;
        members.push({
          accountId: node.fromAccount.id,
          slug: node.fromAccount.slug,
          name: node.fromAccount.name,
          githubLogin: extractGithubLogin(node.fromAccount.socialLinks),
          monthlyAmountCents: monthlyValue(node),
          isActive: true,
          isPublic: node.fromAccount.isIncognito !== true,
        });
      }

      if (connection.nodes.length === 0) break;
      offset += limit;
    }

    this.log.info("Fetched Open Collective subscriptions", { count: members.length });
    return members;
  }
}

/** Normalizes a subscription to a monthly figure so providers compare on equal terms. */
export function monthlyValue(node: {
  frequency: string | null;
  amount: { valueInCents: number } | null;
}): number {
  const amount = node.amount?.valueInCents ?? 0;
  if (amount === 0) return 0;

  switch (node.frequency) {
    case "MONTHLY":
      return amount;
    case "YEARLY":
      return Math.round(amount / 12);
    default:
      // One-time contributions carry no recurring monthly value.
      return 0;
  }
}

export function extractGithubLogin(socialLinks: { type: string; url: string }[] | null): string | null {
  if (!socialLinks) return null;

  for (const link of socialLinks) {
    if (link.type !== "GITHUB") continue;
    const match = /github\.com\/([A-Za-z0-9-]+)/i.exec(link.url);
    if (match) return match[1]!;
  }

  return null;
}
