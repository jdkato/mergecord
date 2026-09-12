import {
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";

import { logger } from "../../util/logger.js";
import { getGuild, type BotContext } from "../context.js";
import { diagnose, isReady, provision, type SetupReport } from "../setup.js";
import type { ChatCommand } from "./types.js";

/**
 * What this server still needs, and optionally creating it.
 *
 * Setup fails in a few predictable ways, and all of them are visible at
 * startup — but a log line scrolls past, and the person wondering is usually
 * in Discord rather than in a terminal.
 */
export const setupCommand: ChatCommand = {
  kind: "chat",
  name: "setup",

  toJSON() {
    return new SlashCommandBuilder()
      .setName("setup")
      .setDescription("Check what this server still needs for the bot to work")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .setDMPermission(false)
      .addBooleanOption((option) =>
        option
          .setName("create")
          .setDescription("Create the missing channels and roles")
          .setRequired(false),
      )
      .toJSON();
  },

  async execute(interaction: ChatInputCommandInteraction, ctx: BotContext) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const guild = await getGuild(ctx);
    await guild.roles.fetch();
    await guild.channels.fetch();

    const externalAccess = await ctx.github.checkExternalAccess();

    let report = diagnose(guild, ctx.config, externalAccess);
    const lines: string[] = [];

    if (interaction.options.getBoolean("create")) {
      if (!report.canCreateChannels) {
        lines.push(
          "⚠️ I cannot create channels — I need the **Manage Channels** permission. " +
            "Roles below were still attempted.",
          "",
        );
      }

      const created = await provision(guild, report, ctx.config.roles);

      if (created.createdChannels.length > 0) {
        lines.push(`Created channels: ${created.createdChannels.map((n) => `#${n}`).join(", ")}`);
      }
      if (created.createdRoles.length > 0) {
        lines.push(`Created roles: ${created.createdRoles.join(", ")}`);
      }
      if (created.restyledRoles.length > 0) {
        lines.push(`Updated colour or visibility: ${created.restyledRoles.join(", ")}`);
      }
      for (const failure of created.failed) {
        lines.push(`Could not create **${failure.name}** — ${failure.reason}`);
      }
      if (lines.length > 0) lines.push("");

      // Re-read, so what follows reflects what now exists. Repository access
      // is not something `create:true` can have changed, so it is not re-asked.
      await guild.roles.fetch();
      await guild.channels.fetch();
      report = diagnose(guild, ctx.config, externalAccess);
    }

    lines.push(...render(report, ctx));

    logger.child({ command: "setup" }).info("Ran a setup check", {
      ready: isReady(report),
      missingChannels: report.channels.filter((c) => c.state === "missing").length,
    });

    await interaction.editReply(lines.join("\n").slice(0, 1900));
  },
};

function render(report: SetupReport, ctx: BotContext): string[] {
  const lines: string[] = [`**${ctx.config.project.name} — setup check**`, ""];

  lines.push("__Channels__");
  if (report.channels.length === 0) {
    lines.push("_None configured. Channel features are off._");
  } else {
    for (const { channel, state } of report.channels) {
      const mark = state === "found" ? "✅" : "❌";
      const suffix = state === "found" ? "" : ` — ${channel.purpose}`;
      lines.push(`${mark} \`${channel.reference}\`${suffix}`);
    }
  }

  lines.push("", "__Roles__");
  if (report.roles.length === 0) {
    lines.push("_None configured. No roles will be managed._");
  } else {
    for (const role of report.roles) {
      if (role.state === "missing") {
        lines.push(`❌ ${role.name} — does not exist`);
      } else if (role.state === "above-bot") {
        lines.push(`⚠️ ${role.name} — sits above my own role, so I cannot assign it`);
      } else if (role.drift.length > 0) {
        const wanted = role.drift.map((d) => (d === "color" ? "colour" : "member-list visibility"));
        lines.push(`🎨 ${role.name} — ${wanted.join(" and ")} differs from your config`);
      } else {
        lines.push(`✅ ${role.name}`);
      }
    }
  }

  if (report.missingPermissions.length > 0) {
    lines.push("", "__Missing permissions__", `❌ ${report.missingPermissions.join(", ")}`);
  }

  // Only worth a section when one is unreadable: a working token is the
  // normal case and does not need a line per repository to say so.
  const unreadable = report.externalRepositories.filter((entry) => !entry.readable);
  if (unreadable.length > 0) {
    lines.push("", "__Third-party repositories__");
    for (const entry of unreadable) {
      const why = entry.reason ? ` (${entry.reason.slice(0, 80)})` : "";
      lines.push(`❌ \`${entry.repository}\`${why} — I cannot read it, so its releases never arrive`);
    }
  }

  lines.push("", "__Next__");

  if (isReady(report)) {
    lines.push("Everything this configuration needs is in place.");
    return lines;
  }

  const missing =
    report.channels.some((c) => c.state === "missing") ||
    report.roles.some((r) => r.state === "missing");
  const drifted = report.roles.some((r) => r.state === "managed" && r.drift.length > 0);

  if (missing || drifted) {
    lines.push(
      missing && drifted
        ? "Run `/setup create:true` — I will create what is missing and apply the styling above."
        : missing
          ? "Run `/setup create:true` and I will create what is missing."
          : "Run `/setup create:true` to apply the colour and visibility your config asks for.",
    );
  }
  if (report.roles.some((r) => r.state === "above-bot")) {
    lines.push(
      "Move my role above the ones marked ⚠️ in **Server Settings → Roles**. " +
        "Discord will not let me touch a role above my own, and I cannot fix that myself.",
    );
  }
  if (report.missingPermissions.length > 0) {
    lines.push("Re-invite me with the permissions listed above, or grant them to my role.");
  }
  if (unreadable.length > 0) {
    lines.push(
      "Check that `GITHUB_TOKEN` reaches outside the organization — a classic token with " +
        "`repo` does, a fine-grained one scoped to the organization does not — or drop the " +
        "repository from `github.external_repositories`.",
    );
  }

  return lines;
}
