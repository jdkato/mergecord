import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { reconcileMember } from "../../jobs/reconcile.js";
import { logger } from "../../util/logger.js";
import type { BotContext } from "../context.js";
import type { Command } from "./types.js";

const log = logger.child({ command: "link" });

export const linkCommand: Command = {
  kind: "chat",
  name: "link",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("link")
      .setDescription("Connect an external account to your Discord account")
      .addSubcommand((sub) =>
        sub.setName("github").setDescription("Link your GitHub account to receive contributor and sponsor roles"),
      )
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    if (!ctx.linking) {
      await interaction.reply({
        content:
          "Account linking is not configured on this server. A maintainer needs to set " +
          "`GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, and `PUBLIC_URL`.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // The URL authorizes a link to the invoking user, so it must not be visible
    // to anyone else in the channel.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const existing = await ctx.store.getLinkByDiscordId(interaction.user.id);
    const url = await ctx.linking.createAuthorizationUrl(interaction.user.id);

    const preamble = existing
      ? `You are currently linked to **@${existing.githubLogin}**. Authorizing again will replace that link.`
      : "Linking your GitHub account lets the bot recognize your contributions and sponsorship.";

    await interaction.editReply({
      content:
        `${preamble}\n\n**[Authorize with GitHub](${url})**\n\n` +
        "This link is single-use and expires in 10 minutes. Mergecord only requests `read:user`, " +
        "and stores your GitHub user ID — never a token, and never your email address.",
    });
  },
};

export const unlinkCommand: Command = {
  kind: "chat",
  name: "unlink",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("unlink")
      .setDescription("Disconnect an external account from your Discord account")
      .addSubcommand((sub) => sub.setName("github").setDescription("Unlink your GitHub account"))
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const removed = await ctx.store.unlinkDiscordUser(interaction.user.id);

    if (!removed) {
      await interaction.editReply("Your Discord account is not linked to a GitHub account.");
      return;
    }

    // Roles derived from the link no longer have a basis. Permanent roles are
    // kept, so unlinking never erases recognition already earned.
    let note = "";
    try {
      const result = await reconcileMember(ctx, interaction.user.id);
      if (result && result.removed.length > 0) {
        note = `\n\nRemoved: ${result.removed.join(", ")}.`;
      }
    } catch (error) {
      log.warn("Could not reconcile roles after unlink", {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    await interaction.editReply(
      `Unlinked your GitHub account. Run \`/link github\` any time to reconnect it.${note}`,
    );
  },
};
