import type { BotContext } from "../context.js";
import { contributorCommand, helpCommand } from "./contributor.js";
import { escalateCommand, escalateModalHandler } from "./escalate.js";
import { linkCommand, unlinkCommand } from "./link.js";
import { issuesCommand, projectCommand, releasesCommand, sponsorsCommand } from "./project.js";
import { buildRecognizeCommand, buildUnrecognizeCommand } from "./recognize.js";
import type { Command, ModalHandler } from "./types.js";

export type { Command, ModalHandler } from "./types.js";

/**
 * Commands stay focused on project and community functionality rather than
 * duplicating what general-purpose Discord bots already do well.
 */
export function buildCommands(ctx: BotContext): Command[] {
  const commands: Command[] = [
    linkCommand,
    unlinkCommand,
    contributorCommand,
    projectCommand,
    releasesCommand,
    issuesCommand,
    sponsorsCommand,
    helpCommand,
  ];

  // Recognition commands are built from config so their role choices match the
  // roles this project actually defines.
  if (ctx.config.roles.length > 0) {
    commands.push(buildRecognizeCommand(ctx), buildUnrecognizeCommand(ctx));
  }

  commands.push(escalateCommand);

  return commands;
}

/** Modals arrive as their own interaction, so they are registered separately. */
export function buildModalHandlers(): ModalHandler[] {
  return [escalateModalHandler];
}
