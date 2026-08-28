import { milestoneReached, recordMergedPullRequest } from "../contributors/service.js";
import { fetchMember, resolveChannel, type BotContext } from "../discord/context.js";
import {
  escalationClosedView,
  firstContributionView,
  goodFirstIssueView,
  milestoneView,
  newSponsorView,
  significantPullRequestView,
  v2Payload,
} from "../discord/embeds.js";
import { syncPackages } from "../packages/service.js";
import { announceRelease } from "../releases/service.js";
import { reconcileMember } from "../jobs/reconcile.js";
import { logger } from "../util/logger.js";
import { isSponsorshipEnding, type WebhookEvent } from "./webhooks.js";

/**
 * Turns a verified webhook delivery into bot behaviour.
 *
 * Everything here is also reachable through reconciliation, so a delivery that
 * is missed or fails is corrected on the next sweep rather than lost.
 */

const log = logger.child({ component: "events" });

export async function handleEvent(ctx: BotContext, event: WebhookEvent): Promise<void> {
  switch (event.kind) {
    case "release":
      return handleRelease(ctx, event.repository, event.releaseId);
    case "pull_request_merged":
      return handleMergedPullRequest(ctx, event);
    case "sponsorship":
      return handleSponsorship(ctx, event);
    case "issue_closed":
      return handleIssueClosed(ctx, event);
    case "issue_labeled":
      return handleIssueLabeled(ctx, event);
  }
}

/**
 * Closes the loop escalation opened: when the issue a Discord conversation
 * became is resolved, the resolution is posted back into the channel that
 * raised it — the person who asked finds out without watching GitHub.
 */
async function handleIssueClosed(
  ctx: BotContext,
  event: Extract<WebhookEvent, { kind: "issue_closed" }>,
): Promise<void> {
  const escalation = await ctx.store.findEscalationByIssue(event.repository, event.number);
  if (!escalation?.channelId) return;

  // A reopened-then-reclosed issue should not announce twice.
  const claimKey = `escalation-closed:${event.repository}#${event.number}`;
  if ((await ctx.store.getState(claimKey)) !== null) return;

  const channel = await ctx.client.channels.fetch(escalation.channelId).catch(() => null);
  if (!channel?.isTextBased() || !("send" in channel) || typeof channel.send !== "function") return;

  await channel.send({
    ...v2Payload(escalationClosedView(ctx.config, event)),
    reply: { messageReference: escalation.discordMessageId, failIfNotExists: false },
  });
  await ctx.store.setState(claimKey, new Date().toISOString());
  log.info("Reported an escalated issue's resolution back to Discord", {
    repository: event.repository,
    number: event.number,
  });
}

/**
 * Turns labeling into recruiting: an issue marked with a good-first-issue
 * label becomes an invitation in the feed, once per issue.
 */
async function handleIssueLabeled(
  ctx: BotContext,
  event: Extract<WebhookEvent, { kind: "issue_labeled" }>,
): Promise<void> {
  const wanted = ctx.config.onboarding.goodFirstIssueLabels.map((label) => label.toLowerCase());
  if (!wanted.includes(event.label.toLowerCase())) return;

  const claimKey = `gfi:${event.repository}#${event.number}`;
  if ((await ctx.store.getState(claimKey)) !== null) return;

  await postToFeed(ctx, goodFirstIssueView(ctx.config, event));
  await ctx.store.setState(claimKey, new Date().toISOString());
  log.info("Invited newcomers to a good first issue", {
    repository: event.repository,
    number: event.number,
  });
}

async function handleRelease(ctx: BotContext, repository: string, releaseId: number): Promise<void> {
  // Claim first: a duplicate delivery must not produce a duplicate post. If
  // anything below fails, the claim is released so the poller can retry.
  if (!(await ctx.store.markReleaseAnnounced(repository, releaseId))) {
    log.debug("Release already announced", { repository, releaseId });
    return;
  }

  try {
    const releases = await ctx.github.listRecentReleases(10);
    const release = releases.find(
      (candidate) => candidate.repository === repository && candidate.id === releaseId,
    );

    if (!release) {
      log.warn("Release webhook referenced a release that could not be read back", {
        repository,
        releaseId,
      });
      await ctx.store.unmarkReleaseAnnounced(repository, releaseId);
      return;
    }

    if (!(await announceRelease(ctx, release))) {
      await ctx.store.unmarkReleaseAnnounced(repository, releaseId);
    }
  } catch (error) {
    await ctx.store.unmarkReleaseAnnounced(repository, releaseId);
    throw error;
  }
}

