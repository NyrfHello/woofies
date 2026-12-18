import { REST, Routes, type Client } from 'discord.js';
import { commands } from './commands';
import { config } from '../config';
import { logger } from '../utils/logger';

/**
 * Tells Discord about our slash commands.
 *
 * If DISCORD_GUILD_ID is set, commands are added to that one server and
 * appear instantly (best for development).
 * Otherwise they are global and can take up to about an hour to appear.
 */
export async function registerCommands(client: Client<true>): Promise<void> {
  const body = commands.map((command) => command.data.toJSON());
  const rest = new REST().setToken(config.token);

  if (config.guildId) {
    await rest.put(Routes.applicationGuildCommands(client.user.id, config.guildId), {
      body,
    });
    logger.info(`Registered ${body.length} slash commands for guild ${config.guildId}`);
  } else {
    await rest.put(Routes.applicationCommands(client.user.id), { body });
    logger.info(
      `Registered ${body.length} global slash commands (may take up to an hour to appear)`
    );
  }
}
