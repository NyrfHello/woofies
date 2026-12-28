import {
  ActionRowBuilder,
  ApplicationIntegrationType,
  ButtonBuilder,
  ButtonStyle,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { commandMap } from '../index.js';

/** Extra usage help shown by /help command:<name>. */
const commandDetails: Record<string, string> = {
  ping: '`/ping` — checks if the bot is online and shows Discord latency.',
  health: '`/health` — checks Discord connection, AI chat config, and recent errors.',
  invite: '`/invite` — shows links to add Woofies to your account or a server.',
  changelog: '`/changelog` — lists recent Woofies updates.',
  logs: '`/logs` — shows anonymous usage totals, server count, and recent errors.',
  errors: '`/errors` — shows the newest generic error messages with timestamps.',
  commandstats:
    '`/commandstats command:<name>` — shows how many times one command was used.',
  resetstats:
    '`/resetstats` — clears anonymous usage counters and error history (admin-only in servers).',
  help: '`/help` — lists all commands. Use `/help command:<name>` for details on one command.',
  about: '`/about` — short description of Woofies.',
  version: '`/version` — shows the bot version.',
  uptime: '`/uptime` — shows how long the bot process has been online.',
  feedback: '`/feedback` — shows where to report bugs or suggest ideas.',
  status: '`/status` — shows AI chat config, status text, and recent errors.',
  setstatus:
    "`/setstatus text:<text>` — changes the custom status shown under the bot's name (admin-only in servers).",
  resetsettings:
    '`/resetsettings` — resets saved settings back to the .env defaults (admin-only in servers).',
  creatorconf:
    '`/creatorconf [enabled]` — creator-only toggle for random creator DM check-ins; omit `enabled` to toggle.',
  ask:
    '`/ask [message:<text>]` — say hi, or ask Woofies a question with the message option.',
};

/** The help text is split into pages so each stays under Discord's limit. */
const HELP_PAGES: string[] = [
  [
    '**Woofies commands — Info**',
    '',
    '`/ping` — check if the bot is online',
    '`/version` — show the bot version',
    '`/uptime` — show how long the bot has been online',
    '`/health` — check Discord and AI chat status',
    '`/about` — what this bot is',
    '`/changelog` — recent Woofies updates',
    '`/invite` — links to add Woofies to your account or server',
    '`/status` — show current settings and recent errors',
    '`/logs` — show anonymous usage stats and recent errors',
    '`/errors` — show recent generic errors',
    '`/commandstats command:<name>` — show usage for one command',
    '`/help command:<name>` — show details for one command',
    '`/feedback` — where to report bugs or suggest ideas',
  ].join('\n'),
  [
    '**Woofies commands — Settings & Chat**',
    '',
    'Server admins only in servers; allowed in the bot DM.',
    '',
    '`/setstatus text:<text>` — change the bot custom status',
    '`/resetstats` — reset anonymous stats and error history',
    '`/resetsettings` — reset all settings to .env defaults',
    '`/creatorconf [enabled]` — creator-only check-in toggle',
    '`/ask [message:<text>]` — say hi or chat with Woofies',
  ].join('\n'),
];

/** Builds one help page with previous/next buttons. */
function buildHelpPage(pageIndex: number) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`help:${pageIndex - 1}`)
      .setLabel('<')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(pageIndex === 0),
    new ButtonBuilder()
      .setCustomId('help:page')
      .setLabel(`Page ${pageIndex + 1} of ${HELP_PAGES.length}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`help:${pageIndex + 1}`)
      .setLabel('>')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(pageIndex === HELP_PAGES.length - 1)
  );

  return {
    content: HELP_PAGES[pageIndex],
    components: [row],
  };
}

/** Handles the "<" and ">" buttons on a /help message. */
export async function handleHelpButton(
  interaction: ButtonInteraction
): Promise<void> {
  const match = /^help:(\d+)$/.exec(interaction.customId);

  if (!match) {
    return;
  }

  // Only the person who ran /help can change its page.
  const ownerId = interaction.message.interactionMetadata?.user.id;
  if (ownerId && ownerId !== interaction.user.id) {
    await interaction.reply({
      content: 'Only the person who used `/help` can change pages.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const pageIndex = Number(match[1]);

  if (pageIndex < 0 || pageIndex >= HELP_PAGES.length) {
    await interaction.reply({
      content: 'That help page no longer exists. Use `/help` again.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.update(buildHelpPage(pageIndex));
}

/**
 * /help
 * Lists every command, or shows details for one command.
 */
export const helpCommand = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('List all Woofies commands')
    .setIntegrationTypes(
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall
    )
    .setContexts(
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel
    )
    .addStringOption((option) =>
      option
        .setName('command')
        .setDescription('Show details for one command, e.g. ask')
        .setMaxLength(64)
        .setRequired(false)
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const requested = interaction.options
      .getString('command')
      ?.trim()
      .replace(/^\//, '')
      .toLowerCase();

    if (requested) {
      const command = commandMap.get(requested);

      if (!command) {
        await interaction.reply({
          content: `Unknown command \`/${requested}\`. Use \`/help\` to see every command.`,
          allowedMentions: { parse: [] },
        });
        return;
      }

      const json = command.data.toJSON();
      await interaction.reply(
        [
          `**/${json.name}**`,
          json.description,
          '',
          commandDetails[json.name] ?? `\`/${json.name}\``,
        ].join('\n')
      );
      return;
    }

    await interaction.reply(buildHelpPage(0));
  },
};