async function handleMergedPullRequest(
  ctx: BotContext,
  event: Extract<WebhookEvent, { kind: "pull_request_merged" }>,
): Promise<void> {
  // A merge into the registry repository changes the registry: re-read it
  // now, so a newly listed package is announced on the merge instead of on
  // the next hourly sweep.
  if (event.repository === ctx.config.packages?.repository) {
    try {
      await syncPackages(ctx);
    } catch (error) {
      log.warn("Could not sync the registry after a merge into it", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (!event.author) return;

  // GitHub redelivers on failure, and a redelivery must not count the same
  // pull request twice.
  if (!(await ctx.store.markPullRequestRecorded(event.repository, event.number))) {
    log.debug("Merged pull request already counted", {
      repository: event.repository,
      number: event.number,
    });
    return;
  }

  const { total, isFirstContribution } = await recordMergedPullRequest(ctx.store, {
    repository: event.repository,
    mergedAt: event.mergedAt,
    author: event.author,
  });

  const link = await ctx.store.getLinkByGithubId(event.author.id);

  // Roles first, so the announcement and the role land together.
  if (link) {
    try {
      await reconcileMember(ctx, link.discordUserId);
    } catch (error) {
      log.warn("Could not reconcile roles after a merged pull request", {
        discordUserId: link.discordUserId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const member = link ? await fetchMember(ctx, link.discordUserId) : null;
  const contributor = { login: event.author.login, mention: member ? member.toString() : null };

  // At most one feed post per pull request, in descending order of interest.
  // The feed earns its place by what it leaves out.
  if (isFirstContribution) {
    // Claim the first-contribution milestone so a redelivery cannot announce twice.
    if (await ctx.store.markMilestoneAnnounced(event.author.id, 1)) {
      await postToFeed(ctx, firstContributionView(ctx.config, contributor, event));
    }
    return;
  }

  const milestone = milestoneReached(total);
  if (milestone && milestone > 1 && (await ctx.store.markMilestoneAnnounced(event.author.id, milestone))) {
    await postToFeed(ctx, milestoneView(ctx.config, contributor, milestone));
    return;
  }

  if (isSignificant(ctx, event.labels)) {
    await postToFeed(ctx, significantPullRequestView(ctx.config, contributor, event));
  }
}

/**
 * Whether a merged pull request is worth a feed post. Projects opt in by
 * listing labels; with none configured, routine merges stay out of Discord.
 */
export function isSignificant(ctx: Pick<BotContext, "config">, labels: string[]): boolean {
  const significant = ctx.config.feed.significantPrLabels;
  if (significant.length === 0) return false;

  return labels.some((label) => significant.includes(label.toLowerCase()));
}

async function handleSponsorship(
  ctx: BotContext,
  event: Extract<WebhookEvent, { kind: "sponsorship" }>,
): Promise<void> {
  const ending = isSponsorshipEnding(event.action);

  await ctx.store.upsertSponsorship({
    provider: "github_sponsors",
    providerAccountId: event.accountId,
    githubLogin: event.login,
    handle: event.login,
    // GitHub Sponsors carries no display name, only a login.
    displayName: null,
    isPublic: !event.isPrivate,
    monthlyAmountCents: event.monthlyAmountCents,
    // A one-time payment carries no recurring status to grant a role from.
    active: !ending && !event.isOneTime,
  });

  const link = event.login ? await ctx.store.getLinkByGithubLogin(event.login) : null;

  if (link) {
    await reconcileMember(ctx, link.discordUserId);
  } else {
    log.debug("Sponsorship changed for an unlinked GitHub account", { action: event.action });
  }

  await maybeWelcomeSponsor(ctx, event, link?.discordUserId ?? null);
}

async function maybeWelcomeSponsor(
  ctx: BotContext,
  event: Extract<WebhookEvent, { kind: "sponsorship" }>,
  discordUserId: string | null,
): Promise<void> {
  if (!ctx.config.feed.announceNewSponsors) return;
  // Only a sponsorship starting is worth welcoming.
  if (event.action !== "created" || event.isOneTime || isSponsorshipEnding(event.action)) return;

  if (!(await ctx.store.markSponsorAnnounced("github_sponsors", event.accountId))) {
    log.debug("Sponsor already welcomed", { accountId: event.accountId });
    return;
  }

  // A private sponsorship is welcomed without naming anyone. Amounts are never
  // shown for anybody, public or not.
  const member = discordUserId && !event.isPrivate ? await fetchMember(ctx, discordUserId) : null;

  await postToFeed(
    ctx,
    newSponsorView(ctx.config, {
      login: event.isPrivate ? null : event.login,
      mention: member ? member.toString() : null,
    }),
  );
}

/**
 * Posts to the project feed, falling back to the releases channel. The feed is
 * deliberately curated: only events worth interrupting people for reach it.
 */
async function postToFeed(ctx: BotContext, view: Parameters<typeof v2Payload>[0]): Promise<void> {
  const channel =
    (await resolveChannel(ctx, ctx.config.discord.channels.projectFeed)) ??
    (await resolveChannel(ctx, ctx.config.discord.channels.releases));

  if (!channel || !("send" in channel) || typeof channel.send !== "function") {
    log.warn("No project feed or releases channel available; skipping announcement");
    return;
  }

  await channel.send(v2Payload(view));
}
