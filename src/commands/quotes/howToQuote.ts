import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../../types.js';

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('how-to-quote')
    .setDescription('See examples of how to quote one person or a conversation.'),

  async execute(interaction): Promise<void> {
    const embed = new EmbedBuilder()
      .setTitle('How to Quote')
      .setColor(0x0099ff)
      .setDescription(
        'In a channel in the Quotes category:\n\n' +
          '**Single-person quote format:**\n' +
          '> "This is a single-person quote" - Quotee\n\n' +
          '**Multi-person quote format (2+):**\n' +
          '> Quotee 1: "This is a multi-person quote"\n' +
          '> Quotee 2: "Notice how it spans multiple lines"',
      );

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};

export default command;
