import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  type GuildMember,
  type Interaction,
} from "discord.js";

import type { MergecordConfig } from "../config/schema.js";
import { isRecentJoin } from "../onboarding/service.js";
import { logger } from "../util/logger.js";
import { buildButtonHandlers, buildCommands, buildModalHandlers } from "./commands/index.js";
import type { ButtonHandler, Command, ModalHandler } from "./commands/types.js";
import { resolveChannel, type BotContext } from "./context.js";
import { v2Payload, welcomeView } from "./embeds.js";

const log = logger.child({ component: "discord" });

/**
 * Message content is never read, so that intent is never requested.
 *
 * GuildMembers is privileged and has to be switched on in the Discord
 * developer portal, so it is only requested when something actually needs it.
 * Only the welcome handler does: it listens for arrivals. Looking a member up
 * by ID is a REST call and needs no intent at all, which is what the rest of
 * the bot does.
 */
export function createClient(config: Pick<MergecordConfig, "onboarding">): Client {
  const intents = [GatewayIntentBits.Guilds];
  if (config.onboarding.welcomeChannel) intents.push(GatewayIntentBits.GuildMembers);

  return new Client({ intents });
}

export function registerInteractionHandler(ctx: BotContext): void {
  const commands = new Map<string, Command>(buildCommands(ctx).map((command) => [command.name, command]));
  const modalHandlers: ModalHandler[] = buildModalHandlers();
  const buttonHandlers: ButtonHandler[] = buildButtonHandlers();

  ctx.client.on(Events.InteractionCreate, async (interaction: Interaction) => {
    const label = describe(interaction);
    if (!label) return;

    try {
      await dispatch(interaction, ctx, commands, modalHandlers, buttonHandlers);
    } catch (error) {
      log.error("Interaction failed", {
        interaction: label,
        error: error instanceof Error ? error.message : String(error),
      });
      await reportFailure(interaction);
    }
  });
}

/**
 * Greets new arrivals, when a welcome channel is configured.
 *
 * Unconfigured means silent: a bot that messages every arrival is a bot people
 * mute, so this is opt-in rather than opt-out.
 */
export function registerWelcomeHandler(ctx: BotContext): void {
  const channelName = ctx.config.onboarding.welcomeChannel;
  if (!channelName) return;

  ctx.client.on(Events.GuildMemberAdd, async (member: GuildMember) => {
    if (member.guild.id !== ctx.config.discord.guildId) return;
    if (member.user.bot) return;

    // Discord replays member events on reconnect; greeting on the event alone
    // would welcome people who joined months ago.
    if (!isRecentJoin(member.joinedAt)) return;

    try {
      const channel = await resolveChannel(ctx, channelName);
      if (!channel || !("send" in channel) || typeof channel.send !== "function") {
        log.warn("Welcome channel is configured but could not be found", { channel: channelName });
        return;
      }

      await channel.send(v2Payload(welcomeView(ctx.config, member.toString(), [])));
    } catch (error) {
      log.warn("Could not welcome a new member", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  log.info("Welcoming new members", { channel: channelName });
}

async function dispatch(
  interaction: Interaction,
  ctx: BotContext,
  commands: Map<string, Command>,
  modalHandlers: ModalHandler[],
  buttonHandlers: ButtonHandler[],
): Promise<void> {
  if (interaction.isButton()) {
    const handler = buttonHandlers.find((candidate) => candidate.customId === interaction.customId);
    if (!handler) {
      log.warn("Received a button click with no handler", { customId: interaction.customId });
      return;
    }
    await handler.handle(interaction, ctx);
    return;
  }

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

  if (interaction.isAutocomplete()) {
    const command = commands.get(interaction.commandName);
    if (command?.kind === "chat" && command.autocomplete) {
      // A failed suggestion list should never surface as an error; the person
      // can still type the value by hand.
      await command.autocomplete(interaction, ctx).catch(() => interaction.respond([]).catch(() => null));
    }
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
  if (interaction.isAutocomplete()) return `autocomplete:${interaction.commandName}`;
  if (interaction.isButton()) return `button:${interaction.customId}`;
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
