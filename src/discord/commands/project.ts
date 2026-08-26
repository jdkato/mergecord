import { MessageFlags, SlashCommandBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction } from "discord.js";

import { gatherProjectStatus } from "../../dashboard/service.js";
import type { BotContext } from "../context.js";
import { issuesEmbed, projectStatusView, releaseEmbed, sponsorsEmbed } from "../embeds.js";
import { selectSpotlight, summarizeSponsors } from "../../sponsors/service.js";
import type { Command } from "./types.js";

export const projectCommand: Command = {
  kind: "chat",
  name: "project",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("project")
      .setDescription("Current project status across every configured repository")
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    await interaction.deferReply();

    // Same figures the persistent dashboard shows, so the two never disagree.
    const status = await gatherProjectStatus(ctx);
    await interaction.editReply({
      components: [projectStatusView(ctx.config, status)],
      flags: MessageFlags.IsComponentsV2,
    });
  },
};

export const releasesCommand: Command = {
  kind: "chat",
  name: "releases",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("releases")
      .setDescription("Recent releases across every configured repository")
      .addBooleanOption((option) =>
        option
          .setName("share")
          .setDescription("Post the reply in the channel instead of just to you")
          .setRequired(false),
      )
      .addStringOption((option) =>
        option.setName("repository").setDescription("Show only this repository").setRequired(false),
      )
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    // Listings are for the person asking unless they chose to share; a wall
    // of issues in the middle of a conversation helps nobody.
    const share = interaction.options.getBoolean("share") ?? false;
    await interaction.deferReply(share ? {} : { flags: MessageFlags.Ephemeral });

    const repository = interaction.options.getString("repository");

    if (repository && !ctx.github.repositories.includes(repository)) {
      await interaction.editReply(
        `\`${repository}\` is not one of the configured repositories. ` +
          `Try: ${ctx.github.repositories.map((repo) => `\`${repo}\``).join(", ")}.`,
      );
      return;
    }

    const releases = (await ctx.github.listRecentReleases(repository ? 5 : 2))
      .filter((release) => !release.draft)
      .filter((release) => !repository || release.repository === repository)
      .slice(0, 5);

    if (releases.length === 0) {
      await interaction.editReply("No releases found yet.");
      return;
    }

    await interaction.editReply({
      embeds: releases.map((release) => releaseEmbed(ctx.config, release)),
    });
  },
};


/**
 * Labels change rarely and autocomplete fires on every keystroke, so the
 * label list is fetched at most once every ten minutes.
 */
const LABEL_CACHE_MS = 10 * 60_000;
let labelCache: { labels: string[]; fetchedAt: number } | null = null;

async function cachedLabels(ctx: BotContext): Promise<string[]> {
  if (labelCache && Date.now() - labelCache.fetchedAt < LABEL_CACHE_MS) return labelCache.labels;
  const labels = await ctx.github.listIssueLabels();
  labelCache = { labels, fetchedAt: Date.now() };
  return labels;
}

export const issuesCommand: Command = {
  kind: "chat",
  name: "issues",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("issues")
      .setDescription("Open issues across every configured repository")
      .addBooleanOption((option) =>
        option
          .setName("share")
          .setDescription("Post the reply in the channel instead of just to you")
          .setRequired(false),
      )
      .addStringOption((option) =>
        option
          .setName("label")
          .setDescription("Filter by label")
          .setRequired(false)
          // The choices are the repositories' real labels, served live.
          .setAutocomplete(true),
      )
      .toJSON();
  },

  async autocomplete(interaction: AutocompleteInteraction, ctx: BotContext) {
    const typed = interaction.options.getFocused().toLowerCase();
    const labels = await cachedLabels(ctx);
    const matches = labels
      .filter((label) => label.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((label) => ({ name: label, value: label }));
    await interaction.respond(matches);
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    // Listings are for the person asking unless they chose to share; a wall
    // of issues in the middle of a conversation helps nobody.
    const share = interaction.options.getBoolean("share") ?? false;
    await interaction.deferReply(share ? {} : { flags: MessageFlags.Ephemeral });

    const label = interaction.options.getString("label");
    const issues = await ctx.github.listOpenIssues({
      ...(label ? { labels: [label] } : {}),
      perRepo: 10,
    });

    await interaction.editReply({
      embeds: [issuesEmbed(ctx.config, issues.slice(0, 15), label)],
    });
  },
};

export const sponsorsCommand: Command = {
  kind: "chat",
  name: "sponsors",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("sponsors")
      .setDescription("Who is supporting the project")
      .addBooleanOption((option) =>
        option
          .setName("share")
          .setDescription("Post the reply in the channel instead of just to you")
          .setRequired(false),
      )
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    // Listings are for the person asking unless they chose to share; a wall
    // of issues in the middle of a conversation helps nobody.
    const share = interaction.options.getBoolean("share") ?? false;
    await interaction.deferReply(share ? {} : { flags: MessageFlags.Ephemeral });

    // One pass over the stored sponsorships answers everything the embed
    // needs — the total, the split across platforms, and who can be named —
    // so the count and the names can never disagree.
    const summary = summarizeSponsors(await ctx.store.listActiveSponsorships());
    const spotlight = selectSpotlight(ctx.config, summary.named);

    // The embed decides how many names fit; it counts whoever is left over,
    // which a slice here could only get wrong.
    await interaction.editReply({
      embeds: [sponsorsEmbed(ctx.config, summary, spotlight)],
    });
  },
};
