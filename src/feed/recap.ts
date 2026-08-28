import { resolveChannel, type BotContext } from "../discord/context.js";
import { monthlyRecapView, v2Payload } from "../discord/embeds.js";
import { logger } from "../util/logger.js";

/**
 * The monthly recap: one feed post, once a month, making the month's
 * accumulated momentum visible — new contributors by name, the counts for
 * everything else. Communities feel rhythm; a feed that only ever reports
 * single events never shows anyone the slope.
 */

const log = logger.child({ component: "recap" });

const STATE_KEY = "recap:last-month";

/** "2026-08" for any instant inside that UTC month. */
export function monthOf(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The UTC start and end of the month before the given instant. */
export function previousMonthBounds(now: Date): { start: Date; end: Date; label: string } {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, 1));
  const label = start.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return { start, end, label };
}

/**
 * Posts the previous month's recap when the month has rolled over.
 *
 * The first run after enabling seeds silently, like every other announcer: a
 * project switching this on mid-month should not get a recap of a partial
 * month it half-missed.
 */
export async function postMonthlyRecap(ctx: BotContext): Promise<"posted" | "seeded" | "skipped"> {
  if (!ctx.config.feed.monthlyRecap) return "skipped";

  const current = monthOf(new Date());
  const last = await ctx.store.getState(STATE_KEY);

  if (last === null) {
    await ctx.store.setState(STATE_KEY, current);
    log.info("Seeded the recap clock without posting", { month: current });
    return "seeded";
  }

  if (last === current) return "skipped";

  const { start, end, label } = previousMonthBounds(new Date());
  const recap = await ctx.store.monthlyRecap(start, end);

  const channel =
    (await resolveChannel(ctx, ctx.config.discord.channels.projectFeed)) ??
    (await resolveChannel(ctx, ctx.config.discord.channels.releases));
  if (!channel || !("send" in channel) || typeof channel.send !== "function") {
    log.warn("No feed channel available; skipping the monthly recap");
    return "skipped";
  }

  await channel.send(v2Payload(monthlyRecapView(ctx.config, label, recap)));
  await ctx.store.setState(STATE_KEY, current);
  log.info("Posted the monthly recap", { month: label });
  return "posted";
}
