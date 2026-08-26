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
  type Message,
  type MessageContextMenuCommandInteraction,
  type ModalSubmitInteraction,
} from "discord.js";

import { cleanAnswer, FaqError, insertEntry, readSections } from "../../faq/document.js";
import { logger } from "../../util/logger.js";
import type { BotContext } from "../context.js";
import type { MessageCommand, ModalHandler } from "./types.js";

/**
 * Folding a good Discord answer back into the documentation FAQ.
 *
 * The FAQ already sends people to Discord when it does not cover their case,
 * so the answer they get there belongs back in the FAQ. Editing the real
 * document rather than keeping a Discord-only archive is the point: the
 * documentation is what search engines index.
 */

const log = logger.child({ command: "faq" });

export const MODAL_PREFIX = "faq";

const FIELD_SECTION = "section";
const FIELD_QUESTION = "question";
const FIELD_ANSWER = "answer";

export const faqCommand: MessageCommand = {
  kind: "message",
  name: "Save to FAQ",

  toJSON() {
    return new ContextMenuCommandBuilder()
      .setName("Save to FAQ")
      .setType(ApplicationCommandType.Message)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
      .setDMPermission(false)
      .toJSON() as ReturnType<MessageCommand["toJSON"]>;
  },

  async execute(interaction: MessageContextMenuCommandInteraction, ctx: BotContext) {
    const settings = ctx.config.faq;
    if (!settings) {
      await interaction.reply({
        content: "FAQ promotion is not configured for this project.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!isPermitted(ctx, interaction.member as GuildMember | null)) {
      await interaction.reply({ content: permissionMessage(ctx), flags: MessageFlags.Ephemeral });
      return;
    }

    const message = interaction.targetMessage;

    const existing = await ctx.store.getFaqPromotion(message.id);
    if (existing) {
      await interaction.reply({
        content: `That answer is already in pull request #${existing.number}: ${existing.url}`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!message.content.trim()) {
      await interaction.reply({
        content: "That message has no text to turn into an answer.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Sections come from the live document, so they cannot drift out of step
    // with what the FAQ actually contains.
    const { content } = await ctx.github.getFileWithSha(settings.repository, settings.path);
    const sections = readSections(content).map((section) => section.title);

    // The answer usually replies to the question, which makes a better
    // starting point for the heading than the answer's own first line.
    const question = await fetchQuestion(message);

    await interaction.showModal(buildModal(message.id, sections, question, message.content));
  },
};

async function fetchQuestion(message: Message): Promise<string> {
  const referenceId = message.reference?.messageId;
  if (!referenceId) return "";

  const original = await message.channel.messages.fetch(referenceId).catch(() => null);
  if (!original?.content.trim()) return "";

  const firstLine =
    original.content
      .replace(/```[\s\S]*?```/g, " ")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";

  return firstLine.slice(0, 200);
}

function buildModal(
  messageId: string,
  sections: string[],
  question: string,
  answer: string,
): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(`${MODAL_PREFIX}:${messageId}`)
    .setTitle("Save answer to the FAQ");

  const section = new TextInputBuilder()
    .setCustomId(FIELD_SECTION)
    .setLabel("Section")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100)
    // A modal cannot offer a select, so the real headings go where they can
    // be read and copied.
    .setPlaceholder(sections.join(" | ").slice(0, 100));

  const questionInput = new TextInputBuilder()
    .setCustomId(FIELD_QUESTION)
    .setLabel("Question")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(200)
    .setValue(question);

  const answerInput = new TextInputBuilder()
    .setCustomId(FIELD_ANSWER)
    .setLabel("Answer (Markdown)")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(3800)
    .setValue(cleanAnswer(answer).slice(0, 3800));

  return modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(section),
    new ActionRowBuilder<TextInputBuilder>().addComponents(questionInput),
    new ActionRowBuilder<TextInputBuilder>().addComponents(answerInput),
  );
}

export const faqModalHandler: ModalHandler = {
  prefix: MODAL_PREFIX,

  async handle(interaction: ModalSubmitInteraction, ctx: BotContext) {
    const settings = ctx.config.faq;
    if (!settings) return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const messageId = interaction.customId.slice(MODAL_PREFIX.length + 1);
    const section = interaction.fields.getTextInputValue(FIELD_SECTION);
    const question = interaction.fields.getTextInputValue(FIELD_QUESTION);
    const answer = interaction.fields.getTextInputValue(FIELD_ANSWER);

    try {
      const { content, sha } = await ctx.github.getFileWithSha(settings.repository, settings.path);

      // Validated against the document as it is now, so a question added
      // since the modal opened is still caught as a duplicate.
      const updated = insertEntry(content, { section, question, answer: cleanAnswer(answer) });

      const already = await ctx.store.getFaqPromotion(messageId);
      if (already) {
        await interaction.editReply(
          `That answer is already in pull request #${already.number}: ${already.url}`,
        );
        return;
      }

      const pull = await ctx.github.openPullRequest({
        repo: settings.repository,
        path: settings.path,
        content: updated,
        sha,
        branch: `${settings.branchPrefix}${slug(question)}-${messageId.slice(-6)}`,
        title: `FAQ: ${question.trim()}`,
        body: buildPullRequestBody(question, interaction, messageId),
        commitMessage: `Add an FAQ entry on ${question.trim()}`,
      });

      await ctx.store.recordFaqPromotion({
        discordMessageId: messageId,
        question,
        pullRequestUrl: pull.htmlUrl,
        pullRequestNumber: pull.number,
        promotedBy: interaction.user.id,
      });

      await interaction.editReply(`Opened pull request #${pull.number}: ${pull.htmlUrl}`);

      const message = await interaction.channel?.messages.fetch(messageId).catch(() => null);
      await message
        ?.reply(`📖 Added to the FAQ — pull request **#${pull.number}**: ${pull.htmlUrl}`)
        .catch(() => null);

      log.info("Promoted an answer to the FAQ", { question, pull: pull.number });
    } catch (error) {
      if (error instanceof FaqError) {
        // These are fixable by whoever is filling in the form.
        await interaction.editReply(`${error.message}\n\nRun the action again to retry.`);
        return;
      }

      log.error("Could not promote an answer to the FAQ", {
        error: error instanceof Error ? error.message : String(error),
      });
      await interaction.editReply(
        `Could not open the pull request: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },
};

function buildPullRequestBody(
  question: string,
  interaction: ModalSubmitInteraction,
  messageId: string,
): string {
  const link =
    interaction.guildId && interaction.channelId
      ? `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}/${messageId}`
      : null;

  return [
    `Adds an FAQ entry answering **${question.trim()}**`,
    "",
    link
      ? `Answered in [Discord](${link}) and folded in by ${interaction.user.tag}.`
      : `Folded in by ${interaction.user.tag}.`,
    "",
    "The FAQ points people to Discord when it does not cover their case, so this is that loop closing.",
  ].join("\n");
}

export function slug(question: string): string {
  return (
    question
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "entry"
  );
}

export function isPermitted(ctx: BotContext, member: GuildMember | null): boolean {
  if (!member) return false;

  const allowed = ctx.config.faq?.allowedRoles ?? [];
  if (allowed.length === 0) return member.permissions.has(PermissionFlagsBits.ManageMessages);

  const wanted = new Set(allowed.map((name) => name.toLowerCase()));
  return member.roles.cache.some((role) => wanted.has(role.name.toLowerCase()));
}

function permissionMessage(ctx: BotContext): string {
  const allowed = ctx.config.faq?.allowedRoles ?? [];
  return allowed.length > 0
    ? `Only ${allowed.join(", ")} can add answers to the FAQ.`
    : "You need the Manage Messages permission to add answers to the FAQ.";
}
