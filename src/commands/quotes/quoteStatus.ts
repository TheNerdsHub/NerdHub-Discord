import { apiFetch } from '../../lib/api.js';
import { describeQuoteCategory, readQuoteConfig } from '../../lib/quote-monitoring.js';
import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, ChannelType, MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('quote-status')
    .setDescription('Check the current quote monitoring configuration.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.guild) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      await interaction.editReply('Only server administrators can manage quote monitoring.');
      return;
    }

    try {
      const response = await apiFetch(`/api/QuoteCategories/guild/${interaction.guild.id}`);

      if (response.ok) {
        const config = await readQuoteConfig(response);
        const isCategory = config.type === 'category';

        let description: string;
        const cached = interaction.guild.channels.cache.get(config.id);

        if (isCategory && cached?.type === ChannelType.GuildCategory) {
          description = describeQuoteCategory(
            `\u{1f4c1} **Category Mode**\nMonitoring all text channels in **${cached.name}**`,
            cached,
          );
        } else if (!isCategory && cached) {
          description = `\u{1f4dd} **Single Channel Mode**\nMonitoring quotes in <#${config.id}>`;
        } else {
          description = `\u274c **${isCategory ? 'Category' : 'Channel'} Not Found**\nThe configured ${isCategory ? 'category' : 'channel'} (ID: ${config.id}) no longer exists.`;
        }

        const embed = new EmbedBuilder()
          .setTitle('\u{1f4ca} Quote Monitoring Status')
          .setDescription(description)
          .setColor(0x0099ff)
          .setFooter({ text: `Last updated: ${new Date(config.updatedAt).toLocaleString()}` });

        await interaction.editReply({ embeds: [embed] });
      } else if (response.status === 404) {
        const embed = new EmbedBuilder()
          .setTitle('\u{1f4ca} Quote Monitoring Status')
          .setDescription(
            '\u274c **No Configuration Found**\n\nQuote monitoring is not currently set up. Use `/set-quote-channel` to configure it.',
          )
          .setColor(0xff9900);

        await interaction.editReply({ embeds: [embed] });
      } else {
        throw new Error(`Quote configuration returned ${response.status}`);
      }
    } catch (error) {
      logger.error({ error }, 'Error checking quote status');

      const embed = new EmbedBuilder()
        .setTitle('\u274c Error')
        .setDescription('Failed to check quote monitoring status. Please try again.')
        .setColor(0xff0000);

      await interaction.editReply({ embeds: [embed] });
    }
  },
};

export default command;
