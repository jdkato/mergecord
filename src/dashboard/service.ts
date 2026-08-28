import { MessageFlags, type Message } from "discord.js";

import { resolveChannel, type BotContext } from "../discord/context.js";
import { projectStatusView, type ProjectStatus } from "../discord/embeds.js";
import { logger } from "../util/logger.js";

/**
 * The persistent project dashboard.
 *
 * Rather than posting an update on a schedule, the bot keeps editing one
 * message. That gives a live view of the project inside Discord without
 * generating a notification every time a number changes.
 */

const log = logger.child({ component: "dashboard" });

/** Where the owned message is remembered, as `channelId:messageId`. */
const STATE_KEY = "dashboard:message";

/** Gathers the figures shown on the dashboard and by `/project`. */
export async function gatherProjectStatus(ctx: BotContext): Promise<ProjectStatus> {
  const [stats, releases, recentIssues, followers, contributors, sponsors, packages, styleRepos, funding] =
    await Promise.all([
      ctx.github.getRepositoryStats(),
      ctx.github.listRecentReleases(1),
      ctx.github.recentIssueResolution(90),
      ctx.github.getFollowerCount(),
      ctx.store.countContributors(),
      ctx.store.countActiveSponsors(),
      ctx.store.countPackages(),
      ctx.store.countStyleRepos(),
      ctx.store.sumActiveMonthlyCents(),
    ]);

  // One entry per repository, keeping the newest release for each.
  const latestPerRepo = new Map<string, ProjectStatus["latestReleases"][number]>();
  for (const release of releases) {
    if (release.draft) continue;
    if (!latestPerRepo.has(release.repository)) {
      latestPerRepo.set(release.repository, {
        repository: release.repository,
        tagName: release.tagName,
        htmlUrl: release.htmlUrl,
        publishedAt: release.publishedAt,
      });
    }
  }

  return {
    latestReleases: [...latestPerRepo.values()],
    openIssues: stats.reduce((sum, repo) => sum + repo.openIssues, 0),
    openPullRequests: stats.reduce((sum, repo) => sum + repo.openPullRequests, 0),
    stars: stats.reduce((sum, repo) => sum + repo.stars, 0),
    recentIssues,
    followers,
    fundingMonthlyCents: ctx.config.privacy.publicFundingTotal ? funding : null,
    contributors,
    sponsors,
    packages,
    styleRepos,
    updatedAt: new Date(),
  };
}

/**
 * Rewrites the dashboard in place, posting a new message only when there is
 * not one to edit.
 */
export async function updateDashboard(ctx: BotContext): Promise<"edited" | "created" | "skipped"> {
  const channel = await resolveChannel(ctx, ctx.config.discord.channels.status);

  if (!channel || !("send" in channel) || typeof channel.send !== "function") {
    log.debug("No status channel configured; skipping dashboard update", {
      configured: ctx.config.discord.channels.status ?? "(unset)",
    });
    return "skipped";
  }

  const status = await gatherProjectStatus(ctx);
  // Clearing embeds in the same edit is what lets an embed-era message
  // convert: the flag cannot coexist with embeds or content.
  const payload = {
    components: [projectStatusView(ctx.config, status)],
    flags: MessageFlags.IsComponentsV2 as const,
    embeds: [],
  };

  const existing = await findOwnedMessage(ctx, channel.id);

  if (existing) {
    try {
      await existing.edit(payload);
      return "edited";
    } catch (error) {
      // Most likely deleted between the fetch and the edit; fall through and
      // post a replacement rather than losing the dashboard.
      log.warn("Could not edit the dashboard message; posting a new one", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const message = await channel.send(payload);
  await ctx.store.setState(STATE_KEY, `${channel.id}:${message.id}`);

  log.info("Posted a new dashboard message", { channel: channel.id, message: message.id });
  return "created";
}

/**
 * Fetches the message this bot owns, if it still exists in the channel the
 * dashboard is currently configured for.
 */
async function findOwnedMessage(ctx: BotContext, channelId: string): Promise<Message | null> {
  const stored = await ctx.store.getState(STATE_KEY);
  if (!stored) return null;

  const [storedChannelId, messageId] = stored.split(":");
  if (!storedChannelId || !messageId) return null;

  // The status channel was pointed somewhere else; the old message is no
  // longer ours to maintain.
  if (storedChannelId !== channelId) {
    log.info("Status channel changed; abandoning the previous dashboard message", {
      previous: storedChannelId,
      current: channelId,
    });
    await ctx.store.deleteState(STATE_KEY);
    return null;
  }

  const channel = await ctx.client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return null;

  const message = await channel.messages.fetch(messageId).catch(() => null);
  if (!message) {
    // Someone deleted it. Forget it so a replacement is posted.
    await ctx.store.deleteState(STATE_KEY);
    return null;
  }

  return message;
}
