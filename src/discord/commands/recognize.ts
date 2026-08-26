import {
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";

import { reconcileMember } from "../../jobs/reconcile.js";
import { logger } from "../../util/logger.js";
import type { BotContext } from "../context.js";
import type { Command } from "./types.js";

/**
 * Maintainer-facing recognition.
 *
 * Merged pull requests are an easy automatic signal, but plenty of real
 * contribution — documentation, triage, design, testing, community support —
 * leaves no trace GitHub can count. These commands are how a maintainer
 * recognizes that work.
 *
 * Role choices are built from the loaded config, so a project that defines a
 * `package_author` role gets it here without a code change.
 */

/** Discord allows at most 25 choices per option. */
const MAX_CHOICES = 25;

function roleChoices(ctx: BotContext): { name: string; value: string }[] {
  if (ctx.config.roles.length > MAX_CHOICES) {
    // Silently dropping roles would look like a bug from inside Discord.
    logger.child({ component: "recognize" }).warn(
      "More roles are configured than Discord allows as command choices; " +
        "the excess will not be selectable in /recognize or /unrecognize",
      {
        configured: ctx.config.roles.length,
        limit: MAX_CHOICES,
        omitted: ctx.config.roles.slice(MAX_CHOICES).map((role) => role.name),
      },
    );
  }

  return ctx.config.roles
    .slice(0, MAX_CHOICES)
    .map((role) => ({ name: role.name, value: role.key }));
}

export function buildRecognizeCommand(ctx: BotContext): Command {
  const choices = roleChoices(ctx);

  return {
    kind: "chat",
    name: "recognize",

    toJSON() {
      return new SlashCommandBuilder()
        .setName("recognize")
        .setDescription("Grant someone a role for contributions GitHub cannot measure")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .setDMPermission(false)
        .addUserOption((option) =>
          option.setName("user").setDescription("Who to recognize").setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("role")
            .setDescription("Which role to grant")
            .setRequired(true)
            .addChoices(...choices),
        )
        .addStringOption((option) =>
          option
            .setName("reason")
            .setDescription("What they did, for the record")
            .setRequired(false),
        )
        .toJSON();
    },

    async execute(interaction: ChatInputCommandInteraction, context: BotContext) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const target = interaction.options.getUser("user", true);
      const roleKey = interaction.options.getString("role", true);
      const reason = interaction.options.getString("reason");

      const role = context.config.roles.find((candidate) => candidate.key === roleKey);
      if (!role) {
        await interaction.editReply(`\`${roleKey}\` is not a configured role.`);
        return;
      }

      await context.store.addManualGrant({
        discordUserId: target.id,
        roleKey,
        grantedBy: interaction.user.id,
        reason,
      });

      const applied = await reconcileMember(context, target.id);

      if (!applied) {
        await interaction.editReply(
          `Recorded **${role.name}** for **${target.displayName}**, but they are not in this server. ` +
            "The role will be applied if they join.",
        );
        return;
      }

      await interaction.editReply(
        applied.added.length > 0
          ? `Granted **${role.name}** to **${target.displayName}**.`
          : `**${target.displayName}** already holds **${role.name}**. The grant is recorded.`,
      );
    },
  };
}

export function buildUnrecognizeCommand(ctx: BotContext): Command {
  const choices = roleChoices(ctx);

  return {
    kind: "chat",
    name: "unrecognize",

    toJSON() {
      return new SlashCommandBuilder()
        .setName("unrecognize")
        .setDescription("Withdraw a manually granted role")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .setDMPermission(false)
        .addUserOption((option) =>
          option.setName("user").setDescription("Whose grant to withdraw").setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("role")
            .setDescription("Which role to withdraw")
            .setRequired(true)
            .addChoices(...choices),
        )
        .toJSON();
    },

    async execute(interaction: ChatInputCommandInteraction, context: BotContext) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const target = interaction.options.getUser("user", true);
      const roleKey = interaction.options.getString("role", true);

      const role = context.config.roles.find((candidate) => candidate.key === roleKey);
      if (!role) {
        await interaction.editReply(`\`${roleKey}\` is not a configured role.`);
        return;
      }

      const removed = await context.store.removeManualGrant(target.id, roleKey);
      if (!removed) {
        await interaction.editReply(`**${target.displayName}** has no manual grant for **${role.name}**.`);
        return;
      }

      const applied = await reconcileMember(context, target.id);

      // A permanent role survives withdrawal of the grant that created it,
      // which is deliberate: recognition already given is not taken back
      // automatically.
      const note =
        applied && applied.removed.length === 0 && role.permanent
          ? ` The **${role.name}** role itself is permanent and was left in place; remove it manually if you meant to.`
          : "";

      await interaction.editReply(`Withdrew the **${role.name}** grant from **${target.displayName}**.${note}`);
    },
  };
}
