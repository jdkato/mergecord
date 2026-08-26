import type { Client, Guild, GuildMember, TextBasedChannel } from "discord.js";
import { ChannelType } from "discord.js";

import type { ForgecordConfig } from "../config/schema.js";
import type { GitBookClient } from "../gitbook/client.js";
import type { GitHubClient } from "../github/client.js";
import type { LinkingService } from "../identity/linking.js";
import type { OpenCollectiveClient } from "../opencollective/client.js";
import type { Store } from "../store/types.js";
import { RoleResolver } from "./roles.js";

/** Everything a command or job needs, assembled once at startup. */
export interface BotContext {
  config: ForgecordConfig;
  store: Store;
  github: GitHubClient;
  openCollective: OpenCollectiveClient | null;
  /** Null when GitHub OAuth credentials are not configured. */
  linking: LinkingService | null;
  /** Null when documentation search is not configured. */
  docs: GitBookClient | null;
  client: Client;
}

export async function getGuild(ctx: BotContext): Promise<Guild> {
  const cached = ctx.client.guilds.cache.get(ctx.config.discord.guildId);
  if (cached) return cached;
  return ctx.client.guilds.fetch(ctx.config.discord.guildId);
}

/**
 * Built per use rather than cached, so that a role created or moved after
 * startup is picked up without a restart.
 */
export async function getRoleResolver(ctx: BotContext): Promise<RoleResolver> {
  const guild = await getGuild(ctx);
  await guild.roles.fetch();
  return new RoleResolver(guild, ctx.config.roles);
}

/** Resolves a configured channel, given either an ID or a name. */
export async function resolveChannel(
  ctx: BotContext,
  reference: string | undefined,
): Promise<TextBasedChannel | null> {
  if (!reference) return null;

  const guild = await getGuild(ctx);
  const byId = /^\d+$/.test(reference) ? await guild.channels.fetch(reference).catch(() => null) : null;

  const channel =
    byId ??
    guild.channels.cache.find(
      (candidate) =>
        (candidate.type === ChannelType.GuildText || candidate.type === ChannelType.GuildAnnouncement) &&
        candidate.name === reference.replace(/^#/, ""),
    ) ??
    null;

  if (!channel || !channel.isTextBased()) return null;
  return channel;
}

/** The guild member for a Discord user ID, or null if they have left. */
export async function fetchMember(ctx: BotContext, discordUserId: string): Promise<GuildMember | null> {
  const guild = await getGuild(ctx);
  return guild.members.fetch(discordUserId).catch(() => null);
}
