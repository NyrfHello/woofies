import { REST, Routes, type Client } from 'discord.js';
import { commands } from './commands/index.js';
import { config } from '../config.js';

/**
 * Tells Discord about our slash commands.
 *
 * Commands are registered globally because commands in direct messages
 * and user-installed apps only work when they are global. Do not also
 * register copies in a server, or Discord shows every command twice.
 * Global commands can take up to about an hour to show up after changes.
 */
export async function registerCommands(client: Client<true>): Promise<void> {
  const body = commands.map((command) => command.data.toJSON());
  const rest = new REST().setToken(config.token);

  await rest.put(Routes.applicationCommands(client.user.id), { body });
}
