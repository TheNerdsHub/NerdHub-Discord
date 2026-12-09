import { gamePrice, type GamePrice } from '../../lib/game-price.js';
import { apiFetch } from '../../lib/api.js';
import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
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
        .addChoices(
          { name: 'Windows', value: 'windows' },
          { name: 'Mac', value: 'mac' },
          { name: 'Linux', value: 'linux' },
        ),
    ),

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
      const { game: randomGame, ownerLabels } = await response.json() as {
        game: GamePrice & Record<string, unknown>;
        ownerLabels: Record<string, string>;
      };
      const steamIds = (randomGame.ownedBy as { steamId?: string[] } | null)?.steamId ?? [];

      const platforms = Object.entries((randomGame.platforms as Record<string, boolean>) ?? {})
        .filter(([, v]) => v)
        .map(([key]) => key.charAt(0).toUpperCase() + key.slice(1));

      const genres = ((randomGame.genres as { description: string }[]) ?? [])
        .map((g) => g.description)
        .join(', ') || 'Unknown';

      const ownedByDetails = steamIds
        .map((id) => ownerLabels[id] ?? 'Unknown User')
        .sort((a, b) => a.localeCompare(b))
        .join(', ') || 'Unknown';

      const embed = new EmbedBuilder()
        .setTitle(`🎮 ${randomGame.name as string}`.slice(0, 256))
        .setURL(`https://store.steampowered.com/app/${randomGame.appid}`)
        .setDescription(((randomGame.shortDescription as string) || 'No description available.').slice(0, 3500))
        .addFields(
          { name: '💰 Price', value: gamePrice(randomGame).slice(0, 256), inline: true },
          { name: '🔢 App ID', value: String(randomGame.appid), inline: true },
          { name: '🖥️ Platforms', value: platforms.join(', ') || 'Unknown', inline: true },
          { name: '🎯 Genres', value: genres.slice(0, 512), inline: true },
          { name: '👥 Owned By', value: ownedByDetails.slice(0, 1024) },
        )
        .setColor(0x0099ff)
        .setFooter({ text: 'Powered by NerdHub' })
        .setTimestamp();

      const headerImage = randomGame.headerImage as string | undefined;
      if (headerImage) {
        embed.setImage(headerImage);
      }

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      logger.error({ error }, 'Error fetching random game');
      await interaction.editReply('An error occurred while fetching a random game.');
    }
  },
};

export default command;
