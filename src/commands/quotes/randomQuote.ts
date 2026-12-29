import { quoteDescription } from '../../lib/quote-text.js';
import { apiFetch } from '../../lib/api.js';
import { SlashCommandBuilder, EmbedBuilder } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';

const command: Command = {
  data: new SlashCommandBuilder().setName('random-quote').setDescription('Get a random quote from the collection.'),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.guild) {
      await interaction.reply('Run this command in a server to see its quotes.');
      return;
    }
    await interaction.deferReply();

    try {
      const response = await apiFetch(`/api/Quotes/random?guildId=${interaction.guild.id}`);

      if (response.status === 404) {
        await interaction.editReply('No quotes found in the database.');
        return;
      }

      if (!response.ok) {
        throw new Error(`Failed to fetch quote: ${response.statusText}`);
      }

      const quote = (await response.json()) as {
        quoteText: string;
        quotedPersons: string[];
        submitter: string;
        timestamp: string;
      };

      const embed = new EmbedBuilder()
        .setTitle('\u{1f3b2} Random Quote')
        .setDescription(quoteDescription(quote.quoteText))
        .addFields(
          {
            name: '\u{1f5e3}\ufe0f Quoted Person(s)',
            value: quote.quotedPersons.join(', ').slice(0, 512) || 'Unknown',
            inline: true,
          },
          { name: '\u{1f4dd} Submitted by', value: quote.submitter.slice(0, 512) || 'Unknown', inline: true },
          { name: '\u{1f4c5} Date', value: new Date(quote.timestamp).toLocaleDateString(), inline: true },
        )
        .setColor(0x0099ff)
        .setFooter({ text: 'NerdHub Quotes' })
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      logger.error({ error }, 'Error fetching random quote');
      await interaction.editReply('An error occurred while fetching a random quote.');
    }
  },
};

export default command;
