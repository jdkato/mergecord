import { ChannelType } from "discord.js";

import { resolveChannel, type BotContext } from "../discord/context.js";
import { supportAlertView, v2Payload } from "../discord/embeds.js";
import { logger } from "../util/logger.js";

/**
 * Support-channel housekeeping.
 *
 * The project promises that support questions get answered in hours; this is
 * the part that keeps the promise honest. Questions that sit unanswered too
 * long are surfaced to the staff channel — members never see the machinery,
 * they just see answers arriving.
 */

const log = logger.child({ component: "support" });

/** Looking further back than this reopens ancient history for no one's benefit. */
const LOOKBACK_MS = 48 * 60 * 60 * 1000;

/** The shape of a message as the sweep needs it, kept simple for testing. */
export interface SweepMessage {
  id: string;
  authorId: string;
  authorIsBot: boolean;
  createdAt: Date;
  /** The message this one replies to, when it is a reply. */
  referencedMessageId: string | null;
  hasThreadReplies: boolean;
  /** Emoji names of reactions the message carries. */
  reactions: string[];
}

/**
 * The questions that have waited too long, oldest first.
 *
 * "Answered" is judged from what the channel itself shows: a reply, a thread
 * with messages, or a resolving reaction. A later unrelated message is not an
 * answer — busy channels bury questions rather than answering them.
 */
export function findUnanswered(messages: SweepMessage[], unansweredAfterMs: number, now: Date): SweepMessage[] {
  const answered = new Set<string>();
  for (const message of messages) {
    if (message.referencedMessageId) answered.add(message.referencedMessageId);
  }

  return messages
    .filter((message) => {
      if (message.authorIsBot) return false;
      const age = now.getTime() - message.createdAt.getTime();
      if (age < unansweredAfterMs || age > LOOKBACK_MS) return false;
      if (answered.has(message.id)) return false;
      if (message.hasThreadReplies) return false;
      if (message.reactions.some((name) => name === "✅" || name === "☑️" || name === "✔️")) return false;
      return true;
    })
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/** Surfaces unanswered support questions to the staff channel, each once. */
export async function sweepSupport(ctx: BotContext): Promise<{ alerted: number }> {
  const settings = ctx.config.support;
  if (!settings) return { alerted: 0 };

  const channel = await resolveChannel(ctx, settings.channel);
  if (!channel || channel.type !== ChannelType.GuildText) {
    log.warn("Support channel is configured but could not be found", { channel: settings.channel });
    return { alerted: 0 };
  }

  const fetched = await channel.messages.fetch({ limit: 50 });
  const messages: SweepMessage[] = [...fetched.values()].map((message) => ({
    id: message.id,
    authorId: message.author.id,
    authorIsBot: message.author.bot,
    createdAt: message.createdAt,
    referencedMessageId: message.reference?.messageId ?? null,
    hasThreadReplies: (message.thread?.messageCount ?? 0) > 0,
    reactions: [...message.reactions.cache.values()]
      .map((reaction) => reaction.emoji.name ?? "")
      .filter((name) => name.length > 0),
  }));

  const waiting = findUnanswered(messages, settings.unansweredAfterMs, new Date());
  const result = { alerted: 0 };

  for (const question of waiting) {
    const claimKey = `support-alert:${question.id}`;
    if ((await ctx.store.getState(claimKey)) !== null) continue;

    const alertChannel = await resolveChannel(ctx, settings.alertChannel);
    if (!alertChannel || !("send" in alertChannel) || typeof alertChannel.send !== "function") {
      log.warn("Support alert channel could not be found", { channel: settings.alertChannel });
      return result;
    }

    const url = `https://discord.com/channels/${ctx.config.discord.guildId}/${channel.id}/${question.id}`;
    await alertChannel.send(
      v2Payload(supportAlertView(ctx.config, { url, askedBy: question.authorId, askedAt: question.createdAt })),
    );
    await ctx.store.setState(claimKey, new Date().toISOString());
    result.alerted += 1;
  }

  return result;
}
