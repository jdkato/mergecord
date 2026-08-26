import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import type { BotContext } from "../context.js";
import { issuesEmbed, projectEmbed, releaseEmbed, sponsorsEmbed } from "../embeds.js";
import { loadSupporters } from "../../sponsors/service.js";
import type { Command } from "./types.js";

export const projectCommand: Command = {
  name: "project",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("project")
      .setDescription("Current project status across every configured repository")
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    await interaction.deferReply();

    const [stats, releases, contributors, sponsors] = await Promise.all([
      ctx.github.getRepositoryStats(),
      ctx.github.listRecentReleases(1),
      ctx.store.countContributors(),
      ctx.store.countActiveSponsors(),
    ]);

    // One entry per repository, newest release first.
    const latestPerRepo = new Map<string, { repository: string; tagName: string; htmlUrl: string }>();
    for (const release of releases) {
      if (!latestPerRepo.has(release.repository)) {
        latestPerRepo.set(release.repository, {
          repository: release.repository,
          tagName: release.tagName,
          htmlUrl: release.htmlUrl,
        });
      }
    }

    const embed = projectEmbed(ctx.config, {
      latestReleases: [...latestPerRepo.values()],
      openIssues: stats.reduce((sum, repo) => sum + repo.openIssues, 0),
      openPullRequests: stats.reduce((sum, repo) => sum + repo.openPullRequests, 0),
      contributors,
      sponsors,
    });

    await interaction.editReply({ embeds: [embed] });
  },
};

export const releasesCommand: Command = {
  name: "releases",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("releases")
      .setDescription("Recent releases across every configured repository")
      .addStringOption((option) =>
        option.setName("repository").setDescription("Show only this repository").setRequired(false),
      )
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    await interaction.deferReply();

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

export const issuesCommand: Command = {
  name: "issues",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("issues")
      .setDescription("Open issues across every configured repository")
      .addStringOption((option) =>
        option
          .setName("label")
          .setDescription("Filter by label")
          .setRequired(false)
          .addChoices(
            { name: "good first issue", value: "good first issue" },
            { name: "help wanted", value: "help wanted" },
            { name: "documentation", value: "documentation" },
            { name: "bug", value: "bug" },
          ),
      )
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    await interaction.deferReply();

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
  name: "sponsors",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("sponsors")
      .setDescription("Who is supporting the project")
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    await interaction.deferReply();

    const [total, supporters] = await Promise.all([
      ctx.store.countActiveSponsors(),
      loadSupporters(ctx.store),
    ]);

    // Names come from sponsorships that carry a public GitHub login; the count
    // covers everyone, including anonymous and private sponsors. Amounts are
    // never rendered.
    await interaction.editReply({
      embeds: [sponsorsEmbed(ctx.config, { total, supporters: [...supporters.values()].slice(0, 40) })],
    });
  },
};
