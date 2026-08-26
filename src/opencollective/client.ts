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
  /** GitHub login when the backer has linked a GitHub profile. */
  githubLogin: string | null;
  monthlyAmountCents: number;
  isActive: boolean;
}

interface MembersResponse {
  collective: {
    members: {
      totalCount: number;
      nodes: {
        role: string;
        since: string | null;
        tier: { interval: string | null; amount: { valueInCents: number } | null } | null;
        totalDonations: { valueInCents: number } | null;
        account: {
          id: string;
          slug: string;
          socialLinks: { type: string; url: string }[] | null;
        } | null;
      }[];
    };
  } | null;
}

const MEMBERS_QUERY = `
  query CollectiveMembers($slug: String!, $limit: Int!, $offset: Int!) {
    collective(slug: $slug) {
      members(role: BACKER, limit: $limit, offset: $offset) {
        totalCount
        nodes {
          role
          since
          tier { interval amount { valueInCents } }
          totalDonations { valueInCents }
          account {
            id
            slug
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

  /** Every backer of the configured collective, paginated. */
  async listMembers(): Promise<OpenCollectiveMember[]> {
    const members: OpenCollectiveMember[] = [];
    const limit = 100;
    let offset = 0;
    let total = Infinity;

    while (offset < total) {
      const data = await this.query<MembersResponse>(MEMBERS_QUERY, {
        slug: this.slug,
        limit,
        offset,
      });

      const connection = data.collective?.members;
      if (!connection) break;

      total = connection.totalCount;

      for (const node of connection.nodes) {
        if (!node.account) continue;
        members.push({
          accountId: node.account.id,
          slug: node.account.slug,
          githubLogin: extractGithubLogin(node.account.socialLinks),
          monthlyAmountCents: monthlyValue(node),
          // A backer with no recurring tier has only given one-off; the
          // sponsor service decides what that qualifies for.
          isActive: monthlyValue(node) > 0,
        });
      }

      if (connection.nodes.length === 0) break;
      offset += limit;
    }

    this.log.info("Fetched Open Collective members", { count: members.length });
    return members;
  }
}

/** Normalizes a tier to a monthly figure so providers compare on equal terms. */
function monthlyValue(node: {
  tier: { interval: string | null; amount: { valueInCents: number } | null } | null;
}): number {
  const amount = node.tier?.amount?.valueInCents ?? 0;
  if (amount === 0) return 0;

  switch (node.tier?.interval) {
    case "month":
      return amount;
    case "year":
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
