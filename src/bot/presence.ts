import { ActivityType, type Client } from 'discord.js';

/** Updates the custom status shown under the bot's name. */
export function applyBotStatus(client: Client, text: string): void {
  client.user?.setPresence({
    status: 'online',
    activities: [
      {
        name: 'Custom Status',
        state: text,
        type: ActivityType.Custom,
      },
    ],
  });
}
