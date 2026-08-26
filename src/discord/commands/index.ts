import type { BotContext } from "../context.js";
import { contributeCommand } from "./contribute.js";
import { contributorCommand, helpCommand } from "./contributor.js";
import { docsCommand } from "./docs.js";
import { escalateCommand, escalateModalHandler } from "./escalate.js";
import { eventCommand, eventModalHandler } from "./event.js";
import { faqCommand, faqModalHandler } from "./faq.js";
import { linkCommand, unlinkCommand } from "./link.js";
import { packagesCommand } from "./packages.js";
import { issuesCommand, projectCommand, releasesCommand, sponsorsCommand } from "./project.js";
import { buildRecognizeCommand, buildUnrecognizeCommand } from "./recognize.js";
import { setupCommand } from "./setup.js";
import { showcaseCommand, showcaseModalHandler } from "./showcase.js";
import { waveButtonHandler } from "./wave.js";
import type { ButtonHandler, Command, ModalHandler } from "./types.js";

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
    contributeCommand,
    projectCommand,
    releasesCommand,
    issuesCommand,
    sponsorsCommand,
    helpCommand,
    setupCommand,
  ];

  // Only offered when the backing integration is configured, so a command
  // never appears merely to report that it is unavailable.
  if (ctx.config.gitbook || ctx.config.algolia) commands.push(docsCommand);
  if (ctx.config.events) commands.push(eventCommand);
  if (ctx.config.packages) commands.push(packagesCommand);

  // Recognition commands are built from config so their role choices match the
  // roles this project actually defines.
  if (ctx.config.roles.length > 0) {
    commands.push(buildRecognizeCommand(ctx), buildUnrecognizeCommand(ctx));
  }

  commands.push(escalateCommand);
  if (ctx.config.showcase) commands.push(showcaseCommand);
  if (ctx.config.faq) commands.push(faqCommand);

  return commands;
}

/** Modals arrive as their own interaction, so they are registered separately. */
export function buildModalHandlers(): ModalHandler[] {
  return [escalateModalHandler, eventModalHandler, showcaseModalHandler, faqModalHandler];
}

export function buildButtonHandlers(): ButtonHandler[] {
  return [waveButtonHandler];
}
