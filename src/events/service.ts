import {
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  PermissionFlagsBits,
} from "discord.js";

import { getGuild, type BotContext } from "../discord/context.js";
import { logger } from "../util/logger.js";
import { parseEvents, type ProjectEvent } from "./parse.js";

/**
 * Publishing a project's events as native Discord scheduled events.
 *
 * A message announcing office hours scrolls away; a scheduled event gets an
 * RSVP list, a reminder, and a place in the server's Events tab. The project's
 * own event list stays the source of truth.
 */

const log = logger.child({ component: "events" });

/** Discord's limits on a scheduled event. */
const NAME_LIMIT = 100;
const DESCRIPTION_LIMIT = 1000;
const LOCATION_LIMIT = 100;

export interface EventSyncResult {
  upcoming: number;
  created: number;
  updated: number;
  skipped: number;
}

export async function syncEvents(ctx: BotContext, now: Date = new Date()): Promise<EventSyncResult> {
  const settings = ctx.config.events;
  const result: EventSyncResult = { upcoming: 0, created: 0, updated: 0, skipped: 0 };
  if (!settings) return result;

  const raw = await ctx.github.getFileContents(settings.repository, settings.path);

  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch {
    throw new Error(`Event list at ${settings.repository}/${settings.path} is not valid JSON`);
  }

  const { events, skipped } = parseEvents(document, settings.defaultDurationMinutes);
  result.skipped = skipped.length;

  for (const entry of skipped) {
    // Named rather than silently dropped: a mistyped time should be visible
    // to whoever maintains the event list.
    log.warn("Skipped an event that could not be read", { reason: entry.reason });
  }

  const guild = await getGuild(ctx);

  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageEvents)) {
    log.warn(
      "The bot lacks the Manage Events permission, so no scheduled events can be created. " +
        "Re-invite it with that permission enabled.",
    );
    return result;
  }

  for (const event of events) {
    // Discord refuses a start time in the past, and a finished event is not
    // worth resurrecting.
    if (event.window.start.getTime() <= now.getTime()) continue;
    result.upcoming += 1;

    try {
      const outcome = await publish(ctx, guild, event);
      if (outcome === "created") result.created += 1;
      if (outcome === "updated") result.updated += 1;
    } catch (error) {
      log.error("Could not publish an event to Discord", {
        event: event.title,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  log.info("Event sync complete", { ...result });
  return result;
}

type PublishOutcome = "created" | "updated" | "unchanged";

async function publish(
  ctx: BotContext,
  guild: Awaited<ReturnType<typeof getGuild>>,
  event: ProjectEvent,
): Promise<PublishOutcome> {
  const existing = await ctx.store.getScheduledEvent(event.key);

  const options = {
    name: truncate(event.title, NAME_LIMIT),
    scheduledStartTime: event.window.start,
    scheduledEndTime: event.window.end,
    privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
    entityType: GuildScheduledEventEntityType.External as const,
    entityMetadata: { location: locationFor(event) },
    description: describe(event),
  };

  if (existing) {
    const scheduled = await guild.scheduledEvents.fetch(existing.discordEventId).catch(() => null);

    if (!scheduled) {
      // Someone deleted it in Discord. Forget it and create a replacement.
      log.info("A published event no longer exists in Discord; recreating it", { event: event.title });
      await ctx.store.forgetScheduledEvent(event.key);
    } else {
      if (existing.startsAt.getTime() === event.window.start.getTime()) return "unchanged";

      // The project moved the event; carry the change across rather than
      // leaving Discord showing the old time.
      await scheduled.edit(options);
      await ctx.store.recordScheduledEvent(event.key, scheduled.id, event.window.start);
      log.info("Updated a rescheduled event", { event: event.title });
      return "updated";
    }
  }

  const created = await guild.scheduledEvents.create(options);
  await ctx.store.recordScheduledEvent(event.key, created.id, event.window.start);

  log.info("Published an event to Discord", { event: event.title, id: created.id });
  return "created";
}

/**
 * What Discord shows as the event's location.
 *
 * A URL is more useful than the word "Online", so it wins when it fits.
 */
function locationFor(event: ProjectEvent): string {
  if (event.url && event.url.length <= LOCATION_LIMIT) return event.url;
  return truncate(event.location ?? "Online", LOCATION_LIMIT);
}

function describe(event: ProjectEvent): string {
  const lines: string[] = [];

  if (event.host) lines.push(`Hosted by ${event.host}.`);
  if (event.location && event.location !== event.url) lines.push(`Location: ${event.location}`);
  if (event.url) lines.push(event.url);

  return truncate(lines.join("\n"), DESCRIPTION_LIMIT);
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}
