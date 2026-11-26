import { resolveChannel, type BotContext } from "../discord/context.js";
import { blogPostView, v2Payload } from "../discord/embeds.js";
import { logger } from "../util/logger.js";
import { fetchFeed, type BlogPost } from "./feed.js";

/**
 * Blog announcements.
 *
 * The project's blog is read through its RSS feed and each new post gets one
 * card in the feed channel, or a channel of its own if the config names one.
 * The card is title, summary and link: the post is the canonical copy, and a
 * feed that inlines content goes stale the first time a post is edited.
 */

const log = logger.child({ component: "blog" });

/** Set once the feed has been read, so later sweeps announce rather than seed. */
const SEEDED_KEY = "blog:seeded";

export interface BlogSweepResult {
  total: number;
  announced: number;
}

/**
 * Reads the feed, records what it lists, and announces anything new.
 *
 * The first run on a fresh database seeds silently, as releases and packages
 * do: a project adopting the bot should not have its whole archive replayed.
 * A post that could not be posted is released again so the next sweep retries.
 */
export async function sweepBlog(ctx: BotContext, load: (url: string) => Promise<BlogPost[]> = fetchFeed): Promise<BlogSweepResult> {
  const settings = ctx.config.blog;
  if (!settings) return { total: 0, announced: 0 };

  const posts = await load(settings.feedUrl);

  const seeding = (await ctx.store.getState(SEEDED_KEY)) === null;
  const result: BlogSweepResult = { total: posts.length, announced: 0 };

  // Oldest first, so a burst of posts arrives in the order they were written.
  const ordered = [...posts].sort(
    (a, b) => (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0),
  );

  const skip = new Set(settings.skipCategories.map((c) => c.toLowerCase()));

  for (const post of ordered) {
    const isNew = await ctx.store.markBlogPostSeen(post.guid);
    if (!isNew || seeding) continue;
    if (post.categories.some((c) => skip.has(c.toLowerCase()))) continue;

    try {
      if (await announcePost(ctx, post)) {
        result.announced += 1;
      } else {
        await ctx.store.forgetBlogPost(post.guid);
      }
    } catch (error) {
      log.error("Could not announce a blog post", {
        url: post.url,
        error: error instanceof Error ? error.message : String(error),
      });
      await ctx.store.forgetBlogPost(post.guid);
    }
  }

  if (seeding) {
    await ctx.store.setState(SEEDED_KEY, new Date().toISOString());
    log.info("Seeded the existing blog posts without announcing them", { count: posts.length });
  }

  return result;
}

async function announcePost(ctx: BotContext, post: BlogPost): Promise<boolean> {
  const reference = ctx.config.blog?.channel ?? ctx.config.discord.channels.projectFeed;
  const channel = await resolveChannel(ctx, reference);

  if (!channel || !("send" in channel) || typeof channel.send !== "function") {
    log.warn("No channel configured or found; skipping blog announcement", {
      configured: reference ?? "(unset)",
      url: post.url,
    });
    return false;
  }

  await channel.send(v2Payload(blogPostView(ctx.config, post)));
  log.info("Announced a blog post", { url: post.url });

  return true;
}
