import { EmbedBuilder, escapeMarkdown, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { apiFetch, publicUrl } from '../../lib/api.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';

interface QuoteHit {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string;
  quoteText: string;
  quotedPersons: string[];
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('find-quote')
    .setDescription('Search this server’s quote archive privately.')
    .addStringOption(option => option.setName('search').setDescription('Quote text, a person, or a submitter')
      .setRequired(true).setMaxLength(160)),

  async execute(interaction) {
    const guildId = interaction.guild?.id;
    const search = interaction.options.getString('search', true).trim();
    if (!guildId || !search) {
      await interaction.reply({ content: 'Enter a search in a server.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const response = await apiFetch('/api/Quotes/page?' + new URLSearchParams({ search, guildId }).toString());
      if (!response.ok) throw new Error(`Archive returned ${response.status}`);
      const result = (await response.json()) as { items: QuoteHit[]; total: number };
      const found = result.items.filter(hit => hit.guildId === guildId).slice(0, 5);
      if (!found.length) {
        await interaction.editReply('No matching quotes in this server.');
        return;
      }
      const embed = new EmbedBuilder().setTitle('Quote search').setColor(0x199f8c);
      for (const hit of found) {
        const links = [];
        const url = publicUrl('/quotes?quote=' + encodeURIComponent(hit.id));
        if (url) links.push(`[Quote](<${url}>)`);
        if (/^\d+$/.test(hit.channelId) && /^\d+$/.test(hit.messageId)) {
          links.push(`[Original message](https://discord.com/channels/${guildId}/${hit.channelId}/${hit.messageId})`);
        }
        embed.addFields({ name: escapeMarkdown(hit.quotedPersons.join(', ') || 'Unknown').slice(0, 130),
          value: [escapeMarkdown(hit.quoteText).slice(0, 650), links.join(' · ')].join('\n').trim().slice(0, 940) || '—' });
      }
      embed.setFooter({ text: `Showing ${found.length} of ${result.total} ${result.total === 1 ? 'match' : 'matches'}` });
      await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
    } catch (error) {
      logger.error({ error }, 'Could not search quotes');
      await interaction.editReply('Quote search is unavailable. Try again shortly.');
    }
  },
};
export default command;
