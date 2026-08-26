/**
 * Registers slash commands with Discord.
 *
 * Commands are registered against the configured guild rather than globally,
 * because guild commands propagate immediately while global ones can take up
 * to an hour to appear.
 */

import { REST, Routes } from "discord.js";

import { loadSecrets } from "../config/env.js";
import { loadConfig } from "../config/load.js";
import { buildCommands } from "../discord/commands/index.js";
import type { BotContext } from "../discord/context.js";
import { logger } from "../util/logger.js";

async function main(): Promise<void> {
  const log = logger.child({ component: "register-commands" });

  const secrets = loadSecrets();
  const config = await loadConfig(secrets.configPath);

  // Command definitions only read config, so the rest of the context can stay
  // unbuilt for this one-shot script.
  const commands = buildCommands({ config } as BotContext).map((command) => command.toJSON());

  const rest = new REST({ version: "10" }).setToken(secrets.discordToken);

  await rest.put(
    Routes.applicationGuildCommands(secrets.discordApplicationId, config.discord.guildId),
    { body: commands },
  );

  log.info("Registered slash commands", {
    guild: config.discord.guildId,
    commands: commands.map((command) => command.name),
  });
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
