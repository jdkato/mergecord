import type { ContributorProfile } from "../contributors/service.js";
import type { IssueSummary } from "../github/client.js";
import type { IdentityLink } from "../store/types.js";

/**
 * Contributor onboarding.
 *
 * The useful thing to tell somebody depends entirely on where they already
 * are. A newcomer needs a first issue; a returning contributor does not need
 * to be told what a pull request is. Working out which of those applies is
 * kept separate from rendering it, so the decision can be tested.
 */

export type OnboardingStage =
  | { kind: "unlinked" }
  | { kind: "newcomer"; githubLogin: string }
  | { kind: "contributor"; githubLogin: string; total: number };

export function stageFor(link: IdentityLink | null, profile: ContributorProfile | null): OnboardingStage {
  if (!link) return { kind: "unlinked" };
  if (!profile || profile.totalContributions === 0) return { kind: "newcomer", githubLogin: link.githubLogin };

  return {
    kind: "contributor",
    githubLogin: link.githubLogin,
    total: profile.totalContributions,
  };
}

export interface LabelledIssues {
  label: string;
  issues: IssueSummary[];
}

/**
 * Picks issues to suggest, preferring the earlier labels.
 *
 * Labels are configured most-welcoming first, so "good first issue" wins over
 * "help wanted" when both have something. Falling through to later labels only
 * when earlier ones are empty avoids handing a newcomer a hard task simply
 * because it appeared first in a merged list.
 */
export function chooseIssues(results: LabelledIssues[], limit = 5): LabelledIssues | null {
  for (const result of results) {
    if (result.issues.length > 0) {
      return { label: result.label, issues: result.issues.slice(0, limit) };
    }
  }

  return null;
}

/**
 * Whether a member is new enough to greet.
 *
 * Discord replays member events on reconnect, so a greeting keyed purely on
 * the event would fire again for people who joined months ago.
 */
export function isRecentJoin(joinedAt: Date | null, now: Date = new Date(), withinMs = 5 * 60_000): boolean {
  if (!joinedAt) return false;

  const age = now.getTime() - joinedAt.getTime();
  return age >= 0 && age <= withinMs;
}
