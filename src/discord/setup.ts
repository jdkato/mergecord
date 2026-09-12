import { ChannelType, PermissionFlagsBits, type Guild } from "discord.js";

import type { MergecordConfig } from "../config/schema.js";
import type { ExternalRepoAccess } from "../github/client.js";

/**
 * Pre-flight checks.
 *
 * Setup fails in a small number of predictable ways — a channel that does not
 * exist, a role that does not exist, a role sitting above the bot's own. All
 * three are reported at startup, but a log line scrolls past and a command can
 * be run whenever somebody wonders. This is the same information, on demand,
 * plus the option to fix what is fixable.
 */

export interface RequiredChannel {
  /** Config key, for pointing people at the right setting. */
  key: string;
  /** The configured name or ID to look for. */
  reference: string;
  /** What the channel is used for, so a missing one explains itself. */
  purpose: string;
}

/**
 * The channels this configuration actually needs.
 *
 * Every channel is optional: leaving one unset switches its feature off rather
 * than breaking anything, so only configured ones are checked.
 */
export function requiredChannels(config: MergecordConfig): RequiredChannel[] {
  const wanted: RequiredChannel[] = [];
  const { channels } = config.discord;

  if (channels.releases) {
    wanted.push({
      key: "discord.channels.releases",
      reference: channels.releases,
      purpose: "Release announcements, with a discussion thread each",
    });
  }

  if (channels.projectFeed) {
    wanted.push({
      key: "discord.channels.project_feed",
      reference: channels.projectFeed,
      purpose: "First contributions, milestones, new sponsors, packages and blog posts",
    });
  }

  if (channels.status) {
    wanted.push({
      key: "discord.channels.status",
      reference: channels.status,
      purpose: "The live project dashboard, edited in place",
    });
  }

  if (config.blog?.channel) {
    wanted.push({
      key: "blog.channel",
      reference: config.blog.channel,
      purpose: "New blog posts",
    });
  }

  if (config.onboarding.welcomeChannel) {
    wanted.push({
      key: "onboarding.welcome_channel",
      reference: config.onboarding.welcomeChannel,
      purpose: "Greeting new members",
    });
  }

  return wanted;
}

export type ChannelState = "found" | "missing";
export type RoleState = "managed" | "above-bot" | "missing";

/** Styling the config asks for that the guild's role does not currently have. */
export type RoleDrift = "color" | "hoist";

export interface SetupReport {
  channels: { channel: RequiredChannel; state: ChannelState }[];
  roles: { key: string; name: string; state: RoleState; drift: RoleDrift[] }[];
  /** Permissions the bot is missing for what this configuration asks of it. */
  missingPermissions: string[];
  canCreateChannels: boolean;
  canCreateRoles: boolean;
  /**
   * Whether the GitHub token reaches the configured third-party repositories.
   *
   * Passed in rather than read here: it is the one check that asks GitHub
   * rather than the guild, and an unreadable repository is invisible in
   * Discord — no error, no announcement, just a feed that never mentions it.
   */
  externalRepositories: ExternalRepoAccess[];
}

/** Whether a reference is a channel ID rather than a name. */
const isId = (reference: string): boolean => /^\d+$/.test(reference);

