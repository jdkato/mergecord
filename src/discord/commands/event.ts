import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type GuildMember,
  type ModalSubmitInteraction,
} from "discord.js";

import {
  buildEventEntry,
  EventValidationError,
  insertEvent,
  parseEventList,
  serializeEvents,
  validateEventEntry,
} from "../../events/entry.js";
import { logger } from "../../util/logger.js";
import type { BotContext } from "../context.js";
import { slug } from "./showcase.js";
import type { ChatCommand, ModalHandler } from "./types.js";

/**
 * Adding a community event from Discord.
 *
 * The event list in git stays the source of truth: this opens a pull request
 * against it, and the event becomes a Discord scheduled event through the
 * ordinary sync once a maintainer merges. Validation runs against the same
 * parser the sync uses, so a time the sync could not read is rejected in the
 * modal rather than silently skipped after the merge.
 */

const log = logger.child({ command: "event" });

export const MODAL_PREFIX = "event";

const FIELD_TITLE = "title";
const FIELD_DATE = "date";
const FIELD_TIME = "time";
const FIELD_HOST = "host";
const FIELD_URL = "url";

export const eventCommand: ChatCommand = {
  kind: "chat",
  name: "event",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("event")
      .setDescription("Propose a community event — opens a pull request against the event list")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageEvents)
      .setDMPermission(false)
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    if (!ctx.config.events) {
      await interaction.reply({
        content: "Events are not configured for this project.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!isPermitted(ctx, interaction.member as GuildMember | null)) {
      await interaction.reply({
        content: permissionMessage(ctx),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.showModal(buildModal());
  },
};

function buildModal(): ModalBuilder {
  const modal = new ModalBuilder().setCustomId(MODAL_PREFIX).setTitle("Propose an event");

  const title = new TextInputBuilder()
    .setCustomId(FIELD_TITLE)
    .setLabel("Title")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100);

  const date = new TextInputBuilder()
    .setCustomId(FIELD_DATE)
    .setLabel("Date (YYYY-MM-DD)")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(10)
    .setPlaceholder("2026-09-15");

  // Only UTC is honoured — the sync refuses to guess time zones, and this
  // says so up front rather than letting a local time slip through.
  const time = new TextInputBuilder()
    .setCustomId(FIELD_TIME)
    .setLabel("Time, in UTC (blank = all-day)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(40)
    .setPlaceholder("17:00–18:00 UTC");

  const host = new TextInputBuilder()
    .setCustomId(FIELD_HOST)
    .setLabel("Host (optional)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(100);

  const url = new TextInputBuilder()
    .setCustomId(FIELD_URL)
    .setLabel("Link (https://…, optional)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(300);

  return modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(title),
    new ActionRowBuilder<TextInputBuilder>().addComponents(date),
    new ActionRowBuilder<TextInputBuilder>().addComponents(time),
    new ActionRowBuilder<TextInputBuilder>().addComponents(host),
    new ActionRowBuilder<TextInputBuilder>().addComponents(url),
  );
}

export const eventModalHandler: ModalHandler = {
  prefix: MODAL_PREFIX,

  async handle(interaction: ModalSubmitInteraction, ctx: BotContext) {
    const settings = ctx.config.events;
    if (!settings) return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const entry = buildEventEntry({
      title: interaction.fields.getTextInputValue(FIELD_TITLE),
      date: interaction.fields.getTextInputValue(FIELD_DATE),
      time: interaction.fields.getTextInputValue(FIELD_TIME),
      host: interaction.fields.getTextInputValue(FIELD_HOST),
      url: interaction.fields.getTextInputValue(FIELD_URL),
    });

    try {
      const { content, sha } = await ctx.github.getFileWithSha(settings.repository, settings.path);
      const existing = parseEventList(content);

      validateEventEntry(entry, existing, settings.defaultDurationMinutes);

      const pull = await ctx.github.openPullRequest({
        repo: settings.repository,
        path: settings.path,
        content: serializeEvents(insertEvent(existing, entry)),
        sha,
        branch: `events/${slug(entry.title)}-${entry.date}`,
        title: `Add event: ${entry.title}`,
        body: buildPullRequestBody(entry, interaction),
        commitMessage: `Add event: ${entry.title}`,
      });

      await interaction.editReply(
        `Opened pull request #${pull.number}: ${pull.htmlUrl}\n` +
          "Once it merges, the next event sync publishes it as a Discord scheduled event.",
      );
      log.info("Proposed an event", { title: entry.title, pull: pull.number });
    } catch (error) {
      if (error instanceof EventValidationError) {
        // The proposer can fix these, so say exactly what to change.
        await interaction.editReply(`${error.message}\n\nRun /event again to retry.`);
        return;
      }

      log.error("Could not propose an event", {
        error: error instanceof Error ? error.message : String(error),
      });
      await interaction.editReply(
        `Could not open the pull request: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },
};

function buildPullRequestBody(
  entry: { title: string; date: string; url?: string },
  interaction: ModalSubmitInteraction,
): string {
  return [
    `Adds **${entry.title}** (${entry.date}) to the event list.`,
    "",
    entry.url ? `Event page: ${entry.url}` : null,
    `Proposed from Discord by ${interaction.user.tag}.`,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

export function isPermitted(ctx: BotContext, member: GuildMember | null): boolean {
  if (!member) return false;

  const allowed = ctx.config.events?.allowedRoles ?? [];
  if (allowed.length === 0) return member.permissions.has(PermissionFlagsBits.ManageEvents);

  const wanted = new Set(allowed.map((name) => name.toLowerCase()));
  return member.roles.cache.some((role) => wanted.has(role.name.toLowerCase()));
}

function permissionMessage(ctx: BotContext): string {
  const allowed = ctx.config.events?.allowedRoles ?? [];
  return allowed.length > 0
    ? `Adding events needs one of these roles: ${allowed.join(", ")}.`
    : "Adding events needs the Manage Events permission.";
}
