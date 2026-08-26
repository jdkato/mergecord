import { ComponentType, type ButtonInteraction } from "discord.js";

import { parseWelcome, v2Payload, welcomeView } from "../embeds.js";
import type { BotContext } from "../context.js";
import type { ButtonHandler } from "./types.js";

/**
 * The wave on a welcome card, in the spirit of Discord's own "wave to say
 * hi": each click adds the waver to a line on the card itself. The message
 * is the state — no storage, and a redelivered click changes nothing.
 */
export const waveButtonHandler: ButtonHandler = {
  customId: "wave",

  async handle(interaction: ButtonInteraction, ctx: BotContext) {
    const texts: string[] = [];
    for (const top of interaction.message.components) {
      if (!("components" in top)) continue;
      for (const child of top.components) {
        if (child.type === ComponentType.TextDisplay) texts.push(child.content);
      }
    }

    const { mention, wavers } = parseWelcome(texts);
    if (!mention) {
      await interaction.deferUpdate();
      return;
    }

    const waver = `<@${interaction.user.id}>`;
    if (wavers.includes(waver)) {
      await interaction.deferUpdate();
      return;
    }

    await interaction.update(v2Payload(welcomeView(ctx.config, mention, [...wavers, waver])));
  },
};
