import type { RoleCriterion, SponsorProvider } from "../config/schema.js";
import { fetchGitHubSponsors } from "../github/sponsors.js";
import type { GitHubClient } from "../github/client.js";
import type { OpenCollectiveClient } from "../opencollective/client.js";
import type { SponsorshipRecord, Store } from "../store/types.js";
import { logger } from "../util/logger.js";

/**
 * Provider-neutral sponsorship.
 *
 * GitHub Sponsors and Open Collective are reduced to the same internal
 * concept of a supporter, so that Discord recognition never depends on where
 * somebody chose to give.
 */

export interface SupporterStatus {
  /** Lowercased GitHub login, the key both providers can be matched on. */
  githubLogin: string;
  /**
   * Combined recurring monthly support across providers, in cents.
   *
   * Support is summed rather than taken as the highest single sponsorship:
   * splitting $100/month across two platforms should reach the same tier as
   * giving it all on one, otherwise the bot would quietly punish people for
   * using more than one funding platform.
   */
  monthlyAmountCents: number;
  providers: SponsorProvider[];
}

const log = logger.child({ component: "sponsors" });

/**
 * Collapses raw provider rows into one supporter per person.
 *
 * Rows without a GitHub login (anonymous backers, or Open Collective accounts
 * that have not published a GitHub profile) cannot be matched to a Discord
 * user and are therefore excluded here; they still count towards the public
 * sponsor total, which is computed from the store directly.
 */
export function aggregateSupporters(records: SponsorshipRecord[]): Map<string, SupporterStatus> {
  const supporters = new Map<string, SupporterStatus>();

  for (const record of records) {
    if (!record.active || !record.githubLogin) continue;

    const key = record.githubLogin.toLowerCase();
    const existing = supporters.get(key);

    if (existing) {
      existing.monthlyAmountCents += record.monthlyAmountCents;
      if (!existing.providers.includes(record.provider)) existing.providers.push(record.provider);
    } else {
      supporters.set(key, {
        githubLogin: key,
        monthlyAmountCents: record.monthlyAmountCents,
        providers: [record.provider],
      });
    }
  }

  return supporters;
}

/** Whether a supporter meets a sponsor role's providers and threshold. */
export function qualifiesForSponsorRole(
  status: SupporterStatus | undefined,
  criterion: Extract<RoleCriterion, { kind: "sponsor" }>,
): boolean {
  if (!status) return false;

  // The role may only accept sponsorship through particular providers.
  const viaAcceptedProvider = status.providers.some((provider) => criterion.providers.includes(provider));
  if (!viaAcceptedProvider) return false;

  return status.monthlyAmountCents >= criterion.minimumMonthlyCents;
}

/**
 * Pulls a fresh snapshot from every configured provider and replaces the
 * stored state. Because each provider is replaced wholesale, a sponsorship
 * that lapsed while a webhook was missed is corrected here.
 */
export async function syncSponsors(
  store: Store,
  github: GitHubClient,
  openCollective: OpenCollectiveClient | null,
): Promise<{ githubSponsors: number; openCollective: number }> {
  const counts = { githubSponsors: 0, openCollective: 0 };

  try {
    const sponsorships = await fetchGitHubSponsors(github);
    const records = sponsorships
      // One-time payments are real support but not a recurring sponsorship;
      // roles here track ongoing status.
      .filter((sponsorship) => !sponsorship.isOneTime)
      .map((sponsorship) => ({
        provider: "github_sponsors" as const,
        providerAccountId: sponsorship.accountId,
        githubLogin: sponsorship.login,
        monthlyAmountCents: sponsorship.monthlyAmountCents,
        active: true,
      }));

    await store.replaceSponsorships("github_sponsors", records);
    counts.githubSponsors = records.length;
  } catch (error) {
    // A provider outage must not wipe that provider's stored state, so the
    // replace is skipped entirely rather than applied with partial data.
    log.error("Could not sync GitHub Sponsors; leaving stored state untouched", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (openCollective) {
    try {
      const members = await openCollective.listMembers();
      const records = members
        .filter((member) => member.isActive)
        .map((member) => ({
          provider: "open_collective" as const,
          providerAccountId: member.accountId,
          githubLogin: member.githubLogin,
          monthlyAmountCents: member.monthlyAmountCents,
          active: true,
        }));

      await store.replaceSponsorships("open_collective", records);
      counts.openCollective = records.length;
    } catch (error) {
      log.error("Could not sync Open Collective; leaving stored state untouched", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  log.info("Sponsor sync complete", counts);
  return counts;
}

/** Current supporter state, keyed by lowercased GitHub login. */
export async function loadSupporters(store: Store): Promise<Map<string, SupporterStatus>> {
  return aggregateSupporters(await store.listActiveSponsorships());
}
