import {
  ActionRowBuilder,
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  type GuildMember,
  type MessageContextMenuCommandInteraction,
  type ModalSubmitInteraction,
} from "discord.js";

import { buildIssueBody, createIssue, IssueCreationError } from "../../github/issues.js";
import { logger } from "../../util/logger.js";
import type { BotContext } from "../context.js";
import type { MessageCommand, ModalHandler } from "./types.js";

/**
 * Promoting a Discord discussion into a GitHub issue.
 *
 * Good ideas surface in chat and then scroll away. This is the path from an
 * informal conversation to something the project can actually track, without
 * anybody retyping it.
 */

const log = logger.child({ command: "escalate" });

export const MODAL_PREFIX = "escalate";

/** Discord caps custom IDs at 100 characters; a snowflake leaves ample room. */
const modalId = (messageId: string) => `${MODAL_PREFIX}:${messageId}`;

const FIELD_REPOSITORY = "repository";
const FIELD_TITLE = "title";
const FIELD_BODY = "body";

export const escalateCommand: MessageCommand = {
  kind: "message",
  name: "Create GitHub Issue",

  toJSON() {
    return new ContextMenuCommandBuilder()
      .setName("Create GitHub Issue")
      .setType(ApplicationCommandType.Message)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
      .setDMPermission(false)
      .toJSON() as ReturnType<MessageCommand["toJSON"]>;
  },

  async execute(interaction: MessageContextMenuCommandInteraction, ctx: BotContext) {
    const member = interaction.member as GuildMember | null;

    if (!isPermitted(ctx, member)) {
      await interaction.reply({
        content: permissionMessage(ctx),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const message = interaction.targetMessage;

    // One message becomes one issue. Escalating twice is nearly always an
    // accident, and a duplicate issue is worse than a reminder.
    const existing = await ctx.store.getEscalation(message.id);
    if (existing) {
      await interaction.reply({
        content: `That message is already tracked as ${existing.repository}#${existing.issueNumber}: ${existing.issueUrl}`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!message.content.trim() && message.embeds.length === 0) {
      await interaction.reply({
        content: "That message has no text to turn into an issue.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.showModal(buildModal(ctx, message.id, message.content));
  },
};

function buildModal(ctx: BotContext, messageId: string, content: string): ModalBuilder {
  const modal = new ModalBuilder().setCustomId(modalId(messageId)).setTitle("Create GitHub issue");

  const repositories = ctx.github.repositories;
  const suggested = ctx.config.escalation.defaultRepository ?? "";

  const repository = new TextInputBuilder()
    .setCustomId(FIELD_REPOSITORY)
    .setLabel("Repository")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100)
    // The options do not fit in a label, so they go in the placeholder.
    .setPlaceholder(repositories.slice(0, 5).join(", "))
    .setValue(suggested);

  const title = new TextInputBuilder()
    .setCustomId(FIELD_TITLE)
    .setLabel("Issue title")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(200)
    .setValue(suggestTitle(content));

  const body = new TextInputBuilder()
    .setCustomId(FIELD_BODY)
    .setLabel("Additional context (optional)")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(3000)
    .setPlaceholder("The original message is quoted in the issue automatically.");

  return modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(repository),
    new ActionRowBuilder<TextInputBuilder>().addComponents(title),
    new ActionRowBuilder<TextInputBuilder>().addComponents(body),
  );
}

/** First sentence or line of the message, as a starting point for the title. */
export function suggestTitle(content: string, limit = 100): string {
  const firstLine = content.trim().split("\n").find((line) => line.trim().length > 0) ?? "";
  const stripped = firstLine.replace(/^[>\-*#\s]+/, "").trim();
  if (stripped.length <= limit) return stripped;

  const truncated = stripped.slice(0, limit);
  const lastSpace = truncated.lastIndexOf(" ");
  return `${lastSpace > limit * 0.5 ? truncated.slice(0, lastSpace) : truncated}…`;
}

export const escalateModalHandler: ModalHandler = {
  prefix: MODAL_PREFIX,

  async handle(interaction: ModalSubmitInteraction, ctx: BotContext) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const messageId = interaction.customId.slice(MODAL_PREFIX.length + 1);
    const repository = interaction.fields.getTextInputValue(FIELD_REPOSITORY).trim();
    const title = interaction.fields.getTextInputValue(FIELD_TITLE).trim();
    const extra = interaction.fields.getTextInputValue(FIELD_BODY).trim();

    if (!ctx.github.repositories.includes(repository)) {
      await interaction.editReply(
        `\`${repository}\` is not one of the configured repositories. ` +
          `Try: ${ctx.github.repositories.map((repo) => `\`${repo}\``).join(", ")}.`,
      );
      return;
    }

    // Re-check between opening the modal and submitting it: two maintainers
    // can have the same modal open at once.
    const existing = await ctx.store.getEscalation(messageId);
    if (existing) {
      await interaction.editReply(
        `That message was escalated already, as ${existing.repository}#${existing.issueNumber}: ${existing.issueUrl}`,
      );
      return;
    }

    const message = await interaction.channel?.messages.fetch(messageId).catch(() => null);
    if (!message) {
      await interaction.editReply("That message could not be read back; it may have been deleted.");
      return;
    }

    const channelName = "name" in message.channel ? message.channel.name : null;
    const messageUrl = ctx.config.escalation.linkBack ? message.url : null;

    const body = [
      buildIssueBody({
        content: message.content,
        author: message.author.tag,
        channelName,
        messageUrl,
        escalatedBy: interaction.user.tag,
      }),
      ...(extra ? ["---", extra] : []),
    ].join("\n\n");

    try {
      const issue = await createIssue(ctx.github, {
        repository,
        title,
        body,
        labels: ctx.config.escalation.labels,
      });

      await ctx.store.recordEscalation({
        discordMessageId: messageId,
        channelId: interaction.channelId,
        repository,
        issueNumber: issue.number,
        issueUrl: issue.htmlUrl,
        escalatedBy: interaction.user.id,
      });

      await interaction.editReply(`Opened ${repository}#${issue.number}: ${issue.htmlUrl}`);

      // Post publicly too, so the thread the idea came from gains the link.
      await replyInChannel(message, `📋 Tracked as **${repository}#${issue.number}** — ${issue.htmlUrl}`);

      log.info("Escalated a Discord message to GitHub", {
        repository,
        issue: issue.number,
        by: interaction.user.id,
      });
    } catch (error) {
      const message_ =
        error instanceof IssueCreationError
          ? error.message
          : `Could not create the issue: ${error instanceof Error ? error.message : String(error)}`;

      if (error instanceof IssueCreationError && error.isConfigurationProblem) {
        log.error("Escalation failed for a configuration reason", { repository, error: message_ });
      }

      await interaction.editReply(message_);
    }
  },
};

async function replyInChannel(
  message: { reply(content: string): Promise<unknown> },
  content: string,
): Promise<void> {
  try {
    await message.reply(content);
  } catch (error) {
    // The issue exists either way; losing the courtesy link is not a failure.
    log.warn("Could not post the issue link back to Discord", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Escalation writes to GitHub under the project's name, so it is gated more
 * tightly than the read-only commands.
 */
export function isPermitted(ctx: BotContext, member: GuildMember | null): boolean {
  if (!member) return false;

  const allowed = ctx.config.escalation.allowedRoles;
  if (allowed.length === 0) {
    // No roles configured: fall back to the command's own permission gate.
    return member.permissions.has(PermissionFlagsBits.ManageMessages);
  }

  const wanted = new Set(allowed.map((name) => name.toLowerCase()));
  return member.roles.cache.some((role) => wanted.has(role.name.toLowerCase()));
}

function permissionMessage(ctx: BotContext): string {
  const allowed = ctx.config.escalation.allowedRoles;
  return allowed.length > 0
    ? `Only ${allowed.join(", ")} can turn messages into GitHub issues.`
    : "You need the Manage Messages permission to turn messages into GitHub issues.";
}
