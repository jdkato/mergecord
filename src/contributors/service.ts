import type { GitHubClient } from "../github/client.js";
import type { ContributionRecord, Store } from "../store/types.js";
import { logger } from "../util/logger.js";

/**
 * Contribution tracking across every configured repository.
 *
 * A contributor who submits pull requests to three repositories has one
 * unified profile, because the project is the ecosystem rather than any single
 * repository.
 */

/** Celebratory rather than competitive; the first entry is the first merge. */
export const MILESTONES = [1, 10, 25, 50, 100] as const;

export interface ContributorProfile {
  githubUserId: number;
  githubLogin: string;
  repositories: { repository: string; mergedPrCount: number }[];
  totalContributions: number;
  contributorSince: Date | null;
}

const log = logger.child({ component: "contributors" });

export function buildProfile(records: ContributionRecord[]): ContributorProfile | null {
  const first = records[0];
  if (!first) return null;

  const dates = records
    .map((record) => record.firstContributionAt)
    .filter((date): date is Date => date !== null)
    .sort((a, b) => a.getTime() - b.getTime());

  return {
    githubUserId: first.githubUserId,
    githubLogin: first.githubLogin,
    repositories: records
      .filter((record) => record.mergedPrCount > 0)
      .map((record) => ({ repository: record.repository, mergedPrCount: record.mergedPrCount })),
    totalContributions: records.reduce((sum, record) => sum + record.mergedPrCount, 0),
    contributorSince: dates[0] ?? null,
  };
}

export async function getProfile(store: Store, githubUserId: number): Promise<ContributorProfile | null> {
  return buildProfile(await store.listContributions(githubUserId));
}

/**
 * The highest milestone a total has reached, or null if it has not reached the
 * first one. Only one milestone is ever announced per total, so a bulk import
 * does not fire a burst of announcements.
 */
export function milestoneReached(total: number): number | null {
  let reached: number | null = null;
  for (const milestone of MILESTONES) {
    if (total >= milestone) reached = milestone;
  }
  return reached;
}

/**
 * The next milestone above a total, or null once the last one is passed.
 * Shown as encouragement, never as a ranking against anybody else.
 */
export function nextMilestone(total: number): number | null {
  for (const milestone of MILESTONES) {
    if (total < milestone) return milestone;
  }
  return null;
}

/**
 * Rebuilds contribution counts from merged pull requests. This is the
 * reconciliation path: it recomputes from GitHub rather than trusting
 * accumulated webhook state.
 */
export async function syncContributions(
  store: Store,
  github: GitHubClient,
): Promise<{ contributors: number; pullRequests: number }> {
  const pullRequests = await github.listMergedPullRequests();

  // (githubUserId, repository) -> tally
  const tallies = new Map<string, ContributionRecord>();

  for (const pr of pullRequests) {
    if (!pr.author) continue;

    const key = `${pr.author.id}:${pr.repository}`;
    const existing = tallies.get(key);

    if (existing) {
      existing.mergedPrCount += 1;
      if (!existing.firstContributionAt || pr.mergedAt < existing.firstContributionAt) {
        existing.firstContributionAt = pr.mergedAt;
      }
    } else {
      tallies.set(key, {
        githubUserId: pr.author.id,
        githubLogin: pr.author.login,
        repository: pr.repository,
        mergedPrCount: 1,
        firstContributionAt: pr.mergedAt,
      });
    }
  }

  for (const record of tallies.values()) {
    await store.upsertContribution(record);
  }

  const contributors = new Set([...tallies.values()].map((record) => record.githubUserId)).size;
  log.info("Contribution sync complete", { contributors, pullRequests: pullRequests.length });

  return { contributors, pullRequests: pullRequests.length };
}

/**
 * Records a single merged pull request arriving by webhook.
 *
 * Returns the contributor's new total and whether this was their first
 * contribution to the project, so the caller can announce it.
 */
export async function recordMergedPullRequest(
  store: Store,
  pr: { repository: string; mergedAt: Date; author: { id: number; login: string } },
): Promise<{ total: number; isFirstContribution: boolean }> {
  const existing = await store.listContributions(pr.author.id);
  const previousTotal = existing.reduce((sum, record) => sum + record.mergedPrCount, 0);
  const forRepo = existing.find((record) => record.repository === pr.repository);

  await store.upsertContribution({
    githubUserId: pr.author.id,
    githubLogin: pr.author.login,
    repository: pr.repository,
    mergedPrCount: (forRepo?.mergedPrCount ?? 0) + 1,
    firstContributionAt: forRepo?.firstContributionAt ?? pr.mergedAt,
  });

  return { total: previousTotal + 1, isFirstContribution: previousTotal === 0 };
}

/** Whether a contribution total satisfies a contribution role's threshold. */
export function qualifiesForContributionRole(total: number, minimumMergedPrs: number): boolean {
  return total >= minimumMergedPrs;
}