export function diagnose(
  guild: Guild,
  config: MergecordConfig,
  externalRepositories: ExternalRepoAccess[] = [],
): SetupReport {
  const me = guild.members.me;
  const botHighest = me?.roles.highest;

  const channels = requiredChannels(config).map((channel) => {
    const found = isId(channel.reference)
      ? guild.channels.cache.get(channel.reference)
      : guild.channels.cache.find(
          (candidate) =>
            (candidate.type === ChannelType.GuildText ||
              candidate.type === ChannelType.GuildAnnouncement) &&
            candidate.name === channel.reference.replace(/^#/, ""),
        );

    return { channel, state: (found ? "found" : "missing") as ChannelState };
  });

  const roles = config.roles.map((role) => {
    const match = guild.roles.cache.find(
      (candidate) => candidate.name.toLowerCase() === role.name.toLowerCase(),
    );

    let state: RoleState = "missing";
    const drift: RoleDrift[] = [];

    if (match) {
      // Discord refuses any change to a role at or above the bot's own.
      state = botHighest && match.comparePositionTo(botHighest) >= 0 ? "above-bot" : "managed";

      // Only compared when the config actually asks for a value; otherwise
      // whatever the guild has is what was wanted.
      if (role.color !== null && match.color !== role.color) drift.push("color");
      if (role.hoist !== null && match.hoist !== role.hoist) drift.push("hoist");
    }

    return { key: role.key, name: role.name, state, drift };
  });

  const missingPermissions: string[] = [];
  const needs: [bigint, string][] = [
    [PermissionFlagsBits.ManageRoles, "Manage Roles"],
    [PermissionFlagsBits.SendMessages, "Send Messages"],
    [PermissionFlagsBits.EmbedLinks, "Embed Links"],
  ];

  if (config.discord.channels.releases) {
    needs.push([PermissionFlagsBits.CreatePublicThreads, "Create Public Threads"]);
  }
  if (config.events) {
    needs.push([PermissionFlagsBits.ManageEvents, "Manage Events"]);
  }

  for (const [flag, label] of needs) {
    if (!me?.permissions.has(flag)) missingPermissions.push(label);
  }

  return {
    channels,
    roles,
    missingPermissions,
    canCreateChannels: me?.permissions.has(PermissionFlagsBits.ManageChannels) ?? false,
    canCreateRoles: me?.permissions.has(PermissionFlagsBits.ManageRoles) ?? false,
    externalRepositories,
  };
}

/** True when nothing needs attention. */
export function isReady(report: SetupReport): boolean {
  return (
    report.channels.every((entry) => entry.state === "found") &&
    report.roles.every((entry) => entry.state === "managed" && entry.drift.length === 0) &&
    report.missingPermissions.length === 0 &&
    report.externalRepositories.every((entry) => entry.readable)
  );
}

export interface ProvisionResult {
  createdChannels: string[];
  createdRoles: string[];
  restyledRoles: string[];
  failed: { name: string; reason: string }[];
}

/**
 * Creates what is missing and can be created.
 *
 * Channels named by ID are never created — an ID refers to something that was
 * supposed to exist already, so a missing one is a wrong ID rather than an
 * absent channel, and inventing a new one would hide the mistake.
 *
 * Roles are created with no permissions at the bottom of the list, which puts
 * them below the bot's own role and therefore immediately manageable. They are
 * markers of standing, not grants of power.
 *
 * Colour and hoisting are applied when the config names them, on new roles and
 * existing ones alike. A role that says nothing about colour keeps whatever it
 * has, so nothing anybody arranged by hand is quietly overwritten.
 */
export async function provision(
  guild: Guild,
  report: SetupReport,
  roles: { key: string; name: string; color: number | null; hoist: boolean | null }[],
): Promise<ProvisionResult> {
  const result: ProvisionResult = {
    createdChannels: [],
    createdRoles: [],
    restyledRoles: [],
    failed: [],
  };

  const styleFor = (key: string) => roles.find((role) => role.key === key);

  for (const entry of report.channels) {
    if (entry.state !== "missing") continue;

    const name = entry.channel.reference.replace(/^#/, "");
    if (isId(entry.channel.reference)) {
      result.failed.push({
        name: entry.channel.reference,
        reason: `${entry.channel.key} is set to an ID, so it refers to a channel that should already exist. Check the ID, or use a name instead.`,
      });
      continue;
    }

    try {
      await guild.channels.create({
        name,
        type: ChannelType.GuildText,
        topic: entry.channel.purpose,
        reason: "Mergecord setup",
      });
      result.createdChannels.push(name);
    } catch (error) {
      result.failed.push({
        name,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (const entry of report.roles) {
    const style = styleFor(entry.key);

    if (entry.state === "missing") {
      try {
        await guild.roles.create({
          name: entry.name,
          permissions: [],
          mentionable: false,
          ...(style?.color !== null && style?.color !== undefined ? { color: style.color } : {}),
          ...(style?.hoist !== null && style?.hoist !== undefined ? { hoist: style.hoist } : {}),
          reason: "Mergecord setup",
        });
        result.createdRoles.push(entry.name);
      } catch (error) {
        result.failed.push({
          name: entry.name,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      continue;
    }

    // An existing role can be brought in line, but only for the properties the
    // config actually names, and only if the bot is allowed to touch it.
    if (entry.state !== "managed" || entry.drift.length === 0 || !style) continue;

    const match = guild.roles.cache.find(
      (candidate) => candidate.name.toLowerCase() === entry.name.toLowerCase(),
    );
    if (!match) continue;

    try {
      await match.edit({
        ...(entry.drift.includes("color") && style.color !== null ? { color: style.color } : {}),
        ...(entry.drift.includes("hoist") && style.hoist !== null ? { hoist: style.hoist } : {}),
        reason: "Mergecord setup",
      });
      result.restyledRoles.push(entry.name);
    } catch (error) {
      result.failed.push({
        name: entry.name,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return result;
}
