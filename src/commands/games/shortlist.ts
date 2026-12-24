import { EmbedBuilder, escapeMarkdown, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { apiFetch, publicUrl } from '../../lib/api.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';

interface GameNightList {
  players: number;
  items: { gameId: string; name: string; note: string; setupUrl?: string | null }[];
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('shortlist')
    .setDescription('Preview or share a game-night shortlist from NerdHub.')
    .addStringOption(option => option.setName('visibility').setDescription('Who should see these suggestions?')
      .addChoices({ name: 'Only me (default)', value: 'preview' }, { name: 'Post to this channel', value: 'channel' })),

  async execute(interaction) {
    if (!interaction.guild) {
      await interaction.reply({ content: 'Use /shortlist in a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    const publish = interaction.options.getString('visibility') === 'channel';
    await interaction.deferReply(publish ? {} : { flags: MessageFlags.Ephemeral });
    try {
      const response = await apiFetch('/api/party/shortlists');
      if (!response.ok) throw new Error(`Shortlist returned ${response.status}`);
      const { players, items } = (await response.json()) as GameNightList;
      if (!items.length) {
        await interaction.editReply('Save a group shortlist in Game Night first.');
        return;
      }
      const embed = new EmbedBuilder().setTitle(`Game night for ${players} players`).setColor(0x199f8c);
      for (const pick of items.slice(0, 5)) {
        const href = publicUrl('/games/' + encodeURIComponent(pick.gameId));
        const guide = pick.setupUrl && URL.parse(pick.setupUrl);
        const links = [];
        if (href) links.push(`[Details](<${href}>)`);
        if (guide && guide.protocol === 'https:' && !guide.username && !guide.password)
          links.push(`[Setup](<${guide.href}>)`);
        embed.addFields({ name: escapeMarkdown(pick.name).slice(0, 128),
          value: [escapeMarkdown(pick.note).slice(0, 360), ...links].join(' · ').slice(0, 940) });
      }
      if (!publish) embed.setFooter({ text: 'Only you can see this. Choose Post to this channel to share.' });
      await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
    } catch (error) {
      logger.error({ error }, 'Could not load the game-night shortlist');
      await interaction.editReply('Could not load this shortlist. Try again shortly.');
    }
  },
};
export default command;
