import { gameEmbed, type LookupGame } from '../../lib/game-embed.js';
import { apiFetch } from '../../lib/api.js';
import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('getgame')
    .setDescription('Fetches a specific game from the database by App ID or name.')
    .addIntegerOption((option) =>
      option.setName('appid').setDescription('The App ID of the game to fetch').setRequired(false),
    )
    .addStringOption((option) =>
      option.setName('name').setDescription('The name of the game to search for').setRequired(false),
    ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();

    const appId = interaction.options.getInteger('appid');
    const gameName = interaction.options.getString('name');

    if (!appId && !gameName) {
      await interaction.editReply('Please provide either an App ID or a game name to search for.');
      return;
    }

    try {
      const params = new URLSearchParams(appId ? { appId: String(appId) } : { name: gameName ?? '' });
      const response = await apiFetch(`/api/game-lookup?${params}`);
      if (response.status === 404) {
        await interaction.editReply(
          appId ? `No game found with App ID ${appId}.` : `No games found matching "${gameName}".`,
        );
        return;
      }
      if (!response.ok) throw new Error(`Game lookup returned ${response.status}`);
      const { game, ownerLabels, platformLabels, matches, hasMore } = (await response.json()) as {
        game?: LookupGame;
        ownerLabels?: Record<string, string>;
        platformLabels?: string[];
        matches?: { name: string; appid: number | null }[];
        hasMore?: boolean;
      };
      if (!game && matches?.length) {
        const list = matches.map((match, index) => `${index + 1}. **${match.name}**${match.appid ? ` (ID: ${match.appid})` : ''}`).join('\n');
        const embed = new EmbedBuilder()
          .setTitle(`Multiple games found for "${gameName}"`.slice(0, 256))
          .setDescription(list.slice(0, 4096))
          .setFooter({
            text: hasMore ? 'Showing the first 10 matches. Use the App ID or exact title for details.' : 'Use the App ID or exact title for details.',
          });
        await interaction.editReply({ embeds: [embed] });
        return;
      }
      if (!game) throw new Error('Game lookup returned no game');
      const embed = gameEmbed(game, ownerLabels, 'lookup', platformLabels);
      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      logger.error({ error }, 'Error fetching game');
      await interaction.editReply('An error occurred while fetching the game.');
    }
  },
};

export default command;
