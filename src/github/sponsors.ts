import type { GitHubClient } from "./client.js";
import { logger } from "../util/logger.js";

/**
 * GitHub Sponsors is only available through the GraphQL API. The query walks
 * the sponsorship connection for the configured sponsors account — often a
 * maintainer's personal account rather than the organization — and normalizes
 * each entry into the provider-neutral shape the sponsor service expects.
 */

export interface GitHubSponsorship {
  /** The sponsor's GitHub node ID, stable across login changes. */
  accountId: string;
  login: string | null;
  monthlyAmountCents: number;
  isOneTime: boolean;
  privacyLevel: "PUBLIC" | "PRIVATE";
}

interface SponsorshipConnection {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: {
    isOneTimePayment: boolean;
    privacyLevel: "PUBLIC" | "PRIVATE";
    tier: { monthlyPriceInCents: number } | null;
    sponsorEntity: { __typename: string; id: string; login: string } | null;
  }[];
}

/** The sponsored account is reachable as either `organization` or `user`. */
interface SponsorsResponse {
  organization?: { sponsorshipsAsMaintainer: SponsorshipConnection } | null;
  user?: { sponsorshipsAsMaintainer: SponsorshipConnection } | null;
}

/**
 * The sponsorship connection is identical on User and Organization, so the
 * query is built once per root field rather than duplicated.
 */
function sponsorsQuery(root: "organization" | "user"): string {
  return `
  query Sponsors($login: String!, $cursor: String) {
    ${root}(login: $login) {
      sponsorshipsAsMaintainer(first: 100, after: $cursor, includePrivate: true, activeOnly: true) {
        pageInfo { hasNextPage endCursor }
        nodes {
          isOneTimePayment
          privacyLevel
          tier { monthlyPriceInCents }
          sponsorEntity {
            __typename
            ... on User { id login }
            ... on Organization { id login }
          }
        }
      }
    }
  }
`;
}

/**
 * Fetches every active sponsorship for the configured account.
 *
 * Private sponsorships are included because sponsorship status drives role
 * assignment; the privacy level is carried through so that callers can avoid
 * listing a private sponsor publicly.
 */
export async function fetchGitHubSponsors(client: GitHubClient): Promise<GitHubSponsorship[]> {
  const log = logger.child({ component: "github-sponsors" });
  const sponsorships: GitHubSponsorship[] = [];
  let anyFound = false;
  let lastError: string | null = null;

  for (const root of ["organization", "user"] as const) {
    let cursor: string | null = null;
    let found = false;

    try {
      do {
        const response: SponsorsResponse = await client.graphqlQuery<SponsorsResponse>(sponsorsQuery(root), {
          login: client.sponsorsAccount,
          cursor,
        });

        const connection = response[root]?.sponsorshipsAsMaintainer;
        if (!connection) break;
        found = true;

        for (const node of connection.nodes) {
          if (!node.sponsorEntity) continue;
          sponsorships.push({
            accountId: node.sponsorEntity.id,
            login: node.sponsorEntity.login,
            monthlyAmountCents: node.tier?.monthlyPriceInCents ?? 0,
            isOneTime: node.isOneTimePayment,
            privacyLevel: node.privacyLevel,
          });
        }

        cursor = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
      } while (cursor !== null);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      log.debug("Sponsors query failed for this account type", { error: lastError });
      continue;
    }

    // The configured account is either an organization or a user, not both.
    if (found) {
      anyFound = true;
      break;
    }
  }

  if (!anyFound && lastError) {
    // One of the two roots always fails, so a single failure is routine —
    // but both failing means no sponsorship data at all, which is usually
    // token scopes: the sponsorship fields need read:user.
    log.warn("Could not fetch GitHub sponsorships from either account type", {
      account: client.sponsorsAccount,
      error: lastError,
    });
  }

  log.info("Fetched GitHub sponsorships", { count: sponsorships.length });
  return sponsorships;
}
