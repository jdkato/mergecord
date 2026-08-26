import { Client, Events, GatewayIntentBits, MessageFlags, type Interaction } from "discord.js";

import { logger } from "../util/logger.js";
import { buildCommands, buildModalHandlers } from "./commands/index.js";
import type { Command, ModalHandler } from "./commands/types.js";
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
  const modalHandlers: ModalHandler[] = buildModalHandlers();

  ctx.client.on(Events.InteractionCreate, async (interaction: Interaction) => {
    const label = describe(interaction);
    if (!label) return;

    try {
      await dispatch(interaction, ctx, commands, modalHandlers);
    } catch (error) {
      log.error("Interaction failed", {
        interaction: label,
        error: error instanceof Error ? error.message : String(error),
      });
      await reportFailure(interaction);
    }
  });
}

async function dispatch(
  interaction: Interaction,
  ctx: BotContext,
  commands: Map<string, Command>,
  modalHandlers: ModalHandler[],
): Promise<void> {
  if (interaction.isModalSubmit()) {
    const prefix = interaction.customId.split(":")[0] ?? "";
    const handler = modalHandlers.find((candidate) => candidate.prefix === prefix);

    if (!handler) {
      log.warn("Received a modal submission with no handler", { customId: interaction.customId });
      return;
    }

    await handler.handle(interaction, ctx);
    return;
  }

  if (interaction.isChatInputCommand()) {
    const command = commands.get(interaction.commandName);
    if (command?.kind !== "chat") {
      log.warn("Received an unknown slash command", { command: interaction.commandName });
      return;
    }
    await command.execute(interaction, ctx);
    return;
  }

  if (interaction.isMessageContextMenuCommand()) {
    const command = commands.get(interaction.commandName);
    if (command?.kind !== "message") {
      log.warn("Received an unknown message command", { command: interaction.commandName });
      return;
    }
    await command.execute(interaction, ctx);
  }
}

/** A short label for logging, and a filter for interactions the bot ignores. */
function describe(interaction: Interaction): string | null {
  if (interaction.isChatInputCommand()) return `/${interaction.commandName}`;
  if (interaction.isMessageContextMenuCommand()) return `message:${interaction.commandName}`;
  if (interaction.isModalSubmit()) return `modal:${interaction.customId}`;
  return null;
}

async function reportFailure(interaction: Interaction): Promise<void> {
  if (!interaction.isRepliable()) return;

  const content = "Something went wrong. A maintainer can check the logs.";

  try {
    // The interaction is already acknowledged in most failure paths, so the
    // reply method has to match whichever state it is in.
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content });
    } else {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
  } catch {
    // The interaction token expired; nothing further can be reported.
  }
}
