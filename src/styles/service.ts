import { resolveChannel, type BotContext } from "../discord/context.js";
import { newStyleRepoView, v2Payload } from "../discord/embeds.js";
import type { TopicRepository } from "../github/client.js";
import { logger } from "../util/logger.js";

/**
 * Style discovery through a GitHub topic.
 *
 * Anyone can tag a repository, so the topic is a discovery feed and nothing
 * more: new appearances are announced so maintainers can review them for the
 * curated registry, and no role ever derives from being tagged. The registry
 * stays the trust boundary; this watches the horizon.
 */

const log = logger.child({ component: "styles" });

/** Set once the topic has been read, so later sweeps announce rather than seed. */
const SEEDED_KEY = "styles:seeded";

export interface StyleSweepResult {
  total: number;
  announced: number;
}

/**
 * Sweeps the topic, records what carries it, and announces anything new.
 *
 * The first run on a fresh database seeds silently, exactly as packages and
 * releases do: a project adopting the bot should not have the topic's whole
 * history announced.
 */
export async function sweepStyleRepos(ctx: BotContext): Promise<StyleSweepResult> {
  const settings = ctx.config.styles;
  if (!settings) return { total: 0, announced: 0 };

  const repos = await ctx.github.listTopicRepositories(settings.githubTopic);

  const seeding = (await ctx.store.getState(SEEDED_KEY)) === null;
  const result: StyleSweepResult = { total: repos.length, announced: 0 };

  for (const repo of repos) {
    const isNew = await ctx.store.markStyleRepoSeen(repo.fullName);
    if (!isNew || seeding) continue;

    try {
      if (await announceStyleRepo(ctx, repo, settings.githubTopic)) result.announced += 1;
    } catch (error) {
      log.error("Could not announce a new style repository", {
        repository: repo.fullName,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (seeding) {
    await ctx.store.setState(SEEDED_KEY, new Date().toISOString());
    log.info("Seeded the existing topic repositories without announcing them", {
      topic: settings.githubTopic,
      count: repos.length,
    });
  }

  return result;
}

async function announceStyleRepo(
  ctx: BotContext,
  repo: TopicRepository,
  topic: string,
): Promise<boolean> {
  const channel = await resolveChannel(ctx, ctx.config.discord.channels.projectFeed);

  if (!channel || !("send" in channel) || typeof channel.send !== "function") {
    log.warn("No feed channel available; skipping style announcement", {
      repository: repo.fullName,
    });
    return false;
  }

  await channel.send(v2Payload(newStyleRepoView(ctx.config, repo, topic)));
  log.info("Announced a newly tagged style repository", { repository: repo.fullName });

  return true;
}
