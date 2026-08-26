import {
  ActionRowBuilder,
  ApplicationCommandType,
  ChannelType,
  ContextMenuCommandBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  type GuildMember,
  type MessageContextMenuCommandInteraction,
  type ModalSubmitInteraction,
  type TextBasedChannel,
} from "discord.js";

import {
  buildEntry,
  insertEntry,
  parseAdopters,
  serialize,
  ShowcaseValidationError,
  validateEntry,
} from "../../showcase/entry.js";
import { logger } from "../../util/logger.js";
import type { BotContext } from "../context.js";
import type { MessageCommand, ModalHandler } from "./types.js";

/**
 * Promoting a showcase post into the project's adopters list.
 *
 * People describe interesting uses of a project in chat, and that is where it
 * stays. This turns one into a pull request against the site, with the rules
 * the site enforces checked before the pull request exists rather than after
 * CI rejects it.
 */

const log = logger.child({ command: "showcase" });

export const MODAL_PREFIX = "showcase";

const FIELD_NAME = "name";
const FIELD_CATEGORY = "category";
const FIELD_CONTEXT = "context";
const FIELD_URL = "url";
const FIELD_GITHUB = "github";

export const showcaseCommand: MessageCommand = {
  kind: "message",
  name: "Add to Showcase",

  toJSON() {
    return new ContextMenuCommandBuilder()
      .setName("Add to Showcase")
      .setType(ApplicationCommandType.Message)
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
      .setDMPermission(false)
      .toJSON() as ReturnType<MessageCommand["toJSON"]>;
  },

  async execute(interaction: MessageContextMenuCommandInteraction, ctx: BotContext) {
    const settings = ctx.config.showcase;
    if (!settings) {
      await interaction.reply({
        content: "Showcase promotion is not configured for this project.",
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

    const message = interaction.targetMessage;

    const existing = await ctx.store.getPromotion(message.id);
    if (existing) {
      await interaction.reply({
        content: `That post was already promoted in pull request #${existing.number}: ${existing.url}`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.showModal(buildModal(ctx, message.id, message.content));
  },
};

function buildModal(ctx: BotContext, messageId: string, content: string): ModalBuilder {
  const settings = ctx.config.showcase!;

  const modal = new ModalBuilder()
    .setCustomId(`${MODAL_PREFIX}:${messageId}`)
    .setTitle("Add to showcase");

  const name = new TextInputBuilder()
    .setCustomId(FIELD_NAME)
    .setLabel("Name")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100)
    .setPlaceholder("The organization or person using the project");

  // Categories are a fixed set on the site, and a modal cannot offer a select,
  // so the accepted values go in the placeholder where they can be copied.
  const category = new TextInputBuilder()
    .setCustomId(FIELD_CATEGORY)
    .setLabel("Category")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100)
    .setPlaceholder(settings.categories.join(" | ").slice(0, 100));

  const context = new TextInputBuilder()
    .setCustomId(FIELD_CONTEXT)
    .setLabel("Context (a complete sentence)")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(300)
    .setValue(suggestContext(content));

  const url = new TextInputBuilder()
    .setCustomId(FIELD_URL)
    .setLabel("Link (https://…)")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(300)
    .setValue(firstUrl(content) ?? "");

  const github = new TextInputBuilder()
    .setCustomId(FIELD_GITHUB)
    .setLabel("GitHub account (optional)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(39)
    .setPlaceholder("Used to fetch their avatar; no image needed in the PR");

  return modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(name),
    new ActionRowBuilder<TextInputBuilder>().addComponents(category),
    new ActionRowBuilder<TextInputBuilder>().addComponents(context),
    new ActionRowBuilder<TextInputBuilder>().addComponents(url),
    new ActionRowBuilder<TextInputBuilder>().addComponents(github),
  );
}

/** The first https link in a message, as a starting point for the entry. */
export function firstUrl(content: string): string | null {
  const match = /https:\/\/[^\s<>()\[\]]+/.exec(content);
  return match ? match[0].replace(/[.,;:]+$/, "") : null;
}

/** The message's opening sentence, trimmed to fit and punctuated. */
export function suggestContext(content: string, limit = 200): string {
  const flattened = content.replace(/```[\s\S]*?```/g, " ").replace(/\s+/g, " ").trim();
  if (!flattened) return "";

  const sentence = /^(.{10,}?[.!?])(\s|$)/.exec(flattened)?.[1] ?? flattened;
  const trimmed = sentence.length <= limit ? sentence : `${sentence.slice(0, limit - 1).trimEnd()}…`;

  // The site requires a sentence ending in punctuation.
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export const showcaseModalHandler: ModalHandler = {
  prefix: MODAL_PREFIX,

  async handle(interaction: ModalSubmitInteraction, ctx: BotContext) {
    const settings = ctx.config.showcase;
    if (!settings) return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const messageId = interaction.customId.slice(MODAL_PREFIX.length + 1);

    const entry = buildEntry({
      name: interaction.fields.getTextInputValue(FIELD_NAME),
      category: interaction.fields.getTextInputValue(FIELD_CATEGORY),
      context: interaction.fields.getTextInputValue(FIELD_CONTEXT),
      url: interaction.fields.getTextInputValue(FIELD_URL),
      github: interaction.fields.getTextInputValue(FIELD_GITHUB),
    });

    try {
      const { content, sha } = await ctx.github.getFileWithSha(settings.repository, settings.path);
      const existing = parseAdopters(content);

      // Validated against the file as it is right now, so a duplicate added
      // since the modal opened is still caught.
      validateEntry(entry, { categories: settings.categories, existing });

      const alreadyPromoted = await ctx.store.getPromotion(messageId);
      if (alreadyPromoted) {
        await interaction.editReply(
          `That post was already promoted in pull request #${alreadyPromoted.number}: ${alreadyPromoted.url}`,
        );
        return;
      }

      const pull = await ctx.github.openPullRequest({
        repo: settings.repository,
        path: settings.path,
        content: serialize(insertEntry(existing, entry)),
        sha,
        branch: `${settings.branchPrefix}${slug(entry.name)}-${messageId.slice(-6)}`,
        title: `Add ${entry.name} to adopters`,
        body: buildPullRequestBody(entry, interaction, messageId),
        commitMessage: `Add ${entry.name} to adopters`,
      });

      await ctx.store.recordPromotion({
        discordMessageId: messageId,
        pullRequestUrl: pull.htmlUrl,
        pullRequestNumber: pull.number,
        promotedBy: interaction.user.id,
      });

      await interaction.editReply(`Opened pull request #${pull.number}: ${pull.htmlUrl}`);

      // Promotion state lives in the store, but only ephemeral replies surface
      // it, which makes the showcase read like a second list to reconcile by
      // hand. The visible reply and the tag keep the state on the post itself:
      // untagged posts are candidates, tagged ones are on the site.
      const message = await interaction.channel?.messages.fetch(messageId).catch(() => null);
      const replied = await message
        ?.reply(`✨ Added to the showcase — pull request **#${pull.number}**: ${pull.htmlUrl}`)
        .then(() => true)
        .catch(() => false);
      if (message && !replied) {
        log.warn(
          "Could not reply in the promoted post's thread. " +
            "The bot most likely lacks the Send Messages in Threads permission.",
        );
      }

      try {
        await tagPromotedThread(interaction.channel);
      } catch (error) {
        log.warn("Could not tag the promoted post", {
          error: error instanceof Error ? error.message : String(error),
        });
      }

      log.info("Promoted a showcase post", { name: entry.name, pull: pull.number });
    } catch (error) {
      if (error instanceof ShowcaseValidationError) {
        // The maintainer can fix these, so say exactly what to change.
        await interaction.editReply(`${error.message}\n\nRun the action again to retry.`);
        return;
      }

      log.error("Could not promote a showcase post", {
        error: error instanceof Error ? error.message : String(error),
      });
      await interaction.editReply(
        `Could not open the pull request: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },
};

function buildPullRequestBody(
  entry: { name: string; url: string },
  interaction: ModalSubmitInteraction,
  messageId: string,
): string {
  const link =
    interaction.guildId && interaction.channelId
      ? `https://discord.com/channels/${interaction.guildId}/${interaction.channelId}/${messageId}`
      : null;

  return [
    `Adds **${entry.name}** to the adopters list.`,
    "",
    `Source: ${entry.url}`,
    link ? `Shared in [Discord](${link}) and promoted by ${interaction.user.tag}.` : `Promoted by ${interaction.user.tag}.`,
    "",
    "The avatar is not included here; `script/adopters.mjs --sync` fetches it from the `github` field.",
  ].join("\n");
}

/** Forum tag marking a post that is on the website's adopters list. */
export const PROMOTED_TAG_NAME = "On the website";

/**
 * Tags a promoted forum post so its status is visible while browsing.
 *
 * The tag is created on the forum the first time it is needed, moderated so
 * that only people who can manage the forum apply it. Posts outside a forum,
 * a forum already at Discord's twenty-tag limit, and a post already carrying
 * five tags are all left alone — the promotion itself succeeded, and this is
 * bookkeeping, not the point.
 */
export async function tagPromotedThread(channel: TextBasedChannel | null): Promise<boolean> {
  if (!channel?.isThread()) return false;

  const parent = channel.parent;
  if (!parent || parent.type !== ChannelType.GuildForum) return false;

  const byName = (candidate: { name: string }) =>
    candidate.name.toLowerCase() === PROMOTED_TAG_NAME.toLowerCase();

  let tag = parent.availableTags.find(byName);
  if (!tag) {
    if (parent.availableTags.length >= 20) return false;
    const updated = await parent.setAvailableTags([
      ...parent.availableTags,
      { name: PROMOTED_TAG_NAME, moderated: true },
    ]);
    tag = updated.availableTags.find(byName);
    if (!tag) return false;
  }

  if (channel.appliedTags.includes(tag.id)) return true;
  if (channel.appliedTags.length >= 5) return false;

  await channel.setAppliedTags([...channel.appliedTags, tag.id]);
  return true;
}

export function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "adopter"
  );
}

export function isPermitted(ctx: BotContext, member: GuildMember | null): boolean {
  if (!member) return false;

  const allowed = ctx.config.showcase?.allowedRoles ?? [];
  if (allowed.length === 0) return member.permissions.has(PermissionFlagsBits.ManageMessages);

  const wanted = new Set(allowed.map((name) => name.toLowerCase()));
  return member.roles.cache.some((role) => wanted.has(role.name.toLowerCase()));
}

function permissionMessage(ctx: BotContext): string {
  const allowed = ctx.config.showcase?.allowedRoles ?? [];
  return allowed.length > 0
    ? `Only ${allowed.join(", ")} can promote posts to the showcase.`
    : "You need the Manage Messages permission to promote posts to the showcase.";
}
