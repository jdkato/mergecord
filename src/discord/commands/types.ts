import type {
  AutocompleteInteraction,
  ButtonInteraction,
  ChatInputCommandInteraction,
  MessageContextMenuCommandInteraction,
  ModalSubmitInteraction,
  RESTPostAPIApplicationCommandsJSONBody,
} from "discord.js";

import type { BotContext } from "../context.js";

interface BaseCommand {
  name: string;
  toJSON(): RESTPostAPIApplicationCommandsJSONBody;
}

/** A slash command. */
export interface ChatCommand extends BaseCommand {
  kind: "chat";
  execute(interaction: ChatInputCommandInteraction, ctx: BotContext): Promise<void>;
  /** Fills option suggestions for commands whose choices are live data. */
  autocomplete?(interaction: AutocompleteInteraction, ctx: BotContext): Promise<void>;
}

/** A right-click action on a message, under Apps. */
export interface MessageCommand extends BaseCommand {
  kind: "message";
  execute(interaction: MessageContextMenuCommandInteraction, ctx: BotContext): Promise<void>;
}

export type Command = ChatCommand | MessageCommand;

/** Handles a button click, matched by the button's custom id. */
export interface ButtonHandler {
  customId: string;
  handle(interaction: ButtonInteraction, ctx: BotContext): Promise<void>;
}

/**
 * Handles a modal submission. Modals arrive as their own interaction rather
 * than as part of the command that opened them, so they are dispatched by the
 * prefix of their custom ID.
 */
export interface ModalHandler {
  prefix: string;
  handle(interaction: ModalSubmitInteraction, ctx: BotContext): Promise<void>;
}
