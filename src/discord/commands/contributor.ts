import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { getProfile, nextMilestone } from "../../contributors/service.js";
import { loadSupporters } from "../../sponsors/service.js";
import type { BotContext } from "../context.js";
import { getRoleResolver } from "../context.js";
import { contributorEmbed } from "../embeds.js";
import type { Command } from "./types.js";

export const contributorCommand: Command = {
  kind: "chat",
  name: "contributor",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("contributor")
      .setDescription("Show a contributor profile across every project repository")
      .addUserOption((option) =>
        option.setName("user").setDescription("Whose profile to show (defaults to you)").setRequired(false),
      )
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    await interaction.deferReply();

    const target = interaction.options.getUser("user") ?? interaction.user;
    const isSelf = target.id === interaction.user.id;

    const link = await ctx.store.getLinkByDiscordId(target.id);

    const [supporters, resolver, grants] = await Promise.all([
      loadSupporters(ctx.store),
      getRoleResolver(ctx),
      ctx.store.listManualGrants(target.id),
    ]);

    const profile = link ? await getProfile(ctx.store, link.githubUserId) : null;

    const member = await interaction.guild?.members.fetch(target.id).catch(() => null);
    const roleNames = member
      ? [...resolver.currentRoleKeys(member)]
          .map((key) => ctx.config.roles.find((role) => role.key === key)?.name)
          .filter((name): name is string => Boolean(name))
          .sort()
      : [];

    const recognitions = grants
      .map((grant) => grant.reason)
      .filter((reason): reason is string => Boolean(reason?.trim()));

    // Someone recognized for documentation, triage, or community work may
    // never have linked GitHub. They still have a profile worth showing.
    if (!link && roleNames.length === 0 && recognitions.length === 0) {
      await interaction.editReply({
        content: isSelf
          ? "You have not linked a GitHub account yet. Run `/link github` to connect one."
          : `**${target.displayName}** has not linked a GitHub account.`,
      });
      return;
    }

    const embed = contributorEmbed(ctx.config, {
      displayName: member?.displayName ?? target.displayName,
      githubLogin: link?.githubLogin ?? null,
      avatarUrl: target.displayAvatarURL(),
      profile,
      roleNames,
      isSupporter: link ? supporters.has(link.githubLogin.toLowerCase()) : false,
      nextMilestone: profile ? nextMilestone(profile.totalContributions) : null,
      recognitions,
    });

    const notice =
      !link && isSelf
        ? "\n\n_Link your GitHub account with `/link github` to include your contributions here._"
        : "";

    await interaction.editReply({ embeds: [embed], ...(notice ? { content: notice.trim() } : {}) });
  },
};

export const helpCommand: Command = {
  kind: "chat",
  name: "help",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("help")
      .setDescription("What this bot can do")
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    const repositories = ctx.config.github.repositories.length;

    // Ordered by what a member is most likely to want, not alphabetically.
    // Admin commands are deliberately absent; this is the member's view.
    const lines = [
      `**${ctx.config.project.name} on Discord**`,
      "",
      "I connect this server to the project on GitHub — so contributions and sponsorship are " +
        "recognized here automatically, and you can look things up without leaving Discord.",
      "",
      "__Start here__",
      "`/link github` — connect your GitHub account. Contributions and sponsorship then earn " +
        "roles on their own. Only asks for `read:user`; never stores a token or your email.",
      "`/contribute` — find somewhere to start, based on what you have already done",
      "",
      "__Look things up__",
      "`/project` — open issues, pull requests, contributors, sponsors",
      "`/releases [repository]` — what shipped recently",
      "`/issues [label]` — what is open, filterable (try `good first issue`)",
      ...(ctx.config.gitbook ? ["`/docs [query]` — search the documentation"] : []),
      ...(ctx.config.packages ? ["`/packages [tag]` — browse the package registry"] : []),
      "",
      "__People__",
      "`/contributor [user]` — a contribution profile across every project repository",
      "`/sponsors` — who is supporting the project",
      "`/unlink github` — disconnect your GitHub account again",
      "",
      `Tracking ${repositories} ${repositories === 1 ? "repository" : "repositories"} ` +
        `in \`${ctx.config.github.organization}\`.`,
    ];

    await interaction.reply({ content: lines.join("\n"), flags: MessageFlags.Ephemeral });
  },
};
