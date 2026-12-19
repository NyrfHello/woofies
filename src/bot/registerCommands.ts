import { REST, Routes, type Client } from 'discord.js';
import { commands } from './commands';
import { config } from '../config';
import { logger } from '../utils/logger';

/**
 * Tells Discord about our slash commands.
 *
 * Global commands are ALWAYS registered, because commands in direct
 * messages and user-installed apps only work when they are global.
 * Global commands can take up to about an hour to show up after changes.
 *
 * If DISCORD_GUILD_ID is set, we also register copies in that server so
 * they update instantly while developing.
 */
export async function registerCommands(client: Client<true>): Promise<void> {
  const body = commands.map((command) => command.data.toJSON());
  const rest = new REST().setToken(config.token);

  await rest.put(Routes.applicationCommands(client.user.id), { body });
  logger.info(
    `Registered ${body.length} global slash commands (servers + DMs; ` +
      'may take up to an hour to appear)'
  );

  if (config.guildId) {
    // Server-scoped commands don't accept the DM/private-channel settings,
    // so remove those fields from the instant server copies.
    const guildBody = body.map((command) => {
      const { contexts, integration_types, ...guildCommand } = command;
      return guildCommand;
    });

    await rest.put(Routes.applicationGuildCommands(client.user.id, config.guildId), {
      body: guildBody,
    });
    logger.info(`Registered ${body.length} slash commands for guild ${config.guildId}`);
  }
}
