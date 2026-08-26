import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { fetchRegistry } from "../../packages/registry.js";
import type { BotContext } from "../context.js";
import { packagesEmbed } from "../embeds.js";
import type { ChatCommand } from "./types.js";

/**
 * Browsing the project's package registry from Discord.
 *
 * The registry is small and changes rarely, so it is read on demand rather
 * than cached; the reconciliation sync is what keeps stored ownership current.
 */
export const packagesCommand: ChatCommand = {
  kind: "chat",
  name: "packages",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("packages")
      .setDescription("Browse the project's package registry")
      .addBooleanOption((option) =>
        option
          .setName("share")
          .setDescription("Post the reply in the channel instead of just to you")
          .setRequired(false),
      )
      .addStringOption((option) =>
        option.setName("tag").setDescription("Only show packages with this tag").setRequired(false),
      )
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    const settings = ctx.config.packages;
    if (!settings) {
      await interaction.reply({ content: "No package registry is configured for this project." });
      return;
    }

    // Listings are for the person asking unless they chose to share; a wall
    // of issues in the middle of a conversation helps nobody.
    const share = interaction.options.getBoolean("share") ?? false;
    await interaction.deferReply(share ? {} : { flags: MessageFlags.Ephemeral });

    const tag = interaction.options.getString("tag");
    const entries = await fetchRegistry(ctx.github, {
      repository: settings.repository,
      path: settings.path,
    });

    const filtered = tag
      ? entries.filter((entry) => entry.tags.some((candidate) => candidate.toLowerCase() === tag.toLowerCase()))
      : entries;

    await interaction.editReply({
      embeds: [packagesEmbed(ctx.config, filtered.slice(0, 25), tag)],
    });
  },
};
