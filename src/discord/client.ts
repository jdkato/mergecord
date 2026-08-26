import { Client, Events, GatewayIntentBits, MessageFlags, type Interaction } from "discord.js";

import { logger } from "../util/logger.js";
import { buildCommands, type Command } from "./commands/index.js";
import type { BotContext } from "./context.js";

const log = logger.child({ component: "discord" });

/**
 * The bot needs no privileged intents: it reacts to slash commands and to
 * GitHub events, never to message content.
 */
export function createClient(): Client {
  return new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
}

export function registerInteractionHandler(ctx: BotContext): void {
  const commands = new Map<string, Command>(buildCommands(ctx).map((command) => [command.name, command]));

  ctx.client.on(Events.InteractionCreate, async (interaction: Interaction) => {
    if (!interaction.isChatInputCommand()) return;

    const command = commands.get(interaction.commandName);
    if (!command) {
      log.warn("Received an unknown command", { command: interaction.commandName });
      return;
    }

    try {
      await command.execute(interaction, ctx);
    } catch (error) {
      log.error("Command failed", {
        command: interaction.commandName,
        error: error instanceof Error ? error.message : String(error),
      });

      // The interaction is already acknowledged in most failure paths, so the
      // reply method has to match whichever state it is in.
      const message = "Something went wrong running that command. A maintainer can check the logs.";
      try {
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply({ content: message });
        } else {
          await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
        }
      } catch {
        // The interaction token expired; nothing further can be reported.
      }
    }
  });
}
