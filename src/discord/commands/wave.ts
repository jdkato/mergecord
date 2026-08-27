import { ComponentType, type ButtonInteraction } from "discord.js";

import { parseWelcome, v2Payload, waveLabel, welcomeView } from "../embeds.js";
import type { BotContext } from "../context.js";
import type { ButtonHandler } from "./types.js";

/**
 * The wave on a welcome card, in the spirit of Discord's own "wave to say
 * hi": each click adds the waver to a line on the card itself. The message
 * is the state — no storage, and a redelivered click changes nothing.
 *
 * Clicking again takes the wave back. A button that silently does nothing the
 * second time reads as broken, and there is no other way to undo a misclick.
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

    const waved = wavers.some((waver) => waver.id === interaction.user.id);
    const next = waved
      ? wavers.filter((waver) => waver.id !== interaction.user.id)
      : [...wavers, { id: interaction.user.id, name: waveLabel(displayName(interaction)) }];

    await interaction.update(v2Payload(welcomeView(ctx.config, mention, next)));
  },
};

/**
 * The name this person goes by in this server.
 *
 * An interaction carries its member either as a resolved `GuildMember` or as
 * the raw payload, depending on what the client has cached, so both shapes
 * are read before falling back to the account's own name.
 */
function displayName(interaction: ButtonInteraction): string {
  const member = interaction.member;

  if (member && "displayName" in member && typeof member.displayName === "string") {
    return member.displayName;
  }

  const nick = (member as { nick?: string | null } | null)?.nick;
  return nick ?? interaction.user.globalName ?? interaction.user.username;
}
