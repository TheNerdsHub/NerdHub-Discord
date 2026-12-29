import { gameEmbed, type LookupGame } from '../../lib/game-embed.js';
import { apiFetch } from '../../lib/api.js';
import { platformChoices } from '../../lib/platform-choices.js';
import { SlashCommandBuilder } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('randomgame')
    .setDescription('Fetches a random game from the database.')
    .addStringOption((option) =>
      option
        .setName('genre')
        .setDescription('Filter by game genre')
        .setRequired(false)
        .addChoices(
          { name: 'Action', value: 'action' },
          { name: 'Adventure', value: 'adventure' },
          { name: 'RPG', value: 'rpg' },
          { name: 'Strategy', value: 'strategy' },
        ),
    )
    .addStringOption((option) =>
      option
        .setName('platform')
        .setDescription('Filter by game platform')
        .setRequired(false)
        .setMaxLength(80)
        .setAutocomplete(true),
    ),

  autocomplete: platformChoices,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.deferReply();

    const genre = interaction.options.getString('genre');
    const platform = interaction.options.getString('platform');

    const queryParams = new URLSearchParams();
    if (genre) queryParams.append('genre', genre);
    if (platform) queryParams.append('platform', platform);

    try {
      const response = await apiFetch(`/api/game-lookup/random?${queryParams}`);
      if (response.status === 404) {
        await interaction.editReply('No games found with the specified filters.');
        return;
      }
      if (!response.ok) throw new Error(`Random game returned ${response.status}`);
      const { game: randomGame, ownerLabels, platformLabels } = (await response.json()) as {
        game: LookupGame;
        ownerLabels: Record<string, string>;
        platformLabels?: string[];
      };
      const embed = gameEmbed(randomGame, ownerLabels, 'random', platformLabels);
      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      logger.error({ error }, 'Error fetching random game');
      await interaction.editReply('An error occurred while fetching a random game.');
    }
  },
};

export default command;
