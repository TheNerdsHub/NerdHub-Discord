import { gamePrice, type GamePrice } from '../../lib/game-price.js';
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
        await interaction.editReply(appId ? `No game found with App ID ${appId}.` : `No games found matching "${gameName}".`);
        return;
      }
      if (!response.ok) throw new Error(`Game lookup returned ${response.status}`);
      const { game, ownerLabels, matches, hasMore } = await response.json() as {
        game?: GamePrice & Record<string, unknown>;
        ownerLabels?: Record<string, string>;
        matches?: { name: string; appid: number }[];
        hasMore?: boolean;
      };
      if (!game && matches?.length) {
        const list = matches.map((match, index) =>
          `${index + 1}. **${match.name}** (ID: ${match.appid})`).join('\n');
        const embed = new EmbedBuilder()
          .setTitle(`Multiple games found for "${gameName}"`.slice(0, 256))
          .setDescription(list.slice(0, 4096))
          .setFooter({ text: hasMore ? 'Showing the first 10 matches. Use the App ID for details.' : 'Use the App ID for details.' });
        await interaction.editReply({ embeds: [embed] });
        return;
      }
      if (!game) throw new Error('Game lookup returned no game');
      const steamIds = (game.ownedBy as { steamId?: string[] } | null)?.steamId ?? [];

      const platforms = Object.entries((game.platforms as Record<string, boolean>) ?? {})
        .filter(([, v]) => v)
        .map(([key]) => key.charAt(0).toUpperCase() + key.slice(1));

      const genres = ((game.genres as { description: string }[]) ?? [])
        .map((g) => g.description)
        .join(', ') || 'Unknown';

      const ownedByDetails = steamIds
        .map((id) => ownerLabels?.[id] ?? 'Unknown User')
        .sort((a, b) => a.localeCompare(b))
        .join(', ') || 'Unknown';

      const releaseDate = (game.releaseDate as { date?: string })?.date ?? 'Unknown';
      const metacriticScore = (game.metacritic as { score?: number })?.score
        ? `${(game.metacritic as { score: number }).score}/100`
        : 'N/A';
      const developerInfo = (game.developers as string[])?.join(', ') ?? 'Unknown';
      const publisherInfo = (game.publishers as string[])?.join(', ') ?? 'Unknown';
      const categories = (game.categories as { description: string }[])
        ?.slice(0, 5)
        .map((c) => c.description)
        .join(', ') || 'None';

      const embed = new EmbedBuilder()
        .setTitle(`🎮 ${game.name as string}`.slice(0, 256))
        .setURL(`https://store.steampowered.com/app/${game.appid}`)
        .setDescription(((game.shortDescription as string) || 'No description available.').slice(0, 4096))
        .addFields(
          { name: '💰 Price', value: gamePrice(game), inline: true },
          { name: '🔢 App ID', value: String(game.appid), inline: true },
          { name: '🖥️ Platforms', value: platforms.join(', ') || 'Unknown', inline: true },
          { name: '🎯 Genres', value: genres, inline: true },
          { name: '📅 Release Date', value: releaseDate, inline: true },
          { name: '⭐ Metacritic', value: metacriticScore, inline: true },
          { name: '🏗️ Developer', value: developerInfo.length > 50 ? `${developerInfo.slice(0, 47)}...` : developerInfo, inline: true },
          { name: '📢 Publisher', value: publisherInfo.length > 50 ? `${publisherInfo.slice(0, 47)}...` : publisherInfo, inline: true },
          { name: '📂 Categories', value: categories.length > 50 ? `${categories.slice(0, 47)}...` : categories, inline: true },
          { name: '👥 Owned By', value: ownedByDetails.slice(0, 1024).length > 1024 ? `${ownedByDetails.slice(0, 1021)}...` : ownedByDetails },
        )
        .setColor(0x0099ff)
        .setFooter({ text: 'Powered by NerdHub' })
        .setTimestamp();

      const headerImage = game.headerImage as string | undefined;
      if (headerImage) {
        embed.setImage(headerImage);
      }

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      logger.error({ error }, 'Error fetching game');
      await interaction.editReply('An error occurred while fetching the game.');
    }
  },
};

export default command;
