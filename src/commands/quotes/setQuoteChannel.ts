import { invalidateQuoteMonitoringConfig } from '../../services/quoteService.js';
import { apiFetch } from '../../lib/api.js';
import { describeQuoteCategory } from '../../lib/quote-monitoring.js';
import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, ChannelType, MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('set-quote-channel')
    .setDescription('Set a single channel or category to monitor for quotes.')
    .addChannelOption((option) =>
      option.setName('channel').setDescription('Text channel or category to monitor for quotes').setRequired(true),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.guild) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      await interaction.editReply('Only server administrators can manage quote monitoring.');
      return;
    }

    const channel = interaction.options.getChannel('channel', true);
    const isCategory = channel.type === ChannelType.GuildCategory;

    if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildCategory) {
      await interaction.editReply('Please select either a text channel or a category.');
      return;
    }

    try {
      const body = {
        guildId: interaction.guild.id,
        categoryId: channel.id,
        categoryName: isCategory ? channel.name : `#${channel.name}`,
        channelType: isCategory ? 'category' : 'single',
      };

      const response = await apiFetch(`/api/QuoteCategories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!response.ok) throw new Error(`Failed to save: ${response.status}`);
    } catch (error) {
      logger.error({ error }, 'Error setting quote channel/category');

      const embed = new EmbedBuilder()
        .setTitle('\u274c Error')
        .setDescription('Failed to set quote monitoring. Please try again.')
        .setColor(0xff0000);

      await interaction.editReply({ embeds: [embed] });
      return;
    }

    invalidateQuoteMonitoringConfig(interaction.guild.id);
    try {
      const intro = isCategory
        ? `Quote monitoring is now active in all text channels within **${channel.name}**`
        : `Quote monitoring is now active in <#${channel.id}>`;
      const description = isCategory && 'children' in channel ? describeQuoteCategory(intro, channel) : intro;
      const embed = new EmbedBuilder()
        .setTitle(isCategory ? '\u2705 Quote Category Set' : '\u2705 Quote Channel Set')
        .setDescription(description)
        .setColor(0x00ff00);

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      logger.warn({ error }, 'Quote monitoring saved, confirmation embed failed');
      await interaction.editReply('Quote monitoring was saved. Use `/quote-status` to check the settings.');
    }
  },
};

export default command;
