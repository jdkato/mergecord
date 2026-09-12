import { ChannelType, type TextBasedChannel } from "discord.js";

import { resolveChannel, type BotContext } from "../discord/context.js";
import { externalReleaseView, releaseView, v2Payload } from "../discord/embeds.js";
import { isExternalRepository } from "../config/schema.js";
import type { ReleaseSummary } from "../github/client.js";
import { logger } from "../util/logger.js";

/**
 * Release announcements.
 *
 * Every configured repository flows into one channel, so a project with a core
 * tool plus a language server, an action, and assorted plugins does not need a
 * separate Discord integration per repository.
 */

const log = logger.child({ component: "releases" });

/** Discord thread names are capped well below embed titles. */
const THREAD_NAME_LIMIT = 100;

export async function announceRelease(ctx: BotContext, release: ReleaseSummary): Promise<boolean> {
  // Third-party releases are ecosystem news: they go to the feed, clearly
  // attributed, and never share the first-party releases channel.
  const external = isExternalRepository(release.repository);
  const reference = external ? ctx.config.discord.channels.projectFeed : ctx.config.discord.channels.releases;
  const channel = await resolveChannel(ctx, reference);

  if (!channel) {
    log.warn("No channel configured or found; skipping announcement", {
      configured: reference ?? "(unset)",
      repository: release.repository,
    });
    return false;
  }

  if (!("send" in channel) || typeof channel.send !== "function") return false;

  const view = external ? externalReleaseView(ctx.config, release) : releaseView(ctx.config, release);
  const message = await channel.send(v2Payload(view));

  // A thread keeps release discussion attached to the release instead of
  // scattering it through the channel. Feed posts stay threadless.
  if (!external) await createDiscussionThread(channel, message, release);

  log.info("Announced release", { repository: release.repository, tag: release.tagName });
  return true;
}

async function createDiscussionThread(
  channel: TextBasedChannel,
  message: { startThread(options: { name: string; autoArchiveDuration: number }): Promise<unknown> },
  release: ReleaseSummary,
): Promise<void> {
  // Threads only exist on text and announcement channels.
  if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) return;

  const name = `${release.repository} ${release.tagName}`.slice(0, THREAD_NAME_LIMIT);

  try {
    await message.startThread({ name, autoArchiveDuration: 4320 });
  } catch (error) {
    // Missing Create Public Threads permission should not lose the release
    // message that was already posted.
    log.warn("Could not create a discussion thread for the release", {
      repository: release.repository,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Set once per repository, so a repo added to the config later seeds too. */
const seededKey = (repository: string) => `releases:seeded:${repository}`;

/**
 * Announces any release that has not been announced yet.
 *
 * Seeding is per repository, not per database: the first time a repository is
 * seen — on a fresh install or because the config grew — its existing
 * releases are claimed silently. A project adding a repository with years of
 * releases should not have them replayed into its channel any more than a
 * project adopting the bot should.
 */
export async function pollReleases(ctx: BotContext): Promise<{ announced: number; seeded: number }> {
  const seedingRepos = new Set<string>();
  for (const repository of [...ctx.github.repositories, ...ctx.github.externalRepositories]) {
    if ((await ctx.store.getState(seededKey(repository))) === null) seedingRepos.add(repository);
  }

  const depth = seedingRepos.size > 0 ? 100 : 5;
  const releases = [
    ...(await ctx.github.listRecentReleases(depth)),
    ...(await ctx.github.listRecentExternalReleases(depth)),
  ];

  const result = { announced: 0, seeded: 0 };

  // Oldest first, so a burst of releases arrives in the order they happened.
  const ordered = [...releases]
    .filter((release) => !release.draft)
    .sort((a, b) => (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0));

  for (const release of ordered) {
    const claimed = await ctx.store.markReleaseAnnounced(release.repository, release.id);
    if (!claimed) continue;

    if (seedingRepos.has(release.repository)) {
      result.seeded += 1;
      continue;
    }

    try {
      if (await announceRelease(ctx, release)) {
        result.announced += 1;
      } else {
        // Nowhere to post it yet. Release the claim so a later poll retries
        // once a channel is configured.
        await ctx.store.unmarkReleaseAnnounced(release.repository, release.id);
      }
    } catch (error) {
      log.error("Could not announce release", {
        repository: release.repository,
        tag: release.tagName,
        error: error instanceof Error ? error.message : String(error),
      });
      await ctx.store.unmarkReleaseAnnounced(release.repository, release.id);
    }
  }

  // A repository that could not be read has not been seen. Marking it seeded
  // on the strength of an empty answer would claim nothing and then announce
  // everything the next time it reads — a feed reciting somebody else's back
  // catalogue the moment a token is fixed.
  const unread = new Set(ctx.github.unreadableExternalRepositories);

  for (const repository of seedingRepos) {
    if (unread.has(repository)) continue;
    await ctx.store.setState(seededKey(repository), new Date().toISOString());
  }

  if (result.seeded > 0) {
    log.info("Seeded existing releases without announcing them", {
      count: result.seeded,
      repositories: [...seedingRepos].filter((repository) => !unread.has(repository)),
    });
  }

  return result;
}
