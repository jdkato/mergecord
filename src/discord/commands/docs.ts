import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { MAX_QUERY_LENGTH, publicUrl } from "../../gitbook/client.js";
import type { BotContext } from "../context.js";
import { docsEmbed } from "../embeds.js";
import type { ChatCommand } from "./types.js";

/**
 * Documentation search from Discord.
 *
 * Half the questions an open-source community fields are already answered in
 * the documentation. This makes answering them a single command rather than a
 * hunt for the right link.
 */
export const docsCommand: ChatCommand = {
  kind: "chat",
  name: "docs",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("docs")
      .setDescription("Search the project documentation")
      .addStringOption((option) =>
        option
          .setName("query")
          .setDescription("What to search for")
          .setRequired(true)
          .setMaxLength(MAX_QUERY_LENGTH),
      )
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    if (!ctx.docs) {
      await interaction.reply({
        content: "Documentation search is not configured on this server.",
      });
      return;
    }

    // Private like every search reply; point people at the command instead.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const query = interaction.options.getString("query", true);
    const siteUrl = ctx.config.gitbook?.siteUrl ?? null;

    const results = await ctx.docs.search(query);

    await interaction.editReply({
      embeds: [
        docsEmbed(
          ctx.config,
          query,
          results.map((result) => ({
            title: result.title,
            url: publicUrl(result, siteUrl),
            excerpt: result.excerpt,
            ancestors: result.ancestors,
          })),
        ),
      ],
    });
  },
};
