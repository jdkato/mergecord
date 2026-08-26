import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { getProfile } from "../../contributors/service.js";
import { loadSupporters } from "../../sponsors/service.js";
import type { BotContext } from "../context.js";
import { getRoleResolver } from "../context.js";
import { contributorEmbed } from "../embeds.js";
import type { Command } from "./types.js";

export const contributorCommand: Command = {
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

    if (!link) {
      await interaction.editReply({
        content: isSelf
          ? "You have not linked a GitHub account yet. Run `/link github` to connect one."
          : `**${target.displayName}** has not linked a GitHub account.`,
      });
      return;
    }

    const [profile, supporters, resolver] = await Promise.all([
      getProfile(ctx.store, link.githubUserId),
      loadSupporters(ctx.store),
      getRoleResolver(ctx),
    ]);

    const member = await interaction.guild?.members.fetch(target.id).catch(() => null);
    const roleNames = member
      ? [...resolver.currentRoleKeys(member)]
          .map((key) => ctx.config.roles.find((role) => role.key === key)?.name)
          .filter((name): name is string => Boolean(name))
          .sort()
      : [];

    const embed = contributorEmbed(ctx.config, {
      displayName: member?.displayName ?? target.displayName,
      githubLogin: link.githubLogin,
      avatarUrl: target.displayAvatarURL(),
      profile,
      roleNames,
      isSupporter: supporters.has(link.githubLogin.toLowerCase()),
    });

    await interaction.editReply({ embeds: [embed] });
  },
};

export const helpCommand: Command = {
  name: "help",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("help")
      .setDescription("What this bot can do")
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    const lines = [
      `**${ctx.config.project.name}** — community commands`,
      "",
      "`/link github` — connect your GitHub account for contributor and sponsor roles",
      "`/unlink github` — disconnect it again",
      "`/contributor [user]` — contribution profile across every project repository",
      "`/project` — current project status",
      "`/releases` — recent releases across all repositories",
      "`/issues [label]` — open issues, optionally filtered (try `good first issue`)",
      "`/sponsors` — who is supporting the project",
      "",
      `Tracking ${ctx.config.github.repositories.length} ` +
        `${ctx.config.github.repositories.length === 1 ? "repository" : "repositories"} ` +
        `in \`${ctx.config.github.organization}\`.`,
    ];

    await interaction.reply({ content: lines.join("\n"), flags: MessageFlags.Ephemeral });
  },
};
