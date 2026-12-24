import { apiFetch } from '../../lib/api.js';
import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, ChannelType, MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction, CategoryChannel } from 'discord.js';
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
        const config = await response.json() as {
          categoryName: string;
          channelType?: "single" | "category" | null;
          categoryId: string;
          updatedAt: string;
        };

        const isCategory = (config.channelType ?? (config.categoryName.startsWith('#') ? 'single' : 'category')) === 'category';

        let description: string;
        const cached = interaction.guild.channels.cache.get(config.categoryId);

        if (cached) {
          if (isCategory) {
            const category = cached as CategoryChannel;
            const textChannels = category.children.cache.filter(
              (ch: { type: number }) => ch.type === ChannelType.GuildText,
            );
            const channelList =
              textChannels.size > 0
                ? `\n\n**Monitoring channels:**\n${textChannels.map((ch: { name: string }) => `\u2022 #${ch.name}`).join('\n')}`
                : '\n\n*No text channels found in this category.*';

            description = `📁 **Category Mode**\nMonitoring all text channels in **${category.name}**${channelList}`;
          } else {
            description = `📝 **Single Channel Mode**\nMonitoring quotes in <#${config.categoryId}>`;
          }
        } else {
          description = `❌ **${isCategory ? 'Category' : 'Channel'} Not Found**\nThe configured ${isCategory ? 'category' : 'channel'} (ID: ${config.categoryId}) no longer exists.`;
        }

        const embed = new EmbedBuilder()
          .setTitle('📊 Quote Monitoring Status')
          .setDescription(description)
          .setColor(0x0099ff)
          .setFooter({ text: `Last updated: ${new Date(config.updatedAt).toLocaleString()}` });

        await interaction.editReply({ embeds: [embed] });
      } else if (response.status === 404) {
        const embed = new EmbedBuilder()
          .setTitle('📊 Quote Monitoring Status')
          .setDescription('❌ **No Configuration Found**\n\nQuote monitoring is not currently set up. Use `/set-quote-channel` to configure it.')
          .setColor(0xff9900);

        await interaction.editReply({ embeds: [embed] });
      } else {
        throw new Error(`Quote configuration returned ${response.status}`);
      }
    } catch (error) {
      logger.error({ error }, 'Error checking quote status');

      const embed = new EmbedBuilder()
        .setTitle('❌ Error')
        .setDescription('Failed to check quote monitoring status. Please try again.')
        .setColor(0xff0000);

      await interaction.editReply({ embeds: [embed] });
    }
  },
};

export default command;
