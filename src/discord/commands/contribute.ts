import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { getProfile } from "../../contributors/service.js";
import { chooseIssues, stageFor, type LabelledIssues } from "../../onboarding/service.js";
import type { BotContext } from "../context.js";
import { onboardingEmbed } from "../embeds.js";
import type { ChatCommand } from "./types.js";

/**
 * Where to start contributing, answered for the person asking.
 *
 * Everything the bot already knows — whether they have linked GitHub, whether
 * they have landed anything — is used to say the one useful thing rather than
 * the whole contributing guide.
 */
export const contributeCommand: ChatCommand = {
  kind: "chat",
  name: "contribute",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("contribute")
      .setDescription("Find somewhere to start contributing")
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    await interaction.deferReply();

    const link = await ctx.store.getLinkByDiscordId(interaction.user.id);
    const profile = link ? await getProfile(ctx.store, link.githubUserId) : null;
    const stage = stageFor(link, profile);

    // Labels are tried in configured order, so a newcomer is not handed a hard
    // task simply because it sorted first.
    const results: LabelledIssues[] = [];
    for (const label of ctx.config.onboarding.goodFirstIssueLabels) {
      const issues = await ctx.github.listOpenIssues({ labels: [label], perRepo: 5 });
      results.push({ label, issues });
    }

    await interaction.editReply({
      embeds: [
        onboardingEmbed(ctx.config, {
          stage,
          suggestions: chooseIssues(results),
          contributingUrl: ctx.config.onboarding.contributingUrl,
          hasDocs: Boolean(ctx.config.gitbook),
        }),
      ],
    });
  },
};
