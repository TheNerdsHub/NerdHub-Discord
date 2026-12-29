import { quoteDescription } from '../../lib/quote-text.js';
import { apiFetch } from '../../lib/api.js';
import { AttachmentBuilder, EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '../../types.js';
import { logger } from '../../utils/logger.js';

const versionHeader = 'X-NerdHub-Poster';
const filename = 'quote-of-the-day.jpg';

interface DailyQuote {
  quoteText: string;
  quotedPersons: string[];
  submitter: string;
  timestamp: string;
}

async function poster(guildId: string, version: string): Promise<AttachmentBuilder | 'changed' | null> {
  try {
    const response = await apiFetch(`/api/Quotes/daily/poster?guildId=${guildId}`, {
      headers: { [versionHeader]: version },
      signal: AbortSignal.timeout(1500),
    });
    // An edit, removal or UTC rollover beat the attachment request. Refresh
    // the text once so a newly archived quote cannot be posted from memory.
    if (response.status === 409 || response.status === 404) return 'changed';
    if (response.status !== 200 || response.headers.get('content-type') !== 'image/jpeg' ||
        Number(response.headers.get('content-length')) > 1_000_000) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 1_000_000 || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    return new AttachmentBuilder(bytes, { name: filename, description: 'The daily quote on a scenic photograph.' });
  } catch {
    logger.warn('Daily poster request failed. Using the text embed.');
    return null;
  }
}

async function daily(guildId: string, withPoster: boolean): Promise<{
  embed: EmbedBuilder;
  attachment: AttachmentBuilder | null;
} | null> {
  const response = await apiFetch(`/api/Quotes/daily?guildId=${guildId}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Failed to fetch daily quote: ${response.status}`);
  const quote = await response.json() as DailyQuote;
  const version = response.headers.get(versionHeader);
  const attachment = withPoster && version ? await poster(guildId, version) : null;
  if (attachment === 'changed') return daily(guildId, false);
  const embed = new EmbedBuilder()
    .setTitle('\u{1F4C5} Quote of the Day')
    .setDescription(quoteDescription(quote.quoteText))
    .addFields(
      { name: '\u{1F5E3}\uFE0F Quoted Person(s)', value: quote.quotedPersons.join(', ').slice(0, 512) || 'Unknown', inline: true },
      { name: '\u{1F4DD} Submitted by', value: quote.submitter.slice(0, 512) || 'Unknown', inline: true },
      { name: '\u{1F4C5} Date', value: new Date(quote.timestamp).toLocaleDateString(), inline: true },
    )
    .setColor(0xffd700)
    .setFooter({ text: 'NerdHub Quotes • Same quote all day!' })
    .setTimestamp();
  return { embed, attachment };
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('quote-of-the-day')
    .setDescription('Get the quote of the day.'),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.guild) {
      await interaction.reply('Run this command in a server to see its quotes.');
      return;
    }
    await interaction.deferReply();

    try {
      const result = await daily(interaction.guild.id, interaction.appPermissions?.has(PermissionFlagsBits.AttachFiles) ?? false);
      if (!result) {
        await interaction.editReply('No quotes found in the database.');
        return;
      }
      const { embed, attachment } = result;
      if (attachment) {
        try {
          const illustrated = new EmbedBuilder(embed.toJSON()).setImage(`attachment://${filename}`);
          await interaction.editReply({ embeds: [illustrated], files: [attachment] });
          return;
        } catch {
          // Permissions can change between checking and sending. Retry the same
          // deferred reply without an attachment or an image reference.
          logger.warn('Daily poster upload failed. Using the text embed.');
        }
      }
      await interaction.editReply({ embeds: [embed], attachments: [] });
    } catch (error) {
      logger.error({ error }, 'Error fetching quote of the day');
      await interaction.editReply('An error occurred while fetching the quote of the day.');
    }
  },
};

export default command;
